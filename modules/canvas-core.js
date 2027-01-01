// Layer 3 (Rank R30): Canvas Core Engine, Camera, Geometry, Spatial Hit-Testing, Routing & Alignment
// Strictly imports only <= R20 (color-utils, state, ui-modals, storage, history, projects).

import {
    getContrastColor,
    contrastInk,
    parseHexColor,
    readableFillPair,
    readableInkOn,
    chromeBarColor,
    pageContrastInk,
    ganttChromeSurface,
    ganttTodaySurface,
    MOODFLOW_EXPORT_THEME,
    FLAT_UI_CHROME,
    hexToRgba,
    generatePalette,
    mixHex,
    wcagContrast,
} from './color-utils.js';
import {
    state,
    dom,
    MAX_ZOOM,
    MIN_ZOOM,
    callHook,
    hasHook,
    isShareReadOnly,
    isItemHidden,
    _hasLiveGanttLink,
    _resolveGanttLinkDisplay,
} from './state.js';
import { SpatialHashGrid } from './spatial-index.js';
import {
    hitTestTransformGizmo,
    isItemTransformable,
    shouldShowTransformEdgeHandles,
} from './transform-gizmo.js';
import {
    showConfirmationModal,
    showToast,
} from './ui-modals.js';
import {
    historyReplacer,
    storageReplacer,
    captureVideoFrameCache,
    ensureVideoSrc,
    releaseVideoSrc,
    pauseVideosInList,
    pauseAndReleaseVideos,
    pruneUnusedMediaCaches,
    markBoardDirty,
    saveSettings,
} from './storage.js';
import {
    HistoryManager,
    __getHistoryStack,
    __getHistoryIndex,
    saveStateForUndo,
} from './history.js';
import {
    createNewProject,
    renderTabs,
    switchTab,
    positionNewBoardPanel,
} from './projects.js';
import { computeTableDimensions } from './canvas-widgets.js';
import { t } from './i18n.js';

export const spatialIndex = new SpatialHashGrid(512);
let minimapFrame = null;
const _lastMinimapCache = { key: '', width: 0, height: 0 };
const _lastViewportStyleCache = { left: '', top: '', width: '', height: '' };
const _lastToolbarCssCache = { bottom: '', width: '', right: '' };
let _canvasCoreListenersBound = false;
let _hScrollHintsBound = false;
let _cachedCanvasRect = null;

export const H_SCROLL_HINT_EPS = 2;
const hScrollHintPairs = [
    ['#tabs-bar', '#tabs-bar > .h-scroll-track'],
    ['#left-bar', '#left-bar > .h-scroll-track'],
];

function _canvasEl() {
    return dom.canvas || state.canvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-canvas') : null);
}

function _overlayCanvasEl() {
    return dom.overlayCanvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-overlay-canvas') : null);
}

function _laserCanvasEl() {
    return dom.laserCanvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-laser-canvas') : null);
}

function _ctx2d() {
    if (dom.ctx) return dom.ctx;
    if (state.ctx) return state.ctx;
    const cv = _canvasEl();
    return cv && typeof cv.getContext === 'function' ? cv.getContext('2d') : null;
}

export function invalidateCanvasRect() {
    _cachedCanvasRect = null;
}

export function getCachedCanvasRect() {
    const canvas = _canvasEl();
    if (!canvas) return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    if (!_cachedCanvasRect || _cachedCanvasRect.width < 1 || _cachedCanvasRect.height < 1) {
        _cachedCanvasRect = canvas.getBoundingClientRect();
    }
    return _cachedCanvasRect;
}

export function getCanvasViewSize(canvas = _canvasEl()) {
    if (!canvas) return { width: 0, height: 0, dpr: 1 };
    const dpr = (state.canvasDpr && Number.isFinite(state.canvasDpr) && state.canvasDpr > 0) ? state.canvasDpr : 1;
    const width = state.canvasCssWidth > 0 ? state.canvasCssWidth : (canvas.clientWidth || (canvas.width / dpr) || 0);
    const height = state.canvasCssHeight > 0 ? state.canvasCssHeight : (canvas.clientHeight || (canvas.height / dpr) || 0);
    return { width, height, dpr };
}

export function syncSpatialIndex() {
    spatialIndex.sync(state.items, getItemBoundingBox, state._graphMutationSeq || 0);
    return spatialIndex;
}

function _invokeHookOrWindow(name, ...args) {
    if (hasHook(name)) {
        return callHook(name, ...args);
    }
    if (typeof window !== 'undefined' && typeof window[name] === 'function') {
        return window[name](...args);
    }
    return undefined;
}

// ── Frame Scheduling & Render Loop ──────────────────────────────────────────

export function _nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function markCanvasNavigating() {
    state.lastCanvasNavAt = _nowMs();
    scheduleVideoMaintenance();
}

export function prefersReducedMotion() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function stopCameraMotion() {
    state._cameraAnim = null;
    state._cameraInertia = null;
    state._wheelZoomTarget = null;
}

export function hasActiveCameraMotion() {
    return Boolean(state._cameraAnim || state._cameraInertia || state._wheelZoomTarget);
}

export function isCanvasNavigating() {
    return Boolean(state.isDragging || state.isPinching || hasActiveCameraMotion() || (_nowMs() - (state.lastCanvasNavAt || 0) < 140));
}

export function animateCameraTo(targetWorldCenter, targetZoom, { duration = 220, animate = true } = {}) {
    const canvas = _canvasEl();
    if (!canvas || !targetWorldCenter) return;
    stopCameraMotion();
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const curZoom = Math.max(1e-4, Number(state.cameraZoom) || 1);
    const endZoom = Math.min(MAX_ZOOM, Math.max(1e-4, Number(targetZoom) || curZoom));
    const toCx = Number(targetWorldCenter.x) || 0;
    const toCy = Number(targetWorldCenter.y) || 0;

    if (!animate || prefersReducedMotion() || duration <= 0) {
        state.cameraZoom = endZoom;
        state.cameraOffset.x = viewW / 2 - toCx;
        state.cameraOffset.y = viewH / 2 - toCy;
        syncCanvasChrome();
        requestUpdate();
        return;
    }

    const fromCx = viewW / 2 - (Number(state.cameraOffset?.x) || 0);
    const fromCy = viewH / 2 - (Number(state.cameraOffset?.y) || 0);
    if (Math.hypot(toCx - fromCx, toCy - fromCy) < 0.5 && Math.abs(Math.log(endZoom) - Math.log(curZoom)) < 0.002) {
        state.cameraZoom = endZoom;
        state.cameraOffset.x = viewW / 2 - toCx;
        state.cameraOffset.y = viewH / 2 - toCy;
        syncCanvasChrome();
        requestUpdate();
        return;
    }

    state._cameraAnim = {
        startTime: _nowMs(),
        duration,
        fromCx,
        fromCy,
        toCx,
        toCy,
        fromLogZ: Math.log(curZoom),
        toLogZ: Math.log(endZoom),
        viewW,
        viewH,
    };
    markCanvasNavigating();
    requestUpdate();
}

export function startCameraInertia(vxWorldPerMs, vyWorldPerMs) {
    if (prefersReducedMotion()) return;
    const speed = Math.hypot(vxWorldPerMs || 0, vyWorldPerMs || 0);
    if (!Number.isFinite(speed) || speed <= 0.12) return;
    const maxSpeed = 4.5;
    const scale = speed > maxSpeed ? (maxSpeed / speed) : 1;
    state._cameraAnim = null;
    state._wheelZoomTarget = null;
    state._cameraInertia = {
        vx: vxWorldPerMs * scale,
        vy: vyWorldPerMs * scale,
        lastTime: _nowMs(),
    };
    markCanvasNavigating();
    scheduleFrame();
}

function stepCameraMotion(now) {
    let settled = false;

    if (state._cameraAnim) {
        const a = state._cameraAnim;
        const rawT = a.duration > 0 ? Math.min(1, Math.max(0, (now - a.startTime) / a.duration)) : 1;
        const ease = 1 - Math.pow(1 - rawT, 3);
        const cx = a.fromCx + (a.toCx - a.fromCx) * ease;
        const cy = a.fromCy + (a.toCy - a.fromCy) * ease;
        const logZ = a.fromLogZ + (a.toLogZ - a.fromLogZ) * ease;
        state.cameraZoom = Math.min(MAX_ZOOM, Math.max(1e-4, Math.exp(logZ)));
        state.cameraOffset.x = a.viewW / 2 - cx;
        state.cameraOffset.y = a.viewH / 2 - cy;
        markCanvasNavigating();
        state.needsSceneUpdate = true;
        state.needsOverlayUpdate = true;
        state.chromeDirty = true;
        if (rawT >= 1) {
            state._cameraAnim = null;
            settled = true;
        }
    }

    if (state._wheelZoomTarget) {
        const wz = state._wheelZoomTarget;
        const dt = Math.max(1, Math.min(48, now - wz.lastTime));
        wz.lastTime = now;
        const curLog = Math.log(Math.max(1e-4, state.cameraZoom || 1));
        const tgtLog = Math.log(Math.max(1e-4, wz.targetZoom));
        const diff = tgtLog - curLog;
        const before = screenToWorld(wz.anchorScreen);
        if (Math.abs(diff) < 0.002) {
            state.cameraZoom = clampCameraZoom(wz.targetZoom);
            state._wheelZoomTarget = null;
            settled = true;
        } else {
            const k = 1 - Math.exp(-dt / 55);
            state.cameraZoom = clampCameraZoom(Math.exp(curLog + diff * k));
        }
        const after = screenToWorld(wz.anchorScreen);
        if (before && after) {
            state.cameraOffset.x += after.x - before.x;
            state.cameraOffset.y += after.y - before.y;
        }
        markCanvasNavigating();
        state.needsSceneUpdate = true;
        state.needsOverlayUpdate = true;
        state.chromeDirty = true;
    }

    if (state._cameraInertia) {
        const ci = state._cameraInertia;
        const dt = Math.max(1, Math.min(48, now - ci.lastTime));
        ci.lastTime = now;
        state.cameraOffset.x += ci.vx * dt;
        state.cameraOffset.y += ci.vy * dt;
        const decay = Math.exp(-dt / 120);
        ci.vx *= decay;
        ci.vy *= decay;
        markCanvasNavigating();
        state.needsSceneUpdate = true;
        state.needsOverlayUpdate = true;
        state.chromeDirty = true;
        if (Math.hypot(ci.vx, ci.vy) < 0.02) {
            state._cameraInertia = null;
            settled = true;
        }
    }

    if (settled && !hasActiveCameraMotion()) {
        state.lastCanvasNavAt = 0;
        scheduleVideoMaintenance();
        _invokeHookOrWindow('syncActiveMoodboard');
    }
}

export function scheduleFrame() {
    if (!state.rafId && typeof requestAnimationFrame === 'function') {
        state.rafId = requestAnimationFrame(gameLoop);
    }
}

export function requestUpdate() {
    state.needsUpdate = true;
    state.needsSceneUpdate = true;
    state.needsOverlayUpdate = true;
    state.chromeDirty = true;
    scheduleFrame();
}

export function requestOverlayUpdate() {
    state.needsOverlayUpdate = true;
    scheduleFrame();
}

export function requestVideoFrameUpdate() {
    state.needsUpdate = true;
    state.needsSceneUpdate = true;
    scheduleFrame();
}

export function scheduleVideoSpinnerFrame() {
    if (state.videoSpinnerTimer) return;
    state.videoSpinnerTimer = setTimeout(() => {
        state.videoSpinnerTimer = 0;
        requestVideoFrameUpdate();
    }, 66);
}

export function schedulePresentedDraw() {
    scheduleFrame();
}

export function flushPresentedDraw() {
    gameLoop();
}

export function setPointerHeldFromEvent(e) {
    if (e && typeof e.buttons === 'number') state.pointerHeld = e.buttons !== 0;
    else state.pointerHeld = false;
}

export function resizeCanvas() {
    const activeProject = state.projects.find((e) => e.id === state.activeProjectId);
    if (!state.activeProjectId || !activeProject || activeProject.type !== 'moodinfinite') return;
    const t = typeof document !== 'undefined' ? document.getElementById('content-area') : null;
    const canvas = _canvasEl();
    if (!t || !canvas) return;
    const prevView = getCanvasViewSize(canvas);
    const prevW = prevView.width || canvas.width;
    const prevH = prevView.height || canvas.height;
    const i = t.clientWidth, r = t.clientHeight;
    // A hidden board reports 0x0. Writing that into the canvas leaves a blank board after the next show.
    if (i < 1 || r < 1) return;
    const rawDpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const dpr = Math.max(1, Math.min(2, Number.isFinite(rawDpr) ? rawDpr : 1));
    const targetW = Math.round(i * dpr);
    const targetH = Math.round(r * dpr);
    const overlay = _overlayCanvasEl();
    const laser = _laserCanvasEl();
    if (
        state.canvasCssWidth === i &&
        state.canvasCssHeight === r &&
        state.canvasDpr === dpr &&
        canvas.width === targetW &&
        canvas.height === targetH &&
        (!overlay || (overlay.width === targetW && overlay.height === targetH)) &&
        (!laser || (laser.width === targetW && laser.height === targetH))
    ) {
        return;
    }
    if (!state.cameraZoom || isNaN(state.cameraZoom)) state.cameraZoom = 1;
    state.cameraOffset.x -= (i - prevW) / (2 * state.cameraZoom);
    state.cameraOffset.y -= (r - prevH) / (2 * state.cameraZoom);
    state.canvasCssWidth = i;
    state.canvasCssHeight = r;
    state.canvasDpr = dpr;
    canvas.width = targetW;
    canvas.height = targetH;
    canvas.style.width = `${i}px`;
    canvas.style.height = `${r}px`;
    if (overlay) {
        overlay.width = targetW;
        overlay.height = targetH;
        overlay.style.width = `${i}px`;
        overlay.style.height = `${r}px`;
    }
    if (laser) {
        laser.width = targetW;
        laser.height = targetH;
        laser.style.width = `${i}px`;
        laser.style.height = `${r}px`;
    }
    invalidateCanvasRect();
    requestUpdate();
}

