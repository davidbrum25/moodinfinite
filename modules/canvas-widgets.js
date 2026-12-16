// Layer 2 (Rank R25) — Canvas Productivity Card Renderers & Local Hit-Testing
// Renders Portal, Table, PDF, and Voice Note cards on 2D Canvas and Export Contexts.
// Imports ONLY state.js, color-utils.js, and storage.js (strictly <= R25).

import { state } from './state.js';
import { contrastInk, hexToRgba, getLuminance } from './color-utils.js';
import { getFileMeta } from './storage.js';

export const TABLE_STATUS_CYCLE = ['To do', 'In progress', 'Review', 'Done'];

const TABLE_STATUS_COLORS = {
    'to do': '#64748B',
    'todo': '#64748B',
    'pendiente': '#64748B',
    'in progress': '#D4A359',
    'doing': '#D4A359',
    'en progreso': '#D4A359',
    'review': '#9B7EDE',
    'revisión': '#9B7EDE',
    'revision': '#9B7EDE',
    'done': '#3FB978',
    'complete': '#3FB978',
    'listo': '#3FB978',
    'hecho': '#3FB978',
};

const DEFAULT_TABLE_COLUMNS = [
    { id: 'c1', name: 'Item', type: 'text', width: 150 },
    { id: 'c2', name: 'Status', type: 'status', width: 112 },
    { id: 'c3', name: 'Budget', type: 'number', width: 96 },
];

function _canvasThemePalette(accentHex) {
    const bgHex = typeof state.canvasBackgroundColor === 'string' && state.canvasBackgroundColor
        ? state.canvasBackgroundColor
        : '#121110';
    const isDark = getLuminance(bgHex) < 0.45;
    const accent = (typeof accentHex === 'string' && accentHex) ? accentHex : (state.accentColor || '#D4A359');
    return isDark
        ? {
            isDark: true,
            surface: '#1F1B17',
            surfaceAlt: '#27221D',
            headerBg: '#171411',
            border: '#4D453B',
            ink: '#F4F1EA',
            muted: '#B5ACA0',
            pillBg: '#2C2620',
            accent,
            accentInk: contrastInk(accent),
        }
        : {
            isDark: false,
            surface: '#FAF7F0',
            surfaceAlt: '#F0ECE2',
            headerBg: '#EAE4D7',
            border: '#B8AF9F',
            ink: '#171513',
            muted: '#5D5549',
            pillBg: '#E6DFD1',
            accent,
            accentInk: contrastInk(accent),
        };
}

function _roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, rad);
        return;
    }
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
}

function _truncateText(ctx, text, maxW) {
    const str = text == null ? '' : String(text);
    if (!str || maxW <= 6) return '';
    if (ctx.measureText(str).width <= maxW) return str;
    let out = str;
    while (out.length > 0 && ctx.measureText(out + '…').width > maxW) {
        out = out.slice(0, -1);
    }
    return out ? out + '…' : '';
}

function _worldToLocal(item, worldPos, defaultW, defaultH) {
    if (!item || !worldPos) return null;
    const w = (Number.isFinite(Number(item.width)) && Number(item.width) > 0) ? Number(item.width) : defaultW;
    const h = (Number.isFinite(Number(item.height)) && Number(item.height) > 0) ? Number(item.height) : defaultH;
    const cx = (Number(item.x) || 0) + w / 2;
    const cy = (Number(item.y) || 0) + h / 2;
    const dx = Number(worldPos.x) - cx;
    const dy = Number(worldPos.y) - cy;
    const rot = -(Number(item.rotation) || 0);
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const sx = (Number.isFinite(Number(item.scaleX)) && Number(item.scaleX) !== 0) ? Number(item.scaleX) : 1;
    const sy = (Number.isFinite(Number(item.scaleY)) && Number(item.scaleY) !== 0) ? Number(item.scaleY) : 1;
    const lx = (dx * cos - dy * sin) / sx;
    const ly = (dx * sin + dy * cos) / sy;
    return { x: lx, y: ly, w, h };
}

function _formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return 'Local file';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function _formatDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function getStatusColor(value) {
    const key = String(value || '').trim().toLowerCase();
    return TABLE_STATUS_COLORS[key] || '#52525B';
}

