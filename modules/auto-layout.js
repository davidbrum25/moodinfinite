// Layer 1 (Rank R15): Auto-Layout Frame Engine (Horizontal / Vertical / Wrap / Gap / Padding / Hug / Reorder)
// Zero DOM imports so Node unit tests can import directly.

import { isItemHidden } from './state.js';

export const FRAME_HEADER_HEIGHT = 32;

export const DEFAULT_AUTO_LAYOUT = Object.freeze({
    enabled: false,
    mode: 'horizontal', // 'horizontal' | 'vertical' | 'wrap'
    gap: 16,
    padding: 24,
    align: 'start',     // 'start' | 'center' | 'end'
    hug: true,
});

const _MODES = new Set(['horizontal', 'vertical', 'wrap']);
const _ALIGNS = new Set(['start', 'center', 'end']);

export function normalizeFrameAutoLayout(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const mode = _MODES.has(String(src.mode || '').toLowerCase()) ? String(src.mode).toLowerCase() : 'horizontal';
    const align = _ALIGNS.has(String(src.align || '').toLowerCase()) ? String(src.align).toLowerCase() : 'start';
    const gap = Math.max(0, Math.min(200, Number.isFinite(Number(src.gap)) ? Math.round(Number(src.gap)) : 16));
    const padding = Math.max(0, Math.min(200, Number.isFinite(Number(src.padding)) ? Math.round(Number(src.padding)) : 24));
    return {
        enabled: Boolean(src.enabled),
        mode,
        gap,
        padding,
        align,
        hug: src.hug === undefined ? true : Boolean(src.hug),
    };
}

function _fallbackBox(item) {
    const x = Number(item?.x) || 0;
    const y = Number(item?.y) || 0;
    const w = Math.abs(Number(item?.width) || 120);
    const h = Math.abs(Number(item?.height) || 80);
    return { x, y, width: w, height: h };
}

function _getBox(item, getBoxFn) {
    const b = typeof getBoxFn === 'function' ? getBoxFn(item) : _fallbackBox(item);
    return {
        x: Number(b?.x) || 0,
        y: Number(b?.y) || 0,
        width: Math.max(1, Math.abs(Number(b?.width) || 0)),
        height: Math.max(1, Math.abs(Number(b?.height) || 0)),
    };
}

function _translateItemBy(item, dx, dy) {
    if (!item || (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01)) return false;
    if (typeof item.x === 'number') item.x += dx;
    if (typeof item.y === 'number') item.y += dy;
    if (item.type === 'arrow' || item.type === 'measure') {
        item.startX = (Number(item.startX) || 0) + dx;
        item.startY = (Number(item.startY) || 0) + dy;
        item.endX = (Number(item.endX) || 0) + dx;
        item.endY = (Number(item.endY) || 0) + dy;
    } else if (item.type === 'stroke' && Array.isArray(item.points)) {
        item.points.forEach((pt) => {
            if (pt && typeof pt === 'object') {
                pt.x += dx;
                pt.y += dy;
            }
        });
    } else if (item.type === 'group' && Array.isArray(item.items)) {
        item.items.forEach((child) => _translateItemBy(child, dx, dy));
    }
    item._isDirty = true;
    delete item._cachedBox;
    return true;
}

export function findEnclosingAutoLayoutFrame(item, items, getBoxFn = null) {
    if (!item || item.type === 'frame' || item.type === 'connector' || !Array.isArray(items)) return null;
    const ib = _getBox(item, getBoxFn);
    const cx = ib.x + ib.width / 2;
    const cy = ib.y + ib.height / 2;
    for (let i = items.length - 1; i >= 0; i--) {
        const f = items[i];
        if (!f || f.id === item.id || f.type !== 'frame' || !f.autoLayout?.enabled || isItemHidden(f)) continue;
        const fx = Number(f.x) || 0;
        const fy = Number(f.y) || 0;
        const fw = Math.abs(Number(f.width) || 0);
        const fh = Math.abs(Number(f.height) || 0);
        if (cx >= fx && cx <= fx + fw && cy >= fy && cy <= fy + fh) {
            return f;
        }
    }
    return null;
}

export function getAutoLayoutChildren(frame, items, getBoxFn = null) {
    if (!frame || frame.type !== 'frame' || !Array.isArray(items)) return [];
    const fx = Number(frame.x) || 0;
    const fy = Number(frame.y) || 0;
    const fw = Math.abs(Number(frame.width) || 0);
    const fh = Math.abs(Number(frame.height) || 0);
    const inside = [];
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || it.id === frame.id || it.type === 'frame' || it.type === 'connector' || it.type === 'reroute' || isItemHidden(it)) continue;
        const b = _getBox(it, getBoxFn);
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        if (cx >= fx && cx <= fx + fw && cy >= fy && cy <= fy + fh) {
            inside.push({ item: it, box: b });
        }
    }
    const order = Array.isArray(frame.autoLayoutOrder) ? frame.autoLayoutOrder.map(String) : [];
    const orderIdx = new Map(order.map((id, i) => [id, i]));
    inside.sort((a, b) => {
        const ia = orderIdx.has(String(a.item.id)) ? orderIdx.get(String(a.item.id)) : Infinity;
        const ib = orderIdx.has(String(b.item.id)) ? orderIdx.get(String(b.item.id)) : Infinity;
        if (ia !== ib) return ia - ib;
        const dy = a.box.y - b.box.y;
        const dx = a.box.x - b.box.x;
        const cfgMode = frame.autoLayout?.mode || 'horizontal';
        if (cfgMode === 'vertical') return Math.abs(dy) > 8 ? dy : dx;
        return Math.abs(dx) > 8 ? dx : dy;
    });
    return inside;
}

