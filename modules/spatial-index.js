// Layer 1 (Rank R10) — Incremental Spatial Hash Grid & O(1) Item Lookup (0 Imports)

const DEFAULT_CELL_SIZE = 512;
const MAX_CELL_SPAN = 128; // Items spanning more cells live in _oversized to avoid cell flooding
const SAFE_CELL_COORD_LIMIT = 0x3fffff; // 4,194,303 -> exact integer keys < 2^53

function _cellKey(cx, cy) {
    if (
        cx >= -SAFE_CELL_COORD_LIMIT && cx <= SAFE_CELL_COORD_LIMIT &&
        cy >= -SAFE_CELL_COORD_LIMIT && cy <= SAFE_CELL_COORD_LIMIT
    ) {
        return (cx + 0x400000) * 0x800000 + (cy + 0x400000);
    }
    return `${cx},${cy}`;
}

function _itemHasVideo(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.type === 'video') return true;
    if (item.type === 'group' && Array.isArray(item.items)) {
        for (let i = 0; i < item.items.length; i++) {
            if (_itemHasVideo(item.items[i])) return true;
        }
    }
    return false;
}

function _itemHasDynamicBounds(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.ganttLink) return true;
    if (item.type === 'group' && Array.isArray(item.items)) {
        for (let i = 0; i < item.items.length; i++) {
            if (_itemHasDynamicBounds(item.items[i])) return true;
        }
    }
    return false;
}

export class SpatialHashGrid {
    constructor(cellSize = DEFAULT_CELL_SIZE) {
        this.cellSize = Math.max(64, Number(cellSize) || DEFAULT_CELL_SIZE);
        this._cells = new Map();       // cellKey -> Set<item>
        this._oversized = new Set();   // items whose bbox covers > MAX_CELL_SPAN cells
        this._frames = [];             // frame items (checked directly due to zoom-scaled headers)
        this._connectors = [];         // connector items (routed dynamically)
        this._videos = [];             // top-level video items & groups containing videos
        this._entries = new Map();     // top-level item -> tracked entry metadata
        this._itemsById = new Map();   // id -> { item, group } (includes nested group children)
        this._lastItemsRef = null;
        this._lastItemsLen = -1;
        this._idIndexVersion = -1;
        this._seenItems = new Set();
        this._queryStamp = 0;
        this._itemStamp = new WeakMap();
    }

    clear() {
        this._cells.clear();
        this._oversized.clear();
        this._frames.length = 0;
        this._connectors.length = 0;
        this._videos.length = 0;
        this._entries.clear();
        this._itemsById.clear();
        this._lastItemsRef = null;
        this._lastItemsLen = -1;
    }

    _removeItemFromCells(item, entry) {
        if (!entry) return;
        if (entry.oversized) {
            this._oversized.delete(item);
            entry.oversized = false;
            return;
        }
        if (!entry.hasCells) return;
        for (let cx = entry.minCx; cx <= entry.maxCx; cx++) {
            for (let cy = entry.minCy; cy <= entry.maxCy; cy++) {
                const key = _cellKey(cx, cy);
                const bucket = this._cells.get(key);
                if (bucket) {
                    bucket.delete(item);
                    if (bucket.size === 0) this._cells.delete(key);
                }
            }
        }
        entry.hasCells = false;
    }

    _insertItemInCells(item, entry, box) {
        if (!box) return;
        const pad = item.type === 'reroute' ? 64 : 0;
        const x0 = Number.isFinite(box.x) ? box.x - pad : 0;
        const y0 = Number.isFinite(box.y) ? box.y - pad : 0;
        const w = Number.isFinite(box.width) ? Math.max(0, box.width) + pad * 2 : pad * 2;
        const h = Number.isFinite(box.height) ? Math.max(0, box.height) + pad * 2 : pad * 2;

        const inv = 1 / this.cellSize;
        const minCx = Math.floor(x0 * inv);
        const minCy = Math.floor(y0 * inv);
        const maxCx = Math.floor((x0 + w) * inv);
        const maxCy = Math.floor((y0 + h) * inv);

        const span = (maxCx - minCx + 1) * (maxCy - minCy + 1);
        const isOversized = !Number.isFinite(span) || span > MAX_CELL_SPAN;

        if (
            entry.hasCells &&
            !entry.oversized &&
            !isOversized &&
            entry.minCx === minCx &&
            entry.maxCx === maxCx &&
            entry.minCy === minCy &&
            entry.maxCy === maxCy
        ) {
            return;
        }
        if (entry.oversized && isOversized) {
            return;
        }

        this._removeItemFromCells(item, entry);

        if (isOversized) {
            this._oversized.add(item);
            entry.oversized = true;
            entry.hasCells = false;
            return;
        }

        for (let cx = minCx; cx <= maxCx; cx++) {
            for (let cy = minCy; cy <= maxCy; cy++) {
                const key = _cellKey(cx, cy);
                let bucket = this._cells.get(key);
                if (!bucket) {
                    bucket = new Set();
                    this._cells.set(key, bucket);
                }
                bucket.add(item);
            }
        }
        entry.minCx = minCx;
        entry.maxCx = maxCx;
        entry.minCy = minCy;
        entry.maxCy = maxCy;
        entry.hasCells = true;
        entry.oversized = false;
    }