export function registerVideoFrameCallback(video) {
    if (!video || video._hasFrameCallback) return;
    if (video.requestVideoFrameCallback) {
        video._hasFrameCallback = true;
        let lastMediaTime = null;
        let lastPresented = null;
        const cb = (_now, metadata) => {
            if (!video.paused && (video.src || video.srcObject)) {
                video._frameSeq = (video._frameSeq || 0) + 1;
                if (metadata && Number.isFinite(metadata.mediaTime) && Number.isFinite(metadata.presentedFrames)) {
                    if (lastMediaTime !== null && metadata.presentedFrames - lastPresented === 1) {
                        const dt = metadata.mediaTime - lastMediaTime;
                        if (dt >= 0.008 && dt <= 0.1) {
                            video._detectedFrameDuration = video._detectedFrameDuration
                                ? (video._detectedFrameDuration * 0.7 + dt * 0.3)
                                : dt;
                        }
                    }
                    lastMediaTime = metadata.mediaTime;
                    lastPresented = metadata.presentedFrames;
                }
                if (!video._inGpuVideoLayer) {
                    requestVideoFrameUpdate();
                }
                video.requestVideoFrameCallback(cb);
            } else {
                video._hasFrameCallback = false;
            }
        };
        video.requestVideoFrameCallback(cb);
    }
}

export function hasPlayingVideoInViewport() {
    if (!state.activeProjectId) return false;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject || activeProject.type !== 'moodinfinite') return false;
    const canvas = _canvasEl();
    if (!canvas) return false;

    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const checkVideoList = (list) => Array.isArray(list) && list.some((e) => {
        if (!e || isItemHidden(e)) return false;
        if (e.type === 'group' && Array.isArray(e.items)) return checkVideoList(e.items);
        if (e.type !== 'video' || !e.video || e.video.paused || e._inGpuVideoLayer) return false;

        if (e.video.requestVideoFrameCallback) {
            registerVideoFrameCallback(e.video);
            return false;
        }

        const padding = 50 / (state.cameraZoom || 1);
        const vStart = screenToWorld({ x: -padding, y: -padding });
        const vEnd = screenToWorld({ x: viewW + padding, y: viewH + padding });
        if (!vStart || !vEnd) return false;

        const minX = Math.min(vStart.x, vEnd.x);
        const maxX = Math.max(vStart.x, vEnd.x);
        const minY = Math.min(vStart.y, vEnd.y);
        const maxY = Math.max(vStart.y, vEnd.y);

        const box = getItemBoundingBox(e);
        return !(box.x + box.width < minX || box.x > maxX ||
                 box.y + box.height < minY || box.y > maxY);
    });

    return checkVideoList(state.items);
}

export function scheduleVideoMaintenance(delayMs = 160) {
    if (delayMs <= 250 || !state.videoMaintenanceTimer) {
        if (state.videoMaintenanceTimer) clearTimeout(state.videoMaintenanceTimer);
        state.videoMaintenanceTimer = setTimeout(runVideoMaintenance, delayMs);
    }
}

export function runVideoMaintenance() {
    state.videoMaintenanceTimer = 0;
    if (!state.activeProjectId) return;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject || activeProject.type !== 'moodinfinite') return;
    if (isCanvasNavigating()) {
        scheduleVideoMaintenance(160);
        return;
    }

    const canvas = _canvasEl();
    if (!canvas) return;
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const zoom = state.cameraZoom || 1;
    const padding = 50 / zoom;
    const vStart = screenToWorld({ x: -padding, y: -padding });
    const vEnd = screenToWorld({ x: viewW + padding, y: viewH + padding });
    if (!vStart || !vEnd) return;
    const minX = Math.min(vStart.x, vEnd.x);
    const minY = Math.min(vStart.y, vEnd.y);
    const maxX = Math.max(vStart.x, vEnd.x);
    const maxY = Math.max(vStart.y, vEnd.y);
    const farThresholdX = (maxX - minX) * 2;
    const farThresholdY = (maxY - minY) * 2;
    const now = _nowMs();
    let minRemaining = Infinity;
    let needsRedraw = false;

    const hydrateGroupVideos = (list) => {
        if (!Array.isArray(list)) return;
        for (const child of list) {
            if (!child || isItemHidden(child)) continue;
            if (child.type === 'group') {
                hydrateGroupVideos(child.items);
            } else if (child.type === 'video' && child.video) {
                child._offscreenSince = 0;
                if (zoom >= 0.15) {
                    if (!child.video.src && !child.video.srcObject) {
                        ensureVideoSrc(child);
                        needsRedraw = true;
                    }
                    if (child.video.paused && child.isPlaying && !child.video._playPending) {
                        child.video._playPending = true;
                        child.video.play().then(() => {
                            child.video._playPending = false;
                            registerVideoFrameCallback(child.video);
                            requestUpdate();
                        }).catch(() => {
                            child.video._playPending = false;
                        });
                    }
                }
            }
        }
    };

    const releaseFarGroupVideos = (list) => {
        if (!Array.isArray(list)) return;
        for (const child of list) {
            if (!child) continue;
            if (child.type === 'group') {
                releaseFarGroupVideos(child.items);
            } else if (child.type === 'video' && child.video) {
                if (!child.video.paused) {
                    captureVideoFrameCache(child);
                    child.video.pause();
                }
                child.video._playPending = false;
                if (!child._offscreenSince) child._offscreenSince = now;
                const age = now - child._offscreenSince;
                if (age >= 3000) {
                    if (child.video.src) releaseVideoSrc(child.video, child);
                } else if (child.video.src) {
                    minRemaining = Math.min(minRemaining, 3000 - age + 50);
                }
            }
        }
    };

    for (let i = 0; i < state.items.length; i++) {
        const e = state.items[i];
        if (!e || isItemHidden(e)) continue;
        if (e.type !== 'video' && e.type !== 'group') continue;
        const box = (e._cachedBox && !e._isDirty) ? e._cachedBox : getItemBoundingBox(e);
        const offscreen = (
            box.x + box.width < minX || box.x > maxX ||
            box.y + box.height < minY || box.y > maxY
        );
        if (e.type === 'video' && e.video) {
            if (offscreen) {
                if (!e.video.paused) {
                    captureVideoFrameCache(e);
                    e.video.pause();
                }
                e.video._playPending = false;
                const farOffscreen = (
                    box.x + box.width < minX - farThresholdX || box.x > maxX + farThresholdX ||
                    box.y + box.height < minY - farThresholdY || box.y > maxY + farThresholdY
                );
                if (farOffscreen) {
                    if (!e._offscreenSince) e._offscreenSince = now;
                    const age = now - e._offscreenSince;
                    if (age >= 3000) {
                        if (e.video.src) releaseVideoSrc(e.video, e);
                    } else if (e.video.src) {
                        minRemaining = Math.min(minRemaining, 3000 - age + 50);
                    }
                }
            } else {
                e._offscreenSince = 0;
                if (zoom >= 0.15) {
                    if (!e.video.src && !e.video.srcObject) {
                        ensureVideoSrc(e);
                        needsRedraw = true;
                    }
                    if (e.video.paused && e.isPlaying && !e.video._playPending) {
                        e.video._playPending = true;
                        e.video.play().then(() => {
                            e.video._playPending = false;
                            registerVideoFrameCallback(e.video);
                            requestUpdate();
                        }).catch(() => {
                            e.video._playPending = false;
                        });
                    }
                }
            }
        } else if (e.type === 'group' && Array.isArray(e.items)) {
            if (offscreen) {
                pauseVideosInList(e.items);
                const farOffscreen = (
                    box.x + box.width < minX - farThresholdX || box.x > maxX + farThresholdX ||
                    box.y + box.height < minY - farThresholdY || box.y > maxY + farThresholdY
                );
                if (farOffscreen) releaseFarGroupVideos(e.items);
            } else {
                hydrateGroupVideos(e.items);
            }
        }
    }

    if (needsRedraw) requestUpdate();
    if (Number.isFinite(minRemaining)) {
        scheduleVideoMaintenance(Math.max(260, Math.ceil(minRemaining)));
    }
}

export function gameLoop() {
    state.rafId = 0;
    if (hasActiveCameraMotion()) {
        stepCameraMotion(_nowMs());
    }
    const needScene = Boolean(state.needsSceneUpdate || state.needsUpdate || hasPlayingVideoInViewport() || hasActiveCameraMotion());
    const needOverlay = Boolean(state.needsOverlayUpdate);
    if (needScene) {
        const videoTickOnly = !state.chromeDirty;
        state.chromeDirty = false;
        state.needsUpdate = false;
        state.needsSceneUpdate = false;
        state.needsOverlayUpdate = false;
        _invokeHookOrWindow('draw', { videoTickOnly });
    } else if (needOverlay) {
        state.needsOverlayUpdate = false;
        _invokeHookOrWindow('drawOverlay');
    }
    if (state.needsSceneUpdate || state.needsOverlayUpdate || state.needsUpdate || hasPlayingVideoInViewport() || hasActiveCameraMotion()) {
        scheduleFrame();
    }
}

function _syncViewNavButtons() {
    if (typeof document === 'undefined') return;
    const centerSelectedBtn = dom.centerSelectedBtn || document.getElementById('center-selected-btn');
    if (!centerSelectedBtn) return;
    const hasSel = Array.isArray(state.selectedItems) && state.selectedItems.length > 0;
    centerSelectedBtn.setAttribute('aria-disabled', hasSel ? 'false' : 'true');
    const label = t(hasSel ? 'focusObject' : 'focusObjectEmpty');
    centerSelectedBtn.title = label;
    centerSelectedBtn.setAttribute('aria-label', label);
}

export function syncToolActiveOverlays() {
    if (typeof document === 'undefined') return;
    const active = state.currentTool !== null;
    const mtOverlay = document.getElementById('moodtone-nodes-overlay');
    if (mtOverlay) mtOverlay.classList.toggle('tool-active', active);
    const genOverlay = document.getElementById('comfy-gen-nodes-overlay');
    if (genOverlay) genOverlay.classList.toggle('tool-active', active);
    const container = document.getElementById('moodinfinite-container');
    if (container) container.classList.toggle('laser-active', state.currentTool === 'laser');
}

// ── Canvas Chrome, Minimap & Scroll Hints ───────────────────────────────────

export function syncCanvasChrome() {
    if (typeof document === 'undefined') return;
    const zoomEl = document.getElementById('canvas-zoom-readout');
    const curZoom = state.cameraZoom || 1;
    if (zoomEl) {
        const label = Math.round(curZoom * 100) + '%';
        if (zoomEl.textContent !== label) zoomEl.textContent = label;
    }
    const zoomOutBtn = document.getElementById('canvas-zoom-out-btn');
    if (zoomOutBtn) zoomOutBtn.disabled = curZoom <= MIN_ZOOM + 1e-4;
    const zoomInBtn = document.getElementById('canvas-zoom-in-btn');
    if (zoomInBtn) zoomInBtn.disabled = curZoom >= MAX_ZOOM - 1e-4;
    _syncViewNavButtons();

    const minimapToggleBtn = document.getElementById('canvas-minimap-toggle-btn');
    if (minimapToggleBtn) {
        const isVisible = !state.minimapCollapsed && state.items.length > 0;
        minimapToggleBtn.setAttribute('aria-pressed', state.minimapCollapsed ? 'false' : 'true');
        minimapToggleBtn.classList.toggle('active', !state.minimapCollapsed);
        minimapToggleBtn.setAttribute('data-minimap-open', isVisible ? '1' : '0');
    }

    const returnBtn = document.getElementById('canvas-return-to-content-btn');
    if (returnBtn) {
        const hasVisibleItems = Array.isArray(state.items) && state.items.some((it) => it && !isItemHidden(it));
        if (!hasVisibleItems) {
            if (!returnBtn.hidden) returnBtn.hidden = true;
        } else {
            const canvas = _canvasEl();
            const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
            const tl = screenToWorld({ x: 0, y: 0 });
            const br = screenToWorld({ x: viewW || 1280, y: viewH || 720 });
            const minX = Math.min(tl.x, br.x);
            const maxX = Math.max(tl.x, br.x);
            const minY = Math.min(tl.y, br.y);
            const maxY = Math.max(tl.y, br.y);
            const hits = spatialIndex.queryRect(minX, minY, maxX, maxY);
            let anyInView = hits.some((it) => it && !isItemHidden(it));
            if (!anyInView && hits.length === 0) {
                for (let i = 0; i < state.items.length; i++) {
                    const it = state.items[i];
                    if (!it || isItemHidden(it)) continue;
                    const bx = it._cachedBox || getItemBoundingBox(it);
                    if (bx && bx.x <= maxX && (bx.x + bx.width) >= minX && bx.y <= maxY && (bx.y + bx.height) >= minY) {
                        anyInView = true;
                        break;
                    }
                }
            }
            const shouldShow = !anyInView;
            if (returnBtn.hidden !== !shouldShow) returnBtn.hidden = !shouldShow;
        }
    }

    const guide = document.getElementById('canvas-empty-guide');
    if (guide) {
        const show = state.items.length === 0;
        if (guide.hidden === show) guide.hidden = !show;
        guide.classList.toggle('tool-active', Boolean(state.currentTool));
    }
    _invokeHookOrWindow('syncGenMetaSearchVisibility');
    syncCanvasMinimap();
    _invokeHookOrWindow('syncGridCellOverlay');
    _invokeHookOrWindow('syncFlowNodeOverlay');
    _invokeHookOrWindow('syncTextListOverlay');
    _invokeHookOrWindow('syncCropToolbarPosition');
    if (typeof window !== 'undefined') {
        if (window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.syncAllNodes === 'function') {
            window.ComfyGenNodeManager.syncAllNodes();
        }
        if (window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncAllNodes === 'function') {
            window.MoodtoneNodeManager.syncAllNodes();
        }
    }
    syncToolActiveOverlays();
}

export function updateMobileBottomToolbarHeight() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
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
        if (_lastToolbarCssCache.width !== '0px') {
            _lastToolbarCssCache.width = '0px';
            document.documentElement.style.setProperty('--left-toolbar-width', '0px');
        }
        if (_lastToolbarCssCache.right !== '0px') {
            _lastToolbarCssCache.right = '0px';
            document.documentElement.style.setProperty('--left-toolbar-right', '0px');
        }
        return;
    }
    if (_lastToolbarCssCache.bottom !== '0px') {
        _lastToolbarCssCache.bottom = '0px';
        document.documentElement.style.setProperty('--bottom-toolbar-height', '0px');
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

export function hScrollCanScroll(el) {
    if (!el || typeof getComputedStyle !== 'function') return false;
    const ox = getComputedStyle(el).overflowX;
    if (ox === 'hidden' || ox === 'clip' || ox === 'visible') return false;
    return el.scrollWidth - el.clientWidth > H_SCROLL_HINT_EPS;
}

export function hScrollScroller(host, track) {
    if (hScrollCanScroll(track)) return track;
    if (hScrollCanScroll(host)) return host;
    return track || host;
}

export function hScrollEndPadding(el) {
    if (!el || typeof getComputedStyle !== 'function') return 0;
    const own = parseFloat(getComputedStyle(el).paddingRight) || 0;
    const pseudo = getComputedStyle(el, '::after');
    if (!pseudo || pseudo.content === 'none' || pseudo.content === 'normal') return own;
    if (pseudo.position === 'absolute' || pseudo.position === 'fixed') return own;
    const width = parseFloat(pseudo.width);
    if (!Number.isFinite(width) || width <= 0) return own;
    const margin = (parseFloat(pseudo.marginLeft) || 0) + (parseFloat(pseudo.marginRight) || 0);
    return own + width + margin;
}

export function updateHScrollOverflowHints() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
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

export function initHScrollOverflowHints() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (!_hScrollHintsBound) {
        _hScrollHintsBound = true;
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
    }
    updateHScrollOverflowHints();
}

