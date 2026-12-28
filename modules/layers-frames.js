// Layer 3 (Rank R33): Canvas Layers/Outliner Panel, Frames/Artboards & Fullscreen Presentation Mode
// Imports <= R32 only (state, ui-modals, canvas-core, canvas-export) to keep module DAG strictly acyclic.

import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    isItemHidden,
} from './state.js';
import { showToast } from './ui-modals.js';
import {
    getItemBoundingBox,
    getCollectiveBoundingBox,
    focusOnSelection,
    requestUpdate,
    isCanvasNavigating,
} from './canvas-core.js';
import {
    drawItemToExportCtx,
    _computeExportCanvasMetrics,
    exportBoardAsSvg,
} from './canvas-export.js';
import { LaserManager } from './laser.js';
import { t } from './i18n.js';

let _layersListenersBound = false;
let _lastLayersSig = '';
let _presentationActive = false;
let _presentationLaserActive = false;
let _presentationLaserDrawing = false;
let _presentationSlides = [];
let _presentationIndex = 0;
let _presentationKeyHandler = null;
let _presentationResizeHandler = null;

function _invokeHookOrWindow(name, ...args) {
    if (hasHook(name)) return callHook(name, ...args);
    if (typeof window !== 'undefined' && typeof window[name] === 'function') return window[name](...args);
    return undefined;
}

function _getItemDisplayLabel(item) {
    if (!item || typeof item !== 'object') return t('layerDefaultItem');
    const candidate = item.title || item.fileName || item.text || item.caption || item.url || '';
    const trimmed = String(candidate).replace(/\s+/g, ' ').trim();
    if (trimmed) return trimmed.length > 36 ? trimmed.slice(0, 35) + '…' : trimmed;
    const typeMap = {
        frame: t('layerDefaultFrame'),
        image: t('layerDefaultImage'),
        video: 'Video',
        text: t('layerDefaultNote'),
        comment: 'Comment',
        textList: 'Checklist',
        link: 'Link',
        box: 'Box',
        circle: 'Circle',
        arrow: 'Arrow',
        measure: 'Measure',
        stroke: 'Drawing',
        grid: 'Grid',
        group: 'Group',
        connector: 'Connector',
        reroute: 'Reroute',
        counter: 'Counter',
        portal: 'Portal',
        table: 'Table',
        pdf: 'PDF',
        audio: 'Voice Note',
        moodtone: 'Moodtone',
        genNode: 'AI Gen',
    };
    return typeMap[item.type] || String(item.type || t('layerDefaultItem'));
}

function _getItemIconName(item) {
    switch (item?.type) {
        case 'frame': return 'lucide:frame';
        case 'image': return 'lucide:image';
        case 'video': return 'lucide:video';
        case 'text': return 'lucide:type';
        case 'comment': return 'lucide:message-square';
        case 'textList': return 'lucide:list-todo';
        case 'link': return 'lucide:link';
        case 'box': return 'lucide:square';
        case 'circle': return 'lucide:circle';
        case 'arrow': return 'lucide:arrow-up-right';
        case 'measure': return 'lucide:ruler';
        case 'stroke': return 'lucide:pencil';
        case 'grid': return 'lucide:grid-3x3';
        case 'group': return 'lucide:group';
        case 'connector': return 'lucide:share-2';
        case 'counter': return 'lucide:hash';
        case 'portal': return 'lucide:external-link';
        case 'table': return 'lucide:table-2';
        case 'pdf': return 'lucide:file-text';
        case 'audio': return 'lucide:mic';
        case 'moodtone': return 'lucide:swatch-book';
        case 'genNode': return 'lucide:sparkles';
        default: return 'lucide:layers';
    }
}

export function getFrameEnclosedItems(frame) {
    if (!frame || frame.type !== 'frame' || !Array.isArray(state.items)) return [];
    const fx = Number(frame.x) || 0;
    const fy = Number(frame.y) || 0;
    const fw = Number(frame.width) || 0;
    const fh = Number(frame.height) || 0;
    const x1 = Math.min(fx, fx + fw);
    const y1 = Math.min(fy, fy + fh);
    const x2 = Math.max(fx, fx + fw);
    const y2 = Math.max(fy, fy + fh);
    if (x2 - x1 < 1 || y2 - y1 < 1) return [];

    return state.items.filter((item) => {
        if (!item || item.id === frame.id || item.type === 'frame' || item.type === 'connector') return false;
        const box = getItemBoundingBox(item);
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        return cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2;
    });
}

