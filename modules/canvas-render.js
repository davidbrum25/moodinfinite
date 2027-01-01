// Layer 3 (Rank R31): 2D Canvas Renderers, Viewport Culling, Selection Overlay & Category C drawBoxItem Spy
// Strictly imports only <= R30 (color-utils, state, storage, canvas-core).

import {
    getLuminance,
    getDarkMineralInk,
    contrastInk,
    hexToRgba,
    invertColor,
} from './color-utils.js';
import {
    state,
    dom,
    callHook,
    hasHook,
    isItemHidden,
    _hasLiveGanttLink,
    genMetaQueryActive,
    genMetaDimFactor,
} from './state.js';
import { getBestImageDrawable } from './media-lod.js';
import { getStrokePathData } from './freehand.js';
import { LaserManager } from './laser.js';
import {
    mapBlendModeToCanvasOp,
    hasActiveImageFx,
    getProcessedImageDrawable,
    traceClipMaskPath,
    getProceduralShaderCanvas,
} from './image-fx.js';
import {
    drawPortalItem,
    drawTableItem,
    drawPdfItem,
    drawAudioItem,
} from './canvas-widgets.js';
import {
    captureVideoFrameCache,
    ensureVideoSrc,
    pauseVideosInList,
    pauseAndReleaseVideos,
    releaseVideoSrc,
    createGridCellImageElement,
} from './storage.js';
import {
    _nowMs,
    requestUpdate,
    syncCanvasChrome,
    isCanvasNavigating,
    scheduleVideoMaintenance,
    scheduleVideoSpinnerFrame,
    registerVideoFrameCallback,
    resizeCanvas,
    getCanvasViewSize,
    spatialIndex,
    syncSpatialIndex,
    screenToWorld,
    getItemBoundingBox,
    _groupHasTextDescendant,
    _getTextNoteRenderDims,
    _getItemSelectionFrame,
    wrapText,
    getGridDimensions,
    getTextListLayout,
    getItemPorts,
    findItemAndGroupRecursively,
    getGlobalPortPos,
    connectorPortDirection,
    inferConnectorApproach,
    connectorItemBounds,
    buildConnectorRoute,
    getNormalizedSelectionBox,
    getArrowCurveGeometry,
    _isImageInCropBarMode,
} from './canvas-core.js';

export const commentIcons = {
    none: '',
    star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"></path>',
    eyedropper: '<path d="m12 9l-8.414 8.414A2 2 0 0 0 3 18.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 3.828 21h1.344a2 2 0 0 0 1.414-.586L15 12"></path><path d="m18 9l.4.4a1 1 0 1 1-3 3l-3.8-3.8a1 1 0 1 1 3-3l.4.4l3.4-3.4a1 1 0 1 1 3 3zM2 22l.414-.414"></path>',
    sparkles: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4m2-2h-4"></path><circle cx="4" cy="20" r="2"></circle>',
    cursor: '<path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"></path>',
    info: '<circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4m0-4h.01"></path>',
};

const svgCache = {};
const _gpuVideoItems = new Set();

export function getIconImage(icon, color) {
    const key = icon + color;
    if (svgCache[key]) return svgCache[key];
    const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${commentIcons[icon] || ''}</svg>`;
    const img = new Image();
    img.onload = () => requestUpdate();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
    svgCache[key] = img;
    return img;
}

function _canvasEl() {
    return dom.canvas || state.canvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-canvas') : null);
}

function _liveCtx() {
    if (dom.ctx) return dom.ctx;
    if (state.ctx) return state.ctx;
    if (typeof window !== 'undefined' && window.ctx) return window.ctx;
    const cv = _canvasEl();
    return cv && typeof cv.getContext === 'function' ? cv.getContext('2d') : null;
}

function _overlayCanvasEl() {
    return dom.overlayCanvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-overlay-canvas') : null);
}

function _overlayCtx() {
    if (dom.overlayCtx) return dom.overlayCtx;
    const ov = _overlayCanvasEl();
    if (ov && typeof ov.getContext === 'function') {
        dom.overlayCtx = ov.getContext('2d');
        return dom.overlayCtx;
    }
    return null;
}

function _laserCanvasEl() {
    return dom.laserCanvas || (typeof document !== 'undefined' ? document.getElementById('moodboard-laser-canvas') : null);
}

function _laserCtx() {
    if (dom.laserCtx) return dom.laserCtx;
    const lc = _laserCanvasEl();
    if (lc && typeof lc.getContext === 'function') {
        dom.laserCtx = lc.getContext('2d');
        return dom.laserCtx;
    }
    return null;
}

function isLiveCanvasCtx(targetCtx) {
    if (!targetCtx) return false;
    return targetCtx === dom.ctx
        || targetCtx === dom.overlayCtx
        || targetCtx === state.ctx
        || (typeof window !== 'undefined' && targetCtx === window.ctx);
}

function _isExportInProgress() {
    return Boolean(
        state.isExportingPng
        || (typeof window !== 'undefined' && (window.isExportingPng || window.isExportingToPng))
    );
}

function _invokeHookOrWindow(name, ...args) {
    if (hasHook(name)) return callHook(name, ...args);
    if (typeof window !== 'undefined' && typeof window[name] === 'function') return window[name](...args);
    return undefined;
}

export function getEffectiveZoom(targetCtx) {
    return isLiveCanvasCtx(targetCtx) ? (state.cameraZoom || 1) : 1;
}

function syncWorldDomCamera(viewW, viewH, zoom) {
    if (typeof document === 'undefined') return;
    const cameraEl = dom.worldCamera || document.getElementById('canvas-world-camera');
    if (!cameraEl) return;
    if (!dom.worldCamera) dom.worldCamera = cameraEl;
    const tx = viewW / 2 + (-viewW / 2 + state.cameraOffset.x) * zoom;
    const ty = viewH / 2 + (-viewH / 2 + state.cameraOffset.y) * zoom;
    const transformStr = `translate3d(${tx}px, ${ty}px, 0) scale(${zoom})`;
    if (cameraEl._lastTransform !== transformStr) {
        cameraEl._lastTransform = transformStr;
        cameraEl.style.transform = transformStr;
    }
    if (cameraEl._lastZoom !== zoom) {
        cameraEl._lastZoom = zoom;
        cameraEl.style.setProperty('--cam-zoom', String(zoom));
    }
}

function _clearGpuVideoLayer() {
    const layer = dom.videoLayer || (typeof document !== 'undefined' ? document.getElementById('canvas-video-layer') : null);
    for (const item of _gpuVideoItems) {
        item._inGpuVideoLayer = false;
        if (item.video) {
            item.video._inGpuVideoLayer = false;
            if (layer && item.video.parentNode === layer) {
                layer.removeChild(item.video);
            }
        }
    }
    _gpuVideoItems.clear();
    if (layer) {
        while (layer.firstChild) {
            const child = layer.firstChild;
            child._inGpuVideoLayer = false;
            layer.removeChild(child);
        }
    }
}

function syncVideoGpuLayer(visibleVideos, viewport, zoom, exporting, activeOverlaySet) {
    const layer = dom.videoLayer || (typeof document !== 'undefined' ? document.getElementById('canvas-video-layer') : null);
    if (layer && !dom.videoLayer) dom.videoLayer = layer;
    if (!layer) {
        for (const item of _gpuVideoItems) {
            item._inGpuVideoLayer = false;
            if (item.video) item.video._inGpuVideoLayer = false;
        }
        _gpuVideoItems.clear();
        return;
    }

    const eligibleSet = new Set();
    if (!exporting && zoom >= 0.15 && Array.isArray(visibleVideos)) {
        for (let i = 0; i < visibleVideos.length; i++) {
            const item = visibleVideos[i];
            if (!item || item.type !== 'video' || !item.video) continue;
            const isPlayingOrPending = Boolean(item.isPlaying || !item.video.paused || item.video._playPending);
            const keepMountedForScrubOrSeek = Boolean(
                item._inGpuVideoLayer && (item.video.seeking || state.isScrubbingVideoSlider)
            );
            if (
                !isItemHidden(item) &&
                !(activeOverlaySet && activeOverlaySet.has(item)) &&
                (
                    (isPlayingOrPending && (item.video.readyState >= 2 || item._inGpuVideoLayer)) ||
                    keepMountedForScrubOrSeek
                )
            ) {
                eligibleSet.add(item);
            }
        }
    }

    const activeVideoNodes = new Set();
    for (const item of eligibleSet) {
        if (item.video) activeVideoNodes.add(item.video);
    }

    // 1. Detach items that are no longer eligible
    for (const oldItem of _gpuVideoItems) {
        if (!eligibleSet.has(oldItem)) {
            const keepPlaying = Boolean(
                (exporting || (activeOverlaySet && activeOverlaySet.has(oldItem))) &&
                oldItem.video &&
                (oldItem.isPlaying || !oldItem.video.paused || oldItem.video._playPending)
            );
            oldItem._inGpuVideoLayer = false;
            _gpuVideoItems.delete(oldItem);
            const videoReusedByNewItem = Boolean(oldItem.video && activeVideoNodes.has(oldItem.video));
            if (oldItem.video && !videoReusedByNewItem) {
                oldItem.video._inGpuVideoLayer = false;
                if (keepPlaying) {
                    activeVideoNodes.add(oldItem.video);
                    oldItem.video.style.visibility = 'hidden';
                    oldItem.video._lastGpuStyle = '';
                } else {
                    if (oldItem.video.parentNode === layer) {
                        layer.removeChild(oldItem.video);
                    }
                    if (!oldItem.video.paused) {
                        captureVideoFrameCache(oldItem);
                        oldItem.video.pause();
                        oldItem.video._playPending = false;
                    }
                }
            }
        }
    }

    // Remove any stray video DOM elements not belonging to eligible items
    for (let i = layer.children.length - 1; i >= 0; i--) {
        const ch = layer.children[i];
        if (!activeVideoNodes.has(ch)) {
            ch._inGpuVideoLayer = false;
            layer.removeChild(ch);
        }
    }

    // 2. Mount & sync eligible playing top-level videos
    for (const item of eligibleSet) {
        const video = item.video;
        if (!video) continue;
        if (!video.classList.contains('gpu-video-node')) {
            video.classList.add('gpu-video-node');
        }
        if (video.parentNode !== layer) {
            layer.appendChild(video);
        }
        const x = Number.isFinite(item.x) ? item.x : 0;
        const y = Number.isFinite(item.y) ? item.y : 0;
        const w = Math.max(1, Number.isFinite(item.width) ? item.width : 0);
        const h = Math.max(1, Number.isFinite(item.height) ? item.height : 0);
        const rot = item.rotation || 0;
        const sx = item.scaleX || 1;
        const sy = item.scaleY || 1;
        const op = item.opacity ?? 1;
        const transformStr = `translate3d(${x}px, ${y}px, 0) rotate(${rot}rad) scale(${sx}, ${sy})`;
        const styleSig = `${w}|${h}|${op}|${transformStr}`;
        if (video._lastGpuStyle !== styleSig) {
            video._lastGpuStyle = styleSig;
            video.style.visibility = 'visible';
            video.style.width = `${w}px`;
            video.style.height = `${h}px`;
            video.style.opacity = String(op);
            video.style.transform = transformStr;
        } else if (video.style.visibility !== 'visible') {
            video.style.visibility = 'visible';
        }
        item._inGpuVideoLayer = true;
        video._inGpuVideoLayer = true;
        _gpuVideoItems.add(item);
    }
}

function _drawSingleItem(targetCtx, e, viewport, selectedSet, exporting, zoom, navigating) {
    if (!e || isItemHidden(e)) return;
    let saved = false;
    try {
        targetCtx.save();
        saved = true;
        targetCtx.globalAlpha = e.opacity ?? 1;
        if (e.blendMode && e.blendMode !== 'normal') {
            targetCtx.globalCompositeOperation = mapBlendModeToCanvasOp(e.blendMode);
        }

        if (state.showDropShadow && !navigating && selectedSet.has(e)) {
            targetCtx.shadowColor = 'rgba(0, 0, 0, 0.4)';
            targetCtx.shadowBlur = Math.min(18, 15 / zoom);
            targetCtx.shadowOffsetX = 4 / zoom;
            targetCtx.shadowOffsetY = 4 / zoom;
        }

        if (e.type === 'image') drawImageItem(targetCtx, e);
        else if (e.type === 'video') drawVideoItem(targetCtx, e);
        else if (e.type === 'arrow') drawArrow(targetCtx, e);
        else if (e.type === 'text') drawTextItem(targetCtx, e);
        else if (e.type === 'box') drawBoxItem(targetCtx, e);
        else if (e.type === 'circle') drawCircleItem(targetCtx, e);
        else if (e.type === 'measure') drawMeasureItem(targetCtx, e);
        else if (e.type === 'stroke') drawStrokeItem(targetCtx, e);
        else if (e.type === 'grid') drawGridItem(targetCtx, e);
        else if (e.type === 'group') drawGroupItem(targetCtx, e);
        else if (e.type === 'comment') drawCommentItem(targetCtx, e);
        else if (e.type === 'link') drawLinkItem(targetCtx, e);
        else if (e.type === 'textList') drawTextListItem(targetCtx, e);
        else if (e.type === 'counter') drawCounterItem(targetCtx, e);
        else if (e.type === 'reroute') drawRerouteItem(targetCtx, e);
        else if (e.type === 'connector') drawConnectorItem(e, targetCtx, viewport);
        else if (e.type === 'frame') drawFrameItem(targetCtx, e);
        else if (e.type === 'portal') drawPortalItem(targetCtx, e);
        else if (e.type === 'table') drawTableItem(targetCtx, e);
        else if (e.type === 'pdf') drawPdfItem(targetCtx, e);
        else if (e.type === 'audio') drawAudioItem(targetCtx, e);
        else if (e.type === 'genNode') {
            if (exporting || !isLiveCanvasCtx(targetCtx) || zoom < 0.25) {
                if (typeof window !== 'undefined' && window.ComfyGenNodeManager) {
                    window.ComfyGenNodeManager.drawGenNodeOnCanvas(targetCtx, e);
                }
            }
        } else if (e.type === 'moodtone') {
            if (exporting || !isLiveCanvasCtx(targetCtx) || zoom < 0.25) {
                if (typeof window !== 'undefined' && window.MoodtoneNodeManager) {
                    window.MoodtoneNodeManager.drawMoodtoneOnCanvas(targetCtx, e);
                }
            }
        }

        targetCtx.restore();
        saved = false;
    } catch (err) {
        console.error('Error drawing item:', e, err);
        if (saved) targetCtx.restore();
    }
}

function _drawVideoLabelOverlay(targetCtx, item, zoom) {
    if (!item || item.label == null || item.label === '') return;
    targetCtx.save();
    try {
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        targetCtx.translate(centerX, centerY);
        targetCtx.rotate(item.rotation || 0);
        targetCtx.scale(item.scaleX || 1, item.scaleY || 1);
        targetCtx.globalAlpha = item.opacity ?? 1;

        const labelText = String(item.label);
        targetCtx.font = `bold ${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
        const textMetrics = targetCtx.measureText(labelText);
        const padding = 6 / zoom;
        const labelWidth = textMetrics.width + padding * 2;
        const labelHeight = 20 / zoom;
        const labelX = -item.width / 2 + 10 / zoom;
        const labelY = -item.height / 2 + 10 / zoom;

        targetCtx.fillStyle = state.accentColor;
        targetCtx.fillRect(labelX, labelY, labelWidth, labelHeight);

        targetCtx.fillStyle = contrastInk(state.accentColor);
        targetCtx.textAlign = 'left';
        targetCtx.textBaseline = 'middle';
        targetCtx.fillText(labelText, labelX + padding, labelY + labelHeight / 2);
    } finally {
        targetCtx.restore();
    }
}

