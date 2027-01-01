// Layer 3 (Rank R32): Canvas PNG Export, Selection Export, Clipboard & Print
// Strictly imports only <= R31 (state, ui-modals, canvas-core, canvas-render).

import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    isItemHidden,
} from './state.js';
import {
    showToast,
    boardPlainText,
    copyBoardPlainText,
} from './ui-modals.js';
import { t } from './i18n.js';
import {
    getItemBoundingBox,
    getCollectiveBoundingBox,
    getArrowCurveGeometry,
} from './canvas-core.js';
import { getStrokePathData } from './freehand.js';
import {
    mapBlendModeToCanvasOp,
    normalizeBlendMode,
    hasActiveImageFx,
    getProcessedImageDrawable,
    buildSvgClipMaskGeometry,
    getProceduralShaderCanvas,
} from './image-fx.js';
import {
    drawImageItem,
    drawVideoItem,
    drawArrow,
    drawTextItem,
    drawBoxItem,
    drawCircleItem,
    drawMeasureItem,
    drawStrokeItem,
    drawGridItem,
    drawGroupItem,
    drawCommentItem,
    drawLinkItem,
    drawTextListItem,
    drawCounterItem,
    drawRerouteItem,
    drawConnectorItem,
    drawFrameItem,
} from './canvas-render.js';
import {
    drawPortalItem,
    drawTableItem,
    drawPdfItem,
    drawAudioItem,
} from './canvas-widgets.js';

let _exportListenersBound = false;

function _invokeHookOrWindow(name, ...args) {
    if (hasHook(name)) return callHook(name, ...args);
    if (typeof window !== 'undefined' && typeof window[name] === 'function') return window[name](...args);
    return undefined;
}

export function structuredBoardLines(project) {
    const text = boardPlainText(project);
    if (!text.trim()) return [];
    const lines = [project.name || 'Board', ''];
    text.split('\n').forEach((row) => lines.push(row));
    return lines;
}

export function downloadStructuredBoardPng(project) {
    const raw = structuredBoardLines(project);
    if (!raw.length) {
        showToast('Board is empty, nothing to export.', 'error');
        return;
    }
    const maxChars = 90;
    const lines = [];
    raw.forEach((line) => {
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
    if (typeof window !== 'undefined') window.MoodMetrics?.track?.('export_png', { boardType: project?.type });
    showToast('Image exported as PNG.');
}

export function _computeExportCanvasMetrics(rawW, rawH) {
    const w = Math.max(1, Math.ceil(rawW));
    const h = Math.max(1, Math.ceil(rawH));
    const isCoarsePointer = (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
        && window.matchMedia('(pointer: coarse)').matches;
    const isTouch = isCoarsePointer
        || (typeof window !== 'undefined' && 'ontouchstart' in window)
        || (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0);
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

export function drawItemToExportCtx(e, exportCtx) {
    if (!e || !exportCtx || isItemHidden(e)) return;
    exportCtx.save();
    try {
        exportCtx.globalAlpha = e.opacity ?? 1;
        if (e.blendMode && e.blendMode !== 'normal') {
            exportCtx.globalCompositeOperation = mapBlendModeToCanvasOp(e.blendMode);
        }
        if (state.showDropShadow) {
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
        else if (e.type === 'frame') { drawFrameItem(exportCtx, e); }
        else if (e.type === 'portal') { drawPortalItem(exportCtx, e); }
        else if (e.type === 'table') { drawTableItem(exportCtx, e); }
        else if (e.type === 'pdf') { drawPdfItem(exportCtx, e); }
        else if (e.type === 'audio') { drawAudioItem(exportCtx, e); }
        else if (e.type === 'genNode') {
            if (typeof window !== 'undefined' && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.drawGenNodeOnCanvas(exportCtx, e);
            }
        } else if (e.type === 'moodtone') {
            if (typeof window !== 'undefined' && window.MoodtoneNodeManager) {
                window.MoodtoneNodeManager.drawMoodtoneOnCanvas(exportCtx, e);
            }
        }
    } finally {
        exportCtx.restore();
    }
}

export async function copyToClipboard() {
    const activeBoard = state.projects.find((p) => p.id === state.activeProjectId);
    if (activeBoard && (activeBoard.type === 'moodgantt' || (isShareReadOnly() && activeBoard.type === 'moodprompt'))) {
        copyBoardPlainText(activeBoard);
        return;
    }
    const visibleItems = state.items.filter((i) => i && !isItemHidden(i));
    if (visibleItems.length === 0) {
        showToast('Board is empty, nothing to copy.', 'error');
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    visibleItems.forEach((i) => {
        const r = getItemBoundingBox(i);
        minX = Math.min(minX, r.x);
        minY = Math.min(minY, r.y);
        maxX = Math.max(maxX, r.x + r.width);
        maxY = Math.max(maxY, r.y + r.height);
    });
    const padding = 50;
    const metrics = _computeExportCanvasMetrics(maxX - minX + padding * 2, maxY - minY + padding * 2);
    const n = document.createElement('canvas');
    n.width = metrics.width;
    n.height = metrics.height;
    const l = n.getContext('2d');
    if (!l) {
        showToast('Failed to copy to clipboard.', 'error');
        return;
    }

    const prevExportFlag = state.isExportingPng;
    state.isExportingPng = true;
    try {
        l.fillStyle = state.canvasBackgroundColor;
        l.fillRect(0, 0, n.width, n.height);
        l.scale(metrics.exportScale, metrics.exportScale);
        l.translate(-minX + padding, -minY + padding);

        visibleItems.forEach((item) => { if (item.type === 'frame') drawItemToExportCtx(item, l); });
        visibleItems.forEach((item) => { if (item.type !== 'frame' && item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, l); });
        visibleItems.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, l); });
        visibleItems.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, l); });
        visibleItems.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, l); });
    } finally {
        state.isExportingPng = prevExportFlag;
    }

    try {
        const blob = await new Promise((res) => n.toBlob(res, 'image/png'));
        if (!blob) throw new Error('Failed to encode PNG blob');
        const clipItem = new ClipboardItem({ 'image/png': blob });
        await navigator.clipboard.write([clipItem]);
        showToast('Board copied to clipboard.');
    } catch (err) {
        console.error('Failed to copy image to clipboard:', err);
        showToast('Failed to copy to clipboard.', 'error');
    }
}