export function getSortedFrames() {
    if (!Array.isArray(state.items)) return [];
    return state.items
        .filter((i) => i && i.type === 'frame' && !isItemHidden(i))
        .slice()
        .sort((a, b) => {
            const ao = Number.isFinite(Number(a.order)) ? Number(a.order) : Infinity;
            const bo = Number.isFinite(Number(b.order)) ? Number(b.order) : Infinity;
            if (ao !== bo) return ao - bo;
            const dx = (Number(a.x) || 0) - (Number(b.x) || 0);
            if (Math.abs(dx) > 10) return dx;
            return (Number(a.y) || 0) - (Number(b.y) || 0);
        });
}

function _computeLayersSig() {
    if (!Array.isArray(state.items)) return 'empty';
    const selIds = new Set((state.selectedItems || []).map((s) => s && s.id));
    return state.items
        .map((it) => `${it?.id}:${it?.type}:${it?.layerHidden ? 1 : 0}:${it?.isPinned ? 1 : 0}:${selIds.has(it?.id) ? 1 : 0}:${it?.title || ''}:${it?.text || ''}`)
        .join('|');
}

export function renderLayersPanel() {
    if (typeof document === 'undefined') return;
    const panel = dom.layersPanel || document.getElementById('layers-panel');
    const list = document.getElementById('layers-list');
    if (!panel || !list) return;

    const activeProj = Array.isArray(state.projects)
        ? state.projects.find((p) => p.id === state.activeProjectId)
        : null;
    if (!activeProj || activeProj.type !== 'moodinfinite') {
        closeLayersPanel();
        return;
    }

    _lastLayersSig = _computeLayersSig();
    const ro = isShareReadOnly();
    const selectedIds = new Set((state.selectedItems || []).map((it) => it && it.id));

    list.replaceChildren();
    const items = Array.isArray(state.items) ? state.items : [];
    if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'layers-empty';
        empty.textContent = t('noCanvasItems');
        list.appendChild(empty);
        return;
    }

    for (let idx = items.length - 1; idx >= 0; idx--) {
        const item = items[idx];
        if (!item) continue;

        const row = document.createElement('div');
        row.className = 'layer-row';
        if (selectedIds.has(item.id)) row.classList.add('selected');
        if (item.layerHidden) row.classList.add('is-hidden');
        if (item.isPinned) row.classList.add('is-pinned');
        row.dataset.itemId = String(item.id);
        row.setAttribute('role', 'button');
        row.tabIndex = 0;

        const icon = document.createElement('iconify-icon');
        icon.setAttribute('icon', _getItemIconName(item));
        icon.setAttribute('width', '14');
        icon.setAttribute('height', '14');
        icon.setAttribute('aria-hidden', 'true');
        icon.className = 'layer-row-icon';

        const label = document.createElement('span');
        label.className = 'layer-row-label';
        label.textContent = _getItemDisplayLabel(item);
        if (item.type === 'frame' && !ro && !item.isPinned) {
            label.addEventListener('dblclick', (ev) => {
                ev.stopPropagation();
                state.selectedItems = [item];
                _invokeHookOrWindow('updateSelectionToolbar');
                _invokeHookOrWindow('updateLeftBarState');
                if (!isItemHidden(item)) focusOnSelection();
                _invokeHookOrWindow('editText', item);
            });
        }

        const actions = document.createElement('div');
        actions.className = 'layer-row-actions';

        const visBtn = document.createElement('button');
        visBtn.type = 'button';
        visBtn.className = 'layer-action-btn layer-vis-btn';
        visBtn.dataset.layerAction = 'visibility';
        const isHiddenNow = Boolean(item.layerHidden);
        const visLabel = t(isHiddenNow ? 'showLayer' : 'hideLayer');
        visBtn.title = visLabel;
        visBtn.setAttribute('aria-label', visLabel);
        visBtn.setAttribute('aria-pressed', isHiddenNow ? 'true' : 'false');
        const visIcon = document.createElement('iconify-icon');
        visIcon.setAttribute('icon', isHiddenNow ? 'lucide:eye-off' : 'lucide:eye');
        visIcon.setAttribute('width', '14');
        visIcon.setAttribute('height', '14');
        visIcon.setAttribute('aria-hidden', 'true');
        visBtn.appendChild(visIcon);
        visBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (item.layerHidden) delete item.layerHidden;
            else item.layerHidden = true;
            item._isDirty = true;
            if (!ro) _invokeHookOrWindow('saveStateForUndo');
            _invokeHookOrWindow('syncActiveMoodboard');
            requestUpdate();
            renderLayersPanel();
        });

        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = 'layer-action-btn layer-pin-btn';
        pinBtn.dataset.layerAction = 'pin';
        const pinLabel = t(item.isPinned ? 'unpinLayer' : 'pinLayer');
        pinBtn.title = pinLabel;
        pinBtn.setAttribute('aria-label', pinLabel);
        pinBtn.setAttribute('aria-pressed', item.isPinned ? 'true' : 'false');
        pinBtn.disabled = ro;
        const pinIcon = document.createElement('iconify-icon');
        pinIcon.setAttribute('icon', item.isPinned ? 'lucide:pin-off' : 'lucide:pin');
        pinIcon.setAttribute('width', '14');
        pinIcon.setAttribute('height', '14');
        pinIcon.setAttribute('aria-hidden', 'true');
        pinBtn.appendChild(pinIcon);
        pinBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ro) return;
            item.isPinned = !item.isPinned;
            _invokeHookOrWindow('saveStateForUndo');
            _invokeHookOrWindow('updateSelectionToolbar');
            _invokeHookOrWindow('syncActiveMoodboard');
            requestUpdate();
            renderLayersPanel();
        });

        const selectAndFocus = () => {
            state.selectedItems = [item];
            _invokeHookOrWindow('updateSelectionToolbar');
            _invokeHookOrWindow('updateLeftBarState');
            if (!isItemHidden(item)) {
                focusOnSelection();
            }
            requestUpdate();
            renderLayersPanel();
        };

        row.addEventListener('click', (ev) => {
            if (ev.target.closest('button')) return;
            selectAndFocus();
        });
        row.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
                if (ev.target.closest('button')) return;
                ev.preventDefault();
                selectAndFocus();
            }
        });

        actions.append(visBtn, pinBtn);
        row.append(icon, label, actions);
        list.appendChild(row);
    }
}

