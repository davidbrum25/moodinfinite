// Layer 2 (Rank R23): Reactive Moodtone Design Token Bindings
// Zero DOM imports so Node unit tests can import directly.

import { state } from './state.js';

function _normalizeHex(raw) {
    const s = String(raw || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) {
        return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
    }
    return null;
}

export function getBoardMoodtonePalettes(items = state.items) {
    if (!Array.isArray(items)) return [];
    const out = [];
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || it.type !== 'moodtone') continue;
        const colors = Array.isArray(it.colors)
            ? it.colors.map(_normalizeHex).filter(Boolean)
            : [];
        if (colors.length === 0) continue;
        out.push({
            id: String(it.id),
            label: String(it.title || it.mode || `Palette ${out.length + 1}`).trim(),
            colors,
        });
    }
    return out;
}

export function resolveTokenColor(tokenRef, items = state.items) {
    if (!tokenRef || typeof tokenRef !== 'object' || tokenRef.paletteId == null) return null;
    const pid = String(tokenRef.paletteId);
    const palette = getBoardMoodtonePalettes(items).find((p) => p.id === pid);
    if (!palette || palette.colors.length === 0) return null;
    const rawIdx = Math.round(Number(tokenRef.swatchIndex) || 0);
    const idx = Math.max(0, Math.min(palette.colors.length - 1, rawIdx));
    return palette.colors[idx] || null;
}

export function bindItemColorToken(item, paletteId, swatchIndex, prop = 'color', items = state.items) {
    if (!item || paletteId == null) return null;
    const ref = {
        paletteId: String(paletteId),
        swatchIndex: Math.max(0, Math.round(Number(swatchIndex) || 0)),
    };
    const hex = resolveTokenColor(ref, items);
    if (!hex) return null;

    if (prop === 'bgColor') {
        item.bgColorToken = ref;
        item.bgColor = hex;
    } else if (prop === 'colorA' || prop === 'colorB' || prop === 'colorC') {
        if (!item.shaderFill || typeof item.shaderFill !== 'object') return null;
        if (!item.shaderFill.colorTokens || typeof item.shaderFill.colorTokens !== 'object') {
            item.shaderFill.colorTokens = {};
        }
        item.shaderFill.colorTokens[prop] = ref;
        item.shaderFill[prop] = hex;
    } else {
        item.colorToken = ref;
        item.color = hex;
    }
    item._isDirty = true;
    delete item._cachedBox;
    return hex;
}

export function unbindItemColorToken(item, prop = 'color') {
    if (!item) return;
    if (prop === 'bgColor') {
        delete item.bgColorToken;
    } else if (prop === 'colorA' || prop === 'colorB' || prop === 'colorC') {
        if (item.shaderFill?.colorTokens) {
            delete item.shaderFill.colorTokens[prop];
            if (Object.keys(item.shaderFill.colorTokens).length === 0) {
                delete item.shaderFill.colorTokens;
            }
        }
    } else {
        delete item.colorToken;
    }
}

export function getTokenBindingLabel(tokenRef, items = state.items) {
    if (!tokenRef || typeof tokenRef !== 'object' || tokenRef.paletteId == null) return '';
    const resolved = resolveTokenColor(tokenRef, items);
    if (!resolved) return '';
    const idx = Math.max(0, Math.round(Number(tokenRef.swatchIndex) || 0)) + 1;
    return `S${idx}`;
}

export function syncBoundTokenColors(items = state.items, paletteId = null) {
    if (!Array.isArray(items)) return 0;
    const filterPid = paletteId != null ? String(paletteId) : null;
    let updated = 0;

    const visit = (item) => {
        if (!item || typeof item !== 'object') return;
        let touched = false;

        if (item.colorToken && (!filterPid || String(item.colorToken.paletteId) === filterPid)) {
            const hex = resolveTokenColor(item.colorToken, items);
            if (hex && String(item.color || '').toUpperCase() !== hex) {
                item.color = hex;
                touched = true;
            }
        }
        if (item.bgColorToken && (!filterPid || String(item.bgColorToken.paletteId) === filterPid)) {
            const hex = resolveTokenColor(item.bgColorToken, items);
            if (hex && String(item.bgColor || '').toUpperCase() !== hex) {
                item.bgColor = hex;
                touched = true;
            }
        }
        if (item.shaderFill?.colorTokens && typeof item.shaderFill.colorTokens === 'object') {
            for (const key of ['colorA', 'colorB', 'colorC']) {
                const ref = item.shaderFill.colorTokens[key];
                if (!ref || (filterPid && String(ref.paletteId) !== filterPid)) continue;
                const hex = resolveTokenColor(ref, items);
                if (hex && String(item.shaderFill[key] || '').toUpperCase() !== hex) {
                    item.shaderFill[key] = hex;
                    touched = true;
                }
            }
        }
        if (touched) {
            item._isDirty = true;
            delete item._cachedBox;
            updated += 1;
        }
        if (item.type === 'group' && Array.isArray(item.items)) {
            item.items.forEach(visit);
        }
    };

    items.forEach(visit);
    return updated;
}