export function _realSyncCanvasMinimap() {
    if (typeof document === 'undefined') return;
    const root = document.getElementById('canvas-minimap');
    const map = document.getElementById('canvas-minimap-map');
    const view = document.getElementById('canvas-minimap-viewport');
    const canvas = _canvasEl();
    if (!root || !map || !view || !canvas) return;
    if (state.minimapCollapsed || !state.items.length) {
        minimapFrame = null;
        _lastMinimapCache.key = '';
        if (!root.hidden) root.hidden = true;
        return;
    }
    if (root.hidden) root.hidden = false;

    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const tl = screenToWorld({ x: 0, y: 0 });
    const br = screenToWorld({ x: viewW, y: viewH });
    let minX = Math.min(tl.x, br.x);
    let minY = Math.min(tl.y, br.y);
    let maxX = Math.max(tl.x, br.x);
    let maxY = Math.max(tl.y, br.y);
    for (let i = 0; i < state.items.length; i++) {
        const item = state.items[i];
        const box = item && !isItemHidden(item) && item._cachedBox;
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
    const accent = state.accentColor || '#D4A359';
    const minimapKey = `${Math.round(minX)}:${Math.round(minY)}:${Math.round(worldW)}:${Math.round(worldH)}:${mw}x${mh}:${accent}:${state.items.length}:${state._graphMutationSeq || 0}`;
    if (_lastMinimapCache.key !== minimapKey) {
        _lastMinimapCache.key = minimapKey;
        const mctx = map.getContext('2d');
        mctx.clearRect(0, 0, mw, mh);
        mctx.fillStyle = accent;
        for (let i = 0; i < state.items.length; i++) {
            const item = state.items[i];
            const box = item && !isItemHidden(item) && item._cachedBox;
            if (!box || box.width <= 0 || box.height <= 0) continue;
            const x = ((box.x - minX) / worldW) * mw;
            const y = ((box.y - minY) / worldH) * mh;
            const w = Math.max(1.5, (box.width / worldW) * mw);
            const h = Math.max(1.5, (box.height / worldH) * mh);
            mctx.fillRect(x, y, w, h);
        }
    }
    const pad = 4;
    const vx = ((Math.min(tl.x, br.x) - minX) / worldW) * mw;
    const vy = ((Math.min(tl.y, br.y) - minY) / worldH) * mh;
    const vw = (Math.abs(br.x - tl.x) / worldW) * mw;
    const vh = (Math.abs(br.y - tl.y) / worldH) * mh;
    const nextLeft = (pad + vx) + 'px';
    const nextTop = (pad + vy) + 'px';
    const nextWidth = Math.max(6, vw) + 'px';
    const nextHeight = Math.max(6, vh) + 'px';
    if (_lastViewportStyleCache.left !== nextLeft) { _lastViewportStyleCache.left = nextLeft; view.style.left = nextLeft; }
    if (_lastViewportStyleCache.top !== nextTop) { _lastViewportStyleCache.top = nextTop; view.style.top = nextTop; }
    if (_lastViewportStyleCache.width !== nextWidth) { _lastViewportStyleCache.width = nextWidth; view.style.width = nextWidth; }
    if (_lastViewportStyleCache.height !== nextHeight) { _lastViewportStyleCache.height = nextHeight; view.style.height = nextHeight; }
}

let _syncCanvasMinimapImpl = _realSyncCanvasMinimap;

export function syncCanvasMinimap(...args) {
    return _syncCanvasMinimapImpl.apply(this, args);
}

export function __getSyncCanvasMinimap() {
    return _syncCanvasMinimapImpl;
}

export function __setSyncCanvasMinimap(next) {
    _syncCanvasMinimapImpl = typeof next === 'function' ? next : _realSyncCanvasMinimap;
}

export function panCanvasToWorldPoint(world, { animate = false, duration = 200 } = {}) {
    const canvas = _canvasEl();
    if (!world || !canvas) return;
    animateCameraTo(world, state.cameraZoom || 1, { duration, animate });
}

export function worldPointOnMinimap(clientX, clientY, frame) {
    if (typeof document === 'undefined') return null;
    const map = document.getElementById('canvas-minimap-map');
    if (!map || !frame) return null;
    const rect = map.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return { x: frame.minX + u * frame.worldW, y: frame.minY + v * frame.worldH };
}

export function syncSnapIndicator(active, optsOrShift = false) {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('canvas-snap-indicator');
    if (!el) return;
    if (!active) {
        if (!el.hidden) el.hidden = true;
        return;
    }
    const opts = (optsOrShift && typeof optsOrShift === 'object')
        ? optsOrShift
        : { shiftKey: Boolean(optsOrShift) };
    const ctrlKey = Boolean(opts.ctrlKey);
    const shiftKey = Boolean(opts.shiftKey);
    const altKey = Boolean(opts.altKey);
    const isScaling = Boolean(opts.isScaling);
    const effectiveSnap = altKey ? !state.snapToGrid : state.snapToGrid;
    let text;
    if (ctrlKey && shiftKey && !isScaling) {
        text = altKey
            ? `Smart snap + Axis lock (${effectiveSnap ? 'Snap on' : 'Snap off'})`
            : 'Smart snap + Axis lock';
    } else if (ctrlKey) {
        text = altKey
            ? `Smart snap (${effectiveSnap ? 'Snap on' : 'Snap off'})`
            : 'Smart snap (Ctrl)';
    } else if (shiftKey && !isScaling) {
        text = altKey
            ? (effectiveSnap ? 'Axis lock + Snap on (Alt)' : 'Axis lock + Snap off (Alt)')
            : 'Axis lock (Shift)';
    } else if (altKey) {
        text = effectiveSnap ? 'Snap on (Alt)' : 'Snap off (Alt)';
    } else {
        text = state.snapToGrid ? 'Snap on' : 'Snap off';
    }
    if (el.hidden) el.hidden = false;
    if (el.textContent !== text) el.textContent = text;
}

export function resetCanvasZoom({ animate = false, duration = 220 } = {}) {
    const canvas = _canvasEl();
    if (!canvas) return;
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const centerWorld = {
        x: viewW / 2 - (Number(state.cameraOffset?.x) || 0),
        y: viewH / 2 - (Number(state.cameraOffset?.y) || 0),
    };
    animateCameraTo(centerWorld, 1, { duration, animate });
}

export function setZoomPreset(targetZoom, { animate = true, duration = 220 } = {}) {
    const canvas = _canvasEl();
    if (!canvas) return;
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const centerWorld = {
        x: viewW / 2 - (Number(state.cameraOffset?.x) || 0),
        y: viewH / 2 - (Number(state.cameraOffset?.y) || 0),
    };
    const nextZoom = clampCameraZoom(Number(targetZoom) || 1);
    animateCameraTo(centerWorld, nextZoom, { duration, animate });
    syncCanvasChrome();
}

export function toggleMinimapCollapsed(forceVal) {
    state.minimapCollapsed = typeof forceVal === 'boolean' ? forceVal : !Boolean(state.minimapCollapsed);
    saveSettings();
    syncCanvasChrome();
    requestUpdate();
    return state.minimapCollapsed;
}

// ── Templates & Board Creation ──────────────────────────────────────────────

export function applyCanvasTemplate(kind) {
    if (isShareReadOnly()) return;
    const project = state.projects.find((p) => p.id === state.activeProjectId);
    const canvas = _canvasEl();
    if (!project || project.type !== 'moodinfinite' || state.items.length || !canvas) return;
    const accent = state.accentColor || '#D4A359';
    const stamp = Date.now();
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const mid = screenToWorld({ x: viewW / 2, y: viewH / 2 });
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
            { ...base, id: stamp + '-deliverables', type: 'textList', title: 'Deliverables', items: deliverables, text: deliverables.map((i) => i.text).join('\n'), color: '#2E2923', fontSize: 14, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', x: mid.x - 360, y: mid.y + 56, width: 250, height: 140 },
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
        next = columns.map((col) => ({
            ...base,
            id: `${stamp}-${col.key}`,
            type: 'textList',
            title: col.title,
            items: col.items,
            text: col.items.map((i) => i.text).join('\n'),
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
        const mtNode = (typeof window !== 'undefined' && window.MoodtoneNodeManager)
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

    const hStack = __getHistoryStack();
    const hIdx = __getHistoryIndex();
    if (!Array.isArray(hStack) || !hStack.length || hStack[hIdx] !== JSON.stringify(state.items, historyReplacer)) {
        saveStateForUndo();
    }
    next.forEach((item) => {
        if (item && item.type === 'text') normalizeTextNoteDimensions(item, { preserveLargerHeight: true });
        state.items.push(item);
    });
    markBoardDirty(project.id);
    syncCanvasChrome();
    _invokeHookOrWindow('draw');
    saveStateForUndo();
    syncCanvasChrome();
    requestUpdate();
}

export function createNewMoodinfiniteBoard(templateKind = '') {
    createNewProject('moodinfinite');
    if (templateKind) {
        applyCanvasTemplate(templateKind);
    }
}

// ── Text Measurement, Wrap, Grid & List Layout ──────────────────────────────

export function _groupHasTextDescendant(item) {
    if (!item || item.type !== 'group' || !Array.isArray(item.items)) return false;
    for (let i = 0; i < item.items.length; i++) {
        const child = item.items[i];
        if (!child) continue;
        if (child.type === 'text') return true;
        if (child.type === 'group' && _groupHasTextDescendant(child)) return true;
    }
    return false;
}

export function _captureTextBoxMeta(item) {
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

export function _isTextBoxCacheValid(item, box) {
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

export function wrapText(ctx, text, maxWidth) {
    const safeText = text == null ? '' : String(text);
    if (!ctx) return [safeText];
    const words = safeText.split(' ');
    const lines = [];
    let currentLine = words[0];

    for (let i = 1; i < words.length; i++) {
        const word = words[i];
        const width = ctx.measureText(currentLine + ' ' + word).width;
        if (width < maxWidth) {
            currentLine += ' ' + word;
        } else {
            lines.push(currentLine);
            currentLine = word;
        }
    }
    lines.push(currentLine);
    return lines;
}

export function _measureTextNoteLayout(measureCtx, item, displayTitle, displayText, renderW) {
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

    const fontStatus = (typeof document !== 'undefined' && document.fonts && document.fonts.status) ? document.fonts.status : 'na';
    const cacheKey = `${safeTitle}\0${safeText}\0${baseSize}\0${safeFont}\0${Math.round(innerW * 100)}\0${fontStatus}`;
    if (item && item._textLayoutCache && item._textLayoutCache.key === cacheKey) {
        return item._textLayoutCache.layout;
    }

    measureCtx.save();
    try {
        let relY = 35;

        let titleLines = [];
        if (safeTitle.trim() !== '') {
            measureCtx.font = `bold 24px '${safeFont}', sans-serif`;
            titleLines = wrapText(measureCtx, safeTitle, innerW);
            relY += titleLines.length * 32 + 10;
        }

        const rawLines = safeText.replace(/\r/g, '').split('\n');
        const parsedBodyLines = rawLines.map((line) => {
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

        const layout = {
            pX,
            innerW,
            safeFont,
            baseSize,
            titleLines,
            parsedBodyLines,
            necessaryHeight: Math.ceil(relY + 15),
        };
        try {
            if (item && typeof item === 'object' && !Object.isFrozen(item)) {
                item._textLayoutCache = { key: cacheKey, layout };
            }
        } catch (_) {}
        return layout;
    } finally {
        measureCtx.restore();
    }
}

export function _getTextNoteRenderDims(item, explicitCtx) {
    // Strictly pure & read-only: NEVER mutate item or item.ganttLink.
    const resolved = _resolveGanttLinkDisplay(item);
    const rawW = (item && item.width != null && typeof item.width !== 'boolean') ? Number(item.width) : NaN;
    const rawH = (item && item.height != null && typeof item.height !== 'boolean') ? Number(item.height) : NaN;
    const modelW = (Number.isFinite(rawW) && rawW > 0) ? rawW : 120;
    const modelH = (Number.isFinite(rawH) && rawH > 0) ? rawH : 120;
    const renderW = Math.max(120, modelW);
    const measureCtx = explicitCtx !== undefined ? explicitCtx : _ctx2d();
    const layout = _measureTextNoteLayout(measureCtx, item, resolved.title, resolved.text, renderW);
    const renderH = Math.max(modelH, layout.necessaryHeight);
    return { modelW, modelH, renderW, renderH, layout, resolved };
}

export function _getItemSelectionFrame(item) {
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

export function normalizeTextNoteDimensions(item, { preserveLargerHeight = true, padding = 0 } = {}) {
    if (!item || item.type !== 'text') return item;
    const measureCtx = _ctx2d();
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

export function getGridDimensions(item) {
    return {
        rows: Math.max(1, parseInt(item?.rows, 10) || 1),
        cols: Math.max(1, parseInt(item?.cols, 10) || 1),
    };
}

export function getTextListLayout(t) {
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

// ── Ports & Connector Routing ───────────────────────────────────────────────

export function getItemPorts(e) {
    if (!e || !['group', 'image', 'video', 'box', 'circle', 'textList', 'comment', 'text', 'reroute', 'genNode', 'moodtone'].includes(e.type)) return [];
    if (e.type === 'reroute') {
        return [
            { side: 'left', x: e.x, y: e.y, item: e },
            { side: 'right', x: e.x, y: e.y, item: e },
            { side: 'top', x: e.x, y: e.y, item: e },
            { side: 'bottom', x: e.x, y: e.y, item: e },
        ];
    }
    if (e.type === 'genNode') {
        const w = (Number.isFinite(e.width) && e.width > 0) ? e.width : 340;
        const ex = Number.isFinite(e.x) ? e.x : 0;
        const ey = Number.isFinite(e.y) ? e.y : 0;
        const wfId = typeof e.workflowId === 'string' ? e.workflowId : '';
        const isEditWf = wfId === 'qwen-image-2.1-edit';
        const isRemoveBgWf = wfId === 'qwen-image-2.1-remove-bg';
        const hasRef = isEditWf || isRemoveBgWf || (wfId.includes('edit') || wfId.includes('remove-bg'));
        const hasPrompt = !isRemoveBgWf;

        let refY = null;
        let promptY = null;
        let seedY = null;
        let nodeHeight = (Number.isFinite(e.height) && e.height > 0) ? e.height : 340;

        const cachedOffsets = e._cachedPortOffsets;
        if (cachedOffsets && cachedOffsets.workflowId === wfId) {
            nodeHeight = cachedOffsets.nodeHeight;
            refY = cachedOffsets.refY;
            promptY = cachedOffsets.promptY;
            seedY = cachedOffsets.seedY;
        } else {
            const domEl = typeof document !== 'undefined' ? document.getElementById(`gen-dom-${e.id}`) : null;
            const zoom = state.cameraZoom || 1;
            let measuredDom = false;

            if (domEl && domEl.style.display !== 'none') {
                const rect = domEl.getBoundingClientRect();
                if (rect.height > 0) {
                    nodeHeight = rect.height / zoom;
                    measuredDom = true;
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

            if (hasRef && refY == null) refY = 110;
            if (hasPrompt && promptY == null) promptY = hasRef ? 190 : 115;
            if (seedY == null) seedY = hasRef ? (hasPrompt ? 280 : 190) : (hasPrompt ? 195 : 120);

            if (measuredDom) {
                try {
                    e._cachedPortOffsets = { workflowId: wfId, nodeHeight, refY, promptY, seedY };
                } catch (_) {}
            }
        }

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
        const xA = (-modelW / 2) * sx;
        const xB = (-modelW / 2 + renderW) * sx;
        const yA = (-modelH / 2) * sy;
        const yB = (-modelH / 2 + renderH) * sy;
        const left = Math.min(xA, xB);
        const right = Math.max(xA, xB);
        const top = Math.min(yA, yB);
        const bottom = Math.max(yA, yB);
        const midX = (left + right) / 2;
        const midY = (top + bottom) / 2;
        const toWorld = (lx, ly) => ({
            x: cx + lx * cos - ly * sin,
            y: cy + lx * sin + ly * cos,
        });
        const pLeft = toWorld(left, midY);
        const pRight = toWorld(right, midY);
        const pTop = toWorld(midX, top);
        const pBottom = toWorld(midX, bottom);
        return [
            { side: 'left', x: pLeft.x, y: pLeft.y, item: e },
            { side: 'right', x: pRight.x, y: pRight.y, item: e },
            { side: 'top', x: pTop.x, y: pTop.y, item: e },
            { side: 'bottom', x: pBottom.x, y: pBottom.y, item: e },
        ];
    }
    if (e.type === 'moodtone') {
        const mtDisp = (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
            ? window.MoodtoneNodeManager._resolveDisplayData(e)
            : null;
        const mw = mtDisp ? mtDisp.width : ((Number.isFinite(e.width) && e.width >= 420) ? e.width : 660);
        const mh = mtDisp ? mtDisp.height : ((Number.isFinite(e.height) && e.height >= 240) ? e.height : 360);
        const mx = mtDisp ? mtDisp.x : (Number.isFinite(e.x) ? e.x : 0);
        const my = mtDisp ? mtDisp.y : (Number.isFinite(e.y) ? e.y : 0);
        const t = mw * Math.abs(e.scaleX || 1), o = mh * Math.abs(e.scaleY || 1);
        const cx = mx + mw / 2, cy = my + mh / 2;
        const r = e.rotation || 0, s = Math.cos(r), n = Math.sin(r);
        return [
            { side: 'left', x: cx + (-t / 2) * s, y: cy + (-t / 2) * n, item: e },
            { side: 'right', x: cx + (t / 2) * s, y: cy + (t / 2) * n, item: e },
            { side: 'top', x: cx + (o / 2) * n, y: cy + (-o / 2) * s, item: e },
            { side: 'bottom', x: cx + (-o / 2) * n, y: cy + (o / 2) * s, item: e },
        ];
    }
    if (e.type === 'group' && Array.isArray(e.items) && e.items.length > 0 && _groupHasTextDescendant(e)) {
        const frame = _getItemSelectionFrame(e);
        const cos = Math.cos(frame.rot), sin = Math.sin(frame.rot);
        const midX = (frame.left + frame.right) / 2;
        const midY = (frame.top + frame.bottom) / 2;
        const toWorld = (lx, ly) => ({
            x: frame.cx + lx * cos - ly * sin,
            y: frame.cy + lx * sin + ly * cos,
        });
        const pLeft = toWorld(frame.left, midY);
        const pRight = toWorld(frame.right, midY);
        const pTop = toWorld(midX, frame.top);
        const pBottom = toWorld(midX, frame.bottom);
        return [
            { side: 'left', x: pLeft.x, y: pLeft.y, item: e },
            { side: 'right', x: pRight.x, y: pRight.y, item: e },
            { side: 'top', x: pTop.x, y: pTop.y, item: e },
            { side: 'bottom', x: pBottom.x, y: pBottom.y, item: e },
        ];
    }
    const t = e.width * Math.abs(e.scaleX || 1), o = e.height * Math.abs(e.scaleY || 1);
    const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
    const r = e.rotation || 0, s = Math.cos(r), n = Math.sin(r);
    return [
        { side: 'left', x: cx + (-t / 2) * s, y: cy + (-t / 2) * n, item: e },
        { side: 'right', x: cx + (t / 2) * s, y: cy + (t / 2) * n, item: e },
        { side: 'top', x: cx + (o / 2) * n, y: cy + (-o / 2) * s, item: e },
        { side: 'bottom', x: cx + (-o / 2) * n, y: cy + (o / 2) * s, item: e },
    ];
}

export function createSimpleConnector(source, target) {
    saveStateForUndo();
    const portsS = getItemPorts(source);
    const portsT = getItemPorts(target);
    if (!portsS.length || !portsT.length) return;

    let minDist = Infinity;
    let bestS = 'right', bestT = 'left';

    if (target.type === 'genNode') {
        if (source.type === 'image' && portsT.some((p) => p.side === 'ref-in')) {
            bestT = 'ref-in';
        } else if (['text', 'comment', 'textList'].includes(source.type) && portsT.some((p) => p.side === 'prompt-in')) {
            bestT = 'prompt-in';
        } else if (source.type === 'counter' && portsT.some((p) => p.side === 'seed-in')) {
            bestT = 'seed-in';
        }
    }
    if (source.type === 'genNode') {
        bestS = 'out';
    }

    portsS.forEach((ps) => {
        portsT.forEach((pt) => {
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
        color: state.accentColor,
    };
    addItemToLayeredItems(newConn);
    _invokeHookOrWindow('updateSelectionToolbar');
    updateLeftBarState();
}

export function findItemAndGroupRecursively(id, arr, currentGroup = null) {
    if (!Array.isArray(arr)) return null;
    if (arr === state.items && currentGroup === null) {
        if (spatialIndex._lastItemsRef !== state.items || spatialIndex._lastItemsLen !== state.items.length) {
            syncSpatialIndex();
        }
        const indexed = spatialIndex.findById(id);
        if (indexed) return indexed;
    }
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

export function getGlobalPortPos(item, side, group = null) {
    const ports = getItemPorts(item);
    let lookupSide = side;
    let gsx = 1;
    let gsy = 1;
    if (group) {
        gsx = (typeof group.scaleX !== 'boolean' && Number.isFinite(Number(group.scaleX)) && Number(group.scaleX) !== 0) ? Number(group.scaleX) : 1;
        gsy = (typeof group.scaleY !== 'boolean' && Number.isFinite(Number(group.scaleY)) && Number(group.scaleY) !== 0) ? Number(group.scaleY) : 1;
        if (!item || item.type !== 'genNode') {
            if (gsx < 0) {
                if (lookupSide === 'left') lookupSide = 'right';
                else if (lookupSide === 'right') lookupSide = 'left';
            }
            if (gsy < 0) {
                if (lookupSide === 'top') lookupSide = 'bottom';
                else if (lookupSide === 'bottom') lookupSide = 'top';
            }
        }
    }
    let port = ports.find((p) => p.side === lookupSide);
    if (!port && item.type === 'genNode') {
        if (side === 'left') port = ports.find((p) => p.side === 'ref-in' || p.side === 'prompt-in' || p.side === 'seed-in');
        if (side === 'right') port = ports.find((p) => p.side === 'out');
    }
    if (!port) return null;
    if (!group) return port;

    const groupCenterX = group.x + group.width / 2;
    const groupCenterY = group.y + group.height / 2;
    const relX = (port.x - group.width / 2) * gsx;
    const relY = (port.y - group.height / 2) * gsy;
    const cos = Math.cos(group.rotation || 0);
    const sin = Math.sin(group.rotation || 0);

    return {
        x: groupCenterX + relX * cos - relY * sin,
        y: groupCenterY + relX * sin + relY * cos,
        side,
        item: port.item,
    };
}

export function connectorPortDirection(side, item, group) {
    let dx = 0, dy = 0;
    if (side === 'left' || side === 'ref-in' || side === 'prompt-in' || side === 'seed-in') dx = -1;
    else if (side === 'right' || side === 'out') dx = 1;
    else if (side === 'top') dy = -1;
    else if (side === 'bottom') dy = 1;
    else return { x: 1, y: 0 };
    if (item && item.type !== 'reroute') {
        let parity = 1;
        if (group) {
            const gsx = (typeof group.scaleX !== 'boolean' && Number.isFinite(Number(group.scaleX)) && Number(group.scaleX) !== 0) ? Number(group.scaleX) : 1;
            const gsy = (typeof group.scaleY !== 'boolean' && Number.isFinite(Number(group.scaleY)) && Number(group.scaleY) !== 0) ? Number(group.scaleY) : 1;
            parity = (gsx * gsy < 0) ? -1 : 1;
        }
        const totalRot = (item.rotation || 0) * parity + (group ? (group.rotation || 0) : 0);
        const s = Math.cos(totalRot);
        const n = Math.sin(totalRot);
        return { x: dx * s - dy * n, y: dx * n + dy * s };
    }
    return { x: dx, y: dy };
}

export function inferConnectorApproach(from, to) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    if (Math.abs(dx) >= Math.abs(dy)) return { x: Math.sign(dx) || 1, y: 0 };
    return { x: 0, y: Math.sign(dy) || 1 };
}

export function connectorItemBounds(item, group) {
    if (!item) return { x: 0, y: 0, width: 0, height: 0 };
    const box = getItemBoundingBox(item);
    if (!group) return box;
    const gsx = (typeof group.scaleX !== 'boolean' && Number.isFinite(Number(group.scaleX)) && Number(group.scaleX) !== 0) ? Number(group.scaleX) : 1;
    const gsy = (typeof group.scaleY !== 'boolean' && Number.isFinite(Number(group.scaleY)) && Number(group.scaleY) !== 0) ? Number(group.scaleY) : 1;
    const corners = [
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y },
        { x: box.x + box.width, y: box.y + box.height },
        { x: box.x, y: box.y + box.height },
    ];
    const cx = group.x + group.width / 2;
    const cy = group.y + group.height / 2;
    const cos = Math.cos(group.rotation || 0);
    const sin = Math.sin(group.rotation || 0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    corners.forEach((v) => {
        const relX = (v.x - group.width / 2) * gsx;
        const relY = (v.y - group.height / 2) * gsy;
        const x = cx + relX * cos - relY * sin;
        const y = cy + relX * sin + relY * cos;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    });
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

export function buildConnectorRoute(start, startDir, end, endDir, startBox, endBox) {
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
        [minY, maxY].forEach((yOut) => {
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
        [minX, maxX].forEach((xOut) => {
            const yA = axisA.y > 0 ? maxY : minY;
            const yB = axisB.y > 0 ? maxY : minY;
            add([A, sA, { x: sA.x, y: yA }, { x: xOut, y: yA }, { x: xOut, y: yB }, { x: sB.x, y: yB }, sB, B]);
        });
    } else if (sameHoriz) {
        add([A, sA, { x: sB.x, y: sA.y }, sB, B]);
        [minY, maxY].forEach((yOut) => {
            add([A, sA, { x: sA.x, y: yOut }, { x: sB.x, y: yOut }, sB, B]);
        });
    } else if (sameVert) {
        add([A, sA, { x: sA.x, y: sB.y }, sB, B]);
        [minX, maxX].forEach((xOut) => {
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

// ── Event Location, Board Reset, Layering & Alignment ───────────────────────

export function getEventLocation(e) {
    if (!e) return { x: 0, y: 0 };
    const canvas = _canvasEl();
    if (!canvas) return { x: 0, y: 0 };
    const rect = getCachedCanvasRect();
    return {
        x: (e.clientX || (e.touches && e.touches[0] ? e.touches[0].clientX : 0)) - rect.left,
        y: (e.clientY || (e.touches && e.touches[0] ? e.touches[0].clientY : 0)) - rect.top,
    };
}

export function confirmNewBoard() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject || activeProject.type !== 'moodinfinite') return;
    if (state.items.length > 0) {
        showConfirmationModal();
    } else {
        resetBoard();
    }
}

export function resetBoard() {
    const e = state.projects.find((proj) => proj.id === state.activeProjectId);
    if (!e || e.type !== 'moodinfinite') return;
    pauseAndReleaseVideos(state.items);
    e.data.items = [];
    e.data.cameraOffset = { x: (typeof window !== 'undefined' ? window.innerWidth : 1280) / 2, y: ((typeof window !== 'undefined' ? window.innerHeight : 800) - 48) / 2 };
    e.data.cameraZoom = 1;
    delete e.data.historyStack;
    delete e.data.historyIndex;
    e.data.canvasBackgroundColor = '#121110';
    e.data.accentColor = '#D4A359';
    e.data.gridColor = '#F4F1EA';
    state.items = e.data.items;
    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
    HistoryManager.resetScope('board:' + String(e.id), null);
    markBoardDirty(e.id);
    pruneUnusedMediaCaches();
    switchTab(state.activeProjectId, { force: true });
    saveStateForUndo();
}

export function addItemToLayeredItems(item) {
    if (!item) return;
    if (item.type === 'comment') {
        state.items.push(item);
    } else {
        const firstCommentIdx = state.items.findIndex((i) => i.type === 'comment');
        if (firstCommentIdx === -1) {
            state.items.push(item);
        } else {
            state.items.splice(firstCommentIdx, 0, item);
        }
    }
    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
}

export function reorderSelectedToFront() {
    if (state.selectedItems.length === 0) return false;
    const ids = new Set(state.selectedItems.map((e) => e.id));
    const selected = state.items.filter((t) => ids.has(t.id));
    const others = state.items.filter((t) => !ids.has(t.id));
    const otherRegular = others.filter((o) => o.type !== 'comment');
    const otherComments = others.filter((o) => o.type === 'comment');
    const selectedRegular = selected.filter((s) => s.type !== 'comment');
    const selectedComments = selected.filter((s) => s.type === 'comment');
    state.items = [...otherRegular, ...selectedRegular, ...otherComments, ...selectedComments];
    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
    return true;
}

export function bringSelectedToFront() {
    if (!reorderSelectedToFront()) return;
    saveStateForUndo();
}

export function sendSelectedToBack() {
    if (state.selectedItems.length === 0) return;
    const ids = new Set(state.selectedItems.map((e) => e.id));
    const selected = state.items.filter((t) => ids.has(t.id));
    const others = state.items.filter((t) => !ids.has(t.id));
    const otherRegular = others.filter((o) => o.type !== 'comment');
    const otherComments = others.filter((o) => o.type === 'comment');
    const selectedRegular = selected.filter((s) => s.type !== 'comment');
    const selectedComments = selected.filter((s) => s.type === 'comment');
    state.items = [...selectedRegular, ...otherRegular, ...selectedComments, ...otherComments];
    saveStateForUndo();
}

export function moveSelectedUp() {
    if (state.selectedItems.length !== 1) return;
    const item = state.selectedItems[0], t = state.items.findIndex((it) => it.id === item.id);
    if (t > -1 && t < state.items.length - 1) {
        const nextItem = state.items[t + 1];
        if (item.type !== 'comment' && nextItem.type === 'comment') return;
        [state.items[t], state.items[t + 1]] = [state.items[t + 1], state.items[t]];
        saveStateForUndo();
    }
}

export function moveSelectedDown() {
    if (state.selectedItems.length !== 1) return;
    const item = state.selectedItems[0], t = state.items.findIndex((it) => it.id === item.id);
    if (t > 0) {
        const prevItem = state.items[t - 1];
        if (item.type === 'comment' && prevItem.type !== 'comment') return;
        [state.items[t], state.items[t - 1]] = [state.items[t - 1], state.items[t]];
        saveStateForUndo();
    }
}

export function flipHorizontal() {
    if (state.selectedItems.length === 0) return;
    state.selectedItems.forEach((item) => {
        if (item.isPinned) return;
        if (item.type === 'group') {
            item.scaleX = (item.scaleX || 1) * -1;
        } else if (item.type === 'arrow' || item.type === 'stroke' || item.type === 'measure') {
            const bbox = getItemBoundingBox(item);
            const centerX = bbox.x + bbox.width / 2;
            if (item.type === 'arrow' || item.type === 'measure') {
                item.startX = centerX - (item.startX - centerX);
                item.endX = centerX - (item.endX - centerX);
            } else if (Array.isArray(item.points)) {
                item.points.forEach((p) => { if (p && typeof p === 'object') p.x = centerX - (p.x - centerX); });
            }
        } else {
            item.scaleX = (item.scaleX || 1) * -1;
        }
        delete item._cachedBox;
        item._isDirty = true;
    });
    saveStateForUndo();
}

export function flipVertical() {
    if (state.selectedItems.length === 0) return;
    state.selectedItems.forEach((item) => {
        if (item.isPinned) return;
        if (item.type === 'group') {
            item.scaleY = (item.scaleY || 1) * -1;
        } else if (item.type === 'arrow' || item.type === 'stroke' || item.type === 'measure') {
            const bbox = getItemBoundingBox(item);
            const centerY = bbox.y + bbox.height / 2;
            if (item.type === 'arrow' || item.type === 'measure') {
                item.startY = centerY - (item.startY - centerY);
                item.endY = centerY - (item.endY - centerY);
            } else if (Array.isArray(item.points)) {
                item.points.forEach((p) => { if (p && typeof p === 'object') p.y = centerY - (p.y - centerY); });
            }
        } else {
            item.scaleY = (item.scaleY || 1) * -1;
        }
        delete item._cachedBox;
        item._isDirty = true;
    });
    saveStateForUndo();
}

export function moveItem(item, dx, dy) {
    item.x += dx;
    item.y += dy;
    if (item.type === 'arrow' || item.type === 'measure') {
        item.startX += dx;
        item.startY += dy;
        item.endX += dx;
        item.endY += dy;
    } else if (item.type === 'stroke' && Array.isArray(item.points)) {
        item.points.forEach((p) => { if (p && typeof p === 'object') { p.x += dx; p.y += dy; } });
    }
}

export function autoAlignSelection() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    let totalW = 0, totalH = 0;
    state.selectedItems.forEach((item) => { const bb = getItemBoundingBox(item); totalW += bb.width; totalH += bb.height; });
    const avgW = totalW / state.selectedItems.length;
    const avgH = totalH / state.selectedItems.length;
    const cols = Math.ceil(Math.sqrt(state.selectedItems.length));
    const bounds = getCollectiveBoundingBox(state.selectedItems);
    state.selectedItems.forEach((item, idx) => {
        if (item.isPinned) return;
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        const targetX = bounds.x + col * (avgW + 20);
        const targetY = bounds.y + row * (avgH + 20);
        const bb = getItemBoundingBox(item);
        moveItem(item, targetX - bb.x, targetY - bb.y);
    });
    saveStateForUndo();
    requestUpdate();
}

export function alignHorizontalRow() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...state.selectedItems].sort((a, b) => getItemBoundingBox(a).x - getItemBoundingBox(b).x);
    const topY = Math.min(...sorted.map((i) => getItemBoundingBox(i).y));
    let cursor = getItemBoundingBox(sorted[0]).x;
    sorted.forEach((item) => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, cursor - bb.x, topY - bb.y);
        }
        cursor += bb.width + 20;
    });
    saveStateForUndo();
    requestUpdate();
}

export function alignVerticalColumn() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...state.selectedItems].sort((a, b) => getItemBoundingBox(a).y - getItemBoundingBox(b).y);
    const leftX = Math.min(...sorted.map((i) => getItemBoundingBox(i).x));
    let cursor = getItemBoundingBox(sorted[0]).y;
    sorted.forEach((item) => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, leftX - bb.x, cursor - bb.y);
        }
        cursor += bb.height + 20;
    });
    saveStateForUndo();
    requestUpdate();
}

export function alignLeft() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const minX = Math.min(...state.selectedItems.map((i) => getItemBoundingBox(i).x));
    movable.forEach((item) => { const dx = minX - getItemBoundingBox(item).x; moveItem(item, dx, 0); });
    saveStateForUndo();
    requestUpdate();
}

export function alignCenterH() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const box = getCollectiveBoundingBox(state.selectedItems);
    const centerX = box.x + box.width / 2;
    movable.forEach((item) => { const bb = getItemBoundingBox(item); const dx = centerX - (bb.x + bb.width / 2); moveItem(item, dx, 0); });
    saveStateForUndo();
    requestUpdate();
}

export function alignRight() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const maxX = Math.max(...state.selectedItems.map((i) => { const b = getItemBoundingBox(i); return b.x + b.width; }));
    movable.forEach((item) => { const bb = getItemBoundingBox(item); const dx = maxX - (bb.x + bb.width); moveItem(item, dx, 0); });
    saveStateForUndo();
    requestUpdate();
}

export function alignTop() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const minY = Math.min(...state.selectedItems.map((i) => getItemBoundingBox(i).y));
    movable.forEach((item) => { const dy = minY - getItemBoundingBox(item).y; moveItem(item, 0, dy); });
    saveStateForUndo();
    requestUpdate();
}

export function alignMiddleV() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const box = getCollectiveBoundingBox(state.selectedItems);
    const centerY = box.y + box.height / 2;
    movable.forEach((item) => { const bb = getItemBoundingBox(item); const dy = centerY - (bb.y + bb.height / 2); moveItem(item, 0, dy); });
    saveStateForUndo();
    requestUpdate();
}

export function alignBottom() {
    if (state.selectedItems.length < 2) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const maxY = Math.max(...state.selectedItems.map((i) => { const b = getItemBoundingBox(i); return b.y + b.height; }));
    movable.forEach((item) => { const bb = getItemBoundingBox(item); const dy = maxY - (bb.y + bb.height); moveItem(item, 0, dy); });
    saveStateForUndo();
    requestUpdate();
}

export function distributeHorizontally() {
    if (state.selectedItems.length < 3) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...state.selectedItems].sort((a, b) => getItemBoundingBox(a).x - getItemBoundingBox(b).x);
    const first = getItemBoundingBox(sorted[0]);
    const last = getItemBoundingBox(sorted[sorted.length - 1]);
    const totalWidth = sorted.reduce((s, i) => s + getItemBoundingBox(i).width, 0);
    const gap = (last.x + last.width - first.x - totalWidth) / (sorted.length - 1);
    let cursor = first.x;
    sorted.forEach((item) => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, cursor - bb.x, 0);
        }
        cursor += bb.width + gap;
    });
    saveStateForUndo();
    requestUpdate();
}

export function distributeVertically() {
    if (state.selectedItems.length < 3) return;
    const movable = state.selectedItems.filter((i) => !i.isPinned);
    if (movable.length === 0) return;
    const sorted = [...state.selectedItems].sort((a, b) => getItemBoundingBox(a).y - getItemBoundingBox(b).y);
    const first = getItemBoundingBox(sorted[0]);
    const last = getItemBoundingBox(sorted[sorted.length - 1]);
    const totalHeight = sorted.reduce((s, i) => s + getItemBoundingBox(i).height, 0);
    const gap = (last.y + last.height - first.y - totalHeight) / (sorted.length - 1);
    let cursor = first.y;
    sorted.forEach((item) => {
        const bb = getItemBoundingBox(item);
        if (!item.isPinned) {
            moveItem(item, 0, cursor - bb.y);
        }
        cursor += bb.height + gap;
    });
    saveStateForUndo();
    requestUpdate();
}

export function updateLeftBarState() {
    if (typeof document === 'undefined') return;
    const needsTwo = state.selectedItems.length < 2;
    const needsThree = state.selectedItems.length < 3;
    if (dom.alignBtn) dom.alignBtn.disabled = needsTwo;
    const ids = ['align-grid-btn', 'align-row-btn', 'align-col-btn', 'align-left-btn', 'align-center-h-btn', 'align-right-btn', 'align-top-btn', 'align-middle-v-btn', 'align-bottom-btn'];
    ids.forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = needsTwo; });
    ['distribute-h-btn', 'distribute-v-btn'].forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = needsThree; });
    _syncViewNavButtons();
}