export function syncLayersPanelIfOpen() {
    if (typeof document === 'undefined') return;
    if (isCanvasNavigating()) return;
    const panel = dom.layersPanel || document.getElementById('layers-panel');
    if (!panel || panel.hidden) return;
    const nextSig = _computeLayersSig();
    if (nextSig !== _lastLayersSig) {
        renderLayersPanel();
    }
}

export function openLayersPanel() {
    if (typeof document === 'undefined') return;
    const panel = dom.layersPanel || document.getElementById('layers-panel');
    if (!panel) return;
    panel.hidden = false;
    const btn = dom.layersToggleBtn || document.getElementById('layers-toggle-btn');
    if (btn) {
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
    }
    const stageBtn = document.getElementById('stage-tools-btn');
    if (stageBtn) stageBtn.classList.add('active');
    renderLayersPanel();
}

export function closeLayersPanel() {
    if (typeof document === 'undefined') return;
    const panel = dom.layersPanel || document.getElementById('layers-panel');
    if (panel) panel.hidden = true;
    const btn = dom.layersToggleBtn || document.getElementById('layers-toggle-btn');
    if (btn) {
        btn.classList.remove('active');
        btn.setAttribute('aria-pressed', 'false');
    }
    const stageBtn = document.getElementById('stage-tools-btn');
    if (stageBtn) {
        stageBtn.classList.toggle('active', state.currentTool === 'frame');
    }
}

export function toggleLayersPanel() {
    if (typeof document === 'undefined') return;
    const panel = dom.layersPanel || document.getElementById('layers-panel');
    if (!panel || panel.hidden) openLayersPanel();
    else closeLayersPanel();
}