export async function copySelectionToClipboard() {
    const visibleSel = (state.selectedItems || []).filter((i) => i && !isItemHidden(i));
    if (visibleSel.length === 0) {
        showToast(t('toastNoSelectionToCopy') || 'No items selected to copy.', 'error');
        return;
    }

    const canvas = document.createElement('canvas');
    let ctx = null;

    if (visibleSel.length === 1 && visibleSel[0].type === 'frame') {
        const frame = visibleSel[0];
        const fx = Number(frame.x) || 0;
        const fy = Number(frame.y) || 0;
        const fw = Math.max(10, Math.abs(Number(frame.width) || 400));
        const fh = Math.max(10, Math.abs(Number(frame.height) || 300));
        const x1 = Math.min(fx, fx + (Number(frame.width) || 0));
        const y1 = Math.min(fy, fy + (Number(frame.height) || 0));
        const x2 = Math.max(fx, fx + (Number(frame.width) || 0));
        const y2 = Math.max(fy, fy + (Number(frame.height) || 0));

        const enclosed = (state.items || []).filter((it) => {
            if (!it || it.id === frame.id || it.type === 'frame' || it.type === 'connector' || isItemHidden(it)) return false;
            const box = getItemBoundingBox(it);
            const cx = box.x + box.width / 2;
            const cy = box.y + box.height / 2;
            return cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2;
        });
        const idSet = new Set([frame.id, ...enclosed.map((it) => it.id)]);
        const connectors = (state.items || []).filter((c) => (
            c && c.type === 'connector' && !isItemHidden(c) && (idSet.has(c.sourceId) || idSet.has(c.targetId))
        ));

        const metrics = _computeExportCanvasMetrics(fw, fh);
        canvas.width = metrics.width;
        canvas.height = metrics.height;
        ctx = canvas.getContext('2d');
        if (!ctx) {
            showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
            return;
        }
        const prevExportFlag = state.isExportingPng;
        state.isExportingPng = true;
        try {
            ctx.fillStyle = state.canvasBackgroundColor || '#121110';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.scale(metrics.exportScale, metrics.exportScale);
            ctx.translate(-fx, -fy);
            drawItemToExportCtx(frame, ctx);
            enclosed.forEach((it) => { if (it.type !== 'link' && it.type !== 'comment') drawItemToExportCtx(it, ctx); });
            connectors.forEach((c) => drawItemToExportCtx(c, ctx));
            enclosed.forEach((it) => { if (it.type === 'link') drawItemToExportCtx(it, ctx); });
            enclosed.forEach((it) => { if (it.type === 'comment') drawItemToExportCtx(it, ctx); });
        } finally {
            state.isExportingPng = prevExportFlag;
        }
    } else if (visibleSel.length === 1 && visibleSel[0].type === 'image') {
        const single = visibleSel[0];
        const img = single.img;
        if (!(img && img.complete && img.naturalWidth > 0)) {
            showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
            return;
        }
        const hasTransforms = Boolean(
            single.crop ||
            Math.abs(Number(single.rotation) || 0) >= 1e-4 ||
            (single.scaleX || 1) !== 1 ||
            (single.scaleY || 1) !== 1 ||
            (single.caption && String(single.caption).trim()) ||
            (single.opacity ?? 1) !== 1
        );
        if (!hasTransforms) {
            const metrics = _computeExportCanvasMetrics(img.naturalWidth, img.naturalHeight);
            canvas.width = metrics.width;
            canvas.height = metrics.height;
            ctx = canvas.getContext('2d');
            if (!ctx) {
                showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
                return;
            }
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        } else {
            const bbox = getItemBoundingBox(single);
            const metrics = _computeExportCanvasMetrics(bbox.width, bbox.height);
            canvas.width = metrics.width;
            canvas.height = metrics.height;
            ctx = canvas.getContext('2d');
            if (!ctx) {
                showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
                return;
            }
            const prevExportFlag = state.isExportingPng;
            const prevDropShadow = state.showDropShadow;
            state.isExportingPng = true;
            state.showDropShadow = false;
            try {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.scale(metrics.exportScale, metrics.exportScale);
                ctx.translate(-bbox.x, -bbox.y);
                drawItemToExportCtx(single, ctx);
            } finally {
                state.isExportingPng = prevExportFlag;
                state.showDropShadow = prevDropShadow;
            }
        }
    } else {
        const bbox = getCollectiveBoundingBox(visibleSel);
        const padding = 24;
        const metrics = _computeExportCanvasMetrics(bbox.width + padding * 2, bbox.height + padding * 2);
        canvas.width = metrics.width;
        canvas.height = metrics.height;
        ctx = canvas.getContext('2d');
        if (!ctx) {
            showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
            return;
        }
        const prevExportFlag = state.isExportingPng;
        state.isExportingPng = true;
        try {
            ctx.fillStyle = state.canvasBackgroundColor || '#121110';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.scale(metrics.exportScale, metrics.exportScale);
            ctx.translate(-bbox.x + padding, -bbox.y + padding);

            const selectedSet = new Set(visibleSel);
            const toDraw = (state.items || []).filter((e) => e && !isItemHidden(e) && selectedSet.has(e));
            visibleSel.forEach((e) => { if (!toDraw.includes(e)) toDraw.push(e); });

            toDraw.forEach((item) => { if (item.type === 'frame') drawItemToExportCtx(item, ctx); });
            toDraw.forEach((item) => { if (item.type !== 'frame' && item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, ctx); });
            toDraw.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, ctx); });
            toDraw.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, ctx); });
            toDraw.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, ctx); });
        } finally {
            state.isExportingPng = prevExportFlag;
        }
    }

    try {
        if (typeof ClipboardItem === 'undefined' || !navigator?.clipboard?.write) {
            throw new Error('Clipboard image API unavailable');
        }
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        if (!blob) throw new Error('Failed to encode PNG blob');
        const clipItem = new ClipboardItem({ 'image/png': blob });
        await navigator.clipboard.write([clipItem]);
        showToast(t('toastSelectionCopiedClipboard') || 'Selection copied to clipboard.');
    } catch (err) {
        console.error('Failed to copy selection to clipboard:', err);
        showToast(t('toastSelectionCopyFailed') || 'Failed to copy selection to clipboard.', 'error');
    }
}