export function syncColorInput(input, value) {
    // Writing .value while the native picker is open closes it in Firefox.
    if (!input || (typeof document !== 'undefined' && document.activeElement === input)) return;
    input.value = value;
}

export function updateUIColors() {
    if (typeof document === 'undefined') return;
    const e = document.documentElement.style;
    const t = getContrastColor(state.canvasBackgroundColor);
    const theme = MOODFLOW_EXPORT_THEME.dark;
    const lightPage = t === '#262626';
    const pageBg = parseHexColor(state.canvasBackgroundColor) ? state.canvasBackgroundColor : '#121110';
    let uiSurface = theme.surface;
    if (pageBg.toLowerCase() !== '#121110') {
        let tinted = mixHex(theme.surface, pageBg, lightPage ? 0.08 : 0.35);
        if (tinted.toLowerCase() === theme.surface.toLowerCase()) {
            tinted = mixHex(theme.surface, lightPage ? '#ffffff' : '#000000', 0.06);
        }
        if (wcagContrast(theme.muted, tinted) < 4.7) {
            tinted = mixHex(theme.surface, pageBg, 0.06);
        }
        uiSurface = tinted;
    }
    e.setProperty('--bg-page', state.canvasBackgroundColor);
    e.setProperty('--text-color-active-tab', t);
    e.setProperty('--contrast-color-light', hexToRgba(t, 0.6));
    e.setProperty('--bg-ui', uiSurface);
    e.setProperty('--bg-ui-hover', FLAT_UI_CHROME.hover);
    e.setProperty('--text-color', theme.text);
    e.setProperty('--text-color-light', theme.muted);
    e.setProperty('--text-color-strong', theme.text);
    e.setProperty('--border-color', FLAT_UI_CHROME.border);
    e.setProperty('--switch-bg-checked', state.accentColor);
    e.setProperty('--on-accent', contrastInk(state.accentColor));
    const controlPair = readableFillPair(state.accentColor);
    e.setProperty('--accent-control-bg', controlPair.bg);
    e.setProperty('--accent-control-ink', controlPair.fg);
    e.setProperty('--accent-on-chrome', readableInkOn(state.accentColor, uiSurface));
    document.documentElement.dataset.pageTone = lightPage ? 'light' : 'dark';
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta && themeMeta.getAttribute('content') !== pageBg) {
        themeMeta.setAttribute('content', pageBg);
    }
    const pageInk = lightPage ? '#121110' : '#F4F1EA';
    const pageMuted = lightPage ? '#5C5548' : '#B8AFA0';
    e.setProperty('--text-on-page', readableInkOn(pageInk, pageBg));
    e.setProperty('--text-on-page-muted', readableInkOn(pageMuted, pageBg));
    const ganttChrome = uiSurface;
    const ganttToday = ganttTodaySurface(ganttChrome);
    const ganttMuted = '#B8AFA0';
    e.setProperty('--gantt-empty-ink', pageContrastInk(ganttChrome));
    e.setProperty('--gantt-empty-muted', readableInkOn(ganttMuted, ganttChrome));
    e.setProperty('--gantt-header-ink', pageContrastInk(ganttChrome));
    e.setProperty('--gantt-header-muted', readableInkOn(ganttMuted, ganttChrome));
    e.setProperty('--gantt-today-ink', pageContrastInk(ganttToday));
    e.setProperty('--gantt-today-muted', readableInkOn(ganttMuted, ganttToday));
    const canvas = _canvasEl();
    if (canvas) canvas.style.backgroundColor = state.canvasBackgroundColor;
    syncColorInput(dom.bgColorPicker, state.canvasBackgroundColor);
    syncColorInput(dom.accentColorPicker, state.accentColor);
    syncColorInput(dom.toolbarAccentColorPicker, state.accentColor);
    syncColorInput(dom.gridColorPicker, state.gridColor);
    renderTabs();
    requestUpdate();
}