function _collectFrameExportSet(frame) {
    const enclosed = getFrameEnclosedItems(frame);
    const idSet = new Set([frame.id, ...enclosed.map((i) => i.id)]);
    const connectors = (state.items || []).filter((c) => (
        c && c.type === 'connector' && !isItemHidden(c) && (idSet.has(c.sourceId) || idSet.has(c.targetId))
    ));
    return { enclosed, connectors, allItems: [frame, ...enclosed, ...connectors] };
}

export function exportFrameAsPng(frame) {
    const target = frame || (state.selectedItems?.length === 1 && state.selectedItems[0]?.type === 'frame' ? state.selectedItems[0] : null);
    if (!target) {
        showToast(t('toastSelectFramePng'), 'error');
        return;
    }
    const { enclosed, connectors } = _collectFrameExportSet(target);
    const fx = Number(target.x) || 0;
    const fy = Number(target.y) || 0;
    const fw = Math.max(10, Math.abs(Number(target.width) || 400));
    const fh = Math.max(10, Math.abs(Number(target.height) || 300));
    const metrics = _computeExportCanvasMetrics(fw, fh);
    const canvas = document.createElement('canvas');
    canvas.width = metrics.width;
    canvas.height = metrics.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        showToast(t('toastFailedFramePng'), 'error');
        return;
    }

    const prevExportFlag = state.isExportingPng;
    state.isExportingPng = true;
    try {
        ctx.fillStyle = state.canvasBackgroundColor || '#121110';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(metrics.exportScale, metrics.exportScale);
        ctx.translate(-fx, -fy);

        drawItemToExportCtx(target, ctx);
        enclosed.filter((it) => !isItemHidden(it) && it.type !== 'link' && it.type !== 'comment').forEach((it) => drawItemToExportCtx(it, ctx));
        connectors.forEach((c) => drawItemToExportCtx(c, ctx));
        enclosed.filter((it) => !isItemHidden(it) && it.type === 'link').forEach((it) => drawItemToExportCtx(it, ctx));
        enclosed.filter((it) => !isItemHidden(it) && it.type === 'comment').forEach((it) => drawItemToExportCtx(it, ctx));
    } finally {
        state.isExportingPng = prevExportFlag;
    }

    let dataUrl = '';
    try {
        dataUrl = canvas.toDataURL('image/png');
    } catch (_) {
        dataUrl = '';
    }
    if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
        showToast(t('toastFailedFramePng'), 'error');
        return;
    }
    const safeName = String(target.title || 'frame').replace(/[^\w.-]+/g, '_');
    const a = document.createElement('a');
    a.download = `${safeName}.png`;
    a.href = dataUrl;
    a.click();
    showToast(t('toastExportedFramePng'));
}

export function exportFrameAsSvg(frame) {
    const target = frame || (state.selectedItems?.length === 1 && state.selectedItems[0]?.type === 'frame' ? state.selectedItems[0] : null);
    if (!target) {
        showToast(t('toastSelectFrameSvg'), 'error');
        return;
    }
    const { allItems } = _collectFrameExportSet(target);
    const safeName = String(target.title || 'frame').replace(/[^\w.-]+/g, '_');
    return exportBoardAsSvg(allItems, {
        bounds: {
            x: Number(target.x) || 0,
            y: Number(target.y) || 0,
            width: Math.max(10, Math.abs(Number(target.width) || 400)),
            height: Math.max(10, Math.abs(Number(target.height) || 300)),
        },
        padding: 0,
        filename: `${safeName}.svg`,
    });
}