export function saveAsPng() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject) return;

    if (activeProject.type === 'storyflow') {
        _invokeHookOrWindow('saveStoryflowAsPdf', activeProject);
        return;
    }
    if (activeProject.type === 'moodgantt') {
        _invokeHookOrWindow('exportGanttAsPng', activeProject);
        return;
    }
    if (isShareReadOnly() && activeProject.type === 'moodprompt') {
        downloadStructuredBoardPng(activeProject);
        return;
    }

    const visibleItems = state.items.filter((i) => i && !isItemHidden(i));
    if (visibleItems.length === 0) {
        showToast('Board is empty, nothing to export.', 'error');
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    visibleItems.forEach((i) => {
        const r = getItemBoundingBox(i);
        minX = Math.min(minX, r.x);
        minY = Math.min(minY, r.y);
        maxX = Math.max(maxX, r.x + r.width);
        maxY = Math.max(maxY, r.y + r.height);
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

    const prevExportFlag = state.isExportingPng;
    state.isExportingPng = true;
    try {
        n.fillStyle = state.canvasBackgroundColor;
        n.fillRect(0, 0, s.width, s.height);
        n.scale(metrics.exportScale, metrics.exportScale);
        n.translate(-minX + padding, -minY + padding);

        visibleItems.forEach((item) => { if (item.type === 'frame') drawItemToExportCtx(item, n); });
        visibleItems.forEach((item) => { if (item.type !== 'frame' && item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
        visibleItems.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, n); });
        visibleItems.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, n); });
        visibleItems.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, n); });
    } finally {
        state.isExportingPng = prevExportFlag;
    }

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
    if (typeof window !== 'undefined') window.MoodMetrics?.track?.('export_png', { boardType: activeProject?.type });
    if (metrics.exportScale < 1) {
        const pct = Math.max(1, Math.round(metrics.exportScale * 100));
        showToast(`Image exported as PNG (scaled to ${pct}% to fit browser limits).`, 'info');
    } else {
        showToast('Image exported as PNG.');
    }
}