export function applyBoardThemeColors({ bg, accent, grid } = {}) {
    if (bg) {
        state.canvasBackgroundColor = bg;
        state.defaultCanvasBg = bg;
    }
    if (accent) {
        state.accentColor = accent;
        state.defaultAccent = accent;
    }
    if (grid) {
        state.gridColor = grid;
        state.defaultGridColor = grid;
    }
    const activeProj = Array.isArray(state.projects)
        ? state.projects.find((p) => p.id === state.activeProjectId)
        : null;
    if (activeProj) {
        activeProj.data = activeProj.data || {};
        if (bg) activeProj.data.canvasBackgroundColor = bg;
        if (accent) activeProj.data.accentColor = accent;
        if (grid) activeProj.data.gridColor = grid;
        if (activeProj.groupId && Array.isArray(state.projects)) {
            state.projects.forEach((p) => {
                if (!p || p.id === activeProj.id || p.groupId !== activeProj.groupId) return;
                p.data = p.data || {};
                if (bg) p.data.canvasBackgroundColor = bg;
                if (accent) p.data.accentColor = accent;
                if (grid) p.data.gridColor = grid;
            });
        }
    }
    updateUIColors();
    if (hasHook('saveSettings')) callHook('saveSettings');
    if (hasHook('syncActiveMoodboard')) callHook('syncActiveMoodboard');
}

