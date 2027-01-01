// Layer 2 (Rank R20): Font Studio (Vibe-Searchable Catalog, Local .woff2/.ttf/.otf Loader & Readable Contrast Picker)
// Pure catalog/search/contrast helpers work in Node unit tests; UI uses native <dialog closedby="any">.

import { parseHexColor, wcagContrast } from './color-utils.js';
import { state, callHook, isItemHidden } from './state.js';
import { registerFileBlob, getFileBlob, saveSettings, scheduleAutoSave } from './storage.js';
import { showToast, isModalOpen } from './ui-modals.js';
import { t } from './i18n.js';

export const BUILTIN_FONTS = Object.freeze([
    'Inter', 'Roboto', 'Lato', 'Montserrat', 'Oswald', 'Nunito', 'Merriweather', 'Playfair Display', 'Source Code Pro',
]);

export const FONT_VIBE_FILTERS = Object.freeze([
    'all', 'editorial', 'swiss', 'cinema', 'geometric', 'mono', 'handwritten', 'retro', 'minimal', 'custom',
]);

export const FONT_VIBE_CATALOG = Object.freeze([
    // Built-in & Swiss / Grotesk
    { family: 'Inter', category: 'sans', vibes: ['swiss', 'minimal', 'clean', 'ui', 'neutral', 'modern'], weights: [400, 600, 700], pairing: 'Playfair Display' },
    { family: 'Plus Jakarta Sans', category: 'sans', vibes: ['minimal', 'geometric', 'modern', 'friendly', 'ui'], weights: [400, 600, 700], pairing: 'Instrument Serif' },
    { family: 'Space Grotesk', category: 'sans', vibes: ['swiss', 'tech', 'brutalist', 'modern', 'display', 'cinema'], weights: [400, 600, 700], pairing: 'JetBrains Mono' },
    { family: 'DM Sans', category: 'sans', vibes: ['minimal', 'geometric', 'clean', 'modern'], weights: [400, 600, 700], pairing: 'DM Serif Display' },
    { family: 'Manrope', category: 'sans', vibes: ['minimal', 'modern', 'swiss', 'clean', 'ui'], weights: [400, 600, 700], pairing: 'Newsreader' },
    { family: 'Work Sans', category: 'sans', vibes: ['swiss', 'neutral', 'editorial', 'clean'], weights: [400, 600, 700], pairing: 'Fraunces' },
    { family: 'IBM Plex Sans', category: 'sans', vibes: ['swiss', 'tech', 'corporate', 'minimal', 'clean'], weights: [400, 600, 700], pairing: 'IBM Plex Mono' },
    { family: 'Archivo', category: 'sans', vibes: ['swiss', 'poster', 'brutalist', 'bold', 'industrial'], weights: [400, 600, 800], pairing: 'IBM Plex Mono' },
    { family: 'Roboto', category: 'sans', vibes: ['minimal', 'neutral', 'ui', 'clean'], weights: [400, 700], pairing: 'Roboto Slab' },
    { family: 'Lato', category: 'sans', vibes: ['minimal', 'warm', 'friendly', 'clean'], weights: [400, 700], pairing: 'Merriweather' },
    { family: 'Nunito', category: 'sans', vibes: ['minimal', 'friendly', 'rounded', 'warm'], weights: [400, 700], pairing: 'Fraunces' },
    { family: 'Outfit', category: 'sans', vibes: ['geometric', 'modern', 'clean', 'minimal'], weights: [400, 600, 800], pairing: 'Source Code Pro' },
    { family: 'Sora', category: 'sans', vibes: ['geometric', 'tech', 'futuristic', 'modern'], weights: [400, 600, 700], pairing: 'Space Mono' },
    { family: 'Epilogue', category: 'sans', vibes: ['swiss', 'editorial', 'modern', 'bold'], weights: [400, 600, 700], pairing: 'Lora' },
    { family: 'Schibsted Grotesk', category: 'sans', vibes: ['swiss', 'editorial', 'sharp', 'modern'], weights: [400, 600, 700], pairing: 'Newsreader' },
    { family: 'Bricolage Grotesque', category: 'display', vibes: ['retro', 'editorial', 'expressive', 'playful', 'bold'], weights: [400, 600, 800], pairing: 'DM Sans' },
    { family: 'Montserrat', category: 'sans', vibes: ['geometric', 'bold', 'poster', 'modern'], weights: [400, 600, 700], pairing: 'Lora' },
    { family: 'Poppins', category: 'sans', vibes: ['geometric', 'friendly', 'modern', 'clean'], weights: [400, 600, 700], pairing: 'Playfair Display' },
    { family: 'Raleway', category: 'sans', vibes: ['geometric', 'luxury', 'editorial', 'minimal'], weights: [400, 600, 700], pairing: 'Cormorant Garamond' },
    { family: 'Fustat', category: 'sans', vibes: ['minimal', 'modern', 'geometric', 'clean'], weights: [400, 600, 700], pairing: 'JetBrains Mono' },

    // Editorial / Serif
    { family: 'Playfair Display', category: 'serif', vibes: ['editorial', 'luxury', 'fashion', 'classic', 'cinema'], weights: [400, 700], pairing: 'Inter' },
    { family: 'Cormorant Garamond', category: 'serif', vibes: ['editorial', 'luxury', 'cinema', 'classic', 'poetic'], weights: [400, 600, 700], pairing: 'Raleway' },
    { family: 'Instrument Serif', category: 'serif', vibes: ['editorial', 'fashion', 'minimal', 'cinema', 'warm'], weights: [400], pairing: 'Plus Jakarta Sans' },
    { family: 'DM Serif Display', category: 'serif', vibes: ['editorial', 'classic', 'bold', 'magazine'], weights: [400], pairing: 'DM Sans' },
    { family: 'Fraunces', category: 'serif', vibes: ['editorial', 'retro', 'warm', 'expressive', 'craft'], weights: [400, 600, 700], pairing: 'Work Sans' },
    { family: 'Newsreader', category: 'serif', vibes: ['editorial', 'magazine', 'classic', 'literary', 'warm'], weights: [400, 600, 700], pairing: 'Manrope' },
    { family: 'Lora', category: 'serif', vibes: ['editorial', 'warm', 'literary', 'classic'], weights: [400, 600, 700], pairing: 'DM Sans' },
    { family: 'Merriweather', category: 'serif', vibes: ['editorial', 'classic', 'warm', 'readable'], weights: [400, 700], pairing: 'Lato' },
    { family: 'Libre Baskerville', category: 'serif', vibes: ['editorial', 'classic', 'heritage', 'print'], weights: [400, 700], pairing: 'Inter' },
    { family: 'Bodoni Moda', category: 'serif', vibes: ['editorial', 'luxury', 'fashion', 'cinema', 'high-contrast'], weights: [400, 600, 700], pairing: 'DM Sans' },
    { family: 'Spectral', category: 'serif', vibes: ['editorial', 'cinema', 'literary', 'sharp'], weights: [400, 600, 700], pairing: 'IBM Plex Sans' },
    { family: 'EB Garamond', category: 'serif', vibes: ['editorial', 'classic', 'heritage', 'literary'], weights: [400, 600, 700], pairing: 'Work Sans' },
    { family: 'Crimson Pro', category: 'serif', vibes: ['editorial', 'classic', 'warm', 'literary'], weights: [400, 600, 700], pairing: 'Inter' },
    { family: 'Young Serif', category: 'serif', vibes: ['retro', 'editorial', 'warm', 'poster'], weights: [400], pairing: 'Plus Jakarta Sans' },
    { family: 'Source Serif 4', category: 'serif', vibes: ['editorial', 'print', 'classic', 'minimal'], weights: [400, 600, 700], pairing: 'Source Code Pro' },
    { family: 'Prata', category: 'serif', vibes: ['editorial', 'luxury', 'fashion', 'cinema'], weights: [400], pairing: 'Montserrat' },

    // Display / Cinema / Poster
    { family: 'Syne', category: 'display', vibes: ['cinema', 'experimental', 'brutalist', 'bold', 'fashion', 'poster'], weights: [400, 600, 800], pairing: 'JetBrains Mono' },
    { family: 'Bebas Neue', category: 'display', vibes: ['cinema', 'poster', 'condensed', 'bold', 'impact'], weights: [400], pairing: 'Inter' },
    { family: 'Oswald', category: 'display', vibes: ['cinema', 'poster', 'condensed', 'bold', 'swiss'], weights: [400, 600, 700], pairing: 'Roboto' },
    { family: 'Barlow Condensed', category: 'display', vibes: ['cinema', 'poster', 'condensed', 'industrial', 'sport'], weights: [400, 600, 700], pairing: 'Barlow' },
    { family: 'Big Shoulders Display', category: 'display', vibes: ['cinema', 'poster', 'condensed', 'brutalist', 'bold'], weights: [400, 700, 800], pairing: 'IBM Plex Mono' },
    { family: 'Anton', category: 'display', vibes: ['poster', 'impact', 'bold', 'brutalist', 'retro'], weights: [400], pairing: 'Space Mono' },
    { family: 'Cinzel', category: 'display', vibes: ['cinema', 'luxury', 'epic', 'classic', 'film'], weights: [400, 600, 700], pairing: 'Lora' },
    { family: 'Unbounded', category: 'display', vibes: ['futuristic', 'geometric', 'wide', 'bold', 'tech'], weights: [400, 600, 800], pairing: 'Space Grotesk' },
    { family: 'Chakra Petch', category: 'display', vibes: ['cinema', 'scifi', 'tech', 'industrial', 'geometric'], weights: [400, 600, 700], pairing: 'JetBrains Mono' },
    { family: 'Righteous', category: 'display', vibes: ['retro', 'geometric', 'poster', '70s'], weights: [400], pairing: 'DM Sans' },
    { family: 'Abril Fatface', category: 'display', vibes: ['retro', 'editorial', 'fashion', 'poster', 'bold'], weights: [400], pairing: 'Lato' },
    { family: 'Bungee', category: 'display', vibes: ['retro', 'poster', 'urban', 'bold'], weights: [400], pairing: 'Work Sans' },
    { family: 'Silkscreen', category: 'display', vibes: ['retro', 'pixel', 'tech', 'arcade', 'mono'], weights: [400, 700], pairing: 'JetBrains Mono' },
    { family: 'VT323', category: 'mono', vibes: ['retro', 'pixel', 'mono', 'terminal', 'cinema'], weights: [400], pairing: 'Space Grotesk' },
    { family: 'Teko', category: 'display', vibes: ['cinema', 'condensed', 'sport', 'industrial'], weights: [400, 600, 700], pairing: 'Inter' },
    { family: 'Staatliches', category: 'display', vibes: ['poster', 'retro', 'condensed', 'bold', 'bauhaus'], weights: [400], pairing: 'DM Sans' },
    { family: 'Michroma', category: 'display', vibes: ['cinema', 'scifi', 'wide', 'futuristic', 'minimal'], weights: [400], pairing: 'IBM Plex Sans' },
    { family: 'Shrikhand', category: 'display', vibes: ['retro', 'expressive', '70s', 'warm', 'poster'], weights: [400], pairing: 'DM Sans' },
    { family: 'Limelight', category: 'display', vibes: ['retro', 'cinema', 'deco', 'classic'], weights: [400], pairing: 'Work Sans' },
    { family: 'Tenor Sans', category: 'display', vibes: ['editorial', 'minimal', 'cinema', 'luxury'], weights: [400], pairing: 'Cormorant Garamond' },

    // Mono / Code / Script
    { family: 'JetBrains Mono', category: 'mono', vibes: ['mono', 'tech', 'code', 'swiss', 'minimal'], weights: [400, 600, 700], pairing: 'Inter' },
    { family: 'Source Code Pro', category: 'mono', vibes: ['mono', 'code', 'clean', 'minimal'], weights: [400, 600, 700], pairing: 'Inter' },
    { family: 'IBM Plex Mono', category: 'mono', vibes: ['mono', 'swiss', 'tech', 'editorial', 'print'], weights: [400, 600, 700], pairing: 'IBM Plex Sans' },
    { family: 'Space Mono', category: 'mono', vibes: ['mono', 'retro', 'brutalist', 'editorial', 'tech'], weights: [400, 700], pairing: 'Space Grotesk' },
    { family: 'Fira Code', category: 'mono', vibes: ['mono', 'code', 'tech', 'minimal'], weights: [400, 600, 700], pairing: 'Manrope' },
    { family: 'Courier Prime', category: 'mono', vibes: ['mono', 'cinema', 'script', 'screenplay', 'retro'], weights: [400, 700], pairing: 'DM Sans' },
    { family: 'Inconsolata', category: 'mono', vibes: ['mono', 'minimal', 'code', 'clean'], weights: [400, 700], pairing: 'Work Sans' },
    { family: 'DM Mono', category: 'mono', vibes: ['mono', 'minimal', 'geometric', 'clean'], weights: [400, 500], pairing: 'DM Sans' },

    // Handwritten / Organic
    { family: 'Caveat', category: 'handwritten', vibes: ['handwritten', 'sketch', 'note', 'warm', 'casual'], weights: [400, 600, 700], pairing: 'Inter' },
    { family: 'Reenie Beanie', category: 'handwritten', vibes: ['handwritten', 'sketch', 'note', 'cinema', 'raw'], weights: [400], pairing: 'Courier Prime' },
    { family: 'Permanent Marker', category: 'handwritten', vibes: ['handwritten', 'marker', 'poster', 'raw', 'bold'], weights: [400], pairing: 'Archivo' },
    { family: 'Shadows Into Light', category: 'handwritten', vibes: ['handwritten', 'casual', 'note', 'light'], weights: [400], pairing: 'Lato' },
    { family: 'Kalam', category: 'handwritten', vibes: ['handwritten', 'note', 'warm', 'readable'], weights: [400, 700], pairing: 'Nunito' },
    { family: 'Indie Flower', category: 'handwritten', vibes: ['handwritten', 'playful', 'note', 'casual'], weights: [400], pairing: 'DM Sans' },
    { family: 'Rock Salt', category: 'handwritten', vibes: ['handwritten', 'raw', 'brush', 'poster'], weights: [400], pairing: 'Work Sans' },
    { family: 'Pacifico', category: 'handwritten', vibes: ['handwritten', 'retro', 'script', 'warm'], weights: [400], pairing: 'Montserrat' },
]);