export function exportSelectionAsPng() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject) return;

    const visibleSel = state.selectedItems.filter((i) => i && !isItemHidden(i));
    if (visibleSel.length === 0) {
        showToast('No items selected to export.', 'error');
        return;
    }

    const bbox = getCollectiveBoundingBox(visibleSel);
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

    const prevExportFlag = state.isExportingPng;
    state.isExportingPng = true;
    try {
        n.fillStyle = state.canvasBackgroundColor;
        n.fillRect(0, 0, s.width, s.height);
        n.scale(metrics.exportScale, metrics.exportScale);
        n.translate(-bbox.x + padding, -bbox.y + padding);

        const selectedSet = new Set(visibleSel);
        const toDraw = state.items.filter((e) => e && !isItemHidden(e) && selectedSet.has(e));
        visibleSel.forEach((e) => { if (!toDraw.includes(e)) toDraw.push(e); });

        toDraw.forEach((item) => { if (item.type === 'frame') drawItemToExportCtx(item, n); });
        toDraw.forEach((item) => { if (item.type !== 'frame' && item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
        toDraw.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, n); });
        toDraw.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, n); });
        toDraw.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, n); });
    } finally {
        state.isExportingPng = prevExportFlag;
    }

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
    if (typeof window !== 'undefined') window.MoodMetrics?.track?.('export_png', { boardType: activeProject?.type });
    if (metrics.exportScale < 1) {
        const pct = Math.max(1, Math.round(metrics.exportScale * 100));
        showToast(`Selection exported as PNG (scaled to ${pct}% to fit browser limits).`, 'info');
    } else {
        showToast('Selection exported as PNG.');
    }
}

async function _hydrateAndDecodePrintImages(rootEl) {
    if (!rootEl) return;
    const lazyImgs = Array.from(rootEl.querySelectorAll('img.lazy-load[data-src], img[data-src]'));
    lazyImgs.forEach((img) => {
        const rawSrc = img.dataset.src;
        if (rawSrc && (_isSafeInlineImageDataUrl(rawSrc) || !/^[a-z][a-z0-9+.-]*:/i.test(rawSrc.trim()))) {
            img.src = rawSrc;
        }
        img.removeAttribute('data-src');
        img.classList.remove('lazy-load');
    });

    const imgsToDecode = Array.from(rootEl.querySelectorAll('img')).filter((img) => img.getAttribute('src'));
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
            new Promise((res) => setTimeout(res, 1500)),
        ]);
    }
}