export function syncActiveMoodboard() {
    const currentProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!currentProject || currentProject.type !== 'moodinfinite' || !currentProject.data) return;
    currentProject.data.items = state.items;
    currentProject.data.cameraOffset = state.cameraOffset;
    currentProject.data.cameraZoom = state.cameraZoom;
    delete currentProject.data.historyStack;
    delete currentProject.data.historyIndex;
    currentProject.data.canvasBackgroundColor = state.canvasBackgroundColor;
    currentProject.data.accentColor = state.accentColor;
    currentProject.data.gridColor = state.gridColor;
    currentProject.data.showGrid = state.showGrid;
    currentProject.data.snapToGrid = state.snapToGrid;
    currentProject.data.showDropShadow = state.showDropShadow;
    currentProject.data.gridSize = state.gridSize;
    currentProject.data.gridOpacity = state.gridOpacity;
}

export function getCanvasSettings() {
    return {
        showGrid: state.showGrid,
        snapToGrid: state.snapToGrid,
        showDropShadow: state.showDropShadow,
        gridSize: state.gridSize,
        gridOpacity: state.gridOpacity,
    };
}

export function groupSelectedItems() {
    if (state.selectedItems.length <= 1) return;

    const UNGROUPABLE_TYPES = new Set(['connector', 'reroute', 'moodtone', 'genNode']);
    const excluded = state.selectedItems.filter((item) => item && UNGROUPABLE_TYPES.has(item.type));
    const groupable = state.selectedItems.filter((item) => item && !UNGROUPABLE_TYPES.has(item.type));

    if (excluded.length > 0) {
        const hasInteractiveNode = excluded.some((item) => item.type === 'moodtone' || item.type === 'genNode');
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

    const e = [...groupable];
    const t = getCollectiveBoundingBox(e);
    const o = {
        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        type: 'group',
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
        rotation: 0,
        isPinned: false,
        opacity: 1,
        scaleX: 1,
        scaleY: 1,
        items: [],
    };

    e.forEach((item) => {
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
            clone.points.forEach((pt) => { if (pt && typeof pt === 'object') { pt.x -= o.x; pt.y -= o.y; } });
        }
        delete clone._cachedBox;
        clone._isDirty = true;
        o.items.push(clone);
    });
    const groupedIds = new Set(groupable.map((item) => item.id));
    state.items = state.items.filter((item) => !groupedIds.has(item.id));
    addItemToLayeredItems(o);
    state.selectedItems = [o];
    _invokeHookOrWindow('updateSelectionToolbar');
    updateLeftBarState();
    saveStateForUndo();
}