export function drawCropOverlayGhost(targetCtx, item, zoom = 1) {
    if (!targetCtx || !item || item.type !== 'image' || !item.img) return;
    const z = Math.max(0.05, Number(zoom) || 1);
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const sx = Number(item.scaleX) || 1;
    const sy = Number(item.scaleY) || 1;
    if (w <= 0 || h <= 0) return;

    const crop = item.crop || { x: 0, y: 0, w: 1, h: 1 };
    const cx = Math.max(0, Math.min(0.99, Number(crop.x) || 0));
    const cy = Math.max(0, Math.min(0.99, Number(crop.y) || 0));
    const cw = Math.max(0.01, Math.min(1 - cx, Number(crop.w) > 0 ? Number(crop.w) : 1));
    const ch = Math.max(0.01, Math.min(1 - cy, Number(crop.h) > 0 ? Number(crop.h) : 1));

    const ew = w * Math.abs(sx);
    const eh = h * Math.abs(sy);
    const hw = ew / 2;
    const hh = eh / 2;

    let drawable = item.img;
    let nw = item.img.naturalWidth || item.img.width || 0;
    let nh = item.img.naturalHeight || item.img.height || 0;
    if (nw > 0 && nh > 0) {
        const dpr = (state.canvasDpr && Number.isFinite(state.canvasDpr)) ? state.canvasDpr : 1;
        const best = getBestImageDrawable(item, Math.abs(ew * z), Math.abs(eh * z), dpr, requestUpdate);
        if (best && best.drawable && best.width > 0 && best.height > 0) {
            drawable = best.drawable;
            nw = best.width;
            nh = best.height;
        }
    }

    targetCtx.save();
    try {
        targetCtx.translate((Number(item.x) || 0) + w / 2, (Number(item.y) || 0) + h / 2);
        targetCtx.rotate(Number(item.rotation) || 0);

        if (drawable && ((drawable.complete === undefined || drawable.complete) && (drawable.naturalWidth > 0 || drawable.width > 0))) {
            targetCtx.save();
            try {
                targetCtx.scale(sx, sy);
                const fullW = w / cw;
                const fullH = h / ch;
                const fullX = -w / 2 - cx * fullW;
                const fullY = -h / 2 - cy * fullH;

                targetCtx.globalAlpha = 0.30 * (item.opacity ?? 1);
                targetCtx.drawImage(drawable, fullX, fullY, fullW, fullH);

                targetCtx.beginPath();
                targetCtx.rect(-w / 2, -h / 2, w, h);
                targetCtx.clip();
                targetCtx.globalAlpha = item.opacity ?? 1;
                targetCtx.drawImage(drawable, fullX, fullY, fullW, fullH);
            } catch (_) {
                // Fallback if drawable is temporarily unavailable
            } finally {
                targetCtx.restore();
            }
        }

        targetCtx.strokeStyle = '#D4A359';
        targetCtx.lineWidth = 2 / z;
        targetCtx.strokeRect(-hw, -hh, ew, eh);

        targetCtx.strokeStyle = 'rgba(244, 241, 234, 0.45)';
        targetCtx.lineWidth = 1 / z;
        targetCtx.beginPath();
        targetCtx.moveTo(-hw + ew / 3, -hh);
        targetCtx.lineTo(-hw + ew / 3, hh);
        targetCtx.moveTo(-hw + (ew * 2) / 3, -hh);
        targetCtx.lineTo(-hw + (ew * 2) / 3, hh);
        targetCtx.moveTo(-hw, -hh + eh / 3);
        targetCtx.lineTo(hw, -hh + eh / 3);
        targetCtx.moveTo(-hw, -hh + (eh * 2) / 3);
        targetCtx.lineTo(hw, -hh + (eh * 2) / 3);
        targetCtx.stroke();

        if (state.editingCropItem === item) {
            const cSize = 10 / z;
            const cHalf = cSize / 2;
            const corners = [
                { id: 'nw', x: -hw, y: -hh },
                { id: 'ne', x: hw, y: -hh },
                { id: 'sw', x: -hw, y: hh },
                { id: 'se', x: hw, y: hh },
            ];
            for (let i = 0; i < corners.length; i++) {
                const c = corners[i];
                targetCtx.fillStyle = state.hoveredCropHandle === c.id ? '#D4A359' : '#F4F1EA';
                targetCtx.strokeStyle = '#24201B';
                targetCtx.lineWidth = 1.5 / z;
                targetCtx.fillRect(c.x - cHalf, c.y - cHalf, cSize, cSize);
                targetCtx.strokeRect(c.x - cHalf, c.y - cHalf, cSize, cSize);
            }
            const barLenX = Math.max(10 / z, Math.min(28 / z, hw * 0.55)) * 2;
            const barLenY = Math.max(10 / z, Math.min(28 / z, hh * 0.55)) * 2;
            const barThick = 4 / z;
            const sides = [
                { id: 'n', x: -barLenX / 2, y: -hh - barThick / 2, bw: barLenX, bh: barThick },
                { id: 's', x: -barLenX / 2, y: hh - barThick / 2, bw: barLenX, bh: barThick },
                { id: 'w', x: -hw - barThick / 2, y: -barLenY / 2, bw: barThick, bh: barLenY },
                { id: 'e', x: hw - barThick / 2, y: -barLenY / 2, bw: barThick, bh: barLenY },
            ];
            for (let i = 0; i < sides.length; i++) {
                const s = sides[i];
                targetCtx.fillStyle = state.hoveredCropHandle === s.id ? '#D4A359' : '#F4F1EA';
                targetCtx.strokeStyle = '#24201B';
                targetCtx.lineWidth = 1 / z;
                targetCtx.fillRect(s.x, s.y, s.bw, s.bh);
                targetCtx.strokeRect(s.x, s.y, s.bw, s.bh);
            }
        }
    } finally {
        targetCtx.restore();
    }
}

export function drawSnapGuides(targetCtx, guides, zoom = 1) {
    if (!targetCtx || !Array.isArray(guides) || guides.length === 0) return;
    const z = Math.max(0.05, Number(zoom) || 1);
    targetCtx.save();
    try {
        for (let i = 0; i < guides.length; i++) {
            const g = guides[i];
            if (!g || typeof g !== 'object') continue;
            if (g.type === 'line') {
                const ext = 10 / z;
                targetCtx.strokeStyle = '#E85D5D';
                targetCtx.lineWidth = 1.25 / z;
                targetCtx.setLineDash([]);
                targetCtx.beginPath();
                if (g.axis === 'x') {
                    targetCtx.moveTo(g.pos, g.start - ext);
                    targetCtx.lineTo(g.pos, g.end + ext);
                } else {
                    targetCtx.moveTo(g.start - ext, g.pos);
                    targetCtx.lineTo(g.end + ext, g.pos);
                }
                targetCtx.stroke();

                if (Array.isArray(g.points)) {
                    const r = 3.5 / z;
                    targetCtx.beginPath();
                    for (let pi = 0; pi < g.points.length; pi++) {
                        const pt = g.points[pi];
                        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
                        targetCtx.moveTo(pt.x - r, pt.y - r);
                        targetCtx.lineTo(pt.x + r, pt.y + r);
                        targetCtx.moveTo(pt.x - r, pt.y + r);
                        targetCtx.lineTo(pt.x + r, pt.y - r);
                    }
                    targetCtx.stroke();
                }
            } else if (g.type === 'gap') {
                const serif = 5 / z;
                targetCtx.strokeStyle = '#D4A359';
                targetCtx.lineWidth = 1.25 / z;
                targetCtx.setLineDash([]);
                targetCtx.beginPath();
                let midX = 0;
                let midY = 0;
                if (g.axis === 'x') {
                    targetCtx.moveTo(g.start, g.crossPos);
                    targetCtx.lineTo(g.end, g.crossPos);
                    targetCtx.moveTo(g.start, g.crossPos - serif);
                    targetCtx.lineTo(g.start, g.crossPos + serif);
                    targetCtx.moveTo(g.end, g.crossPos - serif);
                    targetCtx.lineTo(g.end, g.crossPos + serif);
                    midX = (g.start + g.end) / 2;
                    midY = g.crossPos;
                } else {
                    targetCtx.moveTo(g.crossPos, g.start);
                    targetCtx.lineTo(g.crossPos, g.end);
                    targetCtx.moveTo(g.crossPos - serif, g.start);
                    targetCtx.lineTo(g.crossPos + serif, g.start);
                    targetCtx.moveTo(g.crossPos - serif, g.end);
                    targetCtx.lineTo(g.crossPos + serif, g.end);
                    midX = g.crossPos;
                    midY = (g.start + g.end) / 2;
                }
                targetCtx.stroke();

                if (Number.isFinite(g.gap)) {
                    const label = `${Math.round(g.gap)}px`;
                    const fs = 10 / z;
                    targetCtx.font = `600 ${fs}px 'JetBrains Mono', monospace`;
                    const tw = targetCtx.measureText(label).width;
                    const padX = 5 / z;
                    const bw = tw + padX * 2;
                    const bh = 16 / z;
                    targetCtx.fillStyle = '#24201B';
                    targetCtx.fillRect(midX - bw / 2, midY - bh / 2, bw, bh);
                    targetCtx.strokeStyle = '#D4A359';
                    targetCtx.lineWidth = 1 / z;
                    targetCtx.strokeRect(midX - bw / 2, midY - bh / 2, bw, bh);
                    targetCtx.fillStyle = '#F4F1EA';
                    targetCtx.textAlign = 'center';
                    targetCtx.textBaseline = 'middle';
                    targetCtx.fillText(label, midX, midY);
                }
            } else if (g.type === 'axis') {
                targetCtx.strokeStyle = 'rgba(212, 163, 89, 0.72)';
                targetCtx.lineWidth = 1.25 / z;
                targetCtx.setLineDash([4 / z, 4 / z]);
                targetCtx.beginPath();
                if (Number.isFinite(g.x1) && Number.isFinite(g.y1) && Number.isFinite(g.x2) && Number.isFinite(g.y2)) {
                    targetCtx.moveTo(g.x1, g.y1);
                    targetCtx.lineTo(g.x2, g.y2);
                } else if (g.axis === 'x') {
                    targetCtx.moveTo(g.start, g.pos);
                    targetCtx.lineTo(g.end, g.pos);
                } else {
                    targetCtx.moveTo(g.pos, g.start);
                    targetCtx.lineTo(g.pos, g.end);
                }
                targetCtx.stroke();
                targetCtx.setLineDash([]);
            }
        }
    } finally {
        targetCtx.restore();
    }
}

