// Layer 3 (Rank R32) — Canvas PNG Export, Selection Export, Clipboard & Print
// Strictly imports only <= R31 (state, ui-modals, canvas-core, canvas-render).

import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
} from './state.js';
import {
    showToast,
    boardPlainText,
    copyBoardPlainText,
} from './ui-modals.js';
import {
    getItemBoundingBox,
    getCollectiveBoundingBox,
} from './canvas-core.js';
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
} from './canvas-render.js';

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
    if (!e || !exportCtx) return;
    exportCtx.save();
    try {
        exportCtx.globalAlpha = e.opacity ?? 1;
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
    if (state.items.length === 0) {
        showToast('Board is empty, nothing to copy.', 'error');
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.items.forEach((i) => {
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

        state.items.forEach((item) => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, l); });
        state.items.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, l); });
        state.items.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, l); });
        state.items.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, l); });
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

export function saveAsPng() {
    const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
    if (!activeProject) return;

    if (activeProject.type === 'storyflow') {
        _invokeHookOrWindow('saveStoryflowAsPdf', activeProject);
        return;
    }
    if (activeProject.type === 'moodgantt' || (isShareReadOnly() && activeProject.type === 'moodprompt')) {
        downloadStructuredBoardPng(activeProject);
        return;
    }

    if (state.items.length === 0) {
        showToast('Board is empty, nothing to export.', 'error');
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.items.forEach((i) => {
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

        state.items.forEach((item) => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
        state.items.forEach((item) => { if (item.type === 'connector') drawItemToExportCtx(item, n); });
        state.items.forEach((item) => { if (item.type === 'link') drawItemToExportCtx(item, n); });
        state.items.forEach((item) => { if (item.type === 'comment') drawItemToExportCtx(item, n); });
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

    if (state.selectedItems.length === 0) {
        showToast('No items selected to export.', 'error');
        return;
    }

    const bbox = getCollectiveBoundingBox(state.selectedItems);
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

        const selectedSet = new Set(state.selectedItems);
        const toDraw = state.items.filter((e) => selectedSet.has(e));
        state.selectedItems.forEach((e) => { if (!toDraw.includes(e)) toDraw.push(e); });

        toDraw.forEach((item) => { if (item.type !== 'comment' && item.type !== 'link' && item.type !== 'connector') drawItemToExportCtx(item, n); });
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

export function setupCanvasExportListeners() {
    if (_exportListenersBound || typeof document === 'undefined') return;
    _exportListenersBound = true;

    if (dom.savePngBtn) dom.savePngBtn.addEventListener('click', saveAsPng);
    if (dom.printBtn) dom.printBtn.addEventListener('click', prepareAndPrint);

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

    if (dom.exportSelectionPngBtn) dom.exportSelectionPngBtn.addEventListener('click', exportSelectionAsPng);
    if (dom.contextExportSelectionBtn) {
        dom.contextExportSelectionBtn.addEventListener('click', () => {
            exportSelectionAsPng();
            if (dom.contextMenu) dom.contextMenu.style.display = 'none';
        });
    }
}