export function getNextTableStatus(current) {
    const raw = String(current || '').trim();
    const idx = TABLE_STATUS_CYCLE.findIndex((s) => s.toLowerCase() === raw.toLowerCase());
    if (idx === -1) return TABLE_STATUS_CYCLE[0];
    return TABLE_STATUS_CYCLE[(idx + 1) % TABLE_STATUS_CYCLE.length];
}

export function computeTableDimensions(item) {
    if (!item || typeof item !== 'object') {
        return { width: 358, height: 186, headerH: 38, colHeaderH: 28, rowH: 30, footerH: 30, colWidths: [150, 112, 96] };
    }
    if (!Array.isArray(item.columns) || item.columns.length === 0) {
        item.columns = DEFAULT_TABLE_COLUMNS.map((c) => ({ ...c }));
    }
    if (!Array.isArray(item.rows)) {
        item.rows = [];
    }
    const headerH = 38;
    const colHeaderH = 28;
    const rowH = 30;
    const footerH = item.showSum !== false ? 30 : 0;
    const padBottom = 8;

    const colWidths = item.columns.map((c) => {
        const w = Number(c?.width);
        return (Number.isFinite(w) && w >= 70) ? w : (c?.type === 'status' ? 112 : (c?.type === 'number' ? 96 : 140));
    });
    const rawSumW = colWidths.reduce((acc, w) => acc + w, 0);
    const width = Math.max(280, rawSumW);
    if (rawSumW < width && colWidths.length > 0) {
        colWidths[0] += width - rawSumW;
    }
    const height = headerH + colHeaderH + item.rows.length * rowH + footerH + padBottom;
    if (item.width !== width || item.height !== height) {
        item.width = width;
        item.height = height;
        item._isDirty = true;
        delete item._cachedBox;
    }
    return { width, height, headerH, colHeaderH, rowH, footerH, colWidths };
}

export function _getTableCellRawValue(row, col, colIdx) {
    if (!row || !col) return '';
    if (row.cells && typeof row.cells === 'object') {
        if (Object.prototype.hasOwnProperty.call(row.cells, col.id)) return row.cells[col.id];
        if (Object.prototype.hasOwnProperty.call(row.cells, String(colIdx))) return row.cells[String(colIdx)];
    }
    if (Array.isArray(row)) return row[colIdx] ?? '';
    if (Object.prototype.hasOwnProperty.call(row, col.id)) return row[col.id];
    return '';
}

export function _setTableCellRawValue(row, col, colIdx, nextVal) {
    if (!row || !col) return;
    if (!row.cells || typeof row.cells !== 'object') row.cells = {};
    row.cells[col.id] = nextVal;
}

// ── 1. Portal Card ────────────────────────────────────────────────────────────