export function searchFontsByVibe(query = '', { vibe = 'all', customFonts = [] } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const activeVibe = String(vibe || 'all').trim().toLowerCase();
    const customEntries = (Array.isArray(customFonts) ? customFonts : []).map((cf) => ({
        family: String(cf.family || '').trim(),
        category: 'custom',
        vibes: ['custom', 'local'],
        weights: [400, 700],
        pairing: 'Inter',
        isCustom: true,
    })).filter((e) => e.family);

    const pool = activeVibe === 'custom'
        ? customEntries
        : customEntries.concat(FONT_VIBE_CATALOG);

    const scored = [];
    for (const font of pool) {
        if (activeVibe && activeVibe !== 'all' && activeVibe !== 'custom') {
            const matchVibe = font.vibes.includes(activeVibe) || font.category === activeVibe;
            if (!matchVibe) continue;
        }
        if (!q) {
            scored.push({ font, score: font.isCustom ? 100 : 1 });
            continue;
        }
        const fam = font.family.toLowerCase();
        const cat = font.category.toLowerCase();
        const pair = (font.pairing || '').toLowerCase();
        let score = 0;
        if (fam === q) score += 100;
        else if (fam.startsWith(q)) score += 60;
        else if (fam.includes(q)) score += 40;
        if (font.vibes.some((v) => v === q)) score += 50;
        else if (font.vibes.some((v) => v.includes(q))) score += 28;
        if (cat.includes(q)) score += 20;
        if (pair.includes(q)) score += 10;
        if (score > 0) scored.push({ font, score });
    }
    scored.sort((a, b) => b.score - a.score || a.font.family.localeCompare(b.font.family));
    return scored.map((s) => s.font);
}

