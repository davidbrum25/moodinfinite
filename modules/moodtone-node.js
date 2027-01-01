/**
 * Moodtone Canvas Object Manager
 * Renders interactive Moodtone palette widgets directly inside Moodinfinite boards,
 * alongside a 2D canvas fallback renderer for PNG export and low-zoom views.
 */
(function () {
    const MIN_WIDTH = 420;
    const MIN_HEIGHT = 240;
    const DEFAULT_WIDTH = 660;
    const DEFAULT_HEIGHT = 360;

    function _mt(key, fallback, params = null) {
        if (typeof window !== 'undefined' && window.MoodI18n && typeof window.MoodI18n.t === 'function') {
            return window.MoodI18n.t(key, params);
        }
        return fallback || key;
    }

    const MODES = [
        { value: 'shades', labelKey: 'mtModeShades', label: 'Color Shades' },
        { value: 'tones', labelKey: 'mtModeTones', label: 'Color Tones' },
        { value: 'harmonies', labelKey: 'mtModeAnalogous', label: 'Analogous' },
        { value: 'complementary', labelKey: 'mtModeComplementary', label: 'Complementary' },
        { value: 'split-complementary', labelKey: 'mtModeSplitComplementary', label: 'Split-Comp' },
        { value: 'triadic', labelKey: 'mtModeTriadic', label: 'Triadic' },
        { value: 'tetradic', labelKey: 'mtModeTetradic', label: 'Tetradic' },
        { value: 'monochromatic', labelKey: 'mtModeMonochromatic', label: 'Monochromatic' },
        { value: 'tints', labelKey: 'mtModeTints', label: 'Tints & Shades' },
    ];
    const VALID_MODES = new Set(MODES.map(m => m.value));

    class MoodtoneNodeManager {
        constructor() {
            this.container = null;
            this.focused = null; // { nodeId, swatchIndex }
            this._pickerOpenIds = new Set();
            this._contrastOpenIds = new Set();
            this._tokensMenuOpenIds = new Set();
            this._resizing = null;
        }

        setupOverlayContainer() {
            let overlay = document.getElementById('moodtone-nodes-overlay');
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.id = 'moodtone-nodes-overlay';
                overlay.className = 'moodtone-nodes-overlay';
                const parent = document.getElementById('moodinfinite-container') || document.body;
                parent.appendChild(overlay);
            }
            this.container = overlay;
            if (typeof window !== 'undefined' && typeof window.syncToolActiveOverlays === 'function') {
                window.syncToolActiveOverlays();
            } else if (typeof window !== 'undefined') {
                overlay.classList.toggle('tool-active', window.currentTool !== null && window.currentTool !== undefined);
            }
            return overlay;
        }

        /**
         * Pure read-only view normalizer used by all render, DOM-sync, export, and copy paths.
         * NEVER mutates `node` (zero Undo-trap risk even on legacy/unnormalized nodes).
         */
        _resolveDisplayData(node) {
            const raw = (node && typeof node === 'object') ? node : {};
            const mode = (typeof raw.mode === 'string' && VALID_MODES.has(raw.mode)) ? raw.mode : 'shades';
            const baseColor = (typeof raw.baseColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.baseColor))
                ? raw.baseColor
                : ((typeof window !== 'undefined' && typeof window.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(window.accentColor))
                    ? window.accentColor
                    : '#d4a359');
            const width = (Number.isFinite(raw.width) && raw.width >= MIN_WIDTH) ? raw.width : DEFAULT_WIDTH;
            const height = (Number.isFinite(raw.height) && raw.height >= MIN_HEIGHT) ? raw.height : DEFAULT_HEIGHT;
            const x = Number.isFinite(raw.x) ? raw.x : 0;
            const y = Number.isFinite(raw.y) ? raw.y : 0;
            const opacity = Number.isFinite(raw.opacity) ? raw.opacity : 1;
            const rawLocks = Array.isArray(raw.lockedColors)
                ? raw.lockedColors.map(entry => (typeof entry === 'string' && entry.trim() ? entry : null))
                : [];
            const rawColors = Array.isArray(raw.colors)
                ? raw.colors.filter(c => typeof c === 'string' && c.trim() !== '')
                : [];
            let colors;
            if (rawColors.length >= 2) {
                colors = rawColors.slice();
            } else {
                const generated = (typeof window !== 'undefined' && typeof window.generatePalette === 'function')
                    ? window.generatePalette(baseColor, mode, rawLocks.slice())
                    : null;
                colors = (Array.isArray(generated) && generated.length >= 2)
                    ? generated.slice()
                    : [baseColor, '#3a342c', '#2589bd', '#b8afa0', '#f4f1ea'];
            }
            const lockedColors = colors.map((_, idx) => (idx < rawLocks.length && rawLocks[idx]) ? rawLocks[idx] : null);
            return { mode, baseColor, width, height, x, y, opacity, colors, lockedColors };
        }

        ensureLocks(item) {
            if (!Array.isArray(item.colors)) item.colors = [];
            if (!Array.isArray(item.lockedColors)) item.lockedColors = [];
            item.lockedColors = item.lockedColors.map(entry => (typeof entry === 'string' && entry.trim() ? entry : null));
            while (item.lockedColors.length < item.colors.length) item.lockedColors.push(null);
            if (item.lockedColors.length > item.colors.length) item.lockedColors.length = item.colors.length;
        }

        ensureData(item) {
            if (!item || typeof item !== 'object') return item;
            if (typeof item.mode !== 'string' || !VALID_MODES.has(item.mode)) item.mode = 'shades';
            if (typeof item.baseColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.baseColor)) {
                item.baseColor = (typeof window !== 'undefined' && typeof window.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(window.accentColor))
                    ? window.accentColor
                    : '#d4a359';
            }
            if (!Number.isFinite(item.x)) item.x = 0;
            if (!Number.isFinite(item.y)) item.y = 0;
            if (!Number.isFinite(item.width) || item.width < MIN_WIDTH) item.width = DEFAULT_WIDTH;
            if (!Number.isFinite(item.height) || item.height < MIN_HEIGHT) item.height = DEFAULT_HEIGHT;
            if (!Number.isFinite(item.rotation)) item.rotation = 0;
            if (!Number.isFinite(item.scaleX)) item.scaleX = 1;
            if (!Number.isFinite(item.scaleY)) item.scaleY = 1;
            if (!Number.isFinite(item.opacity)) item.opacity = 1;
            if (!Array.isArray(item.lockedColors)) item.lockedColors = [];
            const validColors = Array.isArray(item.colors)
                ? item.colors.filter(c => typeof c === 'string' && c.trim() !== '')
                : [];
            if (validColors.length >= 2) {
                item.colors = validColors;
            } else {
                const generated = (typeof window !== 'undefined' && typeof window.generatePalette === 'function')
                    ? window.generatePalette(item.baseColor, item.mode, item.lockedColors.slice())
                    : null;
                item.colors = (Array.isArray(generated) && generated.length >= 2)
                    ? generated.slice()
                    : [item.baseColor, '#3a342c', '#2589bd', '#b8afa0', '#f4f1ea'];
            }
            this.ensureLocks(item);
            return item;
        }

        createItem(opts = {}) {
            const x = Number.isFinite(opts.x) ? opts.x : 0;
            const y = Number.isFinite(opts.y) ? opts.y : 0;
            const width = Math.max(MIN_WIDTH, Number(opts.width) || DEFAULT_WIDTH);
            const height = Math.max(MIN_HEIGHT, Number(opts.height) || DEFAULT_HEIGHT);
            const item = {
                id: opts.id || ('moodtone_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
                type: 'moodtone',
                x,
                y,
                width,
                height,
                rotation: 0,
                isPinned: !!opts.isPinned,
                opacity: Number.isFinite(opts.opacity) ? opts.opacity : 1,
                scaleX: 1,
                scaleY: 1,
                mode: opts.mode || 'shades',
                baseColor: opts.baseColor || window.accentColor || '#d4a359',
                colors: Array.isArray(opts.colors) ? opts.colors.slice() : null,
                lockedColors: Array.isArray(opts.lockedColors) ? opts.lockedColors.slice() : [],
            };
            return this.ensureData(item);
        }

        isReadOnly() {
            return typeof window !== 'undefined' && typeof window.isShareReadOnly === 'function' && window.isShareReadOnly();
        }

        createAtCenter(opts = {}) {
            if (this.isReadOnly()) return null;
            const cv = window.canvas || document.getElementById('moodboard-canvas');
            let cx = 0;
            let cy = 0;
            if (cv && typeof window.screenToWorld === 'function') {
                const world = window.screenToWorld({ x: cv.width / 2, y: cv.height / 2 });
                cx = world.x;
                cy = world.y;
            }
            const width = Math.max(MIN_WIDTH, Number(opts.width) || DEFAULT_WIDTH);
            const height = Math.max(MIN_HEIGHT, Number(opts.height) || DEFAULT_HEIGHT);
            const node = this.createItem({
                ...opts,
                width,
                height,
                x: Number.isFinite(opts.x) ? opts.x : Math.round(cx - width / 2),
                y: Number.isFinite(opts.y) ? opts.y : Math.round(cy - height / 2),
            });
            if (typeof window.addItemToLayeredItems === 'function') {
                window.addItemToLayeredItems(node);
            } else if (Array.isArray(window.items)) {
                window.items.push(node);
            }
            window.selectedItems = [node];
            if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
            if (typeof window.syncCanvasChrome === 'function') window.syncCanvasChrome();
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
            return node;
        }

        commitChange(node, { sync = true } = {}) {
            if (this.isReadOnly()) return;
            node._isDirty = true;
            delete node._cachedBox;
            if (typeof window !== 'undefined' && window.MoodDesignTokens && typeof window.MoodDesignTokens.syncBoundTokenColors === 'function') {
                const items = (typeof window.getCanvasItems === 'function' ? window.getCanvasItems() : window.items) || null;
                if (items && node.id != null) {
                    window.MoodDesignTokens.syncBoundTokenColors(items, node.id);
                }
            }
            if (typeof window.syncActiveMoodboard === 'function') window.syncActiveMoodboard();
            if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
            if (sync) this.syncAllNodes();
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
        }

        regenerate(node) {
            if (this.isReadOnly() || !node || typeof window.generatePalette !== 'function') return;
            this.ensureData(node);
            const prev = node.colors.slice();
            const locks = node.lockedColors.map(entry => entry || null);
            const generated = window.generatePalette(node.baseColor, node.mode, locks).slice();
            for (let i = generated.length; i < prev.length; i++) {
                generated.push(locks[i] || prev[i]);
            }
            node.colors = generated;
            node.lockedColors = locks.slice(0, generated.length);
            this.ensureLocks(node);
        }

        randomize(node) {
            if (this.isReadOnly() || !node || node.type !== 'moodtone') return;
            node.baseColor = '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0');
            this.regenerate(node);
            this.commitChange(node);
            if (typeof window.showToast === 'function') window.showToast('Palette randomized.');
        }

        addSwatch(node) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            const last = node.colors[node.colors.length - 1] || node.baseColor || '#888888';
            const hsl = typeof window.hexToHsl === 'function' ? window.hexToHsl(last) : { h: 30, s: 55, l: 55 };
            const nextHex = typeof window.hslToHex === 'function'
                ? window.hslToHex((hsl.h + 28) % 360, Math.max(40, hsl.s), hsl.l)
                : '#d4a359';
            node.colors.push(nextHex);
            this.ensureLocks(node);
            this.commitChange(node);
        }

        removeSwatch(node, index) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            if (node.colors.length <= 2) return;
            node.colors.splice(index, 1);
            node.lockedColors.splice(index, 1);
            if (this.focused && String(this.focused.nodeId) === String(node.id)) {
                this.focused.swatchIndex = Math.min(node.colors.length - 1, Math.max(0, this.focused.swatchIndex));
            }
            this.commitChange(node);
        }

        moveSwatch(node, from, to) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            const len = node.colors.length;
            if (from === to || from < 0 || to < 0 || from >= len || to >= len) return;
            const [color] = node.colors.splice(from, 1);
            const [lock] = node.lockedColors.splice(from, 1);
            node.colors.splice(to, 0, color);
            node.lockedColors.splice(to, 0, lock || null);
            if (this.focused && String(this.focused.nodeId) === String(node.id)) {
                this.focused.swatchIndex = to;
            }
            this.commitChange(node);
        }

        reverse(node) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            if (node.colors.length <= 1) return;
            node.colors.reverse();
            node.lockedColors.reverse();
            this.commitChange(node);
            if (typeof window.showToast === 'function') window.showToast('Palette reversed.');
        }

        toggleLock(node, index) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            if (index < 0 || index >= node.colors.length) return;
            const cHex = node.colors[index];
            node.lockedColors[index] = node.lockedColors[index] ? null : cHex;
            this.commitChange(node);
            if (typeof window.showToast === 'function') {
                window.showToast(node.lockedColors[index] ? `Color ${cHex.toUpperCase()} locked.` : 'Color unlocked.');
            }
        }

        toggleAllLocks(node) {
            if (this.isReadOnly() || !node) return;
            this.ensureData(node);
            const anyLocked = node.lockedColors.some(Boolean);
            node.lockedColors = anyLocked ? node.colors.map(() => null) : node.colors.slice();
            this.commitChange(node);
            if (typeof window.showToast === 'function') {
                window.showToast(anyLocked ? _mt('mtToastAllUnlocked', 'All colors unlocked.') : _mt('mtToastAllLocked', 'All colors locked.'));
            }
        }

        hasFocusedSwatch(nodeId) {
            return !!(this.focused && String(this.focused.nodeId) === String(nodeId));
        }

        toggleFocusedLock(node) {
            if (this.isReadOnly() || !node || !this.hasFocusedSwatch(node.id)) return false;
            this.toggleLock(node, this.focused.swatchIndex);
            return true;
        }

        moveFocusedSwatch(node, delta) {
            if (this.isReadOnly() || !node || !this.hasFocusedSwatch(node.id)) return false;
            const d = this._resolveDisplayData(node);
            const from = this.focused.swatchIndex;
            const to = from + delta;
            if (to < 0 || to >= d.colors.length) return false;
            this.moveSwatch(node, from, to);
            return true;
        }

        flashBadge(hostEl, text, extraClass = '') {
            if (!hostEl) return;
            const root = hostEl.closest('.moodtone-node-dom') || document;
            root.querySelectorAll('.moodtone-copied').forEach(n => n.remove());
            const badge = document.createElement('span');
            badge.className = extraClass ? `moodtone-copied ${extraClass}` : 'moodtone-copied';
            badge.textContent = text;
            hostEl.appendChild(badge);
            setTimeout(() => {
                if (badge.isConnected) badge.remove();
            }, 1500);
        }

        async writeClipboard(text) {
            const str = String(text ?? '');
            if (!str) return false;
            if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                try {
                    await navigator.clipboard.writeText(str);
                    return true;
                } catch (_) {
                    return false;
                }
            }
            if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
                return false;
            }
            const previousFocus = document.activeElement;
            const field = document.createElement('textarea');
            field.value = str;
            field.setAttribute('readonly', '');
            field.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:-9999px;opacity:0;pointer-events:none;';
            document.body.appendChild(field);
            field.select();
            try {
                return Boolean(document.execCommand('copy'));
            } catch (_) {
                return false;
            } finally {
                field.remove();
                if (previousFocus && typeof previousFocus.focus === 'function') {
                    try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
                }
            }
        }

        async copyCss(node, btnEl) {
            const d = this._resolveDisplayData(node);
            const cssLines = d.colors.map((c, i) => `  --color-${i + 1}: ${String(c).toUpperCase()};`).join('\n');
            const ok = await this.writeClipboard(`:root {\n${cssLines}\n}`);
            if (ok) {
                this.flashBadge(btnEl, 'CSS Copied');
                if (typeof window.showToast === 'function') window.showToast(_mt('mtToastCssCopied', 'Copied CSS variables to clipboard!'));
            } else {
                if (typeof window.showToast === 'function') window.showToast(_mt('mtToastCssCopyFailed', 'Could not copy CSS variables to clipboard.'), 'error');
            }
            return ok;
        }

        async copyHex(node, btnEl) {
            const d = this._resolveDisplayData(node);
            const hexString = d.colors.map(c => String(c).toUpperCase()).join(', ');
            const ok = await this.writeClipboard(hexString);
            if (ok) {
                this.flashBadge(btnEl, 'Hex Copied', 'moodtone-hex-copied');
                if (typeof window.showToast === 'function') window.showToast(_mt('mtToastHexCopied', 'Hex codes copied to clipboard!'));
            } else {
                if (typeof window.showToast === 'function') window.showToast(_mt('mtToastHexCopyFailed', 'Could not copy hex codes to clipboard.'), 'error');
            }
            return ok;
        }

        collectCanvasImages() {
            const found = [];
            const seen = new Set();
            const addImage = (img) => {
                if (!img || !img.naturalWidth || !img.src || seen.has(img.src)) return;
                seen.add(img.src);
                found.push(img);
            };
            const scanList = (list) => {
                if (!Array.isArray(list)) return;
                list.forEach(item => {
                    if (!item) return;
                    if (item.type === 'image' && item.img) {
                        addImage(item.img);
                    } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                        Object.values(item.cells).forEach(cell => {
                            if (cell && cell.img) addImage(cell.img);
                        });
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        scanList(item.items);
                    }
                });
            };
            if (Array.isArray(window.items)) scanList(window.items);
            if (Array.isArray(window.projects)) {
                window.projects.forEach(p => {
                    if (!p || p.type !== 'moodinfinite' || !p.data) return;
                    scanList(p.data.items);
                });
            }
            return found;
        }

        applyImagePalette(node, img) {
            if (this.isReadOnly() || !node || !img || typeof window.paletteFromImage !== 'function') return;
            const colors = window.paletteFromImage(img, 5);
            if (!colors || !colors.length) return;
            node.colors = colors;
            node.baseColor = colors[0];
            node.lockedColors = colors.map(() => null);
            this._pickerOpenIds.delete(String(node.id));
            this.ensureData(node);
            this.commitChange(node);
            if (typeof window.showToast === 'function') window.showToast(_mt('mtToastFromImage', 'Palette built from the canvas image.'));
        }

        sendToCanvas(node) {
            if (this.isReadOnly() || !node) return;
            const d = this._resolveDisplayData(node);
            const colors = d.colors.slice();
            if (!colors.length) return;
            const size = 80;
            const gap = 16;
            const total = colors.length * size + Math.max(0, colors.length - 1) * gap;
            const startX = (d.x + d.width / 2) - total / 2;
            const y = d.y + d.height + 24;
            const stamp = Date.now();
            colors.forEach((color, i) => {
                const swatchBox = {
                    id: `${stamp}-palette-swatch-${i}`,
                    type: 'box',
                    color,
                    x: Math.round(startX + i * (size + gap)),
                    y: Math.round(y),
                    width: size,
                    height: size,
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                    style: 'fill',
                    fromPalette: true,
                };
                if (typeof window.addItemToLayeredItems === 'function') {
                    window.addItemToLayeredItems(swatchBox);
                } else if (Array.isArray(window.items)) {
                    window.items.push(swatchBox);
                }
            });
            if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
            if (typeof window.syncActiveMoodboard === 'function') window.syncActiveMoodboard();
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
            if (typeof window.showToast === 'function') window.showToast(_mt('mtToastSentToCanvas', 'Palette sent to the canvas.'));
        }

        sanitizeExternalPalette(raw) {
            if (!raw || typeof raw !== 'object') return null;
            const rawColors = Array.isArray(raw.colors) ? raw.colors : [];
            const normHex = (val) => {
                if (typeof val !== 'string') return null;
                let h = val.trim().replace(/^#/, '');
                if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
                return /^[0-9a-f]{6}$/i.test(h) ? ('#' + h.toUpperCase()) : null;
            };
            const colors = rawColors.map(normHex).filter(Boolean).slice(0, 12);
            if (colors.length < 2) return null;
            const mode = (typeof raw.mode === 'string' && VALID_MODES.has(raw.mode)) ? raw.mode : 'shades';
            const baseColor = normHex(raw.baseColor) || colors[0];
            const rawLocks = Array.isArray(raw.lockedColors) ? raw.lockedColors : [];
            const lockedColors = colors.map((_, i) => normHex(rawLocks[i]));
            return { mode, baseColor, colors, lockedColors };
        }

        decodePaletteParam(encoded) {
            if (typeof encoded !== 'string' || !encoded.trim() || encoded.length > 4096) return null;
            try {
                const clean = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
                if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
                const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
                const binary = atob(padded);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                const parsed = JSON.parse(new TextDecoder().decode(bytes));
                if (!parsed || typeof parsed !== 'object') return null;
                return this.sanitizeExternalPalette({
                    mode: parsed.m ?? parsed.mode,
                    baseColor: parsed.b ?? parsed.baseColor,
                    colors: parsed.c ?? parsed.colors,
                    lockedColors: parsed.l ?? parsed.lockedColors,
                });
            } catch (_) {
                return null;
            }
        }

        importExternalPalette(raw, opts = {}) {
            if (this.isReadOnly()) return null;
            const clean = this.sanitizeExternalPalette(raw);
            if (!clean) return null;
            const as = opts.as === 'swatches' ? 'swatches' : 'node';
            let cx = Number.isFinite(opts.x) ? opts.x : null;
            let cy = Number.isFinite(opts.y) ? opts.y : null;
            if (cx === null || cy === null) {
                const cv = window.canvas || document.getElementById('moodboard-canvas');
                if (cv && typeof window.screenToWorld === 'function') {
                    const viewSize = typeof window.getCanvasViewSize === 'function'
                        ? window.getCanvasViewSize(cv)
                        : { width: cv.width || 1280, height: cv.height || 800 };
                    const world = window.screenToWorld({ x: viewSize.width / 2, y: viewSize.height / 2 });
                    if (cx === null) cx = world.x;
                    if (cy === null) cy = world.y;
                } else {
                    if (cx === null) cx = 0;
                    if (cy === null) cy = 0;
                }
            }

            if (as === 'swatches') {
                const size = 80;
                const gap = 16;
                const total = clean.colors.length * size + Math.max(0, clean.colors.length - 1) * gap;
                const startX = cx - total / 2;
                const y = Math.round(cy - size / 2);
                const stamp = Date.now();
                const created = [];
                clean.colors.forEach((color, i) => {
                    const swatchBox = {
                        id: `${stamp}-palette-swatch-${i}`,
                        type: 'box',
                        color,
                        x: Math.round(startX + i * (size + gap)),
                        y,
                        width: size,
                        height: size,
                        rotation: 0,
                        isPinned: false,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1,
                        style: 'fill',
                        fromPalette: true,
                    };
                    if (typeof window.addItemToLayeredItems === 'function') {
                        window.addItemToLayeredItems(swatchBox);
                    } else if (Array.isArray(window.items)) {
                        window.items.push(swatchBox);
                    }
                    created.push(swatchBox);
                });
                window.selectedItems = created;
                if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
                if (typeof window.syncActiveMoodboard === 'function') window.syncActiveMoodboard();
                if (typeof window.syncCanvasChrome === 'function') window.syncCanvasChrome();
                if (typeof window.requestUpdate === 'function') window.requestUpdate();
                if (typeof window.showToast === 'function') {
                    window.showToast(_mt('mtToastImportedFromMoodtone', 'Palette imported from Moodtone.'));
                }
                return created;
            }

            const node = this.createAtCenter({
                mode: clean.mode,
                baseColor: clean.baseColor,
                colors: clean.colors,
                lockedColors: clean.lockedColors,
                x: Math.round(cx - DEFAULT_WIDTH / 2),
                y: Math.round(cy - DEFAULT_HEIGHT / 2),
            });
            if (node && typeof window.showToast === 'function') {
                window.showToast(_mt('mtToastImportedFromMoodtone', 'Palette imported from Moodtone.'));
            }
            return node;
        }

        openInStudio(node) {
            if (!node) return;
            const d = this._resolveDisplayData(node);
            const compact = {
                m: d.mode,
                b: d.baseColor,
                c: d.colors,
                l: d.lockedColors.some(Boolean) ? d.lockedColors : undefined,
            };
            const bytes = new TextEncoder().encode(JSON.stringify(compact));
            let binary = '';
            for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
            const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            const host = String(window.location?.hostname || '').toLowerCase();
            const baseUrl = (host === 'brusan.ar' || host.endsWith('.brusan-web.pages.dev'))
                ? `${window.location.origin}/moodtone/`
                : 'https://moodtone.pages.dev/';
            window.open(`${baseUrl}#palette=${encodeURIComponent(encoded)}`, '_blank', 'noopener');
        }

        downloadPng(node) {
            if (!node) return;
            const d = this._resolveDisplayData(node);
            if (typeof window.showToast === 'function') window.showToast(_mt('mtToastGeneratingPng', 'Generating palette image...'));
            const w = 1920;
            const h = 1080;
            const off = document.createElement('canvas');
            off.width = w;
            off.height = h;
            const g = off.getContext('2d');
            if (!g) return;
            const barW = w / (d.colors.length || 5);
            const contrastFn = window.getContrastTextColor || (() => '#ffffff');
            d.colors.forEach((color, i) => {
                g.fillStyle = color;
                g.fillRect(i * barW, 0, barW, h);
                g.fillStyle = contrastFn(color);
                g.font = "bold 40px 'Outfit', sans-serif";
                g.textAlign = 'center';
                g.fillText(String(color).toUpperCase(), i * barW + barW / 2, h - 60);
            });
            const proj = Array.isArray(window.projects)
                ? window.projects.find(p => p.id === window.activeProjectId)
                : null;
            const link = document.createElement('a');
            link.download = `palette_${(proj && proj.name) || 'moodtone'}.png`;
            link.href = off.toDataURL('image/png');
            link.click();
            if (typeof window.showToast === 'function') window.showToast(_mt('mtToastDownloaded', 'Palette downloaded.'));
        }

        isBaseSwatchIndex(nodeOrDisplay, index) {
            const d = (nodeOrDisplay && Array.isArray(nodeOrDisplay.colors) && nodeOrDisplay.colors.length > 0 && typeof nodeOrDisplay.baseColor === 'string')
                ? nodeOrDisplay
                : this._resolveDisplayData(nodeOrDisplay);
            const normBase = (d.baseColor || '').toLowerCase();
            const firstMatch = d.colors.findIndex(c => typeof c === 'string' && c.toLowerCase() === normBase);
            if (firstMatch !== -1) return index === firstMatch;
            const bHsl = typeof window.hexToHsl === 'function'
                ? window.hexToHsl(d.baseColor || '#ffffff')
                : { h: 0, s: 0, l: 50 };
            if (d.mode === 'shades') {
                if (bHsl.l === 0) return index === 0;
                if (bHsl.l === 100) return index === d.colors.length - 1;
                return index === 2;
            }
            if (d.mode === 'tones') {
                if (bHsl.s === 0) return index === 0;
                if (bHsl.s === 100) return index === d.colors.length - 1;
                return index === 2;
            }
            if (d.mode === 'complementary' || d.mode === 'tetradic') {
                return index === 0;
            }
            return index === 2;
        }

        buildRenderSignature(node, display = null) {
            const d = display || this._resolveDisplayData(node);
            const sid = String(node?.id ?? '');
            let lockBits = '';
            for (let i = 0; i < d.lockedColors.length; i++) lockBits += d.lockedColors[i] ? '1' : '0';
            const lang = (typeof window !== 'undefined' && window.MoodI18n && typeof window.MoodI18n.getLanguage === 'function')
                ? window.MoodI18n.getLanguage()
                : 'en';
            return `${d.colors.join(',')}|${lockBits}|${d.mode}|${d.baseColor}|${this._pickerOpenIds.has(sid) ? 1 : 0}${this._contrastOpenIds.has(sid) ? 1 : 0}${this._tokensMenuOpenIds.has(sid) ? 1 : 0}|${node?.isPinned ? 1 : 0}|${this.isReadOnly() ? 1 : 0}|${lang}`;
        }

        syncAllNodes() {
            if (!this.container) this.setupOverlayContainer();
            const miCont = document.getElementById('moodinfinite-container');
            const activeProj = Array.isArray(window.projects)
                ? window.projects.find(p => p.id === window.activeProjectId)
                : null;
            const onCanvasBoard = !!(activeProj && activeProj.type === 'moodinfinite' && (!miCont || miCont.style.display !== 'none'));

            if (!onCanvasBoard || !Array.isArray(window.items)) {
                this.container.style.display = 'none';
                this.container.querySelectorAll('.moodtone-node-dom').forEach(el => el.remove());
                return;
            }
            this.container.style.display = 'block';

            const nodes = window.items.filter(i => i && i.type === 'moodtone');
            const activeIds = new Set(nodes.map(n => String(n.id)));

            this.container.querySelectorAll('.moodtone-node-dom').forEach(el => {
                if (!activeIds.has(String(el.dataset.nodeId))) el.remove();
            });

            nodes.forEach(node => this.syncSingleNodeDom(node));
        }

        getLiveNode(nodeOrId) {
            const id = nodeOrId && typeof nodeOrId === 'object' ? String(nodeOrId.id) : String(nodeOrId);
            if (Array.isArray(window.items)) {
                const match = window.items.find(i => i && String(i.id) === id);
                if (match) return match;
            }
            return (nodeOrId && typeof nodeOrId === 'object') ? nodeOrId : null;
        }

        selectNode(node, shiftKey) {
            if (this.isReadOnly()) return;
            node = this.getLiveNode(node);
            if (!node) return;
            const current = Array.isArray(window.selectedItems) ? window.selectedItems : [];
            if (shiftKey) {
                if (!current.includes(node)) window.selectedItems = [...current, node];
            } else if (current.length !== 1 || current[0] !== node) {
                window.selectedItems = [node];
            }
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
        }

        startResize(node, e) {
            if (this.isReadOnly()) return;
            if (e && e.pointerType === 'mouse' && e.button !== 0) return;
            node = this.getLiveNode(node);
            if (!node || node.isPinned) return;
            if (this._resizing && typeof this._resizing.cancel === 'function') {
                this._resizing.cancel();
            }
            if (e && typeof e.preventDefault === 'function') e.preventDefault();
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            this.selectNode(node, false);
            const d = this._resolveDisplayData(node);
            const startX = e.clientX;
            const startY = e.clientY;
            const startW = d.width;
            const startH = d.height;
            const activePointerId = (e && typeof e.pointerId === 'number') ? e.pointerId : null;
            const handleEl = (e && e.currentTarget && typeof e.currentTarget.setPointerCapture === 'function')
                ? e.currentTarget
                : (e && e.target && typeof e.target.closest === 'function' ? e.target.closest('.moodtone-resize-handle') : null);
            const rootEl = document.getElementById(`moodtone-dom-${String(node.id)}`);
            if (rootEl) rootEl.classList.add('is-resizing');
            if (handleEl && activePointerId !== null && typeof handleEl.setPointerCapture === 'function') {
                try { handleEl.setPointerCapture(activePointerId); } catch (_) { /* synthetic event */ }
            }
            let moved = false;
            let finished = false;
            const onMove = (ev) => {
                if (finished) return;
                if (activePointerId !== null && ev && typeof ev.pointerId === 'number' && ev.pointerId !== activePointerId) return;
                moved = true;
                const zoom = window.cameraZoom || 1;
                node.width = Math.max(MIN_WIDTH, Math.round(startW + (ev.clientX - startX) / zoom));
                node.height = Math.max(MIN_HEIGHT, Math.round(startH + (ev.clientY - startY) / zoom));
                node._isDirty = true;
                delete node._cachedBox;
                this.syncSingleNodeDom(node);
                if (typeof window.updateToolbarPosition === 'function') window.updateToolbarPosition();
                if (typeof window.requestUpdate === 'function') window.requestUpdate();
            };
            const finish = (ev) => {
                if (finished) return;
                if (ev && (ev.type === 'pointerup' || ev.type === 'pointercancel')) {
                    if (activePointerId !== null && typeof ev.pointerId === 'number' && ev.pointerId !== activePointerId && ev.pointerId !== 0) {
                        return;
                    }
                }
                finished = true;
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', finish);
                window.removeEventListener('pointercancel', finish);
                window.removeEventListener('blur', finish);
                if (handleEl && activePointerId !== null && typeof handleEl.releasePointerCapture === 'function') {
                    try { handleEl.releasePointerCapture(activePointerId); } catch (_) { /* already released */ }
                }
                if (rootEl) rootEl.classList.remove('is-resizing');
                if (this._resizing && this._resizing.nodeId === String(node.id)) {
                    this._resizing = null;
                }
                if (moved) {
                    this.ensureData(node);
                    this.commitChange(node);
                }
            };
            this._resizing = { nodeId: String(node.id), cancel: () => finish() };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', finish);
            window.addEventListener('pointercancel', finish);
            window.addEventListener('blur', finish);
        }

        syncSingleNodeDom(node) {
            if (!this.container || !node) return;
            const d = this._resolveDisplayData(node);
            const stringId = String(node.id);
            let el = document.getElementById(`moodtone-dom-${stringId}`);

            const zoom = window.cameraZoom || 1;
            const screenPos = typeof window.worldToScreen === 'function'
                ? window.worldToScreen({ x: d.x, y: d.y })
                : null;
            const isHiddenNode = typeof window.isItemHidden === 'function' ? window.isItemHidden(node) : Boolean(node.layerHidden || node.isHidden);

            if (screenPos) {
                const viewSize = typeof window.getCanvasViewSize === 'function'
                    ? window.getCanvasViewSize()
                    : { width: window.innerWidth || 1440, height: window.innerHeight || 900 };
                const sw = d.width * zoom;
                const sh = d.height * zoom;
                const offscreen = (
                    isHiddenNode ||
                    screenPos.x + sw < -200 ||
                    screenPos.y + sh < -200 ||
                    screenPos.x > (viewSize.width || 1440) + 200 ||
                    screenPos.y > (viewSize.height || 900) + 200
                );
                if (offscreen) {
                    if (el && el.style.display !== 'none') el.style.display = 'none';
                    return;
                }
                if (el && el.style.display === 'none') el.style.display = '';
            } else if (isHiddenNode) {
                if (el && el.style.display !== 'none') el.style.display = 'none';
                return;
            }

            const sig = this.buildRenderSignature(node, d);

            if (!el) {
                el = document.createElement('div');
                el.id = `moodtone-dom-${stringId}`;
                el.className = 'moodtone-node-dom';
                el.dataset.nodeId = stringId;
                el.dataset.renderSig = sig;
                el.addEventListener('dragstart', (ev) => {
                    if (!ev.target || !ev.target.closest || !ev.target.closest('.moodtone-swatch')) {
                        ev.preventDefault();
                    }
                });
                el.addEventListener('pointerdown', (e) => {
                    if (this.isReadOnly()) return;
                    const isPrimary = !e || e.pointerType !== 'mouse' || e.button === 0;
                    const liveNode = this.getLiveNode(stringId);
                    if (!liveNode) return;
                    if (isPrimary) this.selectNode(liveNode, !!e.shiftKey);
                    if (e.target.closest('button, input, select, .moodtone-swatch, .moodtone-hex-list, .moodtone-image-picker, .moodtone-resize-handle')) {
                        return;
                    }
                    if (!isPrimary || liveNode.isPinned) return;
                    if (typeof window.startMovingGenNode === 'function') {
                        e.preventDefault();
                        e.stopPropagation();
                        window.startMovingGenNode(liveNode, e);
                    }
                });
                this.container.appendChild(el);
                this.renderNodeDomContent(el, node, d);
            } else if (el.dataset.renderSig !== sig) {
                const activeEl = document.activeElement;
                const isEditingBase = activeEl && el.contains(activeEl) && activeEl.classList.contains('moodtone-base-picker');
                if (!isEditingBase) {
                    el.dataset.renderSig = sig;
                    this.renderNodeDomContent(el, node, d);
                }
            }

            if (screenPos) {
                const sizeKey = `${d.width}|${d.height}`;
                if (el._lastSizeKey !== sizeKey) {
                    el._lastSizeKey = sizeKey;
                    el.style.width = `${d.width}px`;
                    el.style.height = `${d.height}px`;
                }
                const tStr = `translate3d(${screenPos.x}px, ${screenPos.y}px, 0) scale(${zoom})`;
                if (el._lastTransform !== tStr) {
                    el._lastTransform = tStr;
                    el.style.transform = tStr;
                }
                if (el.style.left) el.style.left = '';
                if (el.style.top) el.style.top = '';
                const opVal = zoom < 0.25 ? '0' : String(d.opacity);
                if (el.style.opacity !== opVal) el.style.opacity = opVal;
                // Leave inline pointerEvents empty at normal zoom so .tool-active CSS on #moodtone-nodes-overlay is never overridden
                const peVal = zoom < 0.25 ? 'none' : '';
                if (el.style.pointerEvents !== peVal) el.style.pointerEvents = peVal;
            }

            el.classList.toggle('selected', !!(Array.isArray(window.selectedItems) && window.selectedItems.includes(node)));
            el.classList.toggle('is-pinned', !!node.isPinned);
            el.classList.toggle('is-readonly', this.isReadOnly());
        }

        renderNodeDomContent(el, node, display = null) {
            const d = display || this._resolveDisplayData(node);
            const stringId = String(node.id);
            const readOnly = this.isReadOnly();
            el.innerHTML = '';

            // Header bar (drag handle + controls)
            const header = document.createElement('div');
            header.className = 'moodtone-header';

            const titleGroup = document.createElement('div');
            titleGroup.className = 'moodtone-title-group';
            titleGroup.innerHTML = '<iconify-icon icon="lucide:grip-vertical" width="14" height="14" class="moodtone-drag-grip" aria-hidden="true"></iconify-icon><iconify-icon icon="lucide:swatch-book" width="16" height="16" aria-hidden="true"></iconify-icon><span class="moodtone-title">Moodtone</span>';
            header.appendChild(titleGroup);

            const controls = document.createElement('div');
            controls.className = 'moodtone-controls';

            const modeSelect = document.createElement('select');
            modeSelect.className = 'moodtone-mode-select';
            modeSelect.title = _mt('mtHarmonyMode', 'Harmony mode');
            modeSelect.setAttribute('aria-label', modeSelect.title);
            MODES.forEach(m => {
                const opt = document.createElement('option');
                opt.value = m.value;
                opt.textContent = _mt(m.labelKey, m.label);
                if (d.mode === m.value) opt.selected = true;
                modeSelect.appendChild(opt);
            });
            modeSelect.disabled = readOnly;
            modeSelect.addEventListener('change', (e) => {
                if (this.isReadOnly()) return;
                const live = this.getLiveNode(stringId);
                if (!live) return;
                live.mode = e.target.value;
                this.regenerate(live);
                this.commitChange(live);
            });
            controls.appendChild(modeSelect);

            const basePicker = document.createElement('input');
            basePicker.type = 'color';
            basePicker.className = 'moodtone-base-picker';
            basePicker.value = d.baseColor;
            basePicker.title = _mt('mtBaseColor', 'Base Color');
            basePicker.setAttribute('aria-label', basePicker.title);
            basePicker.disabled = readOnly;
            basePicker.hidden = readOnly;
            basePicker.addEventListener('input', (e) => {
                if (this.isReadOnly()) return;
                const live = this.getLiveNode(stringId);
                if (!live) return;
                live.baseColor = e.target.value;
                this.regenerate(live);
                live._isDirty = true;
                el.dataset.renderSig = this.buildRenderSignature(live);
                this.renderSwatchesSection(swatchesEl, live);
                hexListEl.textContent = live.colors.map(c => c.toUpperCase()).join(',');
                if (typeof window.requestUpdate === 'function') window.requestUpdate();
            });
            basePicker.addEventListener('change', () => {
                if (this.isReadOnly()) return;
                const live = this.getLiveNode(stringId);
                if (live) this.commitChange(live);
            });
            controls.appendChild(basePicker);

            const actions = [
                { action: 'randomize', icon: 'lucide:shuffle', title: _mt('mtRandomizeTitle', 'Randomize unlocked colors (R)'), editOnly: true, fn: (live) => this.randomize(live) },
                { action: 'add', icon: 'lucide:plus', title: _mt('mtAddColorTitle', 'Add a new color swatch'), editOnly: true, fn: (live) => this.addSwatch(live) },
                { action: 'reverse', icon: 'lucide:arrow-left-right', title: _mt('mtReversePalette', 'Reverse palette'), editOnly: true, fn: (live) => this.reverse(live) },
                { action: 'toggle-locks', icon: 'lucide:lock', title: _mt('mtLockAllTitle', 'Lock or unlock all colors'), editOnly: true, fn: (live) => this.toggleAllLocks(live) },
                { action: 'from-image', icon: 'lucide:image-plus', title: _mt('mtFromImageTitle', 'Extract palette from a canvas image'), editOnly: true, fn: (live) => this.toggleImagePicker(live, pickerEl) },
                { action: 'to-canvas', icon: 'lucide:layout-grid', title: _mt('mtSendToCanvasTitle', 'Send palette swatches to canvas as Color Cards'), editOnly: true, fn: (live) => this.sendToCanvas(live) },
                { action: 'contrast', className: 'moodtone-contrast-btn', icon: 'lucide:check-check', title: _mt('mtContrastTitle', 'Toggle WCAG contrast panel'), editOnly: false, fn: (live) => this.toggleContrastPopover(live, contrastEl) },
                { action: 'apply-theme', className: 'moodtone-apply-theme-btn', icon: 'lucide:palette', title: _mt('mtApplyThemeTitle', 'Apply palette to current board background/accent'), editOnly: true, fn: (live) => this.applyBoardTheme(live) },
                { action: 'copy-css', icon: 'lucide:code', title: _mt('mtCopyCssTitle', 'Copy CSS custom properties to clipboard'), editOnly: false, fn: (live, btn) => this.copyCss(live, btn) },
                { action: 'copy-hex', icon: 'lucide:copy', title: _mt('mtCopyHexTitle', 'Copy comma-separated HEX list'), editOnly: false, fn: (live, btn) => this.copyHex(live, btn) },
                { action: 'tokens-menu', className: 'moodtone-export-btn', icon: 'lucide:file-code-2', title: _mt('mtExportTokens', 'Export Design Tokens'), editOnly: false, fn: (live) => this.toggleTokensMenu(live, tokensMenuEl) },
                { action: 'download-png', icon: 'lucide:download', title: _mt('mtSavePngTitle', 'Export palette strip as PNG image'), editOnly: false, fn: (live) => this.downloadPng(live) },
                { action: 'open-studio', icon: 'lucide:external-link', title: _mt('mtOpenStudioTitle', 'Open in Moodtone Studio'), editOnly: false, fn: (live) => this.openInStudio(live) },
            ];

            actions.forEach(def => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = def.className ? `moodtone-btn ${def.className}` : 'moodtone-btn';
                btn.dataset.mtAction = def.action;
                btn.dataset.action = def.action;
                btn.title = def.title;
                btn.setAttribute('aria-label', def.title);
                if (readOnly && def.editOnly) {
                    btn.hidden = true;
                    btn.disabled = true;
                }
                btn.innerHTML = `<iconify-icon icon="${def.icon}" width="14" height="14" aria-hidden="true"></iconify-icon>`;
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    if (this.isReadOnly() && def.editOnly) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    if (!this.isReadOnly()) this.selectNode(live, false);
                    def.fn(live, btn);
                });
                controls.appendChild(btn);
            });

            header.appendChild(controls);
            el.appendChild(header);

            // Collapsible image picker tray
            const pickerEl = document.createElement('div');
            pickerEl.className = 'moodtone-image-picker';
            pickerEl.hidden = readOnly || !this._pickerOpenIds.has(stringId);
            if (!pickerEl.hidden) {
                this.populateImagePicker(node, pickerEl);
            }
            el.appendChild(pickerEl);

            // Collapsible WCAG Contrast Matrix popover
            const contrastEl = document.createElement('div');
            contrastEl.className = 'moodtone-contrast-popover moodtone-contrast-matrix wcag-contrast-matrix';
            contrastEl.dataset.contrastMatrix = '1';
            contrastEl.hidden = !this._contrastOpenIds.has(stringId);
            if (!contrastEl.hidden) {
                this.populateContrastPopover(node, contrastEl);
            }
            el.appendChild(contrastEl);

            // Collapsible Design Tokens export menu
            const tokensMenuEl = document.createElement('div');
            tokensMenuEl.className = 'moodtone-tokens-menu';
            tokensMenuEl.hidden = !this._tokensMenuOpenIds.has(stringId);
            if (!tokensMenuEl.hidden) {
                this.populateTokensMenu(node, tokensMenuEl, el);
            }
            el.appendChild(tokensMenuEl);

            // Swatches container
            const swatchesEl = document.createElement('div');
            swatchesEl.className = 'moodtone-swatches';
            this.renderSwatchesSection(swatchesEl, node, d);
            el.appendChild(swatchesEl);

            // Footer: clickable hex summary + resize handle
            const footer = document.createElement('div');
            footer.className = 'moodtone-footer';

            const hexListEl = document.createElement('button');
            hexListEl.type = 'button';
            hexListEl.className = 'moodtone-hex-list';
            hexListEl.title = _mt('mtClickCopyAllHex', 'Click to copy all HEX values');
            hexListEl.textContent = d.colors.map(c => String(c).toUpperCase()).join(',');
            let suppressHexClick = false;
            hexListEl.addEventListener('pointerdown', (downEv) => {
                if (this.isReadOnly()) return;
                if (downEv && downEv.pointerType === 'mouse' && downEv.button !== 0) return;
                const liveNode = this.getLiveNode(stringId);
                if (!liveNode || liveNode.isPinned) return;
                this.selectNode(liveNode, !!downEv.shiftKey);
                suppressHexClick = false;
                const startX = downEv.clientX;
                const startY = downEv.clientY;
                const pid = (typeof downEv.pointerId === 'number') ? downEv.pointerId : null;
                const cleanup = () => {
                    window.removeEventListener('pointermove', onHexMove);
                    window.removeEventListener('pointerup', onHexEnd);
                    window.removeEventListener('pointercancel', onHexEnd);
                    window.removeEventListener('blur', onHexEnd);
                };
                const onHexMove = (moveEv) => {
                    if (pid !== null && typeof moveEv.pointerId === 'number' && moveEv.pointerId !== pid) return;
                    if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) < 5) return;
                    cleanup();
                    suppressHexClick = true;
                    setTimeout(() => { suppressHexClick = false; }, 250);
                    if (typeof window.startMovingGenNode === 'function') {
                        window.startMovingGenNode(liveNode, downEv);
                    }
                };
                const onHexEnd = (endEv) => {
                    if (endEv && (endEv.type === 'pointerup' || endEv.type === 'pointercancel')) {
                        if (pid !== null && typeof endEv.pointerId === 'number' && endEv.pointerId !== pid && endEv.pointerId !== 0) return;
                    }
                    cleanup();
                };
                window.addEventListener('pointermove', onHexMove);
                window.addEventListener('pointerup', onHexEnd);
                window.addEventListener('pointercancel', onHexEnd);
                window.addEventListener('blur', onHexEnd);
            });
            hexListEl.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                if (suppressHexClick) {
                    suppressHexClick = false;
                    return;
                }
                const text = hexListEl.textContent.trim();
                if (!text) return;
                const ok = await this.writeClipboard(text);
                if (typeof window.showToast === 'function') {
                    if (ok) window.showToast(_mt('mtToastPaletteCopied', 'Copied palette to clipboard!'));
                    else window.showToast(_mt('mtToastPaletteCopyFailed', 'Could not copy palette to clipboard.'), 'error');
                }
            });
            footer.appendChild(hexListEl);

            const resizeHandle = document.createElement('button');
            resizeHandle.type = 'button';
            resizeHandle.className = 'moodtone-resize-handle';
            resizeHandle.title = _mt('mtResizePalette', 'Resize palette');
            resizeHandle.setAttribute('aria-label', resizeHandle.title);
            resizeHandle.draggable = false;
            resizeHandle.hidden = readOnly;
            resizeHandle.disabled = readOnly;
            resizeHandle.innerHTML = '<iconify-icon icon="lucide:move-diagonal-2" width="12" height="12" aria-hidden="true"></iconify-icon>';
            resizeHandle.addEventListener('dragstart', (ev) => ev.preventDefault());
            resizeHandle.addEventListener('pointerdown', (ev) => this.startResize(stringId, ev));
            footer.appendChild(resizeHandle);

            el.appendChild(footer);
        }

        _computeWcagRatio(hexA, hexB) {
            if (typeof window !== 'undefined' && typeof window.wcagContrast === 'function') {
                return window.wcagContrast(hexA, hexB);
            }
            const lum = (hex) => {
                const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || ''));
                if (!m) return 0;
                const ch = [1, 2, 3].map((idx) => {
                    const v = parseInt(m[idx], 16) / 255;
                    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
                });
                return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const l1 = lum(hexA);
            const l2 = lum(hexB);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }

        toggleContrastPopover(node, contrastEl) {
            const stringId = String(node.id);
            const root = (contrastEl && contrastEl.closest('.moodtone-node-dom')) || document.getElementById(`moodtone-dom-${stringId}`);
            if (this._contrastOpenIds.has(stringId)) {
                this._contrastOpenIds.delete(stringId);
                if (contrastEl) contrastEl.hidden = true;
                if (root) root.dataset.renderSig = this.buildRenderSignature(node);
                return;
            }
            this._contrastOpenIds.add(stringId);
            if (contrastEl) {
                contrastEl.hidden = false;
                this.populateContrastPopover(node, contrastEl);
            }
            if (root) root.dataset.renderSig = this.buildRenderSignature(node);
        }

        populateContrastPopover(node, contrastEl) {
            contrastEl.innerHTML = '';
            const d = this._resolveDisplayData(node);
            const title = document.createElement('div');
            title.textContent = _mt('mtWcagTitle', 'WCAG Contrast vs Dark (#121110) / Light (#F4F1EA)');
            contrastEl.appendChild(title);
            const grid = document.createElement('div');
            grid.className = 'moodtone-contrast-grid';
            const colors = d.colors.slice(0, 6);
            colors.forEach((cHex) => {
                ['#121110', '#F4F1EA'].forEach((bgHex) => {
                    const ratio = this._computeWcagRatio(cHex, bgHex);
                    const tier = ratio >= 7 ? 'AAA' : (ratio >= 4.5 ? 'AA' : 'Fail');
                    const cell = document.createElement('div');
                    cell.className = 'moodtone-contrast-cell';
                    const pairLabel = document.createElement('span');
                    pairLabel.textContent = `${String(cHex).toUpperCase()} / ${bgHex === '#121110' ? _mt('mtDark', 'Dark') : _mt('mtLight', 'Light')} (${ratio.toFixed(1)})`;
                    const badge = document.createElement('span');
                    badge.className = `wcag-badge wcag-badge-${tier.toLowerCase()}`;
                    badge.textContent = tier;
                    cell.append(pairLabel, badge);
                    grid.appendChild(cell);
                });
            });
            contrastEl.appendChild(grid);
        }

        applyBoardTheme(node) {
            if (!node || this.isReadOnly()) return;
            const d = this._resolveDisplayData(node);
            const mixFn = (typeof window !== 'undefined' && typeof window.mixHex === 'function')
                ? window.mixHex
                : ((a) => a);
            const curBg = String((typeof window !== 'undefined' && window.canvasBackgroundColor) || '#121110').toLowerCase();
            const curAccent = String((typeof window !== 'undefined' && window.accentColor) || '#D4A359').toLowerCase();

            const rawFirst = d.colors[0] || d.baseColor || '#1E7A5C';
            let bg = mixFn(rawFirst, '#121110', 0.82);
            if (!bg || bg.toLowerCase() === curBg) {
                bg = mixFn(d.baseColor || '#2E5A4C', '#0E0D0C', 0.78);
            }
            if (!bg || bg.toLowerCase() === curBg) {
                bg = curBg === '#161a18' ? '#1a1618' : '#161a18';
            }

            let accent = d.baseColor;
            if (!accent || accent.toLowerCase() === curAccent) {
                const alt = d.colors.find((c) => typeof c === 'string' && c.toLowerCase() !== curAccent);
                accent = alt || d.baseColor || '#D4A359';
            }
            const grid = d.colors[1] || accent;

            if (typeof window !== 'undefined' && typeof window.applyBoardThemeColors === 'function') {
                window.applyBoardThemeColors({ bg, accent, grid });
            }
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                window.showToast(_mt('mtToastAppliedTheme', 'Palette applied to board theme.'));
            }
        }

        toggleTokensMenu(node, menuEl) {
            const stringId = String(node.id);
            const root = (menuEl && menuEl.closest('.moodtone-node-dom')) || document.getElementById(`moodtone-dom-${stringId}`);
            if (this._tokensMenuOpenIds.has(stringId)) {
                this._tokensMenuOpenIds.delete(stringId);
                if (menuEl) menuEl.hidden = true;
                if (root) root.dataset.renderSig = this.buildRenderSignature(node);
                return;
            }
            this._tokensMenuOpenIds.add(stringId);
            if (menuEl) {
                menuEl.hidden = false;
                this.populateTokensMenu(node, menuEl, root);
            }
            if (root) root.dataset.renderSig = this.buildRenderSignature(node);
        }

        populateTokensMenu(node, menuEl, rootEl) {
            menuEl.innerHTML = '';
            const stringId = String(node.id);
            const closeMenu = () => {
                this._tokensMenuOpenIds.delete(stringId);
                menuEl.hidden = true;
                const live = this.getLiveNode(stringId) || node;
                if (rootEl) rootEl.dataset.renderSig = this.buildRenderSignature(live);
            };
            const defs = [
                { key: 'tailwind', action: 'export-tailwind', label: 'Tailwind CSS', fn: (live) => this.exportTailwindTokens(live) },
                { key: 'w3c-json', action: 'export-w3c-json', label: 'W3C Design Tokens JSON', fn: (live) => this.exportW3cJsonTokens(live) },
                { key: 'ase', action: 'export-ase', label: 'Adobe ASE (.ase)', fn: (live) => this.exportAseTokens(live) },
            ];
            defs.forEach((def) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'moodtone-token-export-btn';
                b.dataset.tokenExport = def.key;
                b.dataset.action = def.action;
                b.textContent = def.label;
                b.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const live = this.getLiveNode(stringId) || node;
                    def.fn(live);
                    closeMenu();
                });
                menuEl.appendChild(b);
            });
        }

        _triggerTokenDownload(filename, blobOrText, mimeType) {
            const blob = (blobOrText instanceof Blob)
                ? blobOrText
                : new Blob([String(blobOrText)], { type: mimeType || 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.download = filename;
            a.href = url;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }

        exportTailwindTokens(node) {
            const d = this._resolveDisplayData(node);
            const lines = ['@theme {'];
            d.colors.forEach((c, idx) => {
                lines.push(`  --color-palette-${idx + 1}: ${String(c).toLowerCase()};`);
            });
            lines.push('}\n');
            this._triggerTokenDownload('moodtone-palette.css', lines.join('\n'), 'text/css;charset=utf-8');
        }

        exportW3cJsonTokens(node) {
            const d = this._resolveDisplayData(node);
            const paletteObj = {};
            d.colors.forEach((c, idx) => {
                paletteObj[String(idx + 1)] = {
                    $type: 'color',
                    $value: String(c).toUpperCase(),
                };
            });
            const payload = JSON.stringify({ palette: paletteObj }, null, 2);
            this._triggerTokenDownload('moodtone-tokens.json', payload, 'application/json;charset=utf-8');
        }

        exportAseTokens(node) {
            const d = this._resolveDisplayData(node);
            const chunks = [];
            let totalBytes = 12; // Header: 4 ("ASEF") + 4 (version) + 4 (block count)

            d.colors.forEach((cHex, idx) => {
                const name = `Swatch ${idx + 1}`;
                const nameLenWithNull = name.length + 1;
                // Block payload: 2 (name char len) + 2*nameLenWithNull + 4 ("RGB ") + 12 (3*float32) + 2 (color type)
                const bodyLen = 2 + nameLenWithNull * 2 + 4 + 12 + 2;
                const blockBuf = new ArrayBuffer(6 + bodyLen);
                const view = new DataView(blockBuf);
                let off = 0;
                view.setUint16(off, 0x0001, false); off += 2; // Color entry block type
                view.setUint32(off, bodyLen, false); off += 4;
                view.setUint16(off, nameLenWithNull, false); off += 2;
                for (let ci = 0; ci < name.length; ci++) {
                    view.setUint16(off, name.charCodeAt(ci), false);
                    off += 2;
                }
                view.setUint16(off, 0, false); off += 2; // null terminator
                // "RGB " space-padded
                view.setUint8(off++, 0x52); // 'R'
                view.setUint8(off++, 0x47); // 'G'
                view.setUint8(off++, 0x42); // 'B'
                view.setUint8(off++, 0x20); // ' '
                const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(cHex || ''));
                const r = m ? parseInt(m[1], 16) / 255 : 0;
                const g = m ? parseInt(m[2], 16) / 255 : 0;
                const b = m ? parseInt(m[3], 16) / 255 : 0;
                view.setFloat32(off, r, false); off += 4;
                view.setFloat32(off, g, false); off += 4;
                view.setFloat32(off, b, false); off += 4;
                view.setUint16(off, 0, false); // Global color type
                chunks.push(new Uint8Array(blockBuf));
                totalBytes += blockBuf.byteLength;
            });

            const out = new Uint8Array(totalBytes);
            const hdr = new DataView(out.buffer);
            out[0] = 0x41; out[1] = 0x53; out[2] = 0x45; out[3] = 0x46; // "ASEF"
            hdr.setUint16(4, 1, false); // Major v1
            hdr.setUint16(6, 0, false); // Minor v0
            hdr.setUint32(8, d.colors.length, false);
            let cursor = 12;
            chunks.forEach((chunk) => {
                out.set(chunk, cursor);
                cursor += chunk.byteLength;
            });
            this._triggerTokenDownload('moodtone-palette.ase', new Blob([out], { type: 'application/octet-stream' }), 'application/octet-stream');
        }

        toggleImagePicker(node, pickerEl) {
            if (this.isReadOnly()) return;
            const stringId = String(node.id);
            const root = (pickerEl && pickerEl.closest('.moodtone-node-dom')) || document.getElementById(`moodtone-dom-${stringId}`);
            if (this._pickerOpenIds.has(stringId)) {
                this._pickerOpenIds.delete(stringId);
                if (pickerEl) pickerEl.hidden = true;
                if (root) root.dataset.renderSig = this.buildRenderSignature(node);
                return;
            }
            const images = this.collectCanvasImages();
            if (!images.length) {
                this._pickerOpenIds.delete(stringId);
                if (pickerEl) pickerEl.hidden = true;
                if (root) root.dataset.renderSig = this.buildRenderSignature(node);
                if (typeof window.showToast === 'function') window.showToast(_mt('mtToastAddImageFirst', 'Add an image to a canvas board first.'), 'error');
                return;
            }
            this._pickerOpenIds.add(stringId);
            if (pickerEl) {
                pickerEl.hidden = false;
                this.populateImagePicker(node, pickerEl);
            }
            if (root) root.dataset.renderSig = this.buildRenderSignature(node);
        }

        populateImagePicker(node, pickerEl) {
            pickerEl.innerHTML = '';
            const images = this.collectCanvasImages();
            if (!images.length) {
                this._pickerOpenIds.delete(String(node.id));
                pickerEl.hidden = true;
                return;
            }
            images.forEach(img => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'moodtone-image-choice';
                btn.title = _mt('mtBuildFromThisImage', 'Build a palette from this image');
                const thumb = document.createElement('img');
                thumb.src = img.src;
                thumb.alt = 'Canvas image';
                btn.appendChild(thumb);
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const live = this.getLiveNode(node);
                    if (live) this.applyImagePalette(live, img);
                });
                pickerEl.appendChild(btn);
            });
        }

        renderSwatchesSection(swatchesEl, node, display = null) {
            swatchesEl.innerHTML = '';
            const d = display || this._resolveDisplayData(node);
            const readOnly = this.isReadOnly();
            const contrastFn = window.getContrastTextColor || (() => '#ffffff');
            const hexToHslFn = window.hexToHsl || (() => ({ h: 0, s: 0, l: 0 }));
            const hexToRgbFn = window.hexToRgb || (() => '');
            const hexToCmykFn = window.hexToCmyk || (() => '');

            d.colors.forEach((cHex, i) => {
                const stringId = String(node.id);
                const swatch = document.createElement('div');
                swatch.className = 'moodtone-swatch';
                swatch.dataset.index = String(i);
                swatch.draggable = !readOnly;
                swatch.style.backgroundColor = cHex;

                const isLocked = !!d.lockedColors[i];
                const isBase = this.isBaseSwatchIndex(d, i);
                const fgColor = contrastFn(cHex);

                // Top actions inside swatch: Remove + Set Base
                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'moodtone-remove';
                removeBtn.title = _mt('mtRemoveSwatch', 'Remove swatch');
                removeBtn.textContent = _mt('mtRemove', 'Remove');
                removeBtn.hidden = readOnly;
                removeBtn.disabled = readOnly || d.colors.length <= 2;
                removeBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    if (this.isReadOnly()) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    this.selectNode(live, false);
                    this.removeSwatch(live, i);
                });
                swatch.appendChild(removeBtn);

                const setBaseBtn = document.createElement('button');
                setBaseBtn.type = 'button';
                setBaseBtn.className = 'moodtone-set-base' + (isBase ? ' is-base' : '');
                setBaseBtn.title = isBase ? _mt('mtCurrentBaseColor', 'Current base color') : _mt('mtSetAsBaseColor', 'Set as base color');
                setBaseBtn.textContent = isBase ? _mt('mtBaseBadge', '★ Base') : _mt('mtSetBase', 'Set base');
                setBaseBtn.hidden = readOnly;
                setBaseBtn.disabled = readOnly;
                setBaseBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    if (this.isReadOnly()) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    this.selectNode(live, false);
                    this.ensureData(live);
                    live.baseColor = (Array.isArray(live.colors) && live.colors[i]) || cHex;
                    this.regenerate(live);
                    this.commitChange(live);
                    if (typeof window.showToast === 'function') window.showToast(_mt('mtToastBaseSet', 'Base color set.'));
                });
                swatch.appendChild(setBaseBtn);

                if (isLocked) {
                    const stripe = document.createElement('div');
                    stripe.className = 'moodtone-lock-stripe';
                    swatch.appendChild(stripe);
                }

                // Hover metadata (RGB / HSL / CMYK / Locked) + persistent HEX label
                const info = document.createElement('div');
                info.className = 'moodtone-info';
                info.style.color = fgColor;
                const hslStr = hexToHslFn(cHex);
                const rgbDiv = document.createElement('div');
                rgbDiv.textContent = `RGB ${hexToRgbFn(cHex)}`;
                const hslDiv = document.createElement('div');
                hslDiv.textContent = `HSL ${hslStr.h}, ${hslStr.s}%, ${hslStr.l}%`;
                const cmykDiv = document.createElement('div');
                cmykDiv.textContent = `CMYK ${hexToCmykFn(cHex)}`;
                info.append(rgbDiv, hslDiv, cmykDiv);
                if (isLocked) {
                    const lockLabel = document.createElement('div');
                    lockLabel.className = 'moodtone-locked-tag';
                    lockLabel.textContent = _mt('mtLocked', 'Locked');
                    info.appendChild(lockLabel);
                }
                swatch.appendChild(info);

                const hexLabel = document.createElement('div');
                hexLabel.className = 'moodtone-hex-label';
                hexLabel.textContent = String(cHex).toUpperCase();
                hexLabel.style.color = fgColor;
                swatch.appendChild(hexLabel);

                // Bottom actions: Move Left, Lock, Move Right
                const bottom = document.createElement('div');
                bottom.className = 'moodtone-swatch-bottom';
                bottom.hidden = readOnly;

                const moveLeftBtn = document.createElement('button');
                moveLeftBtn.type = 'button';
                moveLeftBtn.className = 'moodtone-move-btn moodtone-move-left';
                moveLeftBtn.title = _mt('mtMoveLeft', 'Move left');
                moveLeftBtn.setAttribute('aria-label', moveLeftBtn.title);
                moveLeftBtn.disabled = readOnly || i === 0;
                moveLeftBtn.innerHTML = '<iconify-icon icon="lucide:chevron-left" width="12" height="12" aria-hidden="true"></iconify-icon>';
                moveLeftBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    if (this.isReadOnly()) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    this.selectNode(live, false);
                    this.moveSwatch(live, i, i - 1);
                });

                const lockBtn = document.createElement('button');
                lockBtn.type = 'button';
                lockBtn.className = 'moodtone-lock-btn' + (isLocked ? ' is-locked' : '');
                lockBtn.title = isLocked ? _mt('mtUnlockColor', 'Unlock color (L)') : _mt('mtLockColor', 'Lock color (L)');
                lockBtn.setAttribute('aria-label', lockBtn.title);
                lockBtn.disabled = readOnly;
                lockBtn.innerHTML = isLocked
                    ? '<iconify-icon icon="lucide:lock" width="12" height="12" aria-hidden="true"></iconify-icon>'
                    : '<iconify-icon icon="lucide:lock-open" width="12" height="12" aria-hidden="true"></iconify-icon>';
                lockBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    if (this.isReadOnly()) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    this.selectNode(live, false);
                    this.toggleLock(live, i);
                });

                const moveRightBtn = document.createElement('button');
                moveRightBtn.type = 'button';
                moveRightBtn.className = 'moodtone-move-btn moodtone-move-right';
                moveRightBtn.title = _mt('mtMoveRight', 'Move right');
                moveRightBtn.setAttribute('aria-label', moveRightBtn.title);
                moveRightBtn.disabled = readOnly || i === d.colors.length - 1;
                moveRightBtn.innerHTML = '<iconify-icon icon="lucide:chevron-right" width="12" height="12" aria-hidden="true"></iconify-icon>';
                moveRightBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    if (this.isReadOnly()) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    this.selectNode(live, false);
                    this.moveSwatch(live, i, i + 1);
                });

                bottom.append(moveLeftBtn, lockBtn, moveRightBtn);
                swatch.appendChild(bottom);

                const focusSwatch = () => {
                    this.focused = { nodeId: stringId, swatchIndex: i };
                };
                swatch.addEventListener('pointerdown', focusSwatch);
                swatch.addEventListener('mouseenter', focusSwatch);
                swatch.addEventListener('mouseleave', () => {
                    if (this.focused && String(this.focused.nodeId) === stringId && this.focused.swatchIndex === i) {
                        this.focused = null;
                    }
                });

                if (!readOnly) {
                    swatch.addEventListener('dragstart', (ev) => {
                        if (!ev.dataTransfer) return;
                        ev.dataTransfer.setData('text/color-index', String(i));
                        ev.dataTransfer.setData('text/moodtone-node-id', stringId);
                        ev.dataTransfer.effectAllowed = 'move';
                    });
                    swatch.addEventListener('dragover', (ev) => {
                        ev.preventDefault();
                        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
                    });
                    swatch.addEventListener('drop', (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (this.isReadOnly()) return;
                        const srcNodeId = ev.dataTransfer ? ev.dataTransfer.getData('text/moodtone-node-id') : '';
                        if (srcNodeId && String(srcNodeId) !== stringId) return;
                        const live = this.getLiveNode(stringId);
                        if (!live) return;
                        const raw = ev.dataTransfer ? ev.dataTransfer.getData('text/color-index') : '';
                        const fromIdx = parseInt(raw, 10);
                        const toIdx = parseInt(swatch.dataset.index, 10);
                        if (!Number.isNaN(fromIdx) && !Number.isNaN(toIdx)) {
                            this.moveSwatch(live, fromIdx, toIdx);
                        }
                    });
                }

                swatch.addEventListener('click', async (ev) => {
                    if (ev.target.closest('button')) return;
                    const live = this.getLiveNode(stringId);
                    if (!live) return;
                    const curHex = (Array.isArray(live.colors) && live.colors[i]) || cHex;
                    if (!this.isReadOnly()) {
                        this.selectNode(live, !!ev.shiftKey);
                        if (ev.shiftKey) {
                            this.ensureData(live);
                            live.baseColor = curHex;
                            this.regenerate(live);
                            this.commitChange(live);
                            if (typeof window.showToast === 'function') window.showToast(_mt('mtToastBaseSet', 'Base color set.'));
                            return;
                        }
                    }
                    const upper = String(curHex).toUpperCase();
                    const ok = await this.writeClipboard(upper);
                    if (ok) {
                        this.flashBadge(swatch, _mt('shareCopied', 'Copied'));
                        if (typeof window.showToast === 'function') window.showToast(_mt('mtToastColorCopied', `Copied ${upper}`, { color: upper }));
                    } else if (typeof window.showToast === 'function') {
                        window.showToast(_mt('mtToastColorCopyFailed', `Could not copy ${upper} to clipboard.`, { color: upper }), 'error');
                    }
                });

                swatchesEl.appendChild(swatch);
            });
        }

        /**
         * Canvas 2D fallback renderer (PNG exports & zoomed-out overview)
         */
        drawMoodtoneOnCanvas(ctx, node) {
            if (!ctx || !node) return;
            const d = this._resolveDisplayData(node);
            const w = d.width;
            const h = d.height;
            const headerH = 44;
            const footerH = 34;
            const pad = 10;
            const swatchY = headerH + 6;
            const swatchH = Math.max(60, h - swatchY - footerH - 6);
            const isSelected = Array.isArray(window.selectedItems) && window.selectedItems.includes(node);
            const accent = window.accentColor || '#D4A359';
            const contrastFn = window.getContrastTextColor || (() => '#ffffff');

            ctx.save();
            try {
                ctx.translate(d.x, d.y);
                ctx.globalAlpha = d.opacity;

                // Card container
                ctx.fillStyle = '#24201B';
                ctx.strokeStyle = isSelected ? accent : '#7A6E60';
                ctx.lineWidth = isSelected ? 2 : 1;
                ctx.fillRect(0, 0, w, h);
                ctx.strokeRect(0, 0, w, h);

                // Header bar
                ctx.fillStyle = '#1E1B17';
                ctx.fillRect(0, 0, w, headerH);
                ctx.fillStyle = '#7A6E60';
                ctx.fillRect(0, headerH - 1, w, 1);

                ctx.fillStyle = '#F4F1EA';
                ctx.font = 'bold 14px "Outfit", sans-serif';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(`Moodtone  ·  ${String(d.mode).toUpperCase()}`, pad + 4, headerH / 2);

                // Swatches
                const count = d.colors.length || 1;
                const innerW = w - pad * 2;
                const colW = innerW / count;
                d.colors.forEach((cHex, i) => {
                    const sx = pad + i * colW;
                    ctx.fillStyle = cHex;
                    ctx.fillRect(sx, swatchY, colW, swatchH);
                    const fg = contrastFn(cHex);
                    ctx.fillStyle = fg;
                    ctx.font = 'bold 12px "Plus Jakarta Sans", sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(String(cHex).toUpperCase(), sx + colW / 2, swatchY + swatchH - 22);
                    if (d.lockedColors[i]) {
                        ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
                        ctx.fillText('LOCK', sx + colW / 2, swatchY + 18);
                    }
                });

                // Footer HEX list
                ctx.fillStyle = '#121110';
                ctx.fillRect(pad, h - footerH + 4, innerW, footerH - 12);
                ctx.strokeStyle = '#7A6E60';
                ctx.lineWidth = 1;
                ctx.strokeRect(pad, h - footerH + 4, innerW, footerH - 12);
                ctx.fillStyle = '#B8AFA0';
                ctx.font = '11px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(d.colors.map(c => String(c).toUpperCase()).join(', '), w / 2, h - footerH / 2 - 2);
            } finally {
                ctx.restore();
            }
        }
    }

    if (typeof window !== 'undefined') {
        const mgr = new MoodtoneNodeManager();
        window.MoodtoneNodeManager = mgr;
        window.addEventListener('moodinfinite:lang-change', () => {
            if (mgr.container) mgr.syncAllNodes();
        });
    }
})();