export function drawPortalItem(ctx, item) {
    if (!ctx || !item) return;
    const w = (Number.isFinite(Number(item.width)) && Number(item.width) > 0) ? Number(item.width) : 240;
    const h = (Number.isFinite(Number(item.height)) && Number(item.height) > 0) ? Number(item.height) : 84;
    if (!item.width) item.width = w;
    if (!item.height) item.height = h;
    const pal = _canvasThemePalette(item.color);

    const targetBoard = (state.projects || []).find((p) => p && String(p.id) === String(item.targetBoardId));
    const title = (item.title && String(item.title).trim())
        || (targetBoard && targetBoard.name)
        || item.targetBoardName
        || 'Portal';
    const typeLabel = targetBoard
        ? (targetBoard.type === 'storyflow' ? 'StoryFlow' : targetBoard.type === 'moodgantt' ? 'MoodGantt' : 'Board')
        : (item.targetBoardType === 'storyflow' ? 'StoryFlow' : item.targetBoardType === 'moodgantt' ? 'MoodGantt' : 'Missing target');
    const subLabel = targetBoard ? `${typeLabel} → ${targetBoard.name}` : `Target: ${item.targetBoardName || typeLabel}`;

    ctx.save();
    try {
        ctx.translate((Number(item.x) || 0) + w / 2, (Number(item.y) || 0) + h / 2);
        ctx.rotate(Number(item.rotation) || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha *= (item.opacity ?? 1);

        const x = -w / 2;
        const y = -h / 2;

        _roundRectPath(ctx, x, y, w, h, 8);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.strokeStyle = targetBoard ? pal.accent : '#E06C75';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Left accent stripe
        _roundRectPath(ctx, x + 2, y + 8, 4, h - 16, 2);
        ctx.fillStyle = targetBoard ? pal.accent : '#E06C75';
        ctx.fill();

        // Open pill button on right
        const btnW = 62;
        const btnH = 28;
        const btnX = x + w - btnW - 12;
        const btnY = -btnH / 2;
        _roundRectPath(ctx, btnX, btnY, btnW, btnH, 6);
        ctx.fillStyle = targetBoard ? pal.accent : pal.pillBg;
        ctx.fill();

        ctx.fillStyle = targetBoard ? pal.accentInk : pal.muted;
        ctx.font = "700 11px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Open ↗', btnX + btnW / 2, btnY + btnH / 2 + 0.5);

        // Title & subtitle
        const textX = x + 16;
        const textMaxW = Math.max(40, btnX - textX - 10);
        ctx.fillStyle = pal.ink;
        ctx.font = "700 14px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(_truncateText(ctx, title, textMaxW), textX, y + 29);

        ctx.fillStyle = targetBoard ? pal.muted : '#E06C75';
        ctx.font = "500 11px 'Plus Jakarta Sans', sans-serif";
        ctx.fillText(_truncateText(ctx, subLabel, textMaxW), textX, y + 54);
    } finally {
        ctx.restore();
    }
}

export function getPortalOpenBtnHit(item, worldPos) {
    const local = _worldToLocal(item, worldPos, 240, 84);
    if (!local) return false;
    const { x, y, w, h } = local;
    const btnX = w / 2 - 62 - 12;
    const btnY = -14;
    return x >= btnX - 4 && x <= w / 2 - 4 && y >= Math.max(-h / 2 + 4, btnY - 6) && y <= Math.min(h / 2 - 4, btnY + 34);
}

// ── 2. Lightweight Typed Table Card ───────────────────────────────────────────

export function drawTableItem(ctx, item) {
    if (!ctx || !item) return;
    const dims = computeTableDimensions(item);
    const { width: w, height: h, headerH, colHeaderH, rowH, footerH, colWidths } = dims;
    const pal = _canvasThemePalette(item.color);

    ctx.save();
    try {
        ctx.translate((Number(item.x) || 0) + w / 2, (Number(item.y) || 0) + h / 2);
        ctx.rotate(Number(item.rotation) || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha *= (item.opacity ?? 1);

        const x0 = -w / 2;
        const y0 = -h / 2;

        _roundRectPath(ctx, x0, y0, w, h, 8);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Title bar
        ctx.save();
        _roundRectPath(ctx, x0, y0, w, h, 8);
        ctx.clip();

        ctx.fillStyle = pal.headerBg;
        ctx.fillRect(x0, y0, w, headerH);
        ctx.fillStyle = pal.accent;
        ctx.fillRect(x0, y0, 4, headerH);

        ctx.fillStyle = pal.ink;
        ctx.font = "700 14px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(_truncateText(ctx, item.title || 'Table', w - 28), x0 + 14, y0 + headerH / 2);

        // Column headers
        const colHdrY = y0 + headerH;
        ctx.fillStyle = pal.surfaceAlt;
        ctx.fillRect(x0, colHdrY, w, colHeaderH);

        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0, colHdrY);
        ctx.lineTo(x0 + w, colHdrY);
        ctx.moveTo(x0, colHdrY + colHeaderH);
        ctx.lineTo(x0 + w, colHdrY + colHeaderH);
        ctx.stroke();

        let curX = x0;
        item.columns.forEach((col, cIdx) => {
            const cw = colWidths[cIdx];
            ctx.fillStyle = pal.muted;
            ctx.font = "700 11px 'Plus Jakarta Sans', sans-serif";
            ctx.textAlign = col.type === 'number' ? 'right' : 'left';
            ctx.textBaseline = 'middle';
            const tx = col.type === 'number' ? (curX + cw - 10) : (curX + 10);
            ctx.fillText(_truncateText(ctx, col.name || `Col ${cIdx + 1}`, cw - 18), tx, colHdrY + colHeaderH / 2);
            curX += cw;
            if (cIdx < item.columns.length - 1) {
                ctx.beginPath();
                ctx.moveTo(curX, colHdrY);
                ctx.lineTo(curX, y0 + h - 8);
                ctx.strokeStyle = hexToRgba(pal.border, 0.45);
                ctx.stroke();
            }
        });

        // Body rows
        const bodyY = colHdrY + colHeaderH;
        item.rows.forEach((row, rIdx) => {
            const ry = bodyY + rIdx * rowH;
            if (rIdx % 2 === 1) {
                ctx.fillStyle = hexToRgba(pal.isDark ? '#ffffff' : '#000000', 0.025);
                ctx.fillRect(x0, ry, w, rowH);
            }
            ctx.beginPath();
            ctx.moveTo(x0, ry + rowH);
            ctx.lineTo(x0 + w, ry + rowH);
            ctx.strokeStyle = hexToRgba(pal.border, 0.4);
            ctx.stroke();

            let cx = x0;
            item.columns.forEach((col, cIdx) => {
                const cw = colWidths[cIdx];
                const rawVal = _getTableCellRawValue(row, col, cIdx);
                const cellCenterY = ry + rowH / 2;
                if (col.type === 'status') {
                    const label = String(rawVal || TABLE_STATUS_CYCLE[0]);
                    const bgCol = getStatusColor(label);
                    const pw = Math.min(cw - 14, Math.max(54, label.length * 7 + 16));
                    const ph = 20;
                    const px = cx + 8;
                    const py = cellCenterY - ph / 2;
                    _roundRectPath(ctx, px, py, pw, ph, 10);
                    ctx.fillStyle = bgCol;
                    ctx.fill();
                    ctx.fillStyle = contrastInk(bgCol);
                    ctx.font = "700 10.5px 'Plus Jakarta Sans', sans-serif";
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(_truncateText(ctx, label, pw - 10), px + pw / 2, cellCenterY + 0.5);
                } else if (col.type === 'number') {
                    const num = rawVal === '' || rawVal == null ? NaN : Number(rawVal);
                    const disp = Number.isFinite(num)
                        ? num.toLocaleString('en-US', { maximumFractionDigits: 2 })
                        : (rawVal == null ? '' : String(rawVal));
                    ctx.fillStyle = pal.ink;
                    ctx.font = "600 12px 'JetBrains Mono', 'Plus Jakarta Sans', monospace";
                    ctx.textAlign = 'right';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(_truncateText(ctx, disp, cw - 18), cx + cw - 10, cellCenterY);
                } else {
                    ctx.fillStyle = pal.ink;
                    ctx.font = "500 12px 'Plus Jakarta Sans', sans-serif";
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(_truncateText(ctx, rawVal == null ? '' : String(rawVal), cw - 18), cx + 10, cellCenterY);
                }
                cx += cw;
            });
        });

        // Auto-sum footer
        if (footerH > 0) {
            const fy = bodyY + item.rows.length * rowH;
            ctx.fillStyle = pal.headerBg;
            ctx.fillRect(x0, fy, w, footerH);
            ctx.beginPath();
            ctx.moveTo(x0, fy);
            ctx.lineTo(x0 + w, fy);
            ctx.strokeStyle = pal.border;
            ctx.stroke();

            let cx = x0;
            item.columns.forEach((col, cIdx) => {
                const cw = colWidths[cIdx];
                if (cIdx === 0 && col.type !== 'number') {
                    ctx.fillStyle = pal.muted;
                    ctx.font = "700 11px 'Plus Jakarta Sans', sans-serif";
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillText('Σ Total', cx + 10, fy + footerH / 2);
                } else if (col.type === 'number') {
                    let sum = 0;
                    item.rows.forEach((row) => {
                        const n = Number(_getTableCellRawValue(row, col, cIdx));
                        if (Number.isFinite(n)) sum += n;
                    });
                    ctx.fillStyle = pal.accent;
                    ctx.font = "700 12px 'JetBrains Mono', 'Plus Jakarta Sans', monospace";
                    ctx.textAlign = 'right';
                    ctx.textBaseline = 'middle';
                    const txt = `Σ ${sum.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
                    ctx.fillText(_truncateText(ctx, txt, cw - 16), cx + cw - 10, fy + footerH / 2);
                }
                cx += cw;
            });
        }
        ctx.restore();
    } finally {
        ctx.restore();
    }
}

export function getTableCellHit(item, worldPos) {
    if (!item || item.type !== 'table' || !worldPos) return null;
    const dims = computeTableDimensions(item);
    const local = _worldToLocal(item, worldPos, dims.width, dims.height);
    if (!local) return null;
    const x0 = -dims.width / 2;
    const y0 = -dims.height / 2;
    const bodyTop = y0 + dims.headerH + dims.colHeaderH;
    const bodyBottom = bodyTop + (item.rows?.length || 0) * dims.rowH;
    if (local.x < x0 || local.x > x0 + dims.width || local.y < bodyTop || local.y >= bodyBottom) {
        return null;
    }
    const rowIndex = Math.floor((local.y - bodyTop) / dims.rowH);
    if (rowIndex < 0 || rowIndex >= (item.rows?.length || 0)) return null;
    let curX = x0;
    for (let cIdx = 0; cIdx < item.columns.length; cIdx++) {
        const cw = dims.colWidths[cIdx];
        if (local.x >= curX && local.x < curX + cw) {
            const column = item.columns[cIdx];
            return {
                rowIndex,
                colIndex: cIdx,
                column,
                value: _getTableCellRawValue(item.rows[rowIndex], column, cIdx),
            };
        }
        curX += cw;
    }
    return null;
}

// ── 3. Offline PDF Document Card ──────────────────────────────────────────────

export function drawPdfItem(ctx, item) {
    if (!ctx || !item) return;
    const w = (Number.isFinite(Number(item.width)) && Number(item.width) > 0) ? Number(item.width) : 260;
    const h = (Number.isFinite(Number(item.height)) && Number(item.height) > 0) ? Number(item.height) : 110;
    if (!item.width) item.width = w;
    if (!item.height) item.height = h;
    const pal = _canvasThemePalette(item.color);
    const meta = item.fileId ? getFileMeta(item.fileId) : null;
    const title = (item.title && String(item.title).trim())
        || item.fileName
        || meta?.name
        || 'Document.pdf';
    const sizeText = _formatBytes(meta?.size || item.fileSize || 0);

    ctx.save();
    try {
        ctx.translate((Number(item.x) || 0) + w / 2, (Number(item.y) || 0) + h / 2);
        ctx.rotate(Number(item.rotation) || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha *= (item.opacity ?? 1);

        const x = -w / 2;
        const y = -h / 2;

        _roundRectPath(ctx, x, y, w, h, 8);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Red PDF badge
        const badgeW = 40;
        const badgeH = 44;
        const bx = x + 14;
        const by = y + 14;
        _roundRectPath(ctx, bx, by, badgeW, badgeH, 6);
        ctx.fillStyle = '#C94040';
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = "800 11px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('PDF', bx + badgeW / 2, by + badgeH / 2 + 1);

        // File title & size
        const tx = bx + badgeW + 12;
        const tMax = w - (tx - x) - 12;
        ctx.fillStyle = pal.ink;
        ctx.font = "700 13.5px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(_truncateText(ctx, title, tMax), tx, by + 13);

        ctx.fillStyle = pal.muted;
        ctx.font = "500 11px 'Plus Jakarta Sans', sans-serif";
        ctx.fillText(_truncateText(ctx, `PDF · ${sizeText}`, tMax), tx, by + 33);

        // Footer button
        const btnX = x + 14;
        const btnY = y + h - 38;
        const btnW = w - 28;
        const btnH = 26;
        _roundRectPath(ctx, btnX, btnY, btnW, btnH, 6);
        ctx.fillStyle = pal.accent;
        ctx.fill();
        ctx.fillStyle = pal.accentInk;
        ctx.font = "700 11.5px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Open PDF', btnX + btnW / 2, btnY + btnH / 2 + 0.5);
    } finally {
        ctx.restore();
    }
}

export function getPdfActionHit(item, worldPos) {
    const local = _worldToLocal(item, worldPos, 260, 110);
    if (!local) return null;
    const { x, y, w, h } = local;
    const btnX = -w / 2 + 14;
    const btnY = h / 2 - 38;
    const btnW = w - 28;
    const btnH = 26;
    if (x >= btnX && x <= btnX + btnW && y >= btnY && y <= btnY + btnH) {
        return 'open';
    }
    return null;
}

// ── 4. Local Voice Note / Audio Card ──────────────────────────────────────────

const FALLBACK_WAVEFORM = [0.35, 0.72, 0.48, 0.9, 0.62, 0.4, 0.85, 0.55, 0.7, 0.95, 0.52, 0.38, 0.78, 0.64, 0.44, 0.82, 0.5, 0.32];

export function drawAudioItem(ctx, item) {
    if (!ctx || !item) return;
    const w = (Number.isFinite(Number(item.width)) && Number(item.width) > 0) ? Number(item.width) : 270;
    const h = (Number.isFinite(Number(item.height)) && Number(item.height) > 0) ? Number(item.height) : 92;
    if (!item.width) item.width = w;
    if (!item.height) item.height = h;
    const pal = _canvasThemePalette(item.color);
    const title = (item.title && String(item.title).trim()) || item.fileName || 'Voice Note';
    const durLabel = _formatDuration(item.durationSec);
    const bars = Array.isArray(item.waveform) && item.waveform.length >= 6 ? item.waveform : FALLBACK_WAVEFORM;
    const progress = Math.max(0, Math.min(1, Number(item._playProgress) || 0));

    ctx.save();
    try {
        ctx.translate((Number(item.x) || 0) + w / 2, (Number(item.y) || 0) + h / 2);
        ctx.rotate(Number(item.rotation) || 0);
        ctx.scale(item.scaleX || 1, item.scaleY || 1);
        ctx.globalAlpha *= (item.opacity ?? 1);

        const x = -w / 2;
        const y = -h / 2;

        _roundRectPath(ctx, x, y, w, h, 8);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.strokeStyle = item._isPlaying ? pal.accent : pal.border;
        ctx.lineWidth = item._isPlaying ? 2 : 1.5;
        ctx.stroke();

        // Play / Pause circle button
        const pcx = x + 32;
        const pcy = 0;
        const pr = 19;
        ctx.beginPath();
        ctx.arc(pcx, pcy, pr, 0, Math.PI * 2);
        ctx.fillStyle = pal.accent;
        ctx.fill();

        ctx.fillStyle = pal.accentInk;
        if (item._isPlaying) {
            ctx.fillRect(pcx - 5.5, pcy - 7, 4, 14);
            ctx.fillRect(pcx + 1.5, pcy - 7, 4, 14);
        } else {
            ctx.beginPath();
            ctx.moveTo(pcx - 5, pcy - 7.5);
            ctx.lineTo(pcx + 8, pcy);
            ctx.lineTo(pcx - 5, pcy + 7.5);
            ctx.closePath();
            ctx.fill();
        }

        // Title + Duration
        const textX = pcx + pr + 12;
        const durWidth = 44;
        const titleMaxW = Math.max(50, x + w - textX - durWidth - 10);
        ctx.fillStyle = pal.ink;
        ctx.font = "700 13px 'Plus Jakarta Sans', sans-serif";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(_truncateText(ctx, title, titleMaxW), textX, y + 25);

        ctx.fillStyle = pal.muted;
        ctx.font = "600 11px 'JetBrains Mono', 'Plus Jakarta Sans', monospace";
        ctx.textAlign = 'right';
        ctx.fillText(durLabel, x + w - 12, y + 25);

        // Waveform bars
        const waveX = textX;
        const waveW = Math.max(60, x + w - waveX - 14);
        const waveBaseY = y + h - 28;
        const maxBarH = 26;
        const step = waveW / bars.length;
        const barW = Math.max(2, step * 0.62);
        bars.forEach((amp, i) => {
            const norm = Math.max(0.15, Math.min(1, Number(amp) || 0.35));
            const bh = Math.max(4, norm * maxBarH);
            const bx = waveX + i * step;
            const by = waveBaseY - bh / 2;
            const ratio = (i + 0.5) / bars.length;
            ctx.fillStyle = (item._isPlaying && ratio <= progress) ? pal.accent : hexToRgba(pal.muted, 0.5);
            _roundRectPath(ctx, bx, by, barW, bh, 1.5);
            ctx.fill();
        });
    } finally {
        ctx.restore();
    }
}

export function getAudioPlayBtnHit(item, worldPos) {
    const local = _worldToLocal(item, worldPos, 270, 92);
    if (!local) return false;
    const pcx = -local.w / 2 + 32;
    const pcy = 0;
    return Math.hypot(local.x - pcx, local.y - pcy) <= 22;
}
