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
let _presHistory = [];
let _presHistoryPos = -1;
let _presentationMorphEnabled = true;
let _morphRafId = 0;
let _presHoverLinkItem = null;
let _presSlideViewport = null;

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

function _prefersReducedMotion() {
    try {
        return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {
        return false;
    }
}

function _easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function _itemMorphKey(item) {
    if (!item || typeof item !== 'object') return '';
    const sig = String(item.title || item.caption || item.text || item.imageId || item.id || '').trim().toLowerCase().slice(0, 64);
    return `${item.type || 'item'}::${sig}`;
}

function _getSlideItems(slide) {
    if (!slide) return [];
    const list = slide.isVirtual ? (state.items || []) : _collectFrameExportSet(slide).allItems;
    return list.filter((i) => i && !isItemHidden(i));
}

function _syncPresentationHistoryButtons() {
    if (typeof document === 'undefined') return;
    const backBtn = document.getElementById('presentation-back-btn');
    const fwdBtn = document.getElementById('presentation-forward-btn');
    if (backBtn) backBtn.disabled = _presHistoryPos <= 0;
    if (fwdBtn) fwdBtn.disabled = _presHistoryPos < 0 || _presHistoryPos >= _presHistory.length - 1;
}

function _syncPresentationMorphButton() {
    if (typeof document === 'undefined') return;
    const morphBtn = document.getElementById('presentation-morph-toggle');
    if (morphBtn) {
        morphBtn.setAttribute('aria-pressed', _presentationMorphEnabled ? 'true' : 'false');
        morphBtn.classList.toggle('active', _presentationMorphEnabled);
    }
}

function _cancelMorphAnimation() {
    if (_morphRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(_morphRafId);
    }
    _morphRafId = 0;
}

function _computeSlideViewport(slide, vw, vh) {
    const sw = Math.max(10, Number(slide?.width) || 800);
    const sh = Math.max(10, Number(slide?.height) || 600);
    const margin = 48;
    const scale = Math.min((vw - margin * 2) / sw, (vh - margin * 2) / sh);
    const drawW = sw * scale;
    const drawH = sh * scale;
    const offX = (vw - drawW) / 2;
    const offY = (vh - drawH) / 2;
    return {
        offX, offY, scale, drawW, drawH,
        slideX: Number(slide?.x) || 0,
        slideY: Number(slide?.y) || 0,
        sw, sh,
    };
}

function _drawSlideItemsOrdered(ctx, itemsList) {
    itemsList.filter((i) => i && i.type === 'frame').forEach((i) => drawItemToExportCtx(i, ctx));
    itemsList.filter((i) => i && i.type !== 'frame' && i.type !== 'connector' && i.type !== 'link' && i.type !== 'comment').forEach((i) => drawItemToExportCtx(i, ctx));
    itemsList.filter((i) => i && i.type === 'connector').forEach((i) => drawItemToExportCtx(i, ctx));
    itemsList.filter((i) => i && i.type === 'link').forEach((i) => drawItemToExportCtx(i, ctx));
    itemsList.filter((i) => i && i.type === 'comment').forEach((i) => drawItemToExportCtx(i, ctx));
}

function _updatePresentationHud(slide) {
    const titleEl = document.getElementById('presentation-slide-title');
    const counterEl = document.getElementById('presentation-slide-counter');
    const total = _presentationSlides.length;
    if (titleEl) titleEl.textContent = slide?.title || `${t('slidePrefix')} ${_presentationIndex + 1}`;
    if (counterEl) counterEl.textContent = `${_presentationIndex + 1} / ${total}`;
    const prevBtn = document.getElementById('presentation-prev-btn');
    const nextBtn = document.getElementById('presentation-next-btn');
    if (prevBtn) prevBtn.disabled = total <= 1 || _presentationIndex === 0;
    if (nextBtn) nextBtn.disabled = total <= 1 || _presentationIndex >= total - 1;
    _syncPresentationHistoryButtons();
    _syncPresentationMorphButton();
}

function _renderPresentationSlide() {
    if (typeof document === 'undefined' || !_presentationActive) return;
    const overlay = document.getElementById('presentation-overlay');
    const canvas = document.getElementById('presentation-canvas');
    if (!overlay || !canvas || _presentationSlides.length === 0) return;

    const total = _presentationSlides.length;
    _presentationIndex = Math.max(0, Math.min(total - 1, _presentationIndex));
    const slide = _presentationSlides[_presentationIndex];
    _updatePresentationHud(slide);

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

    const vp = _computeSlideViewport(slide, vw, vh);
    const slideItems = _getSlideItems(slide);
    _presSlideViewport = { ...vp, slide, items: slideItems };

    const prevExport = state.isExportingPng;
    state.isExportingPng = true;
    ctx.save();
    try {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#0B0A09';
        ctx.fillRect(0, 0, vw, vh);

        ctx.save();
        ctx.beginPath();
        ctx.rect(vp.offX, vp.offY, vp.drawW, vp.drawH);
        ctx.clip();
        ctx.fillStyle = state.canvasBackgroundColor || '#121110';
        ctx.fillRect(vp.offX, vp.offY, vp.drawW, vp.drawH);

        ctx.translate(vp.offX, vp.offY);
        ctx.scale(vp.scale, vp.scale);
        ctx.translate(-vp.slideX, -vp.slideY);

        _drawSlideItemsOrdered(ctx, slideItems);

        if (_presHoverLinkItem && slideItems.includes(_presHoverLinkItem)) {
            const targetSlide = _presentationSlides.find((s) => s && s.id === _presHoverLinkItem.presentationLinkFrameId);
            const bb = getItemBoundingBox(_presHoverLinkItem);
            if (targetSlide && bb) {
                const lw = 2 / Math.max(0.1, vp.scale);
                ctx.strokeStyle = '#D4A359';
                ctx.lineWidth = lw;
                ctx.strokeRect(bb.x, bb.y, bb.width, bb.height);
                const label = (targetSlide.title && targetSlide.title.trim()) ? `→ ${targetSlide.title.trim()}` : '→ Frame';
                const fp = 11 / Math.max(0.1, vp.scale);
                ctx.font = `700 ${fp}px 'Plus Jakarta Sans', sans-serif`;
                const tw = ctx.measureText(label).width;
                const px = 6 / Math.max(0.1, vp.scale);
                const lh = 18 / Math.max(0.1, vp.scale);
                ctx.fillStyle = '#D4A359';
                ctx.fillRect(bb.x, bb.y - lh, tw + px * 2, lh);
                ctx.fillStyle = '#121110';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, bb.x + px, bb.y - lh / 2);
            }
        }
        ctx.restore();

        ctx.strokeStyle = 'rgba(212, 163, 89, 0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(vp.offX, vp.offY, vp.drawW, vp.drawH);
    } finally {
        ctx.restore();
        state.isExportingPng = prevExport;
    }
    _drawPresentationLaserOverlay();
}