    _indexIdsRecursive(list, parentGroup) {
        if (!Array.isArray(list)) return;
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item || typeof item !== 'object') continue;
            if (item.id != null) {
                this._itemsById.set(item.id, { item, group: parentGroup });
            }
            if (item.type === 'group' && Array.isArray(item.items)) {
                this._indexIdsRecursive(item.items, item);
            }
        }
    }

    _isEntryUnchanged(item, entry) {
        if (!entry || item._isDirty) return false;
        if (!item._cachedBox && item.type !== 'reroute') return false;
        if (_itemHasDynamicBounds(item)) return false;
        if (entry.x !== item.x || entry.y !== item.y) return false;
        if (entry.width !== item.width || entry.height !== item.height) return false;
        if (entry.rotation !== (item.rotation || 0)) return false;
        if (entry.scaleX !== (item.scaleX || 1) || entry.scaleY !== (item.scaleY || 1)) return false;
        if (item.type === 'arrow' || item.type === 'measure') {
            if (
                entry.startX !== item.startX ||
                entry.startY !== item.startY ||
                entry.endX !== item.endX ||
                entry.endY !== item.endY ||
                entry.curveOffset !== (item.curveOffset || 0)
            ) {
                return false;
            }
        } else if (item.type === 'stroke') {
            const ptsLen = Array.isArray(item.points) ? item.points.length : 0;
            const sw = Number(item.strokeWidth) || 6;
            if (entry.ptsLen !== ptsLen || entry.strokeWidth !== sw) return false;
        } else if (item.type === 'text') {
            if (
                entry.title !== item.title ||
                entry.text !== item.text ||
                entry.fontSize !== item.fontSize ||
                entry.fontFamily !== item.fontFamily ||
                entry.fontWeight !== item.fontWeight ||
                entry.fontStyle !== item.fontStyle
            ) {
                return false;
            }
        } else if (item.type === 'group') {
            const itemsLen = Array.isArray(item.items) ? item.items.length : 0;
            if (entry.ptsLen !== itemsLen) return false;
        }
        return true;
    }

    _stampEntryMeta(item, entry, order) {
        entry.order = order;
        entry.x = item.x;
        entry.y = item.y;
        entry.width = item.width;
        entry.height = item.height;
        entry.rotation = item.rotation || 0;
        entry.scaleX = item.scaleX || 1;
        entry.scaleY = item.scaleY || 1;
        if (item.type === 'arrow' || item.type === 'measure') {
            entry.startX = item.startX;
            entry.startY = item.startY;
            entry.endX = item.endX;
            entry.endY = item.endY;
            entry.curveOffset = item.curveOffset || 0;
        } else if (item.type === 'stroke') {
            entry.ptsLen = Array.isArray(item.points) ? item.points.length : 0;
            entry.strokeWidth = Number(item.strokeWidth) || 6;
        } else if (item.type === 'text') {
            entry.title = item.title;
            entry.text = item.text;
            entry.fontSize = item.fontSize;
            entry.fontFamily = item.fontFamily;
            entry.fontWeight = item.fontWeight;
            entry.fontStyle = item.fontStyle;
        } else if (item.type === 'group') {
            entry.ptsLen = Array.isArray(item.items) ? item.items.length : 0;
        }
    }

    sync(items, getBoxFn, graphVersion = 0) {
        const list = Array.isArray(items) ? items : [];
        const len = list.length;

        this._frames.length = 0;
        this._connectors.length = 0;
        this._videos.length = 0;
        this._seenItems.clear();

        let needsIdRebuild = (
            list !== this._lastItemsRef ||
            len !== this._lastItemsLen ||
            graphVersion !== this._idIndexVersion
        );

        for (let i = 0; i < len; i++) {
            const item = list[i];
            if (!item || typeof item !== 'object') continue;
            this._seenItems.add(item);

            if (item.type === 'connector') {
                let entry = this._entries.get(item);
                if (!entry) {
                    entry = { order: i, isConnector: true, hasCells: false, oversized: false };
                    this._entries.set(item, entry);
                    needsIdRebuild = true;
                } else {
                    entry.order = i;
                }
                this._connectors.push(item);
                continue;
            }

            if (item.type === 'frame') {
                this._frames.push(item);
            }
            if (_itemHasVideo(item)) {
                this._videos.push(item);
            }

            let entry = this._entries.get(item);
            if (!entry) {
                entry = { order: i, hasCells: false, oversized: false };
                this._entries.set(item, entry);
                needsIdRebuild = true;
                const box = (item._cachedBox && !item._isDirty && item.type !== 'reroute' && !_itemHasDynamicBounds(item))
                    ? item._cachedBox
                    : (typeof getBoxFn === 'function' ? getBoxFn(item) : item._cachedBox);
                this._insertItemInCells(item, entry, box);
                this._stampEntryMeta(item, entry, i);
            } else if (!this._isEntryUnchanged(item, entry)) {
                if (item.type === 'group') {
                    const itemsLen = Array.isArray(item.items) ? item.items.length : 0;
                    if (entry.ptsLen !== itemsLen) needsIdRebuild = true;
                }
                delete item._cachedBox;
                const box = typeof getBoxFn === 'function' ? getBoxFn(item) : null;
                this._insertItemInCells(item, entry, box);
                this._stampEntryMeta(item, entry, i);
            } else {
                entry.order = i;
            }
        }

        if (this._entries.size > this._seenItems.size) {
            needsIdRebuild = true;
            for (const [oldItem, oldEntry] of this._entries.entries()) {
                if (!this._seenItems.has(oldItem)) {
                    this._removeItemFromCells(oldItem, oldEntry);
                    this._entries.delete(oldItem);
                }
            }
        }
        this._seenItems.clear();

        if (needsIdRebuild) {
            this._itemsById.clear();
            this._indexIdsRecursive(list, null);
            this._lastItemsRef = list;
            this._lastItemsLen = len;
            this._idIndexVersion = graphVersion;
        }
    }

    findById(id) {
        if (id == null) return null;
        return this._itemsById.get(id) || null;
    }

    getFrames() {
        return this._frames;
    }

    getConnectors() {
        return this._connectors;
    }

    getVideos() {
        return this._videos;
    }

    queryRect(minX, minY, maxX, maxY, { sortByOrder = true } = {}) {
        const out = [];
        const stamp = ++this._queryStamp;
        const inv = 1 / this.cellSize;
        const minCx = Math.floor(minX * inv);
        const minCy = Math.floor(minY * inv);
        const maxCx = Math.floor(maxX * inv);
        const maxCy = Math.floor(maxY * inv);

        const cellSpan = (maxCx - minCx + 1) * (maxCy - minCy + 1);
        if (!Number.isFinite(cellSpan) || cellSpan > 2048) {
            // Very zoomed-out viewport: iterate tracked entries directly instead of scanning thousands of empty cells
            for (const [item, entry] of this._entries.entries()) {
                if (entry.isConnector) continue;
                out.push(item);
            }
            if (sortByOrder && out.length > 1) {
                out.sort((a, b) => (this._entries.get(a)?.order ?? 0) - (this._entries.get(b)?.order ?? 0));
            }
            return out;
        }

        for (let cx = minCx; cx <= maxCx; cx++) {
            for (let cy = minCy; cy <= maxCy; cy++) {
                const bucket = this._cells.get(_cellKey(cx, cy));
                if (!bucket) continue;
                for (const item of bucket) {
                    if (this._itemStamp.get(item) === stamp) continue;
                    this._itemStamp.set(item, stamp);
                    out.push(item);
                }
            }
        }

        if (this._oversized.size > 0) {
            for (const item of this._oversized) {
                if (this._itemStamp.get(item) === stamp) continue;
                this._itemStamp.set(item, stamp);
                out.push(item);
            }
        }

        if (sortByOrder && out.length > 1) {
            out.sort((a, b) => (this._entries.get(a)?.order ?? 0) - (this._entries.get(b)?.order ?? 0));
        }
        return out;
    }

    queryPoint(x, y, pad = 0) {
        return this.queryRect(x - pad, y - pad, x + pad, y + pad, { sortByOrder: true });
    }
}