function _renderPresentationSlide() {
    if (typeof document === 'undefined' || !_presentationActive) return;
    const overlay = document.getElementById('presentation-overlay');
    const canvas = document.getElementById('presentation-canvas');
    const titleEl = document.getElementById('presentation-slide-title');
    const counterEl = document.getElementById('presentation-slide-counter');
    if (!overlay || !canvas || _presentationSlides.length === 0) return;

    const total = _presentationSlides.length;
    _presentationIndex = Math.max(0, Math.min(total - 1, _presentationIndex));
    const slide = _presentationSlides[_presentationIndex];

    if (titleEl) titleEl.textContent = slide.title || `${t('slidePrefix')} ${_presentationIndex + 1}`;
    if (counterEl) counterEl.textContent = `${_presentationIndex + 1} / ${total}`;

    const prevBtn = document.getElementById('presentation-prev-btn');
    const nextBtn = document.getElementById('presentation-next-btn');
    if (prevBtn) prevBtn.disabled = total <= 1 || _presentationIndex === 0;
    if (nextBtn) nextBtn.disabled = total <= 1 || _presentationIndex >= total - 1;

    const vw = Math.max(320, window.innerWidth || 1280);
    const vh = Math.max(240, window.innerHeight || 720);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(vw * dpr);
    canvas.height = Math.floor(vh * dpr);
    canvas.style.width = `${vw}px`;
    canvas.style.height = `${vh}px`;

    const laserCanvas = document.getElementById('presentation-laser-canvas');
    if (laserCanvas) {
        laserCanvas.width = Math.floor(vw * dpr);
        laserCanvas.height = Math.floor(vh * dpr);
        laserCanvas.style.width = `${vw}px`;
        laserCanvas.style.height = `${vh}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sw = Math.max(10, Number(slide.width) || 800);
    const sh = Math.max(10, Number(slide.height) || 600);
    const margin = 48;
    const scale = Math.min((vw - margin * 2) / sw, (vh - margin * 2) / sh);
    const drawW = sw * scale;
    const drawH = sh * scale;
    const offX = (vw - drawW) / 2;
    const offY = (vh - drawH) / 2;

    const prevExport = state.isExportingPng;
    state.isExportingPng = true;
    ctx.save();
    try {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#0B0A09';
        ctx.fillRect(0, 0, vw, vh);

        ctx.save();
        ctx.beginPath();
        ctx.rect(offX, offY, drawW, drawH);
        ctx.clip();
        ctx.fillStyle = state.canvasBackgroundColor || '#121110';
        ctx.fillRect(offX, offY, drawW, drawH);

        ctx.translate(offX, offY);
        ctx.scale(scale, scale);
        ctx.translate(-(Number(slide.x) || 0), -(Number(slide.y) || 0));

        const slideItems = slide.isVirtual ? (state.items || []) : _collectFrameExportSet(slide).allItems;
        slideItems.filter((i) => i && !isItemHidden(i) && i.type === 'frame').forEach((i) => drawItemToExportCtx(i, ctx));
        slideItems.filter((i) => i && !isItemHidden(i) && i.type !== 'frame' && i.type !== 'connector' && i.type !== 'link' && i.type !== 'comment').forEach((i) => drawItemToExportCtx(i, ctx));
        slideItems.filter((i) => i && !isItemHidden(i) && i.type === 'connector').forEach((i) => drawItemToExportCtx(i, ctx));
        slideItems.filter((i) => i && !isItemHidden(i) && i.type === 'link').forEach((i) => drawItemToExportCtx(i, ctx));
        slideItems.filter((i) => i && !isItemHidden(i) && i.type === 'comment').forEach((i) => drawItemToExportCtx(i, ctx));
        ctx.restore();

        ctx.strokeStyle = 'rgba(212, 163, 89, 0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(offX, offY, drawW, drawH);
    } finally {
        ctx.restore();
        state.isExportingPng = prevExport;
    }
    _drawPresentationLaserOverlay();
}

function _drawPresentationLaserOverlay() {
    if (typeof document === 'undefined' || !_presentationActive) return;
    const laserCanvas = document.getElementById('presentation-laser-canvas');
    if (!laserCanvas) return;
    const lctx = laserCanvas.getContext('2d');
    if (!lctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    lctx.save();
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, laserCanvas.width, laserCanvas.height);
    lctx.scale(dpr, dpr);
    LaserManager.draw(lctx, 'presentation', 1);
    lctx.restore();
}

function _setPresentationLaserActive(active) {
    _presentationLaserActive = Boolean(active);
    if (!_presentationLaserActive) {
        _presentationLaserDrawing = false;
        LaserManager.endStroke('presentation');
    }
    if (typeof document !== 'undefined') {
        const laserCanvas = document.getElementById('presentation-laser-canvas');
        if (laserCanvas) {
            laserCanvas.classList.toggle('active', _presentationLaserActive);
        }
        const btn = document.getElementById('presentation-laser-btn');
        if (btn) {
            btn.classList.toggle('active', _presentationLaserActive);
            btn.setAttribute('aria-pressed', _presentationLaserActive ? 'true' : 'false');
        }
    }
}

export function enterPresentationMode(startIndex = 0) {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('presentation-overlay');
    if (!overlay) return;

    const frames = getSortedFrames();
    if (frames.length > 0) {
        _presentationSlides = frames;
    } else {
        const bbox = state.items?.length
            ? getCollectiveBoundingBox(state.items.filter((i) => i && !isItemHidden(i)))
            : { x: 0, y: 0, width: 1280, height: 720 };
        _presentationSlides = [{
            id: '__virtual_board_slide__',
            type: 'frame',
            title: state.projects?.find((p) => p.id === state.activeProjectId)?.name || 'Board',
            x: bbox.x - 40,
            y: bbox.y - 40,
            width: Math.max(400, (bbox.width || 800) + 80),
            height: Math.max(300, (bbox.height || 600) + 80),
            isVirtual: true,
        }];
    }

    _presentationIndex = Math.max(0, Math.min(_presentationSlides.length - 1, Number(startIndex) || 0));
    _presentationActive = true;
    _setPresentationLaserActive(false);
    LaserManager.clear('presentation');
    overlay.hidden = false;
    overlay.style.display = 'flex';
    _renderPresentationSlide();

    if (!_presentationKeyHandler) {
        _presentationKeyHandler = (e) => {
            if (!_presentationActive) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                exitPresentationMode();
            } else if (e.key && e.key.toLowerCase() === 'z' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                _setPresentationLaserActive(!_presentationLaserActive);
            } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                if (_presentationIndex < _presentationSlides.length - 1) {
                    _presentationIndex += 1;
                    LaserManager.clear('presentation');
                    _renderPresentationSlide();
                }
            } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
                e.preventDefault();
                e.stopPropagation();
                if (_presentationIndex > 0) {
                    _presentationIndex -= 1;
                    LaserManager.clear('presentation');
                    _renderPresentationSlide();
                }
            }
        };
        document.addEventListener('keydown', _presentationKeyHandler, true);
    }
    if (!_presentationResizeHandler && typeof window !== 'undefined') {
        _presentationResizeHandler = () => {
            if (_presentationActive) _renderPresentationSlide();
        };
        window.addEventListener('resize', _presentationResizeHandler);
    }

    try {
        if (document.documentElement?.requestFullscreen && !document.fullscreenElement) {
            Promise.resolve(document.documentElement.requestFullscreen()).catch(() => {});
        }
    } catch (_) {}

    const exitBtn = document.getElementById('presentation-exit-btn');
    if (exitBtn && typeof exitBtn.focus === 'function') {
        try { exitBtn.focus({ preventScroll: true }); } catch (_) {}
    }
}

export function exitPresentationMode() {
    if (typeof document === 'undefined') return;
    _presentationActive = false;
    _setPresentationLaserActive(false);
    LaserManager.clear('presentation');
    const overlay = document.getElementById('presentation-overlay');
    if (overlay) {
        overlay.hidden = true;
        overlay.style.display = 'none';
    }
    if (_presentationKeyHandler) {
        document.removeEventListener('keydown', _presentationKeyHandler, true);
        _presentationKeyHandler = null;
    }
    if (_presentationResizeHandler && typeof window !== 'undefined') {
        window.removeEventListener('resize', _presentationResizeHandler);
        _presentationResizeHandler = null;
    }
    try {
        if (document.fullscreenElement && document.exitFullscreen) {
            Promise.resolve(document.exitFullscreen()).catch(() => {});
        }
    } catch (_) {}
}

export function setupLayersFramesListeners() {
    if (_layersListenersBound || typeof document === 'undefined') return;
    _layersListenersBound = true;

    LaserManager.setDirtyCallback('presentation', _drawPresentationLaserOverlay);

    const layersBtn = dom.layersToggleBtn || document.getElementById('layers-toggle-btn');
    if (layersBtn) layersBtn.addEventListener('click', toggleLayersPanel);

    const layersClose = document.getElementById('layers-close-btn');
    if (layersClose) layersClose.addEventListener('click', closeLayersPanel);

    const addFrameBtn = dom.addFrameBtn || document.getElementById('add-frame-btn');
    if (addFrameBtn) {
        addFrameBtn.addEventListener('click', () => {
            _invokeHookOrWindow('setCurrentTool', 'frame');
        });
    }

    const presBtn = dom.presentationModeBtn || document.getElementById('presentation-mode-btn');
    if (presBtn) presBtn.addEventListener('click', () => enterPresentationMode(0));

    const presLaserBtn = document.getElementById('presentation-laser-btn');
    if (presLaserBtn) {
        presLaserBtn.addEventListener('click', () => {
            _setPresentationLaserActive(!_presentationLaserActive);
        });
    }

    const laserCanvas = document.getElementById('presentation-laser-canvas');
    if (laserCanvas) {
        const toCanvasPt = (ev) => ({ x: ev.clientX || 0, y: ev.clientY || 0 });
        laserCanvas.addEventListener('pointerdown', (ev) => {
            if (!_presentationActive || !_presentationLaserActive || ev.button !== 0) return;
            ev.preventDefault();
            _presentationLaserDrawing = true;
            try { laserCanvas.setPointerCapture(ev.pointerId); } catch (_) {}
            LaserManager.beginStroke('presentation', toCanvasPt(ev), 1);
            _drawPresentationLaserOverlay();
        });
        laserCanvas.addEventListener('pointermove', (ev) => {
            if (!_presentationActive || !_presentationLaserActive || !_presentationLaserDrawing) return;
            const coalesced = (typeof ev.getCoalescedEvents === 'function') ? ev.getCoalescedEvents() : null;
            const events = (coalesced && coalesced.length > 0) ? coalesced : [ev];
            for (let i = 0; i < events.length; i++) {
                LaserManager.appendPoint('presentation', toCanvasPt(events[i]), 1);
            }
            _drawPresentationLaserOverlay();
        });
        const stopLaser = () => {
            if (!_presentationLaserDrawing) return;
            _presentationLaserDrawing = false;
            LaserManager.endStroke('presentation');
            _drawPresentationLaserOverlay();
        };
        laserCanvas.addEventListener('pointerup', stopLaser);
        laserCanvas.addEventListener('pointercancel', stopLaser);
    }

    const prevBtn = document.getElementById('presentation-prev-btn');
    const nextBtn = document.getElementById('presentation-next-btn');
    const exitBtn = document.getElementById('presentation-exit-btn');
    if (prevBtn) {
        prevBtn.addEventListener('click', () => {
            if (_presentationIndex > 0) {
                _presentationIndex -= 1;
                LaserManager.clear('presentation');
                _renderPresentationSlide();
            }
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener('click', () => {
            if (_presentationIndex < _presentationSlides.length - 1) {
                _presentationIndex += 1;
                LaserManager.clear('presentation');
                _renderPresentationSlide();
            }
        });
    }
    if (exitBtn) exitBtn.addEventListener('click', exitPresentationMode);

    const expFramePngBtn = dom.exportFramePngBtn || document.getElementById('export-frame-png-btn');
    if (expFramePngBtn) expFramePngBtn.addEventListener('click', () => exportFrameAsPng());

    const expFrameSvgBtn = dom.exportFrameSvgBtn || document.getElementById('export-frame-svg-btn');
    if (expFrameSvgBtn) expFrameSvgBtn.addEventListener('click', () => exportFrameAsSvg());
}

export const LayersFramesManager = {
    openLayers: openLayersPanel,
    closeLayers: closeLayersPanel,
    toggleLayers: toggleLayersPanel,
    renderLayers: renderLayersPanel,
    syncLayersPanelIfOpen,
    enterPresentationMode,
    exitPresentationMode,
    getFrameEnclosedItems,
    getSortedFrames,
    exportFrameAsPng,
    exportFrameAsSvg,
};