function _transitionToSlide(targetIdx, { pushHistory = true, instant = false } = {}) {
    if (!_presentationActive || _presentationSlides.length === 0) return;
    const clamped = Math.max(0, Math.min(_presentationSlides.length - 1, targetIdx));
    const fromIdx = _presentationIndex;
    _cancelMorphAnimation();
    _presHoverLinkItem = null;
    LaserManager.clear('presentation');

    _presentationIndex = clamped;
    if (pushHistory) {
        if (_presHistoryPos < _presHistory.length - 1) {
            _presHistory = _presHistory.slice(0, _presHistoryPos + 1);
        }
        if (_presHistory[_presHistory.length - 1] !== clamped) {
            _presHistory.push(clamped);
        }
        _presHistoryPos = _presHistory.length - 1;
    }

    const fromSlide = _presentationSlides[fromIdx];
    const toSlide = _presentationSlides[clamped];
    _updatePresentationHud(toSlide);

    const canvas = typeof document !== 'undefined' ? document.getElementById('presentation-canvas') : null;
    if (!canvas || !_presentationMorphEnabled || instant || fromIdx === clamped || _prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
        _renderPresentationSlide();
        return;
    }

    const vw = Math.max(320, window.innerWidth || 1280);
    const vh = Math.max(240, window.innerHeight || 720);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(vw * dpr);
    canvas.height = Math.floor(vh * dpr);
    canvas.style.width = `${vw}px`;
    canvas.style.height = `${vh}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        _renderPresentationSlide();
        return;
    }

    const vpA = _computeSlideViewport(fromSlide, vw, vh);
    const vpB = _computeSlideViewport(toSlide, vw, vh);
    const itemsA = _getSlideItems(fromSlide).filter((i) => i.id !== fromSlide.id);
    const itemsB = _getSlideItems(toSlide).filter((i) => i.id !== toSlide.id);

    const mapA = new Map();
    const mapB = new Map();
    itemsA.forEach((it) => {
        const k = _itemMorphKey(it);
        if (k && !mapA.has(k)) mapA.set(k, it);
    });
    itemsB.forEach((it) => {
        const k = _itemMorphKey(it);
        if (k && !mapB.has(k)) mapB.set(k, it);
    });

    const matchedPairs = [];
    const matchedA = new Set();
    const matchedB = new Set();
    for (const [k, bIt] of mapB.entries()) {
        if (mapA.has(k)) {
            const aIt = mapA.get(k);
            matchedPairs.push([aIt, bIt]);
            matchedA.add(aIt);
            matchedB.add(bIt);
        }
    }
    const onlyA = itemsA.filter((it) => !matchedA.has(it));
    const onlyB = itemsB.filter((it) => !matchedB.has(it));

    const startTs = performance.now();
    const DURATION = 420;
    const lerp = (a, b, t) => a + (b - a) * t;

    const tick = (now) => {
        _morphRafId = 0;
        if (!_presentationActive) return;
        const raw = Math.min(1, Math.max(0, (now - startTs) / DURATION));
        const t = _easeInOutCubic(raw);

        const offX = lerp(vpA.offX, vpB.offX, t);
        const offY = lerp(vpA.offY, vpB.offY, t);
        const drawW = lerp(vpA.drawW, vpB.drawW, t);
        const drawH = lerp(vpA.drawH, vpB.drawH, t);
        const scale = lerp(vpA.scale, vpB.scale, t);
        const slideX = lerp(vpA.slideX, vpB.slideX, t);
        const slideY = lerp(vpA.slideY, vpB.slideY, t);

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
            ctx.translate(-slideX, -slideY);

            const drawList = [];
            onlyA.forEach((aIt) => {
                drawList.push({ ...aIt, opacity: (aIt.opacity ?? 1) * (1 - t) });
            });
            onlyB.forEach((bIt) => {
                drawList.push({ ...bIt, opacity: (bIt.opacity ?? 1) * t });
            });
            matchedPairs.forEach(([aIt, bIt]) => {
                drawList.push({
                    ...bIt,
                    x: lerp(Number(aIt.x) || 0, Number(bIt.x) || 0, t),
                    y: lerp(Number(aIt.y) || 0, Number(bIt.y) || 0, t),
                    width: lerp(Number(aIt.width) || 0, Number(bIt.width) || 0, t),
                    height: lerp(Number(aIt.height) || 0, Number(bIt.height) || 0, t),
                    rotation: lerp(Number(aIt.rotation) || 0, Number(bIt.rotation) || 0, t),
                    opacity: lerp(aIt.opacity ?? 1, bIt.opacity ?? 1, t),
                });
            });
            _drawSlideItemsOrdered(ctx, drawList);
            ctx.restore();

            ctx.strokeStyle = 'rgba(212, 163, 89, 0.35)';
            ctx.lineWidth = 1;
            ctx.strokeRect(offX, offY, drawW, drawH);
        } finally {
            ctx.restore();
            state.isExportingPng = prevExport;
        }

        if (raw < 1) {
            _morphRafId = requestAnimationFrame(tick);
        } else {
            _renderPresentationSlide();
        }
    };
    _morphRafId = requestAnimationFrame(tick);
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
    _presHistory = [_presentationIndex];
    _presHistoryPos = 0;
    _presHoverLinkItem = null;
    _presentationActive = true;
    _setPresentationLaserActive(false);
    LaserManager.clear('presentation');
    overlay.hidden = false;
    overlay.style.display = 'flex';
    _syncPresentationHistoryButtons();
    _syncPresentationMorphButton();
    _renderPresentationSlide();

    if (!_presentationKeyHandler) {
        _presentationKeyHandler = (e) => {
            if (!_presentationActive) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                exitPresentationMode();
            } else if (e.altKey && e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                if (_presHistoryPos > 0) {
                    _presHistoryPos -= 1;
                    _transitionToSlide(_presHistory[_presHistoryPos], { pushHistory: false });
                }
            } else if (e.altKey && e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                if (_presHistoryPos < _presHistory.length - 1) {
                    _presHistoryPos += 1;
                    _transitionToSlide(_presHistory[_presHistoryPos], { pushHistory: false });
                }
            } else if (e.key && e.key.toLowerCase() === 'z' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                _setPresentationLaserActive(!_presentationLaserActive);
            } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                if (_presentationIndex < _presentationSlides.length - 1) {
                    _transitionToSlide(_presentationIndex + 1, { pushHistory: true });
                }
            } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
                e.preventDefault();
                e.stopPropagation();
                if (_presentationIndex > 0) {
                    _transitionToSlide(_presentationIndex - 1, { pushHistory: true });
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
    _cancelMorphAnimation();
    _presentationActive = false;
    _presHoverLinkItem = null;
    _presSlideViewport = null;
    _presHistory = [];
    _presHistoryPos = -1;
    _setPresentationLaserActive(false);
    LaserManager.clear('presentation');
    const canvas = document.getElementById('presentation-canvas');
    if (canvas) canvas.style.cursor = '';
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

    const presCanvas = document.getElementById('presentation-canvas');
    if (presCanvas) {
        const findHotspotAt = (ev) => {
            if (!_presentationActive || _presentationLaserActive || !_presSlideViewport) return null;
            const vp = _presSlideViewport;
            const rect = presCanvas.getBoundingClientRect();
            const px = (ev.clientX || 0) - rect.left;
            const py = (ev.clientY || 0) - rect.top;
            const wx = vp.slideX + (px - vp.offX) / Math.max(0.01, vp.scale);
            const wy = vp.slideY + (py - vp.offY) / Math.max(0.01, vp.scale);
            for (let i = vp.items.length - 1; i >= 0; i--) {
                const it = vp.items[i];
                if (!it || !it.presentationLinkFrameId) continue;
                const hasTarget = _presentationSlides.some((s) => s && s.id === it.presentationLinkFrameId);
                if (!hasTarget) continue;
                const bb = getItemBoundingBox(it);
                if (wx >= bb.x && wx <= bb.x + bb.width && wy >= bb.y && wy <= bb.y + bb.height) {
                    return it;
                }
            }
            return null;
        };
        presCanvas.addEventListener('pointermove', (ev) => {
            const hit = findHotspotAt(ev);
            presCanvas.style.cursor = hit ? 'pointer' : '';
            if (hit !== _presHoverLinkItem) {
                _presHoverLinkItem = hit;
                _renderPresentationSlide();
            }
        });
        presCanvas.addEventListener('click', (ev) => {
            const hit = findHotspotAt(ev);
            if (!hit) return;
            const targetIdx = _presentationSlides.findIndex((s) => s && s.id === hit.presentationLinkFrameId);
            if (targetIdx >= 0) _transitionToSlide(targetIdx, { pushHistory: true });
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

    const backBtn = document.getElementById('presentation-back-btn');
    const fwdBtn = document.getElementById('presentation-forward-btn');
    const morphBtn = document.getElementById('presentation-morph-toggle');
    const prevBtn = document.getElementById('presentation-prev-btn');
    const nextBtn = document.getElementById('presentation-next-btn');
    const exitBtn = document.getElementById('presentation-exit-btn');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            if (_presHistoryPos > 0) {
                _presHistoryPos -= 1;
                _transitionToSlide(_presHistory[_presHistoryPos], { pushHistory: false });
            }
        });
    }
    if (fwdBtn) {
        fwdBtn.addEventListener('click', () => {
            if (_presHistoryPos < _presHistory.length - 1) {
                _presHistoryPos += 1;
                _transitionToSlide(_presHistory[_presHistoryPos], { pushHistory: false });
            }
        });
    }
    if (morphBtn) {
        morphBtn.addEventListener('click', () => {
            _presentationMorphEnabled = !_presentationMorphEnabled;
            _syncPresentationMorphButton();
        });
    }
    if (prevBtn) {
        prevBtn.addEventListener('click', () => {
            if (_presentationIndex > 0) _transitionToSlide(_presentationIndex - 1, { pushHistory: true });
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener('click', () => {
            if (_presentationIndex < _presentationSlides.length - 1) _transitionToSlide(_presentationIndex + 1, { pushHistory: true });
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