export async function prepareAndPrint() {
    if (typeof document === 'undefined') return;
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    let activeRoot = document.getElementById('content-area') || document.body;
    if (activeProject) {
        const isLegacyPromptShare = isShareReadOnly() && activeProject.type === 'moodprompt';
        const nameEl = document.getElementById('print-project-name');
        const typeEl = document.getElementById('print-board-type');
        const dateEl = document.getElementById('print-date');

        if (nameEl) nameEl.textContent = activeProject.name || 'Untitled Board';
        if (typeEl) {
            typeEl.textContent =
                activeProject.type === 'moodinfinite' ? 'Moodinfinite' :
                isLegacyPromptShare ? 'Moodprompt (Legacy)' :
                activeProject.type === 'storyflow' ? 'Moodflow' :
                activeProject.type === 'moodgantt' ? 'Moodgantt' : 'Board';
        }
        if (dateEl) dateEl.textContent = new Date().toLocaleDateString();

        if (isLegacyPromptShare) {
            document.body.dataset.printTab = 'moodprompt';
        } else if (activeProject.type !== 'moodprompt') {
            document.body.dataset.printTab = activeProject.type;
        }
        if (typeof window !== 'undefined') window.MoodMetrics?.track?.('export_pdf', { boardType: activeProject?.type });

        if (activeProject.type === 'storyflow') {
            activeRoot = document.getElementById('storyflow-container') || activeRoot;
        } else if (isLegacyPromptShare) {
            activeRoot = document.getElementById('share-legacy-moodprompt-viewer') || activeRoot;
        } else if (activeProject.type === 'moodgantt') {
            activeRoot = document.getElementById('gantt-container') || activeRoot;
        } else if (activeProject.type === 'moodinfinite') {
            activeRoot = document.getElementById('moodinfinite-container') || activeRoot;
        }

        await _hydrateAndDecodePrintImages(activeRoot);
    }

    if (typeof window !== 'undefined') {
        const cleanup = () => {
            delete document.body.dataset.printTab;
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        window.print();
    }
}

export async function prepareAndPrintMoodprompts() {
    if (typeof document === 'undefined') return;
    const rawPrevTab = document.body.dataset.printTab;
    const prevPrintTab = rawPrevTab === 'moodprompts' ? undefined : rawPrevTab;
    const hadPrintTab = Boolean(prevPrintTab !== undefined);

    const nameEl = document.getElementById('print-project-name');
    const typeEl = document.getElementById('print-board-type');
    const dateEl = document.getElementById('print-date');
    if (nameEl) nameEl.textContent = 'Moodprompts';
    if (typeEl) typeEl.textContent = 'Moodprompts';
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString();

    document.body.dataset.printTab = 'moodprompts';

    const mpRoot = document.getElementById('mp-list') || document.getElementById('moodprompts-panel');
    if (mpRoot) {
        await _hydrateAndDecodePrintImages(mpRoot);
    }

    if (typeof window !== 'undefined') {
        const restorePrintTab = () => {
            if (hadPrintTab && prevPrintTab !== undefined) {
                document.body.dataset.printTab = prevPrintTab;
            } else {
                delete document.body.dataset.printTab;
            }
            window.removeEventListener('afterprint', restorePrintTab);
        };
        window.addEventListener('afterprint', restorePrintTab);
        window.print();
    }
}

function _escSvgXml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function _resolveImageDataHref(item) {
    if (!item) return '';
    if (hasActiveImageFx(item) && item.img && (item.img.naturalWidth || item.img.width) && typeof document !== 'undefined') {
        try {
            const processed = getProcessedImageDrawable(item, item.img, { exporting: true });
            if (processed && typeof processed.toDataURL === 'function') {
                const url = processed.toDataURL('image/png');
                if (_isSafeInlineImageDataUrl(url)) return url;
            }
        } catch (_) {}
    }
    if (item.imageId && state.globalImageCache && typeof state.globalImageCache[item.imageId] === 'string') {
        const cached = state.globalImageCache[item.imageId];
        if (_isSafeInlineImageDataUrl(cached)) return cached;
    }
    if (item.img && typeof item.img.src === 'string' && _isSafeInlineImageDataUrl(item.img.src)) {
        return item.img.src;
    }
    if (item.img && (item.img.naturalWidth || item.img.width) && typeof document !== 'undefined') {
        try {
            const c = document.createElement('canvas');
            c.width = item.img.naturalWidth || item.img.width;
            c.height = item.img.naturalHeight || item.img.height;
            const g = c.getContext('2d');
            if (g) {
                g.drawImage(item.img, 0, 0, c.width, c.height);
                const url = c.toDataURL('image/png');
                if (_isSafeInlineImageDataUrl(url)) return url;
            }
        } catch (_) {}
    }
    return '';
}

function _resolveShaderDataHref(item, w, h) {
    if (!item?.shaderFill?.preset || typeof document === 'undefined') return '';
    try {
        const shCanvas = getProceduralShaderCanvas(item, Math.abs(w), Math.abs(h), { exporting: true });
        if (shCanvas && typeof shCanvas.toDataURL === 'function') {
            const url = shCanvas.toDataURL('image/png');
            if (_isSafeInlineImageDataUrl(url)) return url;
        }
    } catch (_) {}
    return '';
}

export function exportBoardAsSvg(targetItems = null, options = {}) {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    const list = (Array.isArray(targetItems) ? targetItems : (state.items || [])).filter((i) => i && !isItemHidden(i));
    if (list.length === 0) {
        showToast('Board is empty, nothing to export.', 'error');
        return;
    }

    const pad = Number.isFinite(options?.padding) ? Number(options.padding) : 40;
    let vbX, vbY, vbW, vbH;
    if (options && options.bounds && typeof options.bounds === 'object') {
        vbX = (Number(options.bounds.x) || 0) - pad;
        vbY = (Number(options.bounds.y) || 0) - pad;
        vbW = Math.max(10, (Number(options.bounds.width) || 400) + pad * 2);
        vbH = Math.max(10, (Number(options.bounds.height) || 300) + pad * 2);
    } else {
        const bbox = getCollectiveBoundingBox(list);
        vbX = (bbox.x || 0) - pad;
        vbY = (bbox.y || 0) - pad;
        vbW = Math.max(10, (bbox.width || 400) + pad * 2);
        vbH = Math.max(10, (bbox.height || 300) + pad * 2);
    }

    const defs = [];
    const body = [];
    let clipSeq = 1;
    const allLookup = Array.isArray(state.items) ? state.items : list;

    const serializeItem = (item) => {
        if (!item || isItemHidden(item)) return '';
        const x = Number(item.x) || 0;
        const y = Number(item.y) || 0;
        const w = Number(item.width) || 0;
        const h = Number(item.height) || 0;
        const color = (typeof item.color === 'string' && item.color) ? item.color : (state.accentColor || '#D4A359');
        const op = item.opacity != null && Number(item.opacity) !== 1 ? ` opacity="${Number(item.opacity)}"` : '';
        const blend = item.blendMode && normalizeBlendMode(item.blendMode) !== 'normal'
            ? ` style="mix-blend-mode:${normalizeBlendMode(item.blendMode)}"`
            : '';
        const cx = x + w / 2;
        const cy = y + h / 2;
        const rotDeg = ((Number(item.rotation) || 0) * 180) / Math.PI;
        const sx = item.scaleX || 1;
        const sy = item.scaleY || 1;
        const hasTf = Math.abs(rotDeg) > 0.01 || sx !== 1 || sy !== 1;
        const tf = hasTf ? ` transform="translate(${cx} ${cy}) rotate(${rotDeg.toFixed(2)}) scale(${sx} ${sy}) translate(${-cx} ${-cy})"` : '';

        if (item.type === 'frame') {
            const title = (item.title != null && String(item.title).trim()) ? String(item.title).trim() : 'Frame';
            const shHref = _resolveShaderDataHref(item, w, h);
            const bgEl = shHref
                ? `<image href="${_escSvgXml(shHref)}" x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}" preserveAspectRatio="none" opacity="${Number(item.shaderFill?.opacity) || 1}" />`
                : `<rect x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}" fill="rgba(255,255,255,0.03)" />`;
            return `<g${op}${blend}${tf}>${bgEl}<rect x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}" fill="none" stroke="${_escSvgXml(color)}" stroke-width="2" stroke-dasharray="8 4" /><rect x="${x}" y="${y}" width="${Math.min(Math.abs(w), Math.max(64, title.length * 8 + 16))}" height="22" fill="${_escSvgXml(color)}" /><text x="${x + 8}" y="${y + 15}" fill="#121110" font-family="Plus Jakarta Sans, sans-serif" font-size="12" font-weight="700">${_escSvgXml(title)}</text></g>`;
        }
        if (item.type === 'box') {
            const shape = item.shape || 'rect';
            const isFill = !item.style || item.style === 'fill';
            const shHref = isFill ? _resolveShaderDataHref(item, w, h) : '';
            const fillAttr = isFill && !shHref ? _escSvgXml(color) : 'none';
            const strokeAttr = isFill ? 'none' : _escSvgXml(color);
            const sw = isFill ? '0' : '4';
            let shapeGeom = '';
            let shapeEl = '';
            if (shape === 'diamond') {
                const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
                shapeGeom = `<polygon points="${pts}" />`;
                shapeEl = `<polygon points="${pts}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${sw}" />`;
            } else {
                const rx = shape === 'pill'
                    ? Math.min(Math.abs(w) / 2, Math.abs(h) / 2)
                    : (shape === 'rounded' ? Math.min(16, Math.abs(w) / 4, Math.abs(h) / 4) : 0);
                const rxAttr = rx > 0 ? ` rx="${rx}" ry="${rx}"` : '';
                shapeGeom = `<rect x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}"${rxAttr} />`;
                shapeEl = `<rect x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}"${rxAttr} fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${sw}" />`;
            }
            if (shHref) {
                const cid = `svg_sh_${clipSeq++}`;
                defs.push(`<clipPath id="${cid}">${shapeGeom}</clipPath>`);
                shapeEl = `<g clip-path="url(#${cid})"><image href="${_escSvgXml(shHref)}" x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}" preserveAspectRatio="none" opacity="${Number(item.shaderFill?.opacity) || 1}" /></g>${shapeEl}`;
            }
            const labelEl = (item.text != null && String(item.text).trim())
                ? `<text x="${x + w / 2}" y="${y + h / 2}" dominant-baseline="central" text-anchor="middle" fill="#F4F1EA" font-family="Plus Jakarta Sans, sans-serif" font-size="14">${_escSvgXml(String(item.text))}</text>`
                : '';
            return `<g${op}${blend}${tf}>${shapeEl}${labelEl}</g>`;
        }
        if (item.type === 'circle') {
            const isFill = !item.style || item.style === 'fill';
            const shHref = isFill ? _resolveShaderDataHref(item, w, h) : '';
            const fillAttr = isFill && !shHref ? _escSvgXml(color) : 'none';
            const strokeAttr = isFill ? 'none' : _escSvgXml(color);
            const sw = isFill ? '0' : '4';
            let shapeEl = `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${Math.abs(w) / 2}" ry="${Math.abs(h) / 2}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${sw}" />`;
            if (shHref) {
                const cid = `svg_sh_${clipSeq++}`;
                defs.push(`<clipPath id="${cid}"><ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${Math.abs(w) / 2}" ry="${Math.abs(h) / 2}" /></clipPath>`);
                shapeEl = `<g clip-path="url(#${cid})"><image href="${_escSvgXml(shHref)}" x="${x}" y="${y}" width="${Math.abs(w)}" height="${Math.abs(h)}" preserveAspectRatio="none" opacity="${Number(item.shaderFill?.opacity) || 1}" /></g>${shapeEl}`;
            }
            const labelEl = (item.text != null && String(item.text).trim())
                ? `<text x="${x + w / 2}" y="${y + h / 2}" dominant-baseline="central" text-anchor="middle" fill="#F4F1EA" font-family="Plus Jakarta Sans, sans-serif" font-size="14">${_escSvgXml(String(item.text))}</text>`
                : '';
            return `<g${op}${blend}${tf}>${shapeEl}${labelEl}</g>`;
        }
        if (item.type === 'text' || item.type === 'comment' || item.type === 'counter') {
            const lines = [];
            if (item.title != null && String(item.title).trim()) lines.push(String(item.title));
            if (item.type === 'counter') lines.push(String(item.value ?? 0));
            else if (item.text != null && String(item.text) !== '') lines.push(...String(item.text).split(/\r?\n/));
            const bgFill = item.type === 'comment' ? _escSvgXml(color) : (item.bgColor ? _escSvgXml(item.bgColor) : 'none');
            const rectW = Math.max(40, w || 140);
            const rectH = Math.max(28, h || 44);
            const rectEl = bgFill !== 'none'
                ? `<rect x="${x}" y="${y}" width="${rectW}" height="${rectH}" rx="${item.type === 'comment' ? 6 : 2}" fill="${bgFill}" />`
                : `<rect x="${x}" y="${y}" width="${rectW}" height="${rectH}" fill="transparent" stroke="${_escSvgXml(color)}" stroke-width="1" stroke-opacity="0.35" />`;
            const textColor = item.type === 'comment' ? '#121110' : (item.color || '#F4F1EA');
            const fontSize = Number(item.fontSize) || 16;
            const tspans = lines.map((line, li) => (
                `<tspan x="${x + 10}" dy="${li === 0 ? 0 : Math.round(fontSize * 1.25)}">${_escSvgXml(line)}</tspan>`
            )).join('');
            const textEl = tspans
                ? `<text x="${x + 10}" y="${y + fontSize + 8}" fill="${_escSvgXml(textColor)}" font-family="${_escSvgXml(item.fontFamily || 'Plus Jakarta Sans')}, sans-serif" font-size="${fontSize}">${tspans}</text>`
                : '';
            return `<g${op}${blend}${tf}>${rectEl}${textEl}</g>`;
        }
        if (item.type === 'image') {
            const href = _resolveImageDataHref(item);
            let imgMarkup = '';
            if (href) {
                const c = item.crop;
                const hasShapeMask = item.maskShape && item.maskShape !== 'rect';
                if (c && Number.isFinite(c.w) && Number.isFinite(c.h) && c.w > 0 && c.h > 0) {
                    const cid = `svg_crop_${clipSeq++}`;
                    const cxFrac = Math.max(0, Math.min(1, Number(c.x) || 0));
                    const cyFrac = Math.max(0, Math.min(1, Number(c.y) || 0));
                    const cwFrac = Math.max(0.01, Math.min(1 - cxFrac, Number(c.w)));
                    const chFrac = Math.max(0.01, Math.min(1 - cyFrac, Number(c.h)));
                    const clipGeom = hasShapeMask
                        ? buildSvgClipMaskGeometry(x, y, w, h, item.maskShape, item.maskRadius)
                        : `<rect x="${x}" y="${y}" width="${w}" height="${h}" />`;
                    defs.push(`<clipPath id="${cid}">${clipGeom}</clipPath>`);
                    const fullW = w / cwFrac;
                    const fullH = h / chFrac;
                    const imgX = x - cxFrac * fullW;
                    const imgY = y - cyFrac * fullH;
                    imgMarkup = `<g clip-path="url(#${cid})"><image href="${_escSvgXml(href)}" x="${imgX}" y="${imgY}" width="${fullW}" height="${fullH}" preserveAspectRatio="none" /></g>`;
                } else if (hasShapeMask) {
                    const cid = `svg_mask_${clipSeq++}`;
                    defs.push(`<clipPath id="${cid}">${buildSvgClipMaskGeometry(x, y, w, h, item.maskShape, item.maskRadius)}</clipPath>`);
                    imgMarkup = `<g clip-path="url(#${cid})"><image href="${_escSvgXml(href)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" /></g>`;
                } else {
                    imgMarkup = `<image href="${_escSvgXml(href)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" />`;
                }
            } else {
                imgMarkup = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#24201B" stroke="#7A6E60" />`;
            }
            const rawCaption = (item.caption != null && item.caption !== '') ? item.caption : (item.label || '');
            const capEl = rawCaption
                ? `<text x="${x + 12}" y="${y + 24}" fill="${_escSvgXml(state.accentColor || '#D4A359')}" font-family="Plus Jakarta Sans, sans-serif" font-size="13" font-weight="700">${_escSvgXml(rawCaption)}</text>`
                : '';
            return `<g${op}${blend}${tf}>${imgMarkup}${capEl}</g>`;
        }
        if (item.type === 'stroke' && Array.isArray(item.points) && item.points.length > 0) {
            if (item.strokeStyle !== 'classic') {
                const pathData = getStrokePathData(item);
                if (pathData && pathData.svgPath) {
                    return `<path${op} d="${pathData.svgPath}" fill="${_escSvgXml(color)}" />`;
                }
            }
            const pts = item.points.map((p) => `${Number(p.x) || 0},${Number(p.y) || 0}`).join(' ');
            const sw = Math.max(0.75, Number(item.strokeWidth) || 3);
            return `<polyline${op} fill="none" stroke="${_escSvgXml(color)}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />`;
        }
        if (item.type === 'arrow') {
            const g = getArrowCurveGeometry(item);
            if (g.len < 0.5) return '';
            const baseW = Math.max(1.25, Number(item.strokeWidth) || 2.25);
            const headLength = Math.min(g.len * 0.45, baseW * 4.8);
            const spread = 0.40;
            const notchDist = headLength * 0.78;
            const innerBaseX = g.ex - notchDist * Math.cos(g.endAngle);
            const innerBaseY = g.ey - notchDist * Math.sin(g.endAngle);
            const rightBaseX = g.ex - headLength * Math.cos(g.endAngle - spread);
            const rightBaseY = g.ey - headLength * Math.sin(g.endAngle - spread);
            const leftBaseX = g.ex - headLength * Math.cos(g.endAngle + spread);
            const leftBaseY = g.ey - headLength * Math.sin(g.endAngle + spread);
            const shaftD = Math.abs(g.bend) > 0.5
                ? `M${g.sx},${g.sy} Q${g.cpX},${g.cpY} ${innerBaseX},${innerBaseY}`
                : `M${g.sx},${g.sy} L${innerBaseX},${innerBaseY}`;
            const escapedColor = _escSvgXml(color);
            return `<g${op}><path d="${shaftD}" fill="none" stroke="${escapedColor}" stroke-width="${baseW}" stroke-linecap="round" /><polygon points="${g.ex},${g.ey} ${rightBaseX},${rightBaseY} ${innerBaseX},${innerBaseY} ${leftBaseX},${leftBaseY}" fill="${escapedColor}" /></g>`;
        }
        if (item.type === 'measure') {
            return `<line${op} x1="${Number(item.startX) || 0}" y1="${Number(item.startY) || 0}" x2="${Number(item.endX) || 0}" y2="${Number(item.endY) || 0}" stroke="${_escSvgXml(color)}" stroke-width="3" />`;
        }
        if (item.type === 'connector') {
            const src = allLookup.find((it) => it && it.id === item.sourceId);
            const dst = allLookup.find((it) => it && it.id === item.targetId);
            const sb = src ? getItemBoundingBox(src) : null;
            const db = dst ? getItemBoundingBox(dst) : null;
            const x1 = sb ? (sb.x + sb.width / 2) : (Number(item.computedStartX) || 0);
            const y1 = sb ? (sb.y + sb.height / 2) : (Number(item.computedStartY) || 0);
            const x2 = db ? (db.x + db.width / 2) : (Number(item.endX) || x1);
            const y2 = db ? (db.y + db.height / 2) : (Number(item.endY) || y1);
            const lbl = (item.label != null && String(item.label).trim())
                ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" fill="#F4F1EA" font-family="Plus Jakarta Sans, sans-serif" font-size="12">${_escSvgXml(String(item.label))}</text>`
                : '';
            return `<g${op}><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${_escSvgXml(color)}" stroke-width="2" />${lbl}</g>`;
        }
        if (item.type === 'group' && Array.isArray(item.items)) {
            return `<g${op}${tf}>${item.items.map(serializeItem).join('')}</g>`;
        }
        const summary = item.title || item.text || item.url || item.type || 'Item';
        return `<g${op}${tf}><rect x="${x}" y="${y}" width="${Math.max(40, w || 160)}" height="${Math.max(28, h || 48)}" fill="#24201B" stroke="${_escSvgXml(color)}" /><text x="${x + 10}" y="${y + 22}" fill="#F4F1EA" font-family="Plus Jakarta Sans, sans-serif" font-size="13">${_escSvgXml(summary)}</text></g>`;
    };

    list.filter((i) => i.type === 'frame').forEach((i) => body.push(serializeItem(i)));
    list.filter((i) => i.type !== 'frame' && i.type !== 'connector' && i.type !== 'link' && i.type !== 'comment').forEach((i) => body.push(serializeItem(i)));
    list.filter((i) => i.type === 'connector').forEach((i) => body.push(serializeItem(i)));
    list.filter((i) => i.type === 'link').forEach((i) => body.push(serializeItem(i)));
    list.filter((i) => i.type === 'comment').forEach((i) => body.push(serializeItem(i)));

    const defsTag = defs.length ? `<defs>${defs.join('')}</defs>` : '';
    const svgString = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${vbW}" height="${vbH}" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">`,
        defsTag,
        `<rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="${_escSvgXml(state.canvasBackgroundColor || '#121110')}" />`,
        body.join(''),
        `</svg>`,
    ].join('');

    if (options && options.dryRun) {
        return svgString;
    }

    const filename = (options && options.filename)
        ? String(options.filename)
        : `${activeProject && activeProject.name ? activeProject.name : 'moodboard'}.svg`;
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.download = filename;
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Board exported as SVG.');
    return svgString;
}

export function setupCanvasExportListeners() {
    if (_exportListenersBound || typeof document === 'undefined') return;
    _exportListenersBound = true;

    if (dom.savePngBtn) dom.savePngBtn.addEventListener('click', saveAsPng);
    if (dom.printBtn) dom.printBtn.addEventListener('click', prepareAndPrint);

    const exportSvgBtn = dom.exportSvgBtn || document.getElementById('export-svg-btn');
    if (exportSvgBtn) exportSvgBtn.addEventListener('click', () => exportBoardAsSvg());

    const exportSheetBtn = document.getElementById('export-sheet-btn');
    if (exportSheetBtn) {
        exportSheetBtn.addEventListener('click', () => {
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (!activeProject || activeProject.type !== 'storyflow') {
                showToast('Export as Sheet is only available for Moodflow boards.', 'error');
                return;
            }
            _invokeHookOrWindow('exportMoodflowAsSheet', activeProject);
        });
    }

    const copyBtn = document.getElementById('copy-to-clipboard-btn');
    if (copyBtn) copyBtn.addEventListener('click', copyToClipboard);

    if (dom.copySelectionClipboardBtn) dom.copySelectionClipboardBtn.addEventListener('click', copySelectionToClipboard);
    if (dom.contextCopySelectionBtn) {
        dom.contextCopySelectionBtn.addEventListener('click', () => {
            copySelectionToClipboard();
            if (dom.contextMenu) dom.contextMenu.style.display = 'none';
        });
    }
    if (dom.exportSelectionPngBtn) dom.exportSelectionPngBtn.addEventListener('click', exportSelectionAsPng);
    if (dom.contextExportSelectionBtn) {
        dom.contextExportSelectionBtn.addEventListener('click', () => {
            exportSelectionAsPng();
            if (dom.contextMenu) dom.contextMenu.style.display = 'none';
        });
    }
}