const _requestedFamilies = new Set(['Inter', 'Plus Jakarta Sans', 'JetBrains Mono', 'Outfit']);

export function ensureFontLoaded(family, weights = [400, 700]) {
    if (typeof document === 'undefined' || !family) return;
    const clean = String(family).trim();
    if (!clean) return;
    const customList = Array.isArray(state.customFonts) ? state.customFonts : [];
    if (customList.some((c) => c && c.family === clean)) return;

    if (!_requestedFamilies.has(clean)) {
        _requestedFamilies.add(clean);
        const wList = Array.from(new Set(weights.filter((w) => Number.isFinite(w)))).sort((a, b) => a - b);
        const wParam = wList.length > 0 ? `:wght@${wList.join(';')}` : '';
        const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(clean).replace(/%20/g, '+')}${wParam}&display=swap`;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.dataset.moodFont = clean;
        document.head.appendChild(link);
    }

    if (document.fonts && typeof document.fonts.load === 'function') {
        Promise.allSettled([
            document.fonts.load(`400 16px "${clean}"`),
            document.fonts.load(`700 16px "${clean}"`),
        ]).then(() => {
            callHook('requestUpdate');
        });
    }
}

export function syncFontFamilySelectOptions(currentFamily = '') {
    if (typeof document === 'undefined') return;
    const sel = document.getElementById('font-family-select');
    if (!sel) return;
    const existing = new Set(Array.from(sel.options).map((o) => o.value));
    const addOpt = (fam, label = fam) => {
        if (!fam || existing.has(fam)) return;
        existing.add(fam);
        const opt = document.createElement('option');
        opt.value = fam;
        opt.textContent = label;
        sel.appendChild(opt);
    };
    (Array.isArray(state.customFonts) ? state.customFonts : []).forEach((cf) => {
        if (cf?.family) addOpt(cf.family, `${cf.family} (local)`);
    });
    if (currentFamily) addOpt(currentFamily, currentFamily);
}

function _cleanFontFamilyFromFilename(name) {
    const base = String(name || 'CustomFont').replace(/\.(woff2?|ttf|otf)$/i, '');
    const cleaned = base.replace(/[_-]+/g, ' ').replace(/[^a-zA-Z0-9 ]+/g, '').trim().slice(0, 48);
    return cleaned || 'CustomFont';
}

export async function importLocalFontFile(file) {
    if (!file || typeof FontFace === 'undefined' || typeof document === 'undefined') {
        return { ok: false, error: 'unsupported' };
    }
    const name = String(file.name || '');
    if (!/\.(woff2?|ttf|otf)$/i.test(name)) {
        showToast(t('fontImportInvalid'), 'error');
        return { ok: false, error: 'invalid-ext' };
    }
    try {
        const buf = await file.arrayBuffer();
        const family = _cleanFontFamilyFromFilename(name);
        const face = new FontFace(family, buf);
        const loaded = await face.load();
        document.fonts.add(loaded);

        const extMatch = name.match(/\.(woff2?|ttf|otf)$/i);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'woff2';
        const mime = ext === 'woff2' ? 'font/woff2' : (ext === 'ttf' ? 'font/ttf' : (ext === 'otf' ? 'font/otf' : 'font/woff'));
        const fileId = registerFileBlob(new Blob([buf], { type: mime }), {
            name: `${family}.${ext}`,
            mime,
            size: buf.byteLength,
        });

        if (!Array.isArray(state.customFonts)) state.customFonts = [];
        const existingIdx = state.customFonts.findIndex((c) => c && c.family === family);
        const entry = { family, fileId, fileName: name.slice(0, 120), ext };
        if (existingIdx >= 0) state.customFonts[existingIdx] = entry;
        else state.customFonts.push(entry);

        syncFontFamilySelectOptions(family);
        saveSettings();
        scheduleAutoSave();
        callHook('requestUpdate');
        showToast(t('fontImportSuccess', { family }));
        return { ok: true, family };
    } catch (_) {
        showToast(t('fontImportFailed'), 'error');
        return { ok: false, error: 'load-failed' };
    }
}

export async function hydrateCustomFonts() {
    if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
    const list = Array.isArray(state.customFonts) ? state.customFonts : [];
    for (const entry of list) {
        if (!entry || !entry.family || !entry.fileId) continue;
        try {
            const blob = getFileBlob(entry.fileId);
            if (!blob) continue;
            const buf = await blob.arrayBuffer();
            const face = new FontFace(entry.family, buf);
            const loaded = await face.load();
            document.fonts.add(loaded);
            syncFontFamilySelectOptions(entry.family);
        } catch (_) {
            // Skip broken font entries without failing workspace boot
        }
    }
}

function _sampleImageBrightness(img) {
    if (!img || typeof document === 'undefined') return null;
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    if (nw <= 0 || nh <= 0) return null;
    try {
        const cv = document.createElement('canvas');
        cv.width = 8;
        cv.height = 8;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, 8, 8);
        const d = ctx.getImageData(0, 0, 8, 8).data;
        let sum = 0;
        let cnt = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 32) continue;
            sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
            cnt += 1;
        }
        return cnt > 0 ? sum / cnt : null;
    } catch (_) {
        return null;
    }
}

/** Auto-selects high-contrast text color based on what sits behind (worldX, worldY). */
export function pickReadableTextColorAt(worldX, worldY, items = state.items, getBoxFn = null) {
    let bgHex = state.canvasBackgroundColor || '#121110';
    let foundImageLum = null;
    if (Array.isArray(items)) {
        for (let i = items.length - 1; i >= 0; i--) {
            const it = items[i];
            if (!it || isItemHidden(it) || it.type === 'connector') continue;
            const b = typeof getBoxFn === 'function'
                ? getBoxFn(it)
                : { x: Number(it.x) || 0, y: Number(it.y) || 0, width: Math.abs(Number(it.width) || 0), height: Math.abs(Number(it.height) || 0) };
            if (worldX < b.x || worldX > b.x + b.width || worldY < b.y || worldY > b.y + b.height) continue;
            if (it.type === 'box' || it.type === 'circle') {
                if (!it.style || it.style === 'fill') {
                    bgHex = (typeof it.color === 'string' && parseHexColor(it.color)) ? it.color : (state.accentColor || '#D4A359');
                    break;
                }
            } else if (it.type === 'frame' && it.shaderFill?.colorA) {
                bgHex = it.shaderFill.colorA;
                break;
            } else if (it.type === 'image' && it.img) {
                const lum = _sampleImageBrightness(it.img);
                if (lum !== null) {
                    foundImageLum = lum;
                    break;
                }
            }
        }
    }
    if (foundImageLum !== null) {
        return foundImageLum > 0.52 ? '#121110' : '#F4F1EA';
    }
    const cLight = wcagContrast('#F4F1EA', bgHex);
    const cDark = wcagContrast('#121110', bgHex);
    return cDark >= cLight ? '#121110' : '#F4F1EA';
}

// ── Font Studio Modal (<dialog closedby="any">) ──────────────────────────────

let _fsListenersBound = false;
let _fsActiveVibe = 'all';
let _fsOnApply = null;

function _renderFontStudioResults() {
    if (typeof document === 'undefined') return;
    const grid = document.getElementById('font-studio-grid');
    const search = document.getElementById('font-studio-search');
    const sampleInput = document.getElementById('font-studio-sample');
    if (!grid) return;

    const query = search ? search.value : '';
    const sampleText = (sampleInput && sampleInput.value.trim()) ? sampleInput.value.trim() : 'Visual direction 2027';
    const results = searchFontsByVibe(query, { vibe: _fsActiveVibe, customFonts: state.customFonts || [] });

    grid.replaceChildren();
    if (results.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'font-studio-empty';
        empty.textContent = t('fontStudioEmpty');
        grid.appendChild(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    results.slice(0, 60).forEach((font) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'font-studio-card';
        card.dataset.fontFamily = font.family;

        const meta = document.createElement('div');
        meta.className = 'font-studio-card-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'font-studio-card-name';
        nameEl.textContent = font.family;
        const badge = document.createElement('span');
        badge.className = 'font-studio-card-cat';
        badge.textContent = font.isCustom ? 'LOCAL' : font.category.toUpperCase();
        meta.append(nameEl, badge);

        const specimen = document.createElement('div');
        specimen.className = 'font-studio-specimen';
        specimen.style.fontFamily = `'${font.family}', sans-serif`;
        specimen.textContent = sampleText;

        const vibesRow = document.createElement('div');
        vibesRow.className = 'font-studio-vibes';
        vibesRow.textContent = font.vibes.slice(0, 4).join(' · ');

        card.append(meta, specimen, vibesRow);
        card.addEventListener('click', () => {
            ensureFontLoaded(font.family, font.weights);
            syncFontFamilySelectOptions(font.family);
            if (typeof _fsOnApply === 'function') {
                _fsOnApply(font.family);
            }
            closeFontStudioDialog();
        });
        fragment.appendChild(card);

        // Lazy-load visible top cards for live specimen preview
        if (!font.isCustom && results.indexOf(font) < 18) {
            ensureFontLoaded(font.family, font.weights);
        }
    });
    grid.appendChild(fragment);
}

export function openFontStudioDialog({ onApply = null } = {}) {
    if (typeof document === 'undefined') return;
    const dlg = document.getElementById('font-studio-dialog');
    if (!dlg) return;
    _fsOnApply = onApply;
    _renderFontStudioResults();
    if (typeof dlg.showModal === 'function' && !dlg.open) {
        dlg.showModal();
    } else {
        dlg.setAttribute('open', '');
    }
    const search = document.getElementById('font-studio-search');
    if (search) setTimeout(() => search.focus({ preventScroll: true }), 0);
}

export function closeFontStudioDialog() {
    if (typeof document === 'undefined') return;
    const dlg = document.getElementById('font-studio-dialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
}

export function setupFontStudioListeners() {
    if (_fsListenersBound || typeof document === 'undefined') return;
    _fsListenersBound = true;

    const dlg = document.getElementById('font-studio-dialog');
    if (!dlg) return;

    // Mandatory fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
        dlg.addEventListener('click', (event) => {
            if (event.target !== dlg) return;
            const rect = dlg.getBoundingClientRect();
            const isInside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height &&
                rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
            if (!isInside) closeFontStudioDialog();
        });
    }

    const closeBtn = document.getElementById('font-studio-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeFontStudioDialog);

    const search = document.getElementById('font-studio-search');
    if (search) search.addEventListener('input', _renderFontStudioResults);

    const sample = document.getElementById('font-studio-sample');
    if (sample) sample.addEventListener('input', _renderFontStudioResults);

    const chipsWrap = document.getElementById('font-studio-vibe-chips');
    if (chipsWrap) {
        chipsWrap.addEventListener('click', (ev) => {
            const btn = ev.target?.closest?.('[data-font-vibe]');
            if (!btn) return;
            _fsActiveVibe = btn.dataset.fontVibe || 'all';
            chipsWrap.querySelectorAll('[data-font-vibe]').forEach((el) => {
                const active = el === btn;
                el.classList.toggle('active', active);
                el.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            _renderFontStudioResults();
        });
    }

    const uploadBtn = document.getElementById('font-studio-upload-btn');
    const fileInput = document.getElementById('font-studio-file-input');
    if (uploadBtn && fileInput) {
        uploadBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', async () => {
            const files = Array.from(fileInput.files || []);
            for (const f of files) {
                const res = await importLocalFontFile(f);
                if (res.ok && typeof _fsOnApply === 'function') {
                    _fsOnApply(res.family);
                }
            }
            fileInput.value = '';
            _renderFontStudioResults();
        });
    }

    dlg.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isModalOpen(dlg)) {
            e.preventDefault();
            e.stopPropagation();
            closeFontStudioDialog();
        }
    });
}