function _drawHoveredPortsAndSelection(targetCtx, zoom) {
    const cropGhostItem = state.editingCropItem || (state.isCroppingEdge ? state.selectedItems[0] : null);
    if (cropGhostItem && cropGhostItem.type === 'image' && !isItemHidden(cropGhostItem)) {
        drawCropOverlayGhost(targetCtx, cropGhostItem, zoom);
    }

    state.selectedItems.forEach((e) => {
        if (e === cropGhostItem && state.editingCropItem === e) return;
        if (!isItemHidden(e)) drawSelection(e, targetCtx);
    });

    if (state.isDraggingConnector && state.tempConnector) {
        drawConnectorItem(state.tempConnector, targetCtx);
    }

    if (state.hoveredItem && (!state.isDragging || state.isDraggingConnector)) {
        if (state.hoveredItem.type !== 'genNode' && !_isImageInCropBarMode(state.hoveredItem)) {
            const ports = getItemPorts(state.hoveredItem);
            ports.forEach((p) => {
                targetCtx.beginPath();
                targetCtx.arc(p.x, p.y, 6 / zoom, 0, Math.PI * 2);
                targetCtx.fillStyle = state.canvasBackgroundColor;
                targetCtx.fill();
                targetCtx.lineWidth = 2 / zoom;
                targetCtx.strokeStyle = state.accentColor;
                targetCtx.stroke();
            });
        }
    }

    if (state.hoveredPort && !_isImageInCropBarMode(state.hoveredPort.item)) {
        if (state.hoveredPort.item && state.hoveredPort.item.type === 'genNode') {
            const size = 12 / zoom;
            targetCtx.beginPath();
            targetCtx.rect(state.hoveredPort.x - size / 2, state.hoveredPort.y - size / 2, size, size);
            targetCtx.fillStyle = state.accentColor;
            targetCtx.fill();
        } else {
            targetCtx.beginPath();
            targetCtx.arc(state.hoveredPort.x, state.hoveredPort.y, 8 / zoom, 0, Math.PI * 2);
            targetCtx.fillStyle = state.accentColor;
            targetCtx.fill();
        }
    }

    if (state.isSelectingBox) drawSelectionBox(targetCtx);

    if (Array.isArray(state.activeSnapGuides) && state.activeSnapGuides.length > 0) {
        drawSnapGuides(targetCtx, state.activeSnapGuides, zoom);
    }
}

export function drawLaserOverlay(precomputed = null) {
    const activeProj = state.projects.find((e) => e.id === state.activeProjectId);
    const laserCanvas = _laserCanvasEl();
    const lctx = _laserCtx();
    if (!laserCanvas || !lctx) return;
    if (!state.activeProjectId || !activeProj || activeProj.type !== 'moodinfinite') {
        lctx.setTransform(1, 0, 0, 1, 0, 0);
        lctx.clearRect(0, 0, laserCanvas.width, laserCanvas.height);
        return;
    }

    const canvas = _canvasEl();
    const view = precomputed || (canvas ? getCanvasViewSize(canvas) : { width: laserCanvas.width, height: laserCanvas.height, dpr: state.canvasDpr || 1 });
    const viewW = precomputed ? precomputed.viewW : (view.width || laserCanvas.clientWidth || laserCanvas.width);
    const viewH = precomputed ? precomputed.viewH : (view.height || laserCanvas.clientHeight || laserCanvas.height);
    const dpr = precomputed ? precomputed.dpr : (view.dpr || 1);
    const zoom = precomputed ? precomputed.zoom : ((state.cameraZoom === 0 || isNaN(state.cameraZoom)) ? 1 : state.cameraZoom);

    const targetW = Math.round(viewW * dpr);
    const targetH = Math.round(viewH * dpr);
    if (targetW > 0 && targetH > 0 && (laserCanvas.width !== targetW || laserCanvas.height !== targetH)) {
        laserCanvas.width = targetW;
        laserCanvas.height = targetH;
    }

    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.clearRect(0, 0, viewW, viewH);
    lctx.save();
    try {
        lctx.setLineDash([]);
        lctx.translate(viewW / 2, viewH / 2);
        lctx.scale(zoom, zoom);
        lctx.translate(-viewW / 2 + state.cameraOffset.x, -viewH / 2 + state.cameraOffset.y);
        LaserManager.draw(lctx, 'canvas', zoom);
    } finally {
        lctx.restore();
    }
}

export function drawOverlay(precomputed = null) {
    const activeProj = state.projects.find((e) => e.id === state.activeProjectId);
    const overlayCanvas = _overlayCanvasEl();
    const octx = _overlayCtx();
    if (!overlayCanvas || !octx) {
        drawLaserOverlay(precomputed);
        return;
    }
    if (!state.activeProjectId || !activeProj || activeProj.type !== 'moodinfinite') {
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        drawLaserOverlay(precomputed);
        return;
    }

    const canvas = _canvasEl();
    const view = precomputed || (canvas ? getCanvasViewSize(canvas) : { width: overlayCanvas.width, height: overlayCanvas.height, dpr: state.canvasDpr || 1 });
    const viewW = precomputed ? precomputed.viewW : (view.width || overlayCanvas.clientWidth || overlayCanvas.width);
    const viewH = precomputed ? precomputed.viewH : (view.height || overlayCanvas.clientHeight || overlayCanvas.height);
    const dpr = precomputed ? precomputed.dpr : (view.dpr || 1);
    const zoom = precomputed ? precomputed.zoom : ((state.cameraZoom === 0 || isNaN(state.cameraZoom)) ? 1 : state.cameraZoom);
    const exporting = precomputed ? precomputed.exporting : _isExportInProgress();

    const targetW = Math.round(viewW * dpr);
    const targetH = Math.round(viewH * dpr);
    if (targetW > 0 && targetH > 0 && (overlayCanvas.width !== targetW || overlayCanvas.height !== targetH)) {
        overlayCanvas.width = targetW;
        overlayCanvas.height = targetH;
    }

    let viewport = precomputed && precomputed.viewport;
    if (!viewport) {
        const padding = 50 / zoom;
        const vStart = screenToWorld({ x: -padding, y: -padding });
        const vEnd = screenToWorld({ x: viewW + padding, y: viewH + padding });
        viewport = {
            minX: (vStart && vEnd) ? Math.min(vStart.x, vEnd.x) : -1e9,
            minY: (vStart && vEnd) ? Math.min(vStart.y, vEnd.y) : -1e9,
            maxX: (vStart && vEnd) ? Math.max(vStart.x, vEnd.x) : 1e9,
            maxY: (vStart && vEnd) ? Math.max(vStart.y, vEnd.y) : 1e9,
        };
    }

    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, viewW, viewH);
    octx.save();
    try {
        octx.setLineDash([]);
        octx.translate(viewW / 2, viewH / 2);
        octx.scale(zoom, zoom);
        octx.translate(-viewW / 2 + state.cameraOffset.x, -viewH / 2 + state.cameraOffset.y);

        const activeSet = state._activeOverlayItems;
        const navigating = isCanvasNavigating();
        const selectedSet = (activeSet && activeSet.size > 0) || state.hoveredConnector
            ? new Set(state.selectedItems)
            : null;

        if (activeSet && activeSet.size > 0) {
            const activeFrames = [];
            const activeBody = [];
            const activeConnectors = [];
            const activeLinks = [];
            const activeComments = [];

            for (const item of activeSet) {
                if (!item || isItemHidden(item)) continue;
                if (item.type === 'frame') activeFrames.push(item);
                else if (item.type === 'connector') activeConnectors.push(item);
                else if (item.type === 'link') activeLinks.push(item);
                else if (item.type === 'comment') activeComments.push(item);
                else activeBody.push(item);
            }

            for (let i = 0; i < activeFrames.length; i++) _drawSingleItem(octx, activeFrames[i], viewport, selectedSet, exporting, zoom, navigating);
            for (let i = 0; i < activeBody.length; i++) _drawSingleItem(octx, activeBody[i], viewport, selectedSet, exporting, zoom, navigating);
            for (let i = 0; i < activeConnectors.length; i++) _drawSingleItem(octx, activeConnectors[i], viewport, selectedSet, exporting, zoom, navigating);
            for (let i = 0; i < activeLinks.length; i++) _drawSingleItem(octx, activeLinks[i], viewport, selectedSet, exporting, zoom, navigating);
            for (let i = 0; i < activeComments.length; i++) _drawSingleItem(octx, activeComments[i], viewport, selectedSet, exporting, zoom, navigating);
        }

        if (_gpuVideoItems.size > 0) {
            for (const vidItem of _gpuVideoItems) {
                if (!vidItem || isItemHidden(vidItem) || (activeSet && activeSet.has(vidItem))) continue;
                _drawVideoLabelOverlay(octx, vidItem, zoom);
            }
        }

        if (state.hoveredConnector && !isItemHidden(state.hoveredConnector) && !(activeSet && activeSet.has(state.hoveredConnector))) {
            drawConnectorItem(state.hoveredConnector, octx, viewport);
        }

        _drawHoveredPortsAndSelection(octx, zoom);
    } finally {
        octx.restore();
    }
    drawLaserOverlay({ viewW, viewH, dpr, zoom });
}

// ── Main Render Frame ───────────────────────────────────────────────────────