export function applyFrameAutoLayout(frame, items, getBoxFn = null) {
    if (!frame || frame.type !== 'frame') return { changed: false, count: 0 };
    const cfg = normalizeFrameAutoLayout(frame.autoLayout);
    if (!cfg.enabled) return { changed: false, count: 0 };
    frame.autoLayout = cfg;

    const entries = getAutoLayoutChildren(frame, items, getBoxFn);
    if (entries.length === 0) {
        frame.autoLayoutOrder = [];
        return { changed: false, count: 0 };
    }

    const fx = Number(frame.x) || 0;
    const fy = Number(frame.y) || 0;
    const pad = cfg.padding;
    const gap = cfg.gap;
    const topOffset = FRAME_HEADER_HEIGHT + pad;
    const innerOriginX = fx + pad;
    const innerOriginY = fy + topOffset;
    const availW = Math.max(120, Math.abs(Number(frame.width) || 400) - pad * 2);

    let changed = false;
    let contentW = 0;
    let contentH = 0;

    if (cfg.mode === 'horizontal') {
        const maxH = entries.reduce((m, e) => Math.max(m, e.box.height), 0);
        let curX = innerOriginX;
        for (const e of entries) {
            const targetX = curX;
            let targetY = innerOriginY;
            if (cfg.align === 'center') targetY = innerOriginY + (maxH - e.box.height) / 2;
            else if (cfg.align === 'end') targetY = innerOriginY + (maxH - e.box.height);
            if (_translateItemBy(e.item, targetX - e.box.x, targetY - e.box.y)) changed = true;
            curX += e.box.width + gap;
        }
        contentW = (curX - gap) - innerOriginX;
        contentH = maxH;
    } else if (cfg.mode === 'vertical') {
        const maxW = entries.reduce((m, e) => Math.max(m, e.box.width), 0);
        let curY = innerOriginY;
        for (const e of entries) {
            let targetX = innerOriginX;
            if (cfg.align === 'center') targetX = innerOriginX + (maxW - e.box.width) / 2;
            else if (cfg.align === 'end') targetX = innerOriginX + (maxW - e.box.width);
            const targetY = curY;
            if (_translateItemBy(e.item, targetX - e.box.x, targetY - e.box.y)) changed = true;
            curY += e.box.height + gap;
        }
        contentW = maxW;
        contentH = (curY - gap) - innerOriginY;
    } else {
        // wrap mode
        const rows = [];
        let row = [];
        let rowW = 0;
        let rowH = 0;
        for (const e of entries) {
            const nextW = row.length === 0 ? e.box.width : rowW + gap + e.box.width;
            if (row.length > 0 && nextW > availW) {
                rows.push({ items: row, width: rowW, height: rowH });
                row = [e];
                rowW = e.box.width;
                rowH = e.box.height;
            } else {
                row.push(e);
                rowW = nextW;
                rowH = Math.max(rowH, e.box.height);
            }
        }
        if (row.length > 0) rows.push({ items: row, width: rowW, height: rowH });

        let curY = innerOriginY;
        for (const r of rows) {
            let curX = innerOriginX;
            if (cfg.align === 'center' && availW > r.width) curX += (availW - r.width) / 2;
            else if (cfg.align === 'end' && availW > r.width) curX += (availW - r.width);
            for (const e of r.items) {
                const targetX = curX;
                let targetY = curY;
                if (cfg.align === 'center') targetY = curY + (r.height - e.box.height) / 2;
                else if (cfg.align === 'end') targetY = curY + (r.height - e.box.height);
                if (_translateItemBy(e.item, targetX - e.box.x, targetY - e.box.y)) changed = true;
                curX += e.box.width + gap;
            }
            contentW = Math.max(contentW, r.width);
            curY += r.height + gap;
        }
        contentH = (curY - gap) - innerOriginY;
    }

    if (cfg.hug) {
        const nextW = Math.max(180, Math.round(contentW + pad * 2));
        const nextH = Math.max(120, Math.round(contentH + FRAME_HEADER_HEIGHT + pad * 2));
        if (Math.abs((Number(frame.width) || 0) - nextW) >= 1) {
            frame.width = nextW;
            changed = true;
        }
        if (Math.abs((Number(frame.height) || 0) - nextH) >= 1) {
            frame.height = nextH;
            changed = true;
        }
    }

    const nextOrder = entries.map((e) => String(e.item.id));
    if (JSON.stringify(frame.autoLayoutOrder || []) !== JSON.stringify(nextOrder)) {
        frame.autoLayoutOrder = nextOrder;
        changed = true;
    }
    if (changed) {
        frame._isDirty = true;
        delete frame._cachedBox;
    }
    return { changed, count: entries.length };
}

export function reorderAutoLayoutChild(frame, childItem, delta, items, getBoxFn = null) {
    if (!frame || !childItem || !frame.autoLayout?.enabled) return { changed: false };
    const entries = getAutoLayoutChildren(frame, items, getBoxFn);
    const ids = entries.map((e) => String(e.item.id));
    const idx = ids.indexOf(String(childItem.id));
    if (idx === -1) return { changed: false };
    const target = Math.max(0, Math.min(ids.length - 1, idx + (delta > 0 ? 1 : -1)));
    if (target === idx) return { changed: false };
    const [moved] = ids.splice(idx, 1);
    ids.splice(target, 0, moved);
    frame.autoLayoutOrder = ids;
    return applyFrameAutoLayout(frame, items, getBoxFn);
}