export function groupOrderedItems() {
    if (state.selectedItems.length <= 1) return;
    const images = state.selectedItems.filter((item) => item.type === 'image');
    if (images.length < 2) {
        showToast('Select at least 2 images to group ordered.', 'error');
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
    state.selectedItems = images;
    groupSelectedItems();
}

export function ungroupSelectedItems() {
    const groups = state.selectedItems.filter((e) => e.type === 'group');
    if (groups.length === 0) return;

    const newItems = [];
    const groupIds = new Set();

    groups.forEach((group) => {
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

        (Array.isArray(group.items) ? group.items : []).forEach((child) => {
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
                n.points = child.points.map((pt) => (pt && typeof pt === 'object' ? transformPoint(pt.x || 0, pt.y || 0) : transformPoint(0, 0)));
            }

            const cw = Number.isFinite(child.width) ? child.width : 0;
            const ch = Number.isFinite(child.height) ? child.height : 0;
            const childX = Number.isFinite(child.x) ? child.x : 0;
            const childY = Number.isFinite(child.y) ? child.y : 0;
            const childLocalCenter = {
                x: childX + cw / 2,
                y: childY + ch / 2,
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

    state.items = state.items.filter((e) => !groupIds.has(e.id));
    newItems.forEach((n) => addItemToLayeredItems(n));
    state.selectedItems = newItems;
    _invokeHookOrWindow('updateSelectionToolbar');
    updateLeftBarState();
    saveStateForUndo();
}

// ── Coordinates, Hit Testing, Bounding Boxes & Camera Fit ───────────────────

export function screenToWorld(e, yArg) {
    const pt = (typeof e === 'number' && typeof yArg === 'number') ? { x: e, y: yArg } : e;
    if (!pt) return { x: 0, y: 0 };
    const { width: w, height: h } = getCanvasViewSize();
    const zoom = state.cameraZoom || 1;
    return {
        x: (pt.x - w / 2) / zoom - state.cameraOffset.x + w / 2,
        y: (pt.y - h / 2) / zoom - state.cameraOffset.y + h / 2,
    };
}

export function worldToScreen(e, yArg) {
    const pt = (typeof e === 'number' && typeof yArg === 'number') ? { x: e, y: yArg } : e;
    if (!pt) return { x: 0, y: 0 };
    const { width: w, height: h } = getCanvasViewSize();
    const zoom = state.cameraZoom || 1;
    return {
        x: (pt.x + state.cameraOffset.x - w / 2) * zoom + w / 2,
        y: (pt.y + state.cameraOffset.y - h / 2) * zoom + h / 2,
    };
}

export function reattachImages(e, t) {
    if (!e || !t) return;
    if (e.type === 'image' && typeof HTMLImageElement !== 'undefined' && e.img instanceof HTMLImageElement) {
        t.img = e.img;
    } else if (e.type === 'link') {
        delete t.iconImage;
        delete t.iconLoading;
    } else if (e.type === 'video' && typeof HTMLVideoElement !== 'undefined' && e.video instanceof HTMLVideoElement) {
        t.video = e.video;
        t.isPlaying = e.isPlaying;
    } else if (e.type === 'grid' && e.cells && t.cells) {
        Object.entries(e.cells).forEach(([k, cell]) => {
            if (t.cells[k] && cell && typeof HTMLImageElement !== 'undefined' && cell.img instanceof HTMLImageElement) {
                t.cells[k].img = cell.img;
            }
        });
    } else if (e.type === 'group') {
        if (Array.isArray(e.items) && Array.isArray(t.items)) {
            e.items.forEach((child, o) => { reattachImages(child, t.items[o]); });
        }
    }
}

export function _isImageInCropBarMode(item) {
    return Boolean(
        item
        && item.type === 'image'
        && !item.isPinned
        && (
            state.editingCropItem === item
            || (!state.activeGizmo && !state.freeScaleMode && !state.isDraggingConnector && state.selectedItems.length === 1 && state.selectedItems[0] === item)
        )
    );
}

export function _shouldSuppressPortsForSelection(item) {
    if (!item) return false;
    if (_isImageInCropBarMode(item)) return true;
    if (
        !state.isDraggingConnector
        && !state.isConnectionMode
        && state.selectedItems.length === 1
        && state.selectedItems[0] === item
        && isItemTransformable(item)
        && (shouldShowTransformEdgeHandles(item, state.activeGizmo, state.freeScaleMode, state.editingCropItem) || state.activeGizmo === 'rotate')
    ) {
        return true;
    }
    return false;
}

export function getHoveredPort(mousePos) {
    const zoom = state.cameraZoom || 1;
    const hitRadius = 15 / zoom;
    if (state.hoveredItem || state.selectedItems.length > 0) {
        const itemToCheck = state.hoveredItem || state.selectedItems[0];
        if (!_shouldSuppressPortsForSelection(itemToCheck)) {
            const ports = getItemPorts(itemToCheck);
            for (const p of ports) {
                if (Math.hypot(p.x - mousePos.x, p.y - mousePos.y) <= hitRadius) {
                    return p;
                }
            }
        }
    }
    for (let i = state.items.length - 1; i >= 0; i--) {
        const item = state.items[i];
        if (_shouldSuppressPortsForSelection(item)) continue;
        const ports = getItemPorts(item);
        for (const p of ports) {
            if (Math.hypot(p.x - mousePos.x, p.y - mousePos.y) <= hitRadius) {
                return p;
            }
        }
    }
    return null;
}

export function getHoveredConnector(mousePos) {
    if (!mousePos || !Number.isFinite(mousePos.x) || !Number.isFinite(mousePos.y)) return null;
    const hitRadius = 10 / (state.cameraZoom || 1);
    syncSpatialIndex();
    const connectors = spatialIndex.getConnectors();
    for (let i = connectors.length - 1; i >= 0; i--) {
        const item = connectors[i];
        if (!item || isItemHidden(item) || !Array.isArray(item.route)) continue;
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
    return null;
}

export function getArrowCurveGeometry(item) {
    const sx = Number(item?.startX) || 0;
    const sy = Number(item?.startY) || 0;
    const ex = Number(item?.endX) || 0;
    const ey = Number(item?.endY) || 0;
    const dx = ex - sx;
    const dy = ey - sy;
    const len = Math.hypot(dx, dy);
    const bend = Number.isFinite(Number(item?.curveOffset)) ? Number(item.curveOffset) : 0;
    const nx = len > 1e-4 ? -dy / len : 0;
    const ny = len > 1e-4 ? dx / len : -1;
    const midX = (sx + ex) / 2 + nx * bend;
    const midY = (sy + ey) / 2 + ny * bend;
    const cpX = (sx + ex) / 2 + nx * (bend * 2);
    const cpY = (sy + ey) / 2 + ny * (bend * 2);
    const endAngle = Math.abs(bend) > 0.5 ? Math.atan2(ey - cpY, ex - cpX) : Math.atan2(dy, dx);
    return { sx, sy, ex, ey, dx, dy, len, bend, nx, ny, midX, midY, cpX, cpY, endAngle };
}

export function getItemAtPosition(pos) {
    if (!pos) return null;
    const zoom = state.cameraZoom || 1;
    syncSpatialIndex();
    const candidates = spatialIndex.queryPoint(pos.x, pos.y, 12 / zoom);
    const frames = spatialIndex.getFrames();

    const checkItem = (item) => {
        if (!item || isItemHidden(item)) return null;
        const headerExtra = item.type === 'frame' ? (26 / zoom) : 0;
        const bbox = getItemBoundingBox(item);
        if (pos.x >= bbox.x && pos.x <= bbox.x + bbox.width && pos.y >= bbox.y - headerExtra && pos.y <= bbox.y + bbox.height) {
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
                        if (!subItem || typeof subItem !== 'object' || isItemHidden(subItem)) continue;
                        const subBox = getItemBoundingBox(subItem);
                        if (localX >= subBox.x && localX <= subBox.x + subBox.width && localY >= subBox.y && localY <= subBox.y + subBox.height) return item;
                    }
                }
            }
            if (item.type === 'stroke' || item.type === 'arrow' || item.type === 'measure') {
                const bboxExt = getItemBoundingBox(item);
                if (pos.x >= bboxExt.x - 10 / zoom && pos.x <= bboxExt.x + bboxExt.width + 10 / zoom && pos.y >= bboxExt.y - 10 / zoom && pos.y <= bboxExt.y + bboxExt.height + 10 / zoom) {
                    if (item.type === 'stroke') {
                        if (Array.isArray(item.points)) {
                            const strokeThresh = Math.max(10 / zoom, ((Number(item.strokeWidth) || 6) * 0.5) + 4 / zoom);
                            for (let i = 0; i < item.points.length - 1; i++) {
                                const p1 = item.points[i], p2 = item.points[i + 1];
                                if (!p1 || !p2 || typeof p1 !== 'object' || typeof p2 !== 'object') continue;
                                if (!Number.isFinite(Number(p1.x)) || !Number.isFinite(Number(p1.y)) || !Number.isFinite(Number(p2.x)) || !Number.isFinite(Number(p2.y))) continue;
                                if (Math.sqrt(distToSegmentSquared(pos, p1, p2)) < strokeThresh) return item;
                            }
                        }
                    } else if (item.type === 'arrow' || item.type === 'measure') {
                        if (item.type === 'arrow' && Math.abs(Number(item.curveOffset) || 0) > 1) {
                            const g = getArrowCurveGeometry(item);
                            let prev = { x: g.sx, y: g.sy };
                            const threshSq = Math.pow(10 / zoom, 2);
                            for (let seg = 1; seg <= 10; seg++) {
                                const t = seg / 10;
                                const inv = 1 - t;
                                const cur = {
                                    x: inv * inv * g.sx + 2 * inv * t * g.cpX + t * t * g.ex,
                                    y: inv * inv * g.sy + 2 * inv * t * g.cpY + t * t * g.ey,
                                };
                                if (distToSegmentSquared(pos, prev, cur) < threshSq) return item;
                                prev = cur;
                            }
                        } else if (Math.sqrt(distToSegmentSquared(pos, { x: item.startX, y: item.startY }, { x: item.endX, y: item.endY })) < 10 / zoom) {
                            return item;
                        }
                    }
                }
            } else if (item.type === 'reroute') {
                if (Math.hypot(pos.x - item.x, pos.y - item.y) <= 12 / zoom) return item;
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
                    const mtDisp = (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
                        ? window.MoodtoneNodeManager._resolveDisplayData(item)
                        : null;
                    w = mtDisp ? mtDisp.width : ((Number.isFinite(item.width) && item.width >= 420) ? item.width : 660);
                    h = mtDisp ? mtDisp.height : ((Number.isFinite(item.height) && item.height >= 240) ? item.height : 360);
                } else if (item.type === 'genNode') {
                    w = (Number.isFinite(item.width) && item.width > 0) ? item.width : 340;
                    h = (Number.isFinite(item.height) && item.height > 0) ? item.height : 420;
                }
                const itemX = Number.isFinite(Number(item.x)) ? Number(item.x) : 0;
                const itemY = Number.isFinite(Number(item.y)) ? Number(item.y) : 0;
                const centerX = itemX + w / 2, centerY = itemY + h / 2, dx = pos.x - centerX, dy = pos.y - centerY, sin = -(item.rotation || 0), rx = dx * Math.cos(sin) - dy * Math.sin(sin), ry = dx * Math.sin(sin) + dy * Math.cos(sin);
                if (rx > -w / 2 && rx < w / 2 && ry > -h / 2 - headerExtra && ry < h / 2) return item;
            }
        }
        return null;
    };

    for (let t = candidates.length - 1; t >= 0; t--) {
        const it = candidates[t];
        if (!it || isItemHidden(it)) continue;
        if (it.type === 'comment') {
            const res = checkItem(it);
            if (res) return res;
        }
    }
    for (let t = candidates.length - 1; t >= 0; t--) {
        const it = candidates[t];
        if (!it || isItemHidden(it)) continue;
        if (it.type !== 'comment' && it.type !== 'frame') {
            const res = checkItem(it);
            if (res) return res;
        }
    }
    for (let t = frames.length - 1; t >= 0; t--) {
        const it = frames[t];
        if (!it || isItemHidden(it)) continue;
        const res = checkItem(it);
        if (res) return res;
    }
    return null;
}

export function getGizmoHandleAtPosition(pos, opts = {}) {
    if (!pos || state.selectedItems.length !== 1 || state.editingCropItem || state.isDrawing || state.currentlyEditingText) return null;
    const item = state.selectedItems[0];
    if (!isItemTransformable(item)) return null;
    const isTouch = Boolean(opts.isTouch ?? state.lastInputWasTouch);
    return hitTestTransformGizmo(pos, item, _getItemSelectionFrame(item), state.cameraZoom || 1, {
        activeGizmo: state.activeGizmo,
        freeScaleMode: state.freeScaleMode,
        editingCropItem: state.editingCropItem,
        isTouch,
    });
}

export function getGizmoAtPosition(pos, opts = {}) {
    const hit = getGizmoHandleAtPosition(pos, opts);
    return hit ? hit.kind : null;
}

export function getArrowHandleAtPosition(e) {
    if (!e || state.selectedItems.length !== 1) return null;
    const t = state.selectedItems[0];
    if (!t || t.isPinned || (t.type !== 'arrow' && t.type !== 'measure')) return null;
    const zoom = state.cameraZoom || 1;
    const o = 12 / zoom;
    if (Math.hypot(e.x - t.startX, e.y - t.startY) < o) return 'start';
    if (Math.hypot(e.x - t.endX, e.y - t.endY) < o) return 'end';
    if (t.type === 'arrow') {
        const g = getArrowCurveGeometry(t);
        if (g.len >= 24 / zoom && Math.hypot(e.x - g.midX, e.y - g.midY) < o) return 'bend';
    }
    return null;
}

export function getCropHandleAtPosition(pos) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null;
    const item = state.editingCropItem
        || (state.selectedItems.length === 1 && state.selectedItems[0]?.type === 'image' && !state.activeGizmo && !state.freeScaleMode ? state.selectedItems[0] : null);
    if (!item || item.isPinned || item.type !== 'image') return null;
    const zoom = state.cameraZoom || 1;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const sx = Number(item.scaleX) || 1;
    const sy = Number(item.scaleY) || 1;
    const hw = Math.abs(w * sx) / 2;
    const hh = Math.abs(h * sy) / 2;
    if (hw < 8 || hh < 8) return null;
    const cx = (Number(item.x) || 0) + w / 2;
    const cy = (Number(item.y) || 0) + h / 2;
    const rot = -(Number(item.rotation) || 0);
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const dx = pos.x - cx, dy = pos.y - cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    const edgeHit = 10 / zoom;
    const cornerHit = 12 / zoom;
    const isEditing = state.editingCropItem === item;

    if (isEditing) {
        if (Math.hypot(lx + hw, ly + hh) <= cornerHit) return 'nw';
        if (Math.hypot(lx - hw, ly + hh) <= cornerHit) return 'ne';
        if (Math.hypot(lx + hw, ly - hh) <= cornerHit) return 'sw';
        if (Math.hypot(lx - hw, ly - hh) <= cornerHit) return 'se';
    }

    const barHalfW = isEditing ? hw : Math.max(8 / zoom, Math.min(24 / zoom, hw * 0.45));
    const barHalfH = isEditing ? hh : Math.max(8 / zoom, Math.min(24 / zoom, hh * 0.45));
    if (Math.abs(lx) <= barHalfW && Math.abs(ly + hh) <= edgeHit) return 'n';
    if (Math.abs(lx) <= barHalfW && Math.abs(ly - hh) <= edgeHit) return 's';
    if (Math.abs(ly) <= barHalfH && Math.abs(lx + hw) <= edgeHit) return 'w';
    if (Math.abs(ly) <= barHalfH && Math.abs(lx - hw) <= edgeHit) return 'e';

    if (isEditing && Math.abs(lx) <= hw && Math.abs(ly) <= hh) return 'pan';
    return null;
}

export function getCollectiveBoundingBox(e) {
    if (!e || e.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
    let t = Infinity, o = Infinity, a = -Infinity, i = -Infinity;
    e.forEach((item) => {
        const r = getItemBoundingBox(item);
        t = Math.min(t, r.x);
        o = Math.min(o, r.y);
        a = Math.max(a, r.x + r.width);
        i = Math.max(i, r.y + r.height);
    });
    return { x: t, y: o, width: a - t, height: i - o };
}

function _realGetItemBoundingBox(item) {
    if (!item) return { x: 0, y: 0, width: 0, height: 0 };
    const zoom = state.cameraZoom || 1;
    if (item.type === 'connector') {
        if (Array.isArray(item.route) && item.route.length >= 2) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            let hasValidPt = false;
            item.route.forEach((p) => {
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
        const mtDisp = (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager._resolveDisplayData === 'function')
            ? window.MoodtoneNodeManager._resolveDisplayData(item)
            : null;
        itemW = mtDisp ? mtDisp.width : ((Number.isFinite(item.width) && item.width >= 420) ? item.width : 660);
        itemH = mtDisp ? mtDisp.height : ((Number.isFinite(item.height) && item.height >= 240) ? item.height : 360);
    } else if (item.type === 'genNode') {
        itemW = (Number.isFinite(item.width) && item.width > 0) ? item.width : 340;
        itemH = (Number.isFinite(item.height) && item.height > 0) ? item.height : 420;
    } else if (item.type === 'table') {
        const td = computeTableDimensions(item);
        itemW = td.width;
        itemH = td.height;
    } else if (item.type === 'portal') {
        itemW = (Number.isFinite(item.width) && item.width > 0) ? item.width : 240;
        itemH = (Number.isFinite(item.height) && item.height > 0) ? item.height : 84;
    } else if (item.type === 'pdf') {
        itemW = (Number.isFinite(item.width) && item.width > 0) ? item.width : 260;
        itemH = (Number.isFinite(item.height) && item.height > 0) ? item.height : 110;
    } else if (item.type === 'audio') {
        itemW = (Number.isFinite(item.width) && item.width > 0) ? item.width : 270;
        itemH = (Number.isFinite(item.height) && item.height > 0) ? item.height : 92;
    }

    if (item.type === 'reroute') {
        box = { x: item.x - 12 / zoom, y: item.y - 12 / zoom, width: 24 / zoom, height: 24 / zoom };
    } else if (item.type === 'group') {
        const sx = (typeof item.scaleX !== 'boolean' && Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
        const sy = (typeof item.scaleY !== 'boolean' && Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
        const itemX = (typeof item.x !== 'boolean' && Number.isFinite(Number(item.x))) ? Number(item.x) : 0;
        const itemY = (typeof item.y !== 'boolean' && Number.isFinite(Number(item.y))) ? Number(item.y) : 0;
        const cos = Math.cos(itemRot), sin = Math.sin(itemRot);
        const centerX = itemX + itemW / 2, centerY = itemY + itemH / 2;
        const validChildren = Array.isArray(item.items) ? item.items.filter((child) => child && typeof child === 'object') : [];
        const locals = validChildren.length === 0
            ? [{ x: 0, y: 0, width: itemW, height: itemH }]
            : validChildren.map((child) => getItemBoundingBox(child));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        locals.forEach((childBox) => {
            [{ x: childBox.x, y: childBox.y }, { x: childBox.x + childBox.width, y: childBox.y }, { x: childBox.x + childBox.width, y: childBox.y + childBox.height }, { x: childBox.x, y: childBox.y + childBox.height }].forEach((v) => {
                const dx = (v.x - itemW / 2) * sx, dy = (v.y - itemH / 2) * sy;
                const x = centerX + dx * cos - dy * sin, y = centerY + dx * sin + dy * cos;
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
            });
        });
        box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
    } else if (item.type === 'stroke') {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        if (Array.isArray(item.points) && item.points.length > 0) {
            let hasValidPt = false;
            item.points.forEach((p) => {
                if (!p || typeof p !== 'object') return;
                const px = Number(p.x), py = Number(p.y);
                if (!Number.isFinite(px) || !Number.isFinite(py)) return;
                hasValidPt = true;
                minX = Math.min(minX, px);
                minY = Math.min(minY, py);
                maxX = Math.max(maxX, px);
                maxY = Math.max(maxY, py);
            });
            if (hasValidPt) {
                const strokePad = Math.max(2, (Number(item.strokeWidth) || 6) * 0.6);
                box = {
                    x: minX - strokePad,
                    y: minY - strokePad,
                    width: Math.max(1, (maxX - minX) + strokePad * 2),
                    height: Math.max(1, (maxY - minY) + strokePad * 2),
                };
            } else {
                box = { x: Number(item.x) || 0, y: Number(item.y) || 0, width: 0, height: 0 };
            }
        } else {
            box = { x: Number(item.x) || 0, y: Number(item.y) || 0, width: 0, height: 0 };
        }
    } else if (item.type === 'arrow' || item.type === 'measure') {
        if (item.type === 'arrow' && Math.abs(Number(item.curveOffset) || 0) > 0.5) {
            const g = getArrowCurveGeometry(item);
            const pad = 6;
            const minX = Math.min(g.sx, g.ex, g.midX) - pad;
            const minY = Math.min(g.sy, g.ey, g.midY) - pad;
            const maxX = Math.max(g.sx, g.ex, g.midX) + pad;
            const maxY = Math.max(g.sy, g.ey, g.midY) + pad;
            box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
        } else {
            box = { x: Math.min(item.startX, item.endX), y: Math.min(item.startY, item.endY), width: Math.abs(item.startX - item.endX), height: Math.abs(item.startY - item.endY) };
        }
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
            { x: left, y: bottom },
        ].forEach((v) => {
            const lx = v.x * sx, ly = v.y * sy;
            const x = lx * cos - ly * sin + centerX;
            const y = lx * sin + ly * cos + centerY;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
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
        [{ x: -itemW / 2, y: -itemH / 2 }, { x: itemW / 2, y: -itemH / 2 }, { x: itemW / 2, y: itemH / 2 }, { x: -itemW / 2, y: itemH / 2 }].forEach((v) => {
            const lx = v.x * sx, ly = v.y * sy;
            const x = lx * cos - ly * sin + centerX, y = lx * sin + ly * cos + centerY;
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        });
        box = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
    }

    item._cachedBox = box;
    item._isDirty = false;
    return box;
}

let _getItemBoundingBoxImpl = _realGetItemBoundingBox;

export function getItemBoundingBox(...args) {
    return _getItemBoundingBoxImpl.apply(this, args);
}

export function __getGetItemBoundingBox() {
    return _getItemBoundingBoxImpl;
}

export function __setGetItemBoundingBox(next) {
    _getItemBoundingBoxImpl = typeof next === 'function' ? next : _realGetItemBoundingBox;
}

export function rectsIntersect(e, t) {
    return !(t.x > e.x + e.width || t.x + t.width < e.x || t.y > e.y + e.height || t.y + t.height < e.y);
}

export function getNormalizedSelectionBox() {
    return {
        x: Math.min(state.selectionBox.startX, state.selectionBox.endX),
        y: Math.min(state.selectionBox.startY, state.selectionBox.endY),
        width: Math.abs(state.selectionBox.startX - state.selectionBox.endX),
        height: Math.abs(state.selectionBox.startY - state.selectionBox.endY),
    };
}

export function distSq(e, t) {
    return Math.pow(e.x - t.x, 2) + Math.pow(e.y - t.y, 2);
}

export function distToSegmentSquared(e, t, o) {
    const a = distSq(t, o);
    if (a === 0) return distSq(e, t);
    let i = ((e.x - t.x) * (o.x - t.x) + (e.y - t.y) * (o.y - t.y)) / a;
    i = Math.max(0, Math.min(1, i));
    return distSq(e, { x: t.x + i * (o.x - t.x), y: t.y + i * (o.y - t.y) });
}

export function clampCameraZoom(next) {
    const floor = Math.min(MIN_ZOOM, state.cameraZoom || MIN_ZOOM);
    if (!Number.isFinite(next) || next <= 0) return state.cameraZoom || 1;
    return Math.max(floor, Math.min(MAX_ZOOM, next));
}

export function adjustZoom(e, t) {
    if (state.isDragging) return;
    const evLoc = getEventLocation(e);
    if (!evLoc) return;
    markCanvasNavigating();
    const baseZoom = state._wheelZoomTarget ? state._wheelZoomTarget.targetZoom : state.cameraZoom;
    const targetZoom = clampCameraZoom(baseZoom * (1 + t));

    if (prefersReducedMotion() || !e || e.isTrusted === false) {
        stopCameraMotion();
        const o = screenToWorld(evLoc);
        state.cameraZoom = targetZoom;
        const a = screenToWorld(evLoc);
        state.cameraOffset.x += a.x - o.x;
        state.cameraOffset.y += a.y - o.y;
        requestUpdate();
        return;
    }

    state._cameraAnim = null;
    state._cameraInertia = null;
    const o = screenToWorld(evLoc);
    const curLog = Math.log(Math.max(1e-4, state.cameraZoom || 1));
    const tgtLog = Math.log(Math.max(1e-4, targetZoom));
    const stepZoom = clampCameraZoom(Math.exp(curLog + (tgtLog - curLog) * 0.45));
    state.cameraZoom = stepZoom;
    const a = screenToWorld(evLoc);
    state.cameraOffset.x += a.x - o.x;
    state.cameraOffset.y += a.y - o.y;
    state._wheelZoomTarget = {
        targetZoom,
        anchorScreen: { x: evLoc.x, y: evLoc.y },
        lastTime: _nowMs(),
    };
    requestUpdate();
}

export function centerView() {
    stopCameraMotion();
    const canvas = _canvasEl();
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    state.cameraZoom = 1;
    state.cameraOffset.x = viewW / 2;
    state.cameraOffset.y = viewH / 2;
    showToast(t('toastViewCentered'));
    requestUpdate();
}

export function fitChromeRect(el) {
    if (!el || el.hidden) return null;
    if (typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return r;
}

export function computeFitSafeRect() {
    const canvas = _canvasEl();
    if (!canvas) return { left: 32, top: 32, width: 800, height: 600, bufW: 800, bufH: 600 };
    const canvasRect = getCachedCanvasRect();
    const viewSize = getCanvasViewSize(canvas);
    const viewW = canvasRect.width || viewSize.width || canvas.clientWidth || canvas.width;
    const viewH = canvasRect.height || viewSize.height || canvas.clientHeight || canvas.height;
    const originX = canvasRect.width ? canvasRect.left : 0;
    const originY = canvasRect.height ? canvasRect.top : 0;
    const GAP = 20;
    const MIN = 32;
    const minimap = typeof document !== 'undefined' ? document.getElementById('canvas-minimap') : null;
    const minimapWasHidden = !!(minimap && minimap.hidden && state.items.length && !state.minimapCollapsed);
    if (minimapWasHidden) minimap.hidden = false;
    const ids = ['tabs-bar', 'left-bar', 'share-viewer-bar', 'canvas-nav-panel', 'canvas-minimap', 'canvas-fit-view-btn', 'canvas-zoom-readout'];
    const rects = [];
    if (typeof document !== 'undefined') {
        ids.forEach((id) => {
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
    }
    let padLeft = MIN, padRight = MIN, padTop = MIN, padBottom = MIN;
    const corners = [];
    rects.forEach((r) => {
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const wide = r.width >= r.height * 1.4 && r.width > viewW * 0.35;
        const tall = r.height >= r.width * 1.4 && r.height > viewH * 0.35;
        if (wide && cy < viewH * 0.45) { padTop = Math.max(padTop, r.bottom + GAP); return; }
        if (wide && cy > viewH * 0.55) { padBottom = Math.max(padBottom, viewH - r.top + GAP); return; }
        if (tall && cx < viewW * 0.45) { padLeft = Math.max(padLeft, r.right + GAP); return; }
        if (tall && cx > viewW * 0.55) { padRight = Math.max(padRight, viewW - r.left + GAP); return; }
        corners.push(r);
    });
    corners.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    corners.forEach((r) => {
        const safeLeft = padLeft, safeTop = padTop;
        const safeRight = viewW - padRight, safeBottom = viewH - padBottom;
        const overlaps = r.right > safeLeft && r.left < safeRight && r.bottom > safeTop && r.top < safeBottom;
        if (!overlaps) return;
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const freeW = Math.max(0, safeRight - safeLeft);
        const freeH = Math.max(0, safeBottom - safeTop);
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
    const bufW = viewSize.width || viewW;
    const bufH = viewSize.height || viewH;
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

export function focusOnSelection({ animate = false, duration = 240, all = false } = {}) {
    const targets = (!all && state.selectedItems.length > 0) ? state.selectedItems : state.items;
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
    const targetZoom = Math.min(MAX_ZOOM, Math.max(1e-4, zoom));

    const centerX = bbox.x + bbox.width / 2;
    const centerY = bbox.y + bbox.height / 2;
    const safeCenterX = safe.left + safe.width / 2;
    const safeCenterY = safe.top + safe.height / 2;
    const targetOffsetX = (safeCenterX - safe.bufW / 2) / targetZoom + safe.bufW / 2 - centerX;
    const targetOffsetY = (safeCenterY - safe.bufH / 2) / targetZoom + safe.bufH / 2 - centerY;
    const targetWorldCenter = {
        x: safe.bufW / 2 - targetOffsetX,
        y: safe.bufH / 2 - targetOffsetY,
    };
    animateCameraTo(targetWorldCenter, targetZoom, { duration, animate });
}

export function fitAllToView(opts = {}) {
    return focusOnSelection({ ...(opts || {}), all: true });
}

export function setupCanvasCoreListeners() {
    if (_canvasCoreListenersBound || typeof document === 'undefined') return;
    _canvasCoreListenersBound = true;

    if (typeof window !== 'undefined') {
        window.addEventListener('scroll', invalidateCanvasRect, { passive: true });
        let _dprMql = null;
        const watchDpr = () => {
            if (typeof window.matchMedia !== 'function') return;
            const cur = window.devicePixelRatio || 1;
            const mql = window.matchMedia(`(resolution: ${cur}dppx)`);
            const onDprChange = () => {
                resizeCanvas();
                watchDpr();
            };
            _dprMql = mql;
            if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onDprChange, { once: true });
            else if (typeof mql.addListener === 'function') mql.addListener(onDprChange);
        };
        watchDpr();
    }

    const canvasMinimap = document.getElementById('canvas-minimap');
    if (canvasMinimap) {
        let dragFrame = null;
        canvasMinimap.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || !minimapFrame) return;
            e.preventDefault();
            e.stopPropagation();
            dragFrame = minimapFrame;
            try { canvasMinimap.setPointerCapture(e.pointerId); } catch (_) {}
            panCanvasToWorldPoint(worldPointOnMinimap(e.clientX, e.clientY, dragFrame), { animate: Boolean(e.isTrusted) });
        });
        canvasMinimap.addEventListener('pointermove', (e) => {
            if (!dragFrame) return;
            panCanvasToWorldPoint(worldPointOnMinimap(e.clientX, e.clientY, dragFrame), { animate: false });
        });
        const endMinimapDrag = () => { dragFrame = null; };
        canvasMinimap.addEventListener('pointerup', endMinimapDrag);
        canvasMinimap.addEventListener('pointercancel', endMinimapDrag);
        if (typeof window !== 'undefined') {
            window.addEventListener('resize', () => {
                invalidateCanvasRect();
                _invokeHookOrWindow('markToolbarSizeDirty');
                updateMobileBottomToolbarHeight();
                updateHScrollOverflowHints();
                if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open')) positionNewBoardPanel();
            });
        }
        if (typeof ResizeObserver !== 'undefined') {
            const leftBar = document.getElementById('left-bar');
            if (leftBar) {
                new ResizeObserver(() => {
                    invalidateCanvasRect();
                    updateMobileBottomToolbarHeight();
                    updateHScrollOverflowHints();
                }).observe(leftBar);
            }
            const contentArea = document.getElementById('content-area');
            if (contentArea) {
                new ResizeObserver(() => {
                    invalidateCanvasRect();
                }).observe(contentArea);
            }
        }
        updateMobileBottomToolbarHeight();
        initHScrollOverflowHints();
    }

    const canvasZoomReadout = document.getElementById('canvas-zoom-readout');
    if (canvasZoomReadout) {
        canvasZoomReadout.addEventListener('click', (ev) => resetCanvasZoom({ animate: Boolean(ev && ev.isTrusted) }));
    }

    const _centerZoomEvent = (ev) => {
        const rect = getCachedCanvasRect();
        return {
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            isTrusted: Boolean(ev && ev.isTrusted),
        };
    };

    const canvasZoomOutBtn = document.getElementById('canvas-zoom-out-btn');
    if (canvasZoomOutBtn) {
        canvasZoomOutBtn.addEventListener('click', (ev) => {
            adjustZoom(_centerZoomEvent(ev), -0.15);
            syncCanvasChrome();
        });
    }

    const canvasZoomInBtn = document.getElementById('canvas-zoom-in-btn');
    if (canvasZoomInBtn) {
        canvasZoomInBtn.addEventListener('click', (ev) => {
            adjustZoom(_centerZoomEvent(ev), 0.15);
            syncCanvasChrome();
        });
    }

    const zoomMenuBtn = document.getElementById('canvas-zoom-menu-btn');
    const zoomMenu = document.getElementById('canvas-zoom-menu');
    const closeZoomMenu = ({ returnFocus = false } = {}) => {
        if (!zoomMenu || zoomMenu.hidden) return;
        zoomMenu.hidden = true;
        if (zoomMenuBtn) {
            zoomMenuBtn.setAttribute('aria-expanded', 'false');
            if (returnFocus && typeof zoomMenuBtn.focus === 'function') {
                zoomMenuBtn.focus({ preventScroll: true });
            }
        }
    };
    if (zoomMenuBtn && zoomMenu) {
        zoomMenuBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const willOpen = Boolean(zoomMenu.hidden);
            zoomMenu.hidden = !willOpen;
            zoomMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
            if (willOpen) {
                const firstItem = zoomMenu.querySelector('[role="menuitem"]');
                if (firstItem && typeof firstItem.focus === 'function') {
                    firstItem.focus({ preventScroll: true });
                }
            }
        });
        zoomMenu.addEventListener('click', (ev) => {
            const btn = ev.target.closest('[data-zoom-preset]');
            if (!btn) return;
            const val = btn.dataset.zoomPreset;
            closeZoomMenu();
            if (val === 'fit') {
                fitAllToView({ animate: Boolean(ev && ev.isTrusted) });
            } else if (val === 'focus') {
                if (Array.isArray(state.selectedItems) && state.selectedItems.length > 0) {
                    focusOnSelection({ animate: Boolean(ev && ev.isTrusted) });
                } else {
                    showToast(t('toastSelectObjectToFocus'), 'info');
                }
            } else if (val === 'center') {
                centerView();
            } else if (val === 'reset') {
                resetCanvasZoom({ animate: Boolean(ev && ev.isTrusted) });
            } else {
                const num = Number(val);
                if (Number.isFinite(num) && num > 0) {
                    setZoomPreset(num, { animate: Boolean(ev && ev.isTrusted) });
                }
            }
            syncCanvasChrome();
        });
        document.addEventListener('click', (ev) => {
            if (!zoomMenu.hidden && !zoomMenu.contains(ev.target) && ev.target !== zoomMenuBtn && !zoomMenuBtn.contains(ev.target)) {
                closeZoomMenu();
            }
        });
        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && !zoomMenu.hidden) {
                ev.preventDefault();
                closeZoomMenu({ returnFocus: true });
            }
        });
    }

    const centerViewBtn = document.getElementById('center-view-btn');
    if (centerViewBtn) {
        centerViewBtn.addEventListener('click', () => {
            centerView();
            syncCanvasChrome();
        });
    }

    const canvasFitViewBtn = document.getElementById('canvas-fit-view-btn');
    if (canvasFitViewBtn) {
        canvasFitViewBtn.addEventListener('click', (ev) => {
            fitAllToView({ animate: Boolean(ev && ev.isTrusted) });
            syncCanvasChrome();
        });
    }

    const centerSelectedBtn = document.getElementById('center-selected-btn');
    if (centerSelectedBtn) {
        centerSelectedBtn.addEventListener('click', (ev) => {
            if (!Array.isArray(state.selectedItems) || state.selectedItems.length === 0) {
                showToast(t('toastSelectObjectToFocus'), 'info');
                return;
            }
            focusOnSelection({ animate: Boolean(ev && ev.isTrusted) });
            syncCanvasChrome();
        });
    }

    const minimapToggleBtn = document.getElementById('canvas-minimap-toggle-btn');
    if (minimapToggleBtn) {
        minimapToggleBtn.addEventListener('click', () => {
            toggleMinimapCollapsed();
        });
    }

    const returnContentBtn = document.getElementById('canvas-return-to-content-btn');
    if (returnContentBtn) {
        returnContentBtn.addEventListener('click', (ev) => {
            fitAllToView({ animate: Boolean(ev && ev.isTrusted) });
            syncCanvasChrome();
        });
    }

    const canvasTemplatePicker = document.getElementById('canvas-template-picker');
    if (canvasTemplatePicker) {
        canvasTemplatePicker.addEventListener('click', (event) => {
            const button = event.target.closest('[data-template]');
            if (!button) return;
            applyCanvasTemplate(button.dataset.template);
        });
    }
}

const LAZY_CANVAS_FONT_SPECS = {
    'Playfair Display': 'Playfair+Display:ital,wght@0,400..900;1,400..900',
    'Source Code Pro': 'Source+Code+Pro:ital,wght@0,400;1,400',
    Roboto: 'Roboto:ital,wght@0,400;0,700;1,400;1,700',
    Lato: 'Lato:ital,wght@0,400;0,700;1,400',
    Montserrat: 'Montserrat:wght@400;700',
    Oswald: 'Oswald:wght@400;700',
    Nunito: 'Nunito:wght@400;700',
    Merriweather: 'Merriweather:ital,wght@0,400;0,700;1,400',
};
const _requestedLazyFonts = new Set();

export function ensureCanvasFontLoaded(fontFamily) {
    if (typeof document === 'undefined' || !fontFamily) return;
    const rawName = String(fontFamily).replace(/['"]/g, '').split(',')[0].trim();
    const spec = LAZY_CANVAS_FONT_SPECS[rawName];
    if (!spec || _requestedLazyFonts.has(rawName)) return;
    const existing = document.querySelector(`link[data-lazy-font="${CSS?.escape ? CSS.escape(rawName) : rawName}"]`)
        || Array.from(document.querySelectorAll('link[rel="stylesheet"][href*="fonts.googleapis.com"]'))
            .find((l) => l.href.toLowerCase().includes(encodeURIComponent(rawName).toLowerCase().replace(/%20/g, '+')));
    if (existing) {
        _requestedLazyFonts.add(rawName);
        return;
    }
    _requestedLazyFonts.add(rawName);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.lazyFont = rawName;
    link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
    link.addEventListener('load', () => {
        if (document.fonts && typeof document.fonts.load === 'function') {
            document.fonts.load(`16px "${rawName}"`).then(() => requestUpdate()).catch(() => {});
        }
        requestUpdate();
    }, { once: true });
    document.head.appendChild(link);
}