export function draw(options) {
    const videoTickOnly = Boolean(options && options.videoTickOnly);
    const activeProj = state.projects.find((e) => e.id === state.activeProjectId);
    if (!state.activeProjectId || !activeProj || activeProj.type !== 'moodinfinite') {
        _clearGpuVideoLayer();
        _invokeHookOrWindow('syncGenMetaSearchVisibility');
        return;
    }

    const canvas = _canvasEl();
    const ctx = _liveCtx();
    if (!canvas || !ctx) return;

    const zoom = (state.cameraZoom === 0 || isNaN(state.cameraZoom)) ? 1 : state.cameraZoom;
    if (state.cameraZoom !== zoom) state.cameraZoom = zoom;

    if (typeof window !== 'undefined') {
        const desiredDpr = Math.max(1, Math.min(2, Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1));
        if (desiredDpr !== state.canvasDpr) {
            resizeCanvas();
        }
    }

    const { width: viewW, height: viewH, dpr } = getCanvasViewSize(canvas);
    const padding = 50 / zoom;
    const vStart = screenToWorld({ x: -padding, y: -padding });
    const vEnd = screenToWorld({ x: viewW + padding, y: viewH + padding });
    const viewport = {
        minX: (vStart && vEnd) ? Math.min(vStart.x, vEnd.x) : -1e9,
        minY: (vStart && vEnd) ? Math.min(vStart.y, vEnd.y) : -1e9,
        maxX: (vStart && vEnd) ? Math.max(vStart.x, vEnd.x) : 1e9,
        maxY: (vStart && vEnd) ? Math.max(vStart.y, vEnd.y) : 1e9,
    };

    const navigating = isCanvasNavigating();
    const activeSet = state._activeOverlayItems;
    const selectedSet = new Set(state.selectedItems);
    const exporting = _isExportInProgress();

    syncSpatialIndex();
    const frameItems = spatialIndex.getFrames();
    const visibleCandidates = spatialIndex.queryRect(viewport.minX, viewport.minY, viewport.maxX, viewport.maxY);
    const connectorItems = spatialIndex.getConnectors();

    const visibleDrawList = [];
    const visibleVideos = [];
    const visibleVideoOrGroupSet = new Set();

    for (let i = 0; i < visibleCandidates.length; i++) {
        const e = visibleCandidates[i];
        if (!e || isItemHidden(e) || e.type === 'frame') continue;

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
                    captureVideoFrameCache(e);
                    e.video.pause();
                }
                e.video._playPending = false;
                if (!e._offscreenSince) e._offscreenSince = _nowMs();
                scheduleVideoMaintenance();
            } else if (e.type === 'group' && Array.isArray(e.items)) {
                pauseVideosInList(e.items);
                scheduleVideoMaintenance();
            }
            continue;
        }

        if (e.type === 'video' || (e.type === 'group' && Array.isArray(e.items))) {
            visibleVideoOrGroupSet.add(e);
        }

        if (e.type === 'video') {
            if (e.video) {
                e._offscreenSince = 0;
                if (zoom < 0.15) {
                    if (!e.video.paused) {
                        captureVideoFrameCache(e);
                        e.video.pause();
                    }
                    e.video._playPending = false;
                } else if (!e.video.src && !e.video.srcObject) {
                    if (navigating) {
                        scheduleVideoMaintenance();
                    } else {
                        ensureVideoSrc(e);
                    }
                } else if (e.video.paused && e.isPlaying && !e.video._playPending) {
                    if (navigating) {
                        scheduleVideoMaintenance();
                    } else {
                        e.video._playPending = true;
                        e.video.play().then(() => {
                            e.video._playPending = false;
                            registerVideoFrameCallback(e.video);
                        }).catch(() => {
                            e.video._playPending = false;
                        });
                    }
                }
            }
            visibleVideos.push(e);
        }

        if (!(activeSet && activeSet.has(e))) {
            visibleDrawList.push(e);
        }
    }

    const allVideoItems = spatialIndex.getVideos();
    for (let i = 0; i < allVideoItems.length; i++) {
        const vItem = allVideoItems[i];
        if (!vItem || visibleVideoOrGroupSet.has(vItem)) continue;
        if (vItem.type === 'video' && vItem.video) {
            if (!vItem.video.paused) {
                captureVideoFrameCache(vItem);
                vItem.video.pause();
            }
            vItem.video._playPending = false;
            if (!vItem._offscreenSince) vItem._offscreenSince = _nowMs();
            scheduleVideoMaintenance();
        } else if (vItem.type === 'group' && Array.isArray(vItem.items)) {
            pauseVideosInList(vItem.items);
            scheduleVideoMaintenance();
        }
    }

    syncWorldDomCamera(viewW, viewH, zoom);
    syncVideoGpuLayer(visibleVideos, viewport, zoom, exporting, activeSet);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);
    ctx.save();
    let hasOverlayCanvas = false;
    try {
        ctx.setLineDash([]);
        ctx.translate(viewW / 2, viewH / 2);
        ctx.scale(zoom, zoom);
        ctx.translate(-viewW / 2 + state.cameraOffset.x, -viewH / 2 + state.cameraOffset.y);
        if (state.showGrid) drawGrid(ctx);

        for (let i = 0; i < frameItems.length; i++) {
            const e = frameItems[i];
            if (!e || isItemHidden(e) || (activeSet && activeSet.has(e))) continue;
            const canUseCachedBox = e._cachedBox && !e._isDirty;
            const box = canUseCachedBox ? e._cachedBox : getItemBoundingBox(e);
            if (box.x + box.width < viewport.minX || box.x > viewport.maxX ||
                box.y + box.height < viewport.minY || box.y > viewport.maxY) {
                continue;
            }
            _drawSingleItem(ctx, e, viewport, selectedSet, exporting, zoom, navigating);
        }

        const laterLinks = [];
        const laterComments = [];
        for (let i = 0; i < visibleDrawList.length; i++) {
            const e = visibleDrawList[i];
            if (e.type === 'link') laterLinks.push(e);
            else if (e.type === 'comment') laterComments.push(e);
            else _drawSingleItem(ctx, e, viewport, selectedSet, exporting, zoom, navigating);
        }
        for (let i = 0; i < connectorItems.length; i++) {
            const e = connectorItems[i];
            if (!e || isItemHidden(e) || (activeSet && activeSet.has(e))) continue;
            _drawSingleItem(ctx, e, viewport, selectedSet, exporting, zoom, navigating);
        }
        for (let i = 0; i < laterLinks.length; i++) _drawSingleItem(ctx, laterLinks[i], viewport, selectedSet, exporting, zoom, navigating);
        for (let i = 0; i < laterComments.length; i++) _drawSingleItem(ctx, laterComments[i], viewport, selectedSet, exporting, zoom, navigating);

        hasOverlayCanvas = Boolean(_overlayCanvasEl() && _overlayCtx());
        if (!hasOverlayCanvas) {
            _drawHoveredPortsAndSelection(ctx, zoom);
        }

        if (!videoTickOnly && state.selectedItems.length > 0 && dom.selectionToolbar && dom.selectionToolbar.style.display === 'flex') {
            _invokeHookOrWindow('updateToolbarPosition');
        }
    } finally {
        ctx.restore();
    }
    if (hasOverlayCanvas) {
        drawOverlay({ viewport, viewW, viewH, dpr, zoom, exporting });
    }
    if (!videoTickOnly) {
        syncCanvasChrome();
        if (typeof window !== 'undefined' && window.LayersFramesManager && typeof window.LayersFramesManager.syncLayersPanelIfOpen === 'function') {
            window.LayersFramesManager.syncLayersPanelIfOpen();
        }
    }
    const selVid = _invokeHookOrWindow('getSelectedVideoItem');
    if (selVid && !state.isScrubbingVideoSlider && dom.selectionToolbar && dom.selectionToolbar.style.display === 'flex') {
        _invokeHookOrWindow('syncVideoToolbarPlayback', selVid);
    }
}

export function drawSelection(e, targetCtx = null) {
    if (!e || e.type === 'genNode' || e.type === 'moodtone' || e.type === 'connector') return;
    const ctx = targetCtx || _liveCtx();
    if (!ctx) return;
    const zoom = state.cameraZoom || 1;
    if (e.type === 'reroute') {
        ctx.save();
        try {
            ctx.strokeStyle = state.accentColor;
            ctx.lineWidth = 2 / zoom;
            ctx.beginPath();
            ctx.arc(e.x, e.y, 12 / zoom, 0, Math.PI * 2);
            ctx.stroke();
        } finally {
            ctx.restore();
        }
        return;
    }
    if (state.selectedItems.length > 1) {
        drawSelectionOutline(e, ctx);
        return;
    }
    if ((e.type === 'arrow' || e.type === 'measure') && !e.isPinned) {
        const t = 6 / zoom;
        ctx.save();
        try {
            ctx.fillStyle = state.hoveredArrowHandle === 'start' ? '#D4A359' : '#F4F1EA';
            ctx.strokeStyle = '#24201B';
            ctx.lineWidth = 1.5 / zoom;
            ctx.beginPath();
            ctx.arc(e.startX, e.startY, t, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = state.hoveredArrowHandle === 'end' ? '#D4A359' : '#F4F1EA';
            ctx.beginPath();
            ctx.arc(e.endX, e.endY, t, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            if (e.type === 'arrow') {
                const g = getArrowCurveGeometry(e);
                if (g.len >= 24 / zoom) {
                    const d = 5 / zoom;
                    ctx.beginPath();
                    ctx.moveTo(g.midX, g.midY - d);
                    ctx.lineTo(g.midX + d, g.midY);
                    ctx.lineTo(g.midX, g.midY + d);
                    ctx.lineTo(g.midX - d, g.midY);
                    ctx.closePath();
                    ctx.fillStyle = state.hoveredArrowHandle === 'bend' ? '#D4A359' : '#24201B';
                    ctx.strokeStyle = state.hoveredArrowHandle === 'bend' ? '#F4F1EA' : '#D4A359';
                    ctx.lineWidth = 1.5 / zoom;
                    ctx.fill();
                    ctx.stroke();
                }
            }
        } finally {
            ctx.restore();
        }
        return;
    }
    if (e.type === 'stroke') {
        if (!state.isDrawing) drawSelectionOutline(e, ctx);
        return;
    }
    const frame = _getItemSelectionFrame(e);
    ctx.save();
    try {
        ctx.translate(frame.cx, frame.cy);
        ctx.rotate(frame.rot);
        ctx.strokeStyle = state.accentColor;
        ctx.lineWidth = 2 / zoom;
        ctx.strokeRect(frame.left, frame.top, frame.width, frame.height);
        if (e.type === 'image' && !e.isPinned && !state.activeGizmo && state.editingCropItem !== e) {
            const hw = frame.width / 2;
            const hh = frame.height / 2;
            if (hw >= 8 && hh >= 8) {
                const barHalfW = Math.max(8 / zoom, Math.min(24 / zoom, hw * 0.45));
                const barHalfH = Math.max(8 / zoom, Math.min(24 / zoom, hh * 0.45));
                const thick = 4 / zoom;
                const bars = [
                    { id: 'n', x: -barHalfW, y: frame.top - thick / 2, w: barHalfW * 2, h: thick },
                    { id: 's', x: -barHalfW, y: frame.bottom - thick / 2, w: barHalfW * 2, h: thick },
                    { id: 'w', x: frame.left - thick / 2, y: -barHalfH, w: thick, h: barHalfH * 2 },
                    { id: 'e', x: frame.right - thick / 2, y: -barHalfH, w: thick, h: barHalfH * 2 },
                ];
                ctx.lineWidth = 1 / zoom;
                ctx.strokeStyle = '#24201B';
                for (let i = 0; i < bars.length; i++) {
                    const b = bars[i];
                    ctx.fillStyle = state.hoveredCropHandle === b.id ? '#D4A359' : '#F4F1EA';
                    ctx.fillRect(b.x, b.y, b.w, b.h);
                    ctx.strokeRect(b.x, b.y, b.w, b.h);
                }
            }
        }
        if (state.activeGizmo && !e.isPinned) {
            const handleColor = invertColor(state.canvasBackgroundColor);
            const radius = 8 / zoom;
            ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
            ctx.shadowBlur = Math.min(8, 4 / zoom);
            ctx.fillStyle = handleColor;
            ctx.strokeStyle = handleColor;
            if (state.activeGizmo === 'scale') {
                ctx.beginPath();
                ctx.arc(frame.right, frame.bottom, radius, 0, Math.PI * 2);
                ctx.fill();
                if (state.hoveredGizmo === 'scale') {
                    ctx.strokeStyle = state.accentColor;
                    ctx.lineWidth = 2 / zoom;
                    ctx.stroke();
                }
            } else if (state.activeGizmo === 'rotate') {
                const stemTop = frame.top - 20 / zoom;
                ctx.beginPath();
                ctx.moveTo(frame.right, frame.top);
                ctx.lineTo(frame.right, stemTop);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(frame.right, stemTop, radius, 0, Math.PI * 2);
                ctx.fill();
                if (state.hoveredGizmo === 'rotate') {
                    ctx.strokeStyle = state.accentColor;
                    ctx.lineWidth = 2 / zoom;
                    ctx.stroke();
                }
            }
        }
    } finally {
        ctx.restore();
    }
}

export function drawSelectionOutline(e, targetCtx = null) {
    const ctx = targetCtx || _liveCtx();
    if (!ctx) return;
    const zoom = state.cameraZoom || 1;
    ctx.save();
    try {
        const t = getItemBoundingBox(e);
        ctx.strokeStyle = state.accentColor;
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.strokeRect(t.x, t.y, t.width, t.height);
    } finally {
        ctx.restore();
    }
}

export function drawSelectionBox(targetCtx = null) {
    const ctx = targetCtx || _liveCtx();
    if (!ctx) return;
    const zoom = state.cameraZoom || 1;
    ctx.save();
    try {
        ctx.fillStyle = hexToRgba(state.accentColor, 0.1);
        ctx.strokeStyle = state.accentColor;
        ctx.lineWidth = 1 / zoom;
        ctx.setLineDash([]);
        const { x: e, y: t, width: o, height: a } = getNormalizedSelectionBox();
        ctx.fillRect(e, t, o, a);
        ctx.strokeRect(e, t, o, a);
    } finally {
        ctx.restore();
    }
}

export function drawGrid(targetCtx = null) {
    const canvas = _canvasEl();
    const ctx = targetCtx || _liveCtx();
    if (!canvas || !ctx) return;
    const { width: viewW, height: viewH } = getCanvasViewSize(canvas);
    const zoom = state.cameraZoom || 1;
    const e = (0 - viewW / 2) / zoom - state.cameraOffset.x + viewW / 2;
    const t = (0 - viewH / 2) / zoom - state.cameraOffset.y + viewH / 2;
    const o = (viewW - viewW / 2) / zoom - state.cameraOffset.x + viewW / 2;
    const a = (viewH - viewH / 2) / zoom - state.cameraOffset.y + viewH / 2;
    const i = Math.floor(e / state.gridSize) * state.gridSize;
    const r = Math.floor(t / state.gridSize) * state.gridSize;
    ctx.save();
    try {
        ctx.globalAlpha = state.gridOpacity;
        ctx.beginPath();
        ctx.strokeStyle = state.gridColor;
        ctx.lineWidth = 1 / zoom;
        ctx.setLineDash([]);
        for (let s = i; s < o; s += state.gridSize) {
            ctx.moveTo(s, t);
            ctx.lineTo(s, a);
        }
        for (let s = r; s < a; s += state.gridSize) {
            ctx.moveTo(e, s);
            ctx.lineTo(o, s);
        }
        ctx.stroke();
    } finally {
        ctx.restore();
    }
}

// ── Item Renderers ──────────────────────────────────────────────────────────

export function drawArrow(ctx, item) {
    if (!ctx || !item) return;
    const g = getArrowCurveGeometry(item);
    if (g.len < 0.5) return;

    const zoom = getEffectiveZoom(ctx);
    const isLive = isLiveCanvasCtx(ctx) && !_isExportInProgress();
    const effZoom = isLive ? Math.max(0.35, zoom) : 1;
    const baseW = Math.max(1.25, Number(item.strokeWidth) || 2.25);
    const lineWidth = baseW / effZoom;
    const headLength = Math.min(g.len * 0.45, (baseW * 4.8) / effZoom);
    const spread = 0.40;
    const notchDist = headLength * 0.78;

    const tipX = g.ex;
    const tipY = g.ey;
    const rightBaseX = tipX - headLength * Math.cos(g.endAngle - spread);
    const rightBaseY = tipY - headLength * Math.sin(g.endAngle - spread);
    const innerBaseX = tipX - notchDist * Math.cos(g.endAngle);
    const innerBaseY = tipY - notchDist * Math.sin(g.endAngle);
    const leftBaseX = tipX - headLength * Math.cos(g.endAngle + spread);
    const leftBaseY = tipY - headLength * Math.sin(g.endAngle + spread);
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : state.accentColor;

    ctx.save();
    try {
        ctx.strokeStyle = safeColor;
        ctx.fillStyle = safeColor;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        ctx.moveTo(g.sx, g.sy);
        if (Math.abs(g.bend) > 0.5) {
            ctx.quadraticCurveTo(g.cpX, g.cpY, innerBaseX, innerBaseY);
        } else {
            ctx.lineTo(innerBaseX, innerBaseY);
        }
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(rightBaseX, rightBaseY);
        ctx.lineTo(innerBaseX, innerBaseY);
        ctx.lineTo(leftBaseX, leftBaseY);
        ctx.closePath();
        ctx.fill();
    } finally {
        ctx.restore();
    }
}

export function drawTextItem(ctx, item) {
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

        const x = -modelW / 2;
        const y = -modelH / 2;

        ctx.fillStyle = bgColor;
        ctx.fillRect(x, y, renderW, renderH);

        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;

        ctx.fillStyle = displayColor;
        ctx.fillRect(x, y, renderW, 12);

        const isDark = getLuminance(bgColor) < 0.5;
        const textPrimary = isDark ? '#F4F1EA' : '#121110';
        const textSecondary = isDark ? '#B8AFA0' : '#574F45';

        const pX = layout.pX;
        let currY = y + 35;

        if (ganttStatusBadge) {
            ctx.save();
            try {
                ctx.font = "600 10px 'Plus Jakarta Sans', sans-serif";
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

        if (layout.titleLines.length > 0) {
            ctx.fillStyle = textPrimary;
            ctx.font = `bold 24px '${layout.safeFont}', sans-serif`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';

            const titleAlign = item.textAlign || 'left';
            const titleInner = layout.innerW;
            layout.titleLines.forEach((line) => {
                let titleX = x + pX;
                if (titleAlign === 'center' || titleAlign === 'right') {
                    const titleW = ctx.measureText(line).width;
                    titleX = titleAlign === 'right'
                        ? x + pX + Math.max(0, titleInner - titleW)
                        : x + pX + Math.max(0, (titleInner - titleW) / 2);
                }
                ctx.textAlign = 'left';
                ctx.fillText(line, titleX, currY);
                currY += 32;
            });
            currY += 10;
        }

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';

        const bodyAlign = item.textAlign || 'left';
        layout.parsedBodyLines.forEach((parsed) => {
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

export function measureInlineFormattedText(ctx, text, size, fontFamily, forceBold) {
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
    matches.forEach((part) => {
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

export function renderMarkdownLine(ctx, text, x, y, maxWidth, baseSize, fontFamily, primaryColor, secondaryColor, align) {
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
        isBullet = true;
        cleanText = '•  ' + cleanText.substring(2);
    }

    const finalSize = baseSize * lineScale;
    const lineHeight = finalSize * 1.5;
    const bulletIndent = isBullet ? 15 : 0;

    const weightStr = isHeadingBold ? 'bold ' : '';
    const safeFont = fontFamily ? fontFamily.replace(/'/g, '') : 'Nunito';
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

export function drawInlineFormattedText(ctx, text, x, y, size, fontFamily, forceBold, defaultColor) {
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

    matches.forEach((part) => {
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
            color = state.accentColor;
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

export function drawShapeLabel(e, t, maxWidthFactor = 0.84) {
    if (!e || !t || t.text == null || state.currentlyEditingText === t) return;
    const rawText = String(t.text);
    if (!rawText.trim()) return;
    const isFilled = !t.style || t.style === 'fill';
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
    const textColor = isFilled
        ? getDarkMineralInk(safeColor)
        : getDarkMineralInk(state.canvasBackgroundColor);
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
        paragraphs.forEach((p) => {
            if (!p.trim()) {
                lines.push('');
            } else {
                wrapText(e, p, maxW).forEach((l) => lines.push(l));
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

function _realDrawBoxItem(e, t) {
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
        const isLive = isLiveCanvasCtx(e);
        const zoom = isLive ? (state.cameraZoom || 1) : 1;
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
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
        } else if (shape === 'rounded') {
            const aw = Math.abs(w);
            const ah = Math.abs(h);
            const r = Math.min(16, aw / 4, ah / 4);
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
            if (t.shaderFill && t.shaderFill.preset) {
                const shCanvas = getProceduralShaderCanvas(t, Math.abs(w), Math.abs(h), { exporting: _isExportInProgress() });
                if (shCanvas) {
                    e.save();
                    e.clip();
                    e.globalAlpha = (e.globalAlpha ?? 1) * (Number(t.shaderFill.opacity) || 1);
                    e.drawImage(shCanvas, -Math.abs(w) / 2, -Math.abs(h) / 2, Math.abs(w), Math.abs(h));
                    e.restore();
                } else {
                    e.fillStyle = safeColor;
                    e.fill();
                }
            } else {
                e.fillStyle = safeColor;
                e.fill();
            }
        } else {
            if (hasText) {
                e.save();
                try {
                    e.shadowColor = 'transparent';
                    e.fillStyle = hexToRgba(state.canvasBackgroundColor, 0.92);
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

let _drawBoxItemImpl = _realDrawBoxItem;

export function drawBoxItem(...args) {
    return _drawBoxItemImpl.apply(this, args);
}

export function __getDrawBoxItem() {
    return _drawBoxItemImpl;
}

export function __setDrawBoxItem(next) {
    _drawBoxItemImpl = typeof next === 'function' ? next : _realDrawBoxItem;
}

export function drawCircleItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const w = Number(t.width) || 0;
        const h = Number(t.height) || 0;
        const o = (Number(t.x) || 0) + w / 2, a = (Number(t.y) || 0) + h / 2, i = Math.abs(w) / 2, r = Math.abs(h) / 2;
        e.translate(o, a);
        e.rotate(Number(t.rotation) || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        const isLive = isLiveCanvasCtx(e);
        const zoom = isLive ? (state.cameraZoom || 1) : 1;
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
        const hasText = t.text != null && String(t.text).trim().length > 0;
        e.beginPath();
        e.ellipse(0, 0, i, r, 0, 0, Math.PI * 2);
        if (!t.style || t.style === 'fill') {
            if (t.shaderFill && t.shaderFill.preset) {
                const shCanvas = getProceduralShaderCanvas(t, Math.abs(w), Math.abs(h), { exporting: _isExportInProgress() });
                if (shCanvas) {
                    e.save();
                    e.clip();
                    e.globalAlpha = (e.globalAlpha ?? 1) * (Number(t.shaderFill.opacity) || 1);
                    e.drawImage(shCanvas, -i, -r, i * 2, r * 2);
                    e.restore();
                } else {
                    e.fillStyle = safeColor;
                    e.fill();
                }
            } else {
                e.fillStyle = safeColor;
                e.fill();
            }
        } else {
            if (hasText) {
                e.save();
                try {
                    e.shadowColor = 'transparent';
                    e.fillStyle = hexToRgba(state.canvasBackgroundColor, 0.92);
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

export function drawCommentItem(e, t) {
    if (!e || !t) return;
    e.save();
    try {
        const o = t.x + t.width / 2, a = t.y + t.height / 2;
        e.translate(o, a);
        e.rotate(t.rotation || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);
        e.globalAlpha = t.opacity ?? 1;
        e.fillStyle = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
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

export function drawImageItem(ctx, item) {
    if (!ctx || !item || !item.img) return;
    const zoom = getEffectiveZoom(ctx);
    const isLive = isLiveCanvasCtx(ctx) && !_isExportInProgress();
    ctx.save();
    try {
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        ctx.translate(centerX, centerY);
        ctx.rotate(item.rotation || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha = (item.opacity ?? 1) * genMetaDimFactor(item);
        try {
            let drawable = item.img;
            let nw = item.img.naturalWidth || item.img.width || 0;
            let nh = item.img.naturalHeight || item.img.height || 0;
            if (isLive && nw > 0 && nh > 0) {
                const screenW = Math.abs((item.width || 0) * (item.scaleX || 1) * zoom);
                const screenH = Math.abs((item.height || 0) * (item.scaleY || 1) * zoom);
                const dpr = (state.canvasDpr && Number.isFinite(state.canvasDpr)) ? state.canvasDpr : 1;
                const best = getBestImageDrawable(item, screenW, screenH, dpr, requestUpdate);
                if (best && best.drawable && best.width > 0 && best.height > 0) {
                    drawable = best.drawable;
                    nw = best.width;
                    nh = best.height;
                }
            }
            if (hasActiveImageFx(item)) {
                const processed = getProcessedImageDrawable(item, drawable, { exporting: _isExportInProgress() });
                if (processed && processed !== drawable) {
                    drawable = processed;
                    nw = processed.width || nw;
                    nh = processed.height || nh;
                }
            }
            const hasMask = Boolean(item.maskShape && item.maskShape !== 'rect');
            if (hasMask) {
                ctx.save();
                traceClipMaskPath(ctx, -item.width / 2, -item.height / 2, item.width, item.height, item.maskShape, item.maskRadius);
                ctx.clip();
            }
            try {
                const crop = item.crop;
                if (crop && nw > 0 && nh > 0 && Number.isFinite(crop.w) && Number.isFinite(crop.h) && crop.w > 0 && crop.h > 0) {
                    const cx = Math.max(0, Math.min(1, Number(crop.x) || 0));
                    const cy = Math.max(0, Math.min(1, Number(crop.y) || 0));
                    const cw = Math.max(0.01, Math.min(1 - cx, Number(crop.w)));
                    const ch = Math.max(0.01, Math.min(1 - cy, Number(crop.h)));
                    ctx.drawImage(
                        drawable,
                        cx * nw, cy * nh, cw * nw, ch * nh,
                        -item.width / 2, -item.height / 2, item.width, item.height
                    );
                } else {
                    ctx.drawImage(drawable, -item.width / 2, -item.height / 2, item.width, item.height);
                }
            } finally {
                if (hasMask) ctx.restore();
            }
        } catch (_) {
            // Fallback
        }
        if (genMetaQueryActive() && genMetaDimFactor(item) === 1) {
            ctx.globalAlpha = 1;
            ctx.lineWidth = 3 / zoom;
            ctx.strokeStyle = state.accentColor;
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

            ctx.fillStyle = state.accentColor;
            ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

            ctx.fillStyle = contrastInk(state.accentColor);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, labelX + padding, labelY + labelHeight / 2);
        }
    } finally {
        ctx.restore();
    }
}

export function getVideoPlayButtonRadius(item) {
    if (!item) return 0;
    return Math.min(Math.abs(item.width || 0), Math.abs(item.height || 0)) * 0.15;
}

export function isVideoShowingPlayOverlay(item) {
    if (!item || item.type !== 'video' || !item.video) return false;
    if (item.video.readyState >= 2) {
        return Boolean(item.video.paused && !item.video._playPending);
    }
    if (item._hasCachedFrame && item._offscreenCanvas) {
        return !item.isPlaying && !item.video._playPending;
    }
    return false;
}

export function isVideoPlayButtonHit(item, worldPos) {
    if (!isVideoShowingPlayOverlay(item) || !worldPos) return false;
    const btnRadius = getVideoPlayButtonRadius(item);
    if (!(btnRadius > 0)) return false;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const dx = worldPos.x - cx;
    const dy = worldPos.y - cy;
    const rot = -(item.rotation || 0);
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const sx = Math.abs(item.scaleX || 1) || 1;
    const sy = Math.abs(item.scaleY || 1) || 1;
    const rx = (dx * cos - dy * sin) / sx;
    const ry = (dx * sin + dy * cos) / sy;
    return Math.hypot(rx, ry) <= btnRadius;
}

export function drawVideoPlayOverlay(ctx, item) {
    if (!isVideoShowingPlayOverlay(item)) return;
    const zoom = getEffectiveZoom(ctx);
    ctx.fillStyle = 'rgba(18, 17, 16, 0.55)';
    ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);

    const btnRadius = getVideoPlayButtonRadius(item);
    if (!(btnRadius > 0)) return;
    const isHovered = (isLiveCanvasCtx(ctx) && state.hoveredVideoPlayBtn === item);
    ctx.fillStyle = isHovered ? 'rgba(52, 46, 39, 0.94)' : 'rgba(36, 32, 27, 0.85)';
    ctx.strokeStyle = '#D4A359';
    ctx.lineWidth = (isHovered ? 2.5 : 2) / zoom;
    ctx.beginPath();
    ctx.arc(0, 0, btnRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#F4F1EA';
    ctx.beginPath();
    const triSize = btnRadius * 0.4;
    ctx.moveTo(-triSize * 0.3, -triSize * 0.6);
    ctx.lineTo(triSize * 0.7, 0);
    ctx.lineTo(-triSize * 0.3, triSize * 0.6);
    ctx.closePath();
    ctx.fill();
}

export function drawVideoItem(ctx, item) {
    if (!ctx || !item || (!item.video && !item._offscreenCanvas)) return;
    const zoom = getEffectiveZoom(ctx);
    const isLiveCanvas = isLiveCanvasCtx(ctx);
    if (isLiveCanvas && item._inGpuVideoLayer && !_isExportInProgress()) {
        if (ctx.shadowBlur > 0) {
            ctx.save();
            try {
                ctx.translate(item.x + item.width / 2, item.y + item.height / 2);
                ctx.rotate(item.rotation || 0);
                ctx.scale(item.scaleX || 1, item.scaleY || 1);
                ctx.shadowBlur = Math.min(18, ctx.shadowBlur);
                ctx.fillStyle = '#121110';
                ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);
            } finally {
                ctx.restore();
            }
        }
        return;
    }
    ctx.save();
    try {
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        ctx.translate(centerX, centerY);
        ctx.rotate(item.rotation || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha = item.opacity ?? 1;

        if (ctx.shadowBlur > 0) {
            ctx.shadowBlur = Math.min(18, ctx.shadowBlur);
            ctx.fillStyle = '#121110';
            ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);
            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
        }

        const isLoaded = !!(item.video && item.video.readyState >= 2);

        try {
            if (isLoaded) {
                if (!isLiveCanvas) {
                    ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                } else if (item.video.paused) {
                    if (item.video.seeking) {
                        ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                    } else {
                        const curT = item.video.currentTime || 0;
                        if (!item._hasCachedFrame || item._frameCacheTime !== curT) {
                            captureVideoFrameCache(item, 960);
                        }
                        if (item._hasCachedFrame && item._offscreenCanvas) {
                            ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
                        } else {
                            ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                        }
                    }
                } else if (zoom < 0.4) {
                    item._frameCount = (item._frameCount || 0) + 1;
                    const skipFactor = zoom < 0.25 ? 3 : 2;
                    if (item._frameCount % skipFactor === 0 || !item._hasCachedFrame || !item._offscreenCanvas) {
                        captureVideoFrameCache(item, 480);
                    }
                    if (item._hasCachedFrame && item._offscreenCanvas) {
                        ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
                    } else {
                        ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                    }
                } else if (isCanvasNavigating() && item.video._hasFrameCallback) {
                    if (!item._hasCachedFrame || item._cachedFrameSeq !== (item.video._frameSeq || 0)) {
                        captureVideoFrameCache(item, 720);
                    }
                    if (item._hasCachedFrame && item._offscreenCanvas) {
                        ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
                    } else {
                        ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                    }
                } else {
                    ctx.drawImage(item.video, -item.width / 2, -item.height / 2, item.width, item.height);
                }

                drawVideoPlayOverlay(ctx, item);
            } else if (item._offscreenCanvas) {
                ctx.drawImage(item._offscreenCanvas, -item.width / 2, -item.height / 2, item.width, item.height);
                drawVideoPlayOverlay(ctx, item);
            } else {
                ctx.fillStyle = '#121110';
                ctx.fillRect(-item.width / 2, -item.height / 2, item.width, item.height);

                ctx.strokeStyle = '#7A6E60';
                ctx.lineWidth = 1 / zoom;
                ctx.strokeRect(-item.width / 2, -item.height / 2, item.width, item.height);

                const pulseRadius = Math.min(item.width, item.height) * 0.12;
                const time = Date.now() / 1000;
                const pulse = Math.abs(Math.sin(time * 2));

                ctx.fillStyle = `rgba(212, 163, 89, ${0.1 + pulse * 0.15})`;
                ctx.beginPath();
                ctx.arc(0, 0, pulseRadius * (1 + pulse * 0.2), 0, Math.PI * 2);
                ctx.fill();

                ctx.strokeStyle = 'rgba(212, 163, 89, 0.85)';
                ctx.lineWidth = 3 / zoom;
                ctx.beginPath();
                ctx.arc(0, 0, pulseRadius, time * 5, time * 5 + Math.PI * 1.5);
                ctx.stroke();

                ctx.fillStyle = '#B8AFA0';
                ctx.font = `${11 / zoom}px 'Plus Jakarta Sans', sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText('LOADING', 0, pulseRadius + 22 / zoom);

                const noSourceCode = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.NETWORK_NO_SOURCE : 3;
                if (isLiveCanvas && item.video && (item.video.src || item.video.srcObject) && !item.video.error && item.video.networkState !== noSourceCode) {
                    scheduleVideoSpinnerFrame();
                }
            }
        } catch (_) {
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

            ctx.fillStyle = state.accentColor;
            ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

            ctx.fillStyle = contrastInk(state.accentColor);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, labelX + padding, labelY + labelHeight / 2);
        }
    } finally {
        ctx.restore();
    }
}

export function drawMeasureItem(ctx, item) {
    if (!ctx || !item) return;
    const PIXELS_PER_INCH = 96, PIXELS_PER_CM = PIXELS_PER_INCH / 2.54;
    const zoom = getEffectiveZoom(ctx);
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : state.accentColor;
    ctx.save();
    try {
        ctx.strokeStyle = safeColor;
        ctx.fillStyle = safeColor;
        ctx.lineWidth = 1.5 / zoom;
        ctx.lineCap = 'round';

        const x1 = item.startX;
        const y1 = item.startY;
        const x2 = item.endX;
        const y2 = item.endY;

        const dx = x2 - x1;
        const dy = y2 - y1;
        const angle = Math.atan2(dy, dx);
        const lengthPx = Math.hypot(dx, dy);
        const tickLength = 10 / zoom;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.save();
        try {
            ctx.translate(x1, y1);
            ctx.rotate(angle);
            ctx.rotate(-Math.PI * 3 / 4);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tickLength, 0);
            ctx.lineWidth = 2 / zoom;
            ctx.stroke();
        } finally {
            ctx.restore();
        }

        ctx.save();
        try {
            ctx.translate(x2, y2);
            ctx.rotate(angle);
            ctx.rotate(Math.PI * 3 / 4);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tickLength, 0);
            ctx.lineWidth = 2 / zoom;
            ctx.stroke();
        } finally {
            ctx.restore();
        }

        let dist;
        const unitLabel = (typeof item.unit === 'string' && item.unit) ? item.unit : 'px';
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
        ctx.textBaseline = 'bottom';

        ctx.save();
        try {
            ctx.translate(midX, midY);
            let textAngle = angle;
            if (textAngle < -Math.PI / 2 || textAngle > Math.PI / 2) {
                textAngle += Math.PI;
            }
            ctx.rotate(textAngle);
            const textWidth = ctx.measureText(text).width;
            const textHeight = 16 / zoom;
            ctx.fillStyle = state.canvasBackgroundColor;
            ctx.globalAlpha = 0.7;
            ctx.fillRect(-textWidth / 2 - 4 / zoom, -textHeight - 4 / zoom, textWidth + 8 / zoom, textHeight + 4 / zoom);
            ctx.globalAlpha = 1.0;
            ctx.fillStyle = safeColor;
            ctx.fillText(text, 0, -5 / zoom);
        } finally {
            ctx.restore();
        }
    } finally {
        ctx.restore();
    }
}

export function drawGridItem(e, t) {
    if (!e || !t || !t.width || !t.height) return;
    const { rows, cols } = getGridDimensions(t);
    const isLiveCanvas = isLiveCanvasCtx(e);
    const zoom = getEffectiveZoom(e);
    const cellW = t.width / cols;
    const cellH = t.height / rows;
    const absCellW = Math.abs(cellW);
    const absCellH = Math.abs(cellH);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;

    e.save();
    try {
        const o = t.x + t.width / 2;
        const a = t.y + t.height / 2;
        e.translate(o, a);
        e.rotate(t.rotation || 0);
        e.scale(t.scaleX || 1, t.scaleY || 1);

        if (t.cells && typeof t.cells === 'object' && absCellW > 0 && absCellH > 0) {
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const cell = t.cells[`${r},${c}`];
                    if (!cell || !cell.imageId) continue;
                    if (!cell.img && state.globalImageCache[cell.imageId]) {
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

        if (isLiveCanvas) {
            const cellScreenW = absCellW * Math.abs(t.scaleX || 1) * zoom;
            const cellScreenH = absCellH * Math.abs(t.scaleY || 1) * zoom;

            if (state.hoveredGridCell && state.hoveredGridCell.item === t && (state.isTouchGridCellActive || (cellScreenW >= 44 && cellScreenH >= 34))) {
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
                                if (r === state.hoveredGridCell.row && c === state.hoveredGridCell.col) continue;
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

                    const hr = state.hoveredGridCell.row;
                    const hc = state.hoveredGridCell.col;
                    if (hr >= 0 && hr < rows && hc >= 0 && hc < cols) {
                        const hCellX = -t.width / 2 + hc * cellW;
                        const hCellY = -t.height / 2 + hr * cellH;
                        const rx = cellW >= 0 ? hCellX : hCellX + cellW;
                        const ry = cellH >= 0 ? hCellY : hCellY + cellH;
                        const hasImg = !!(t.cells && t.cells[`${hr},${hc}`] && t.cells[`${hr},${hc}`].imageId);
                        e.globalAlpha = 1;
                        e.fillStyle = hasImg ? 'rgba(18, 17, 16, 0.42)' : hexToRgba(state.accentColor, 0.12);
                        e.fillRect(rx, ry, absCellW, absCellH);
                        const inset = Math.min(2 / zoom, absCellW * 0.1, absCellH * 0.1);
                        e.strokeStyle = state.accentColor;
                        e.lineWidth = 2 / zoom;
                        e.strokeRect(rx + inset, ry + inset, absCellW - inset * 2, absCellH - inset * 2);
                    }
                } finally {
                    e.restore();
                }
            }

            if (state.dragOverGridCell && state.dragOverGridCell.item === t) {
                const dr = state.dragOverGridCell.row;
                const dc = state.dragOverGridCell.col;
                if (dr >= 0 && dr < rows && dc >= 0 && dc < cols) {
                    const dCellX = -t.width / 2 + dc * cellW;
                    const dCellY = -t.height / 2 + dr * cellH;
                    const rx = cellW >= 0 ? dCellX : dCellX + cellW;
                    const ry = cellH >= 0 ? dCellY : dCellY + cellH;
                    const inset = Math.min(2 / zoom, absCellW * 0.1, absCellH * 0.1);
                    e.save();
                    try {
                        e.shadowColor = 'transparent';
                        e.fillStyle = hexToRgba(state.accentColor, 0.22);
                        e.fillRect(rx, ry, absCellW, absCellH);
                        e.strokeStyle = state.accentColor;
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

export function drawTextListItem(e, t) {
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
        const isExport = _isExportInProgress() || !isLiveCanvasCtx(e);
        const L = getTextListLayout(t);
        const listItems = Array.isArray(t.items) ? t.items : [];
        const zoom = getEffectiveZoom(e);
        const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
        const titleStr = (t.title != null && t.title !== '') ? String(t.title) : '';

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
        const doneCount = listItems.filter((it) => it && typeof it === 'object' && it.completed).length;
        const totalCount = listItems.length;
        const accentContrastOk = Math.abs(getLuminance(state.accentColor || '#D4A359') - lum) >= 0.18;
        const progressColor = accentContrastOk ? (state.accentColor || textColor) : textColor;

        const placeText = (text, minX, maxRight = contentRight) => {
            if (align !== 'center' && align !== 'right') return minX;
            const tw = e.measureText(String(text)).width;
            if (align === 'right') return Math.max(minX, maxRight - tw);
            return Math.max(minX, (minX + maxRight - tw) / 2);
        };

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
        const isListHovered = !isExport && (state.hoveredTextList === t || state.hoveredItem === t);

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
            const rowHover = !isExport && state.hoveredListControl && state.hoveredListControl.item === t && state.hoveredListControl.rowIndex === idx ? state.hoveredListControl : null;

            if (rowHover) {
                e.save();
                try {
                    e.fillStyle = lum > 0.5 ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.07)';
                    e.fillRect(-w / 2 + 4, itemY, w - 8, L.rowH);
                } finally {
                    e.restore();
                }
            }
            if (!isExport && state.isRearrangingList && state.rearrangingListObj === t && state.rearrangingItemIndex === idx) {
                e.save();
                try {
                    e.fillStyle = progressColor;
                    e.fillRect(contentLeft, itemY, contentRight - contentLeft, Math.max(2, 2 / zoom));
                } finally {
                    e.restore();
                }
            }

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
                        e.globalAlpha = baseAlpha * (isListHovered || state.selectedItems.includes(t) ? 0.65 : 0.35);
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

export function drawStrokeItem(e, t) {
    if (!e || !t || !Array.isArray(t.points) || t.points.length < 1) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;

    if (t.strokeStyle === 'classic') {
        if (t.points.length < 2) return;
        e.save();
        try {
            e.strokeStyle = safeColor;
            e.lineWidth = (Number(t.strokeWidth) || 4) / zoom;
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
        return;
    }

    const pathData = getStrokePathData(t);
    if (!pathData) return;
    e.save();
    try {
        e.fillStyle = safeColor;
        if (pathData.path2D && typeof e.fill === 'function') {
            e.fill(pathData.path2D);
        } else if (Array.isArray(pathData.outline) && pathData.outline.length >= 3) {
            e.beginPath();
            e.moveTo(pathData.outline[0][0], pathData.outline[0][1]);
            for (let i = 1; i < pathData.outline.length; i++) {
                e.lineTo(pathData.outline[i][0], pathData.outline[i][1]);
            }
            e.closePath();
            e.fill();
        }
    } finally {
        e.restore();
    }
}

export function drawConnectorItem(e, renderCtx, viewport = null) {
    if (!e) return;
    const sourceMatch = findItemAndGroupRecursively(e.sourceId, state.items);
    if (!sourceMatch) return;
    const startBox = connectorItemBounds(sourceMatch.item, sourceMatch.group);
    const tgtMatch = e.targetId ? findItemAndGroupRecursively(e.targetId, state.items) : null;
    const rawTgtBox = tgtMatch ? connectorItemBounds(tgtMatch.item, tgtMatch.group) : null;

    const _numCoord = (v, fb) => (v !== null && v !== undefined && typeof v !== 'boolean' && v !== '' && Number.isFinite(Number(v))) ? Number(v) : fb;
    const srcCx = startBox.x + (startBox.width || 0) / 2;
    const srcCy = startBox.y + (startBox.height || 0) / 2;
    const tgtCx = rawTgtBox ? (rawTgtBox.x + (rawTgtBox.width || 0) / 2) : _numCoord(e.endX, srcCx + 100);
    const tgtCy = rawTgtBox ? (rawTgtBox.y + (rawTgtBox.height || 0) / 2) : _numCoord(e.endY, srcCy);
    const dx = tgtCx - srcCx;
    const dy = tgtCy - srcCy;
    const inferredSrcSide = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top');
    const inferredTgtSide = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left' : 'right') : (dy >= 0 ? 'top' : 'bottom');

    let sourceSide = e.sourcePort || inferredSrcSide || 'right';
    const sourcePorts = getItemPorts(sourceMatch.item) || [];
    let sourcePortPos = getGlobalPortPos(sourceMatch.item, sourceSide, sourceMatch.group);
    if (!sourcePortPos && sourcePorts.length > 0) {
        sourceSide = sourcePorts[0].side || sourceSide;
        sourcePortPos = getGlobalPortPos(sourceMatch.item, sourceSide, sourceMatch.group) || sourcePorts[0];
    }
    if (!sourcePortPos) {
        sourcePortPos = { x: srcCx, y: srcCy, side: sourceSide || 'right' };
    }

    let endX = _numCoord(e.endX, sourcePortPos.x), endY = _numCoord(e.endY, sourcePortPos.y);
    let targetPortPos = null;
    let targetSide = e.targetPort || (tgtMatch ? inferredTgtSide : null);

    if (tgtMatch) {
        const targetPorts = getItemPorts(tgtMatch.item) || [];
        targetPortPos = getGlobalPortPos(tgtMatch.item, targetSide, tgtMatch.group);
        if (!targetPortPos && targetPorts.length > 0) {
            targetSide = targetPorts[0].side || targetSide;
            targetPortPos = getGlobalPortPos(tgtMatch.item, targetSide, tgtMatch.group) || targetPorts[0];
        }
        if (!targetPortPos && rawTgtBox) {
            targetPortPos = { x: tgtCx, y: tgtCy, side: targetSide || 'left' };
        }
        if (targetPortPos) {
            endX = targetPortPos.x;
            endY = targetPortPos.y;
            targetSide = targetPortPos.side || targetSide;
        }
    }

    e.computedStartX = sourcePortPos.x;
    e.computedStartY = sourcePortPos.y;
    e.computedEndX = endX;
    e.computedEndY = endY;

    const startDir = connectorPortDirection(sourceSide, sourceMatch.item, sourceMatch.group);
    let endDir;
    let endBox;
    if (targetPortPos && tgtMatch) {
        endDir = connectorPortDirection(targetSide, tgtMatch.item, tgtMatch.group);
        endBox = rawTgtBox || connectorItemBounds(tgtMatch.item, tgtMatch.group);
    } else {
        endDir = inferConnectorApproach({ x: sourcePortPos.x, y: sourcePortPos.y }, { x: endX, y: endY });
        endBox = { x: endX, y: endY, width: 0, height: 0 };
    }

    const cacheKey = `${sourcePortPos.x},${sourcePortPos.y}|${endX},${endY}|${startDir}|${endDir}|${startBox.x},${startBox.y},${startBox.width},${startBox.height}|${endBox.x},${endBox.y},${endBox.width},${endBox.height}`;
    let routeCache = e._routeCache;
    if (!routeCache || routeCache.key !== cacheKey) {
        const computedRoute = buildConnectorRoute(
            { x: sourcePortPos.x, y: sourcePortPos.y }, startDir,
            { x: endX, y: endY }, endDir,
            startBox, endBox
        );
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        (computedRoute || []).forEach((pt) => {
            if (!pt) return;
            if (pt.x < minX) minX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y > maxY) maxY = pt.y;
        });
        if (!Number.isFinite(minX)) {
            minX = Math.min(sourcePortPos.x, endX);
            minY = Math.min(sourcePortPos.y, endY);
            maxX = Math.max(sourcePortPos.x, endX);
            maxY = Math.max(sourcePortPos.y, endY);
        }
        routeCache = {
            key: cacheKey,
            route: computedRoute,
            bbox: {
                x: minX - 24,
                y: minY - 24,
                width: Math.max(48, (maxX - minX) + 48),
                height: Math.max(48, (maxY - minY) + 48),
            },
        };
        try {
            Object.defineProperty(e, '_routeCache', {
                value: routeCache,
                writable: true,
                configurable: true,
                enumerable: false,
            });
        } catch (_) {
            e._routeCache = routeCache;
        }
    }

    e.route = routeCache.route;
    const cleanRoute = e.route;
    if (!cleanRoute || cleanRoute.length < 2) return;

    const _ctx = renderCtx || _liveCtx();
    if (!_ctx) return;
    if (viewport && isLiveCanvasCtx(_ctx) && routeCache.bbox) {
        const b = routeCache.bbox;
        if (b.x + b.width < viewport.minX || b.x > viewport.maxX || b.y + b.height < viewport.minY || b.y > viewport.maxY) {
            return;
        }
    }
    const isLiveCanvas = isLiveCanvasCtx(_ctx);
    const zoomScale = isLiveCanvas ? (state.cameraZoom || 1) : 1;
    const strokeColor = (typeof e.color === 'string' && e.color) ? e.color : state.accentColor;
    const arrowMode = e.arrow || 'end';
    const drawEndArrow = (arrowMode === 'end' || arrowMode === 'both') && (!tgtMatch || tgtMatch.item.type !== 'reroute');
    const drawStartArrow = (arrowMode === 'both') && sourceMatch.item.type !== 'reroute';

    const headLen = 12 / zoomScale;
    const headW = 7.5 / zoomScale;
    const strokeRoute = cleanRoute.map((pt) => ({ x: pt.x, y: pt.y }));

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
                y: tip.y - Math.sin(endArrowAngle) * trim,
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
                y: tip.y - Math.sin(startArrowAngle) * trim,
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

        if (isLiveCanvas && (state.selectedItems.includes(e) || state.hoveredConnector === e)) {
            _ctx.save();
            try {
                _ctx.strokeStyle = invertColor(state.canvasBackgroundColor);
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
            let totalLen = 0;
            const segLens = [];
            for (let i = 0; i < cleanRoute.length - 1; i++) {
                const d = Math.hypot(cleanRoute[i + 1].x - cleanRoute[i].x, cleanRoute[i + 1].y - cleanRoute[i].y);
                segLens.push(d);
                totalLen += d;
            }
            let midPt = {
                x: (cleanRoute[0].x + cleanRoute[cleanRoute.length - 1].x) / 2,
                y: (cleanRoute[0].y + cleanRoute[cleanRoute.length - 1].y) / 2,
            };
            if (totalLen > 0) {
                let half = totalLen / 2;
                for (let i = 0; i < segLens.length; i++) {
                    if (half <= segLens[i] || i === segLens.length - 1) {
                        const ratio = segLens[i] > 0 ? half / segLens[i] : 0;
                        midPt = {
                            x: cleanRoute[i].x + (cleanRoute[i + 1].x - cleanRoute[i].x) * ratio,
                            y: cleanRoute[i].y + (cleanRoute[i + 1].y - cleanRoute[i].y) * ratio,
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
                _ctx.fillStyle = state.canvasBackgroundColor || '#121110';
                _ctx.globalAlpha = 0.94;
                _ctx.fillRect(midPt.x - boxW / 2, midPt.y - boxH / 2, boxW, boxH);
                _ctx.globalAlpha = 1;
                _ctx.strokeStyle = strokeColor;
                _ctx.lineWidth = 1.25 / zoomScale;
                _ctx.strokeRect(midPt.x - boxW / 2, midPt.y - boxH / 2, boxW, boxH);
                _ctx.fillStyle = getLuminance(state.canvasBackgroundColor || '#121110') < 0.5 ? '#F4F1EA' : '#121110';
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

export function drawRerouteItem(e, t) {
    if (!e || !t) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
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

export function drawCounterItem(e, t) {
    if (!e || !t) return;
    const zoom = getEffectiveZoom(e);
    const safeColor = (typeof t.color === 'string' && t.color) ? t.color : state.accentColor;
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

        e.fillStyle = hexToRgba(invertColor(state.canvasBackgroundColor), 0.1);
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

export function drawGroupItem(e, t) {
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
        e.translate(-gw / 2, -gh / 2);
        const isLiveCanvas = isLiveCanvasCtx(e);
        t.items.forEach((child) => {
            if (!child || typeof child !== 'object' || isItemHidden(child)) return;
            if (child.type === 'image') drawImageItem(e, child);
            else if (child.type === 'arrow') drawArrow(e, child);
            else if (child.type === 'text') drawTextItem(e, child);
            else if (child.type === 'box') drawBoxItem(e, child);
            else if (child.type === 'circle') drawCircleItem(e, child);
            else if (child.type === 'measure') drawMeasureItem(e, child);
            else if (child.type === 'stroke') drawStrokeItem(e, child);
            else if (child.type === 'grid') drawGridItem(e, child);
            else if (child.type === 'reroute') drawRerouteItem(e, child);
            else if (child.type === 'comment') drawCommentItem(e, child);
            else if (child.type === 'link') drawLinkItem(e, child);
            else if (child.type === 'textList') drawTextListItem(e, child);
            else if (child.type === 'counter') drawCounterItem(e, child);
            else if (child.type === 'portal') drawPortalItem(e, child);
            else if (child.type === 'table') drawTableItem(e, child);
            else if (child.type === 'pdf') drawPdfItem(e, child);
            else if (child.type === 'audio') drawAudioItem(e, child);
            else if (child.type === 'group') drawGroupItem(e, child);
            else if (child.type === 'moodtone') {
                if (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.drawMoodtoneOnCanvas === 'function') {
                    window.MoodtoneNodeManager.drawMoodtoneOnCanvas(e, child);
                }
            } else if (child.type === 'genNode') {
                if (typeof window !== 'undefined' && window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.drawGenNodeOnCanvas === 'function') {
                    window.ComfyGenNodeManager.drawGenNodeOnCanvas(e, child);
                }
            } else if (child.type === 'video') {
                if (child.video && isLiveCanvas) {
                    child._offscreenSince = 0;
                    if ((state.cameraZoom || 1) < 0.15) {
                        if (!child.video.paused) {
                            captureVideoFrameCache(child);
                            child.video.pause();
                        }
                        child.video._playPending = false;
                    } else if (!child.video.src && !child.video.srcObject) {
                        if (isCanvasNavigating()) {
                            scheduleVideoMaintenance();
                        } else {
                            ensureVideoSrc(child);
                        }
                    } else if (child.video.paused && child.isPlaying && !child.video._playPending) {
                        if (isCanvasNavigating()) {
                            scheduleVideoMaintenance();
                        } else {
                            child.video._playPending = true;
                            child.video.play().then(() => {
                                child.video._playPending = false;
                                registerVideoFrameCallback(child.video);
                            }).catch(() => {
                                child.video._playPending = false;
                            });
                        }
                    }
                }
                drawVideoItem(e, child);
            }
        });
    } finally {
        e.restore();
    }
}

export const LINK_MONOGRAM_COLORS = [
    '#D4A359', '#2589BD', '#E06C75', '#3FB978',
    '#9B7EDE', '#2EB8AC', '#E67EB3', '#C98A4B',
];

export function _getLinkDomainMonogram(url, title) {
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

export function drawLinkItem(ctx, item) {
    if (!ctx || !item) return;
    const zoom = getEffectiveZoom(ctx);
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    const safeColor = (typeof item.color === 'string' && item.color) ? item.color : state.accentColor;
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

        if (typeof HTMLImageElement !== 'undefined' && item.iconImage instanceof HTMLImageElement && !item.iconError && item.iconImage.complete && item.iconImage.naturalWidth > 0) {
            ctx.drawImage(item.iconImage, x + padding, y + (h - iconSize) / 2, iconSize, iconSize);
        } else {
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

        ctx.fillStyle = '#F4F1EA';
        ctx.font = `500 ${14 / zoom}px 'Plus Jakarta Sans', sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        const textX = x + padding + iconSize + 10 / zoom;
        const title = (item.title != null && item.title !== '') ? String(item.title) : 'Link';

        const btnSize = 24 / zoom;
        const btnPadding = 8 / zoom;
        const btnX = w / 2 - btnSize - btnPadding;
        const btnY = -btnSize / 2;

        const maxWidth = w - (textX - x) - btnSize - btnPadding - 10 / zoom;
        const truncKey = `${title}|${Math.round(maxWidth)}|${Math.round(zoom * 100)}`;
        let displayTitle;
        if (item._linkTruncCache && item._linkTruncCache.key === truncKey) {
            displayTitle = item._linkTruncCache.text;
        } else {
            displayTitle = title;
            if (ctx.measureText(displayTitle).width > maxWidth) {
                while (displayTitle.length > 0 && ctx.measureText(displayTitle + '...').width > maxWidth) {
                    displayTitle = displayTitle.substring(0, displayTitle.length - 1);
                }
                displayTitle += '...';
            }
            item._linkTruncCache = { key: truncKey, text: displayTitle };
        }

        ctx.fillText(displayTitle, textX, y + h / 2);

        ctx.fillStyle = item.isHovered ? '#3A342C' : '#121110';
        ctx.fillRect(btnX, btnY, btnSize, btnSize);

        ctx.strokeStyle = '#7A6E60';
        ctx.lineWidth = 1 / zoom;
        ctx.strokeRect(btnX, btnY, btnSize, btnSize);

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

export function drawFrameItem(ctx, item) {
    if (!ctx || !item) return;
    const zoom = getEffectiveZoom(ctx);
    const w = Number(item.width) || 400;
    const h = Number(item.height) || 300;
    const x = Number(item.x) || 0;
    const y = Number(item.y) || 0;
    const color = (typeof item.color === 'string' && item.color) ? item.color : (state.accentColor || '#D4A359');
    const title = (item.title != null && String(item.title).trim()) ? String(item.title).trim() : 'Frame';

    ctx.save();
    try {
        ctx.globalAlpha = item.opacity ?? 1;
        const centerX = x + w / 2;
        const centerY = y + h / 2;
        ctx.translate(centerX, centerY);
        ctx.rotate(item.rotation || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);

        const rx = -w / 2;
        const ry = -h / 2;

        if (item.shaderFill && item.shaderFill.preset) {
            const shaderCv = getProceduralShaderCanvas(item, Math.abs(w), Math.abs(h), { exporting: _isExportInProgress() });
            if (shaderCv) {
                ctx.save();
                ctx.globalAlpha = (item.opacity ?? 1) * (Number(item.shaderFill.opacity) || 1);
                ctx.drawImage(shaderCv, rx, ry, w, h);
                ctx.restore();
            } else {
                ctx.fillStyle = hexToRgba(color, 0.04);
                ctx.fillRect(rx, ry, w, h);
            }
        } else {
            ctx.fillStyle = hexToRgba(color, 0.04);
            ctx.fillRect(rx, ry, w, h);
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([8 / zoom, 4 / zoom]);
        ctx.strokeRect(rx, ry, w, h);
        ctx.setLineDash([]);

        const fontPx = 12 / zoom;
        ctx.font = `700 ${fontPx}px 'Plus Jakarta Sans', sans-serif`;
        const padX = 8 / zoom;
        const labelH = 22 / zoom;
        const textW = ctx.measureText(title).width;
        const pillW = Math.min(Math.abs(w), textW + padX * 2);

        ctx.fillStyle = color;
        ctx.fillRect(rx, ry, pillW, labelH);

        ctx.fillStyle = contrastInk(color);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(title, rx + padX, ry + labelH / 2);

        if (item.autoLayout && item.autoLayout.enabled) {
            const mChar = item.autoLayout.mode === 'vertical' ? 'V' : (item.autoLayout.mode === 'wrap' ? 'W' : 'H');
            const badgeText = `AUTO · ${mChar}`;
            ctx.font = `600 ${10 / zoom}px 'JetBrains Mono', monospace`;
            const bPad = 6 / zoom;
            const bW = ctx.measureText(badgeText).width + bPad * 2;
            const bX = rx + pillW + 4 / zoom;
            if (bX + bW <= rx + Math.abs(w)) {
                ctx.fillStyle = 'rgba(18, 17, 16, 0.88)';
                ctx.fillRect(bX, ry, bW, labelH);
                ctx.strokeStyle = color;
                ctx.lineWidth = 1 / zoom;
                ctx.strokeRect(bX, ry, bW, labelH);
                ctx.fillStyle = color;
                ctx.fillText(badgeText, bX + bPad, ry + labelH / 2);
            }
        }
    } finally {
        ctx.restore();
    }
}
