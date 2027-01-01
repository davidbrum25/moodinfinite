// Layer 1 (Rank R11): Blend Modes, Non-Destructive Image FX, 3D LUTs, .cube Parser,
// Duotones, OKLab Match Color, Shape Clipping Masks & Procedural Shader Fills.
// Pure helpers work in Node unit tests; canvas rendering caches stay strictly bounded.

import { parseHexColor } from './color-utils.js';

export const BLEND_MODES = Object.freeze([
    'normal',
    'multiply',
    'screen',
    'overlay',
    'soft-light',
    'hard-light',
    'darken',
    'lighten',
    'color-dodge',
    'color-burn',
    'difference',
    'exclusion',
    'hue',
    'saturation',
    'color',
    'luminosity',
]);

const _BLEND_SET = new Set(BLEND_MODES);

export function normalizeBlendMode(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return _BLEND_SET.has(s) ? s : 'normal';
}

export function mapBlendModeToCanvasOp(mode) {
    const norm = normalizeBlendMode(mode);
    return norm === 'normal' ? 'source-over' : norm;
}

export const MASK_SHAPES = Object.freeze([
    'rect',
    'rounded',
    'circle',
    'pill',
    'diamond',
    'hexagon',
    'star',
    'arch',
]);

const _MASK_SET = new Set(MASK_SHAPES);

export function normalizeMaskShape(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return _MASK_SET.has(s) ? s : 'rect';
}

function _clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

function _round2(v) {
    return Math.round(v * 100) / 100;
}

// ── Image FX defaults & normalization ────────────────────────────────────────

export const DEFAULT_IMAGE_FX = Object.freeze({
    exposure: 0,       // -2..2 EV
    contrast: 0,       // -1..1
    highlights: 0,     // -1..1
    shadows: 0,        // -1..1
    temperature: 0,    // -1..1
    tint: 0,           // -1..1
    saturation: 0,     // -1..1
    bw: false,
    vignette: 0,       // 0..1
    grain: 0,          // 0..1
    blur: 0,           // 0..12 px
    lutPreset: '',
    lutStrength: 0.75, // 0..1
    customLut: null,   // { name, size, dataB64 }
    duotonePreset: '',
    duotoneStrength: 0.85,
    matchColor: null,  // { mean: [L,a,b], std: [L,a,b], strength: 0..1, sourceLabel }
});

export function normalizeImageFx(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const num = (k, lo, hi, def) => {
        const n = Number(src[k]);
        return Number.isFinite(n) ? _clamp(n, lo, hi) : def;
    };
    let customLut = null;
    if (src.customLut && typeof src.customLut === 'object' && typeof src.customLut.dataB64 === 'string') {
        const sz = Math.round(Number(src.customLut.size) || 0);
        if (sz >= 2 && sz <= 17 && src.customLut.dataB64.length > 0) {
            customLut = {
                name: String(src.customLut.name || 'Custom LUT').slice(0, 64),
                size: sz,
                dataB64: src.customLut.dataB64,
            };
        }
    }
    let matchColor = null;
    if (src.matchColor && typeof src.matchColor === 'object' &&
        Array.isArray(src.matchColor.mean) && src.matchColor.mean.length === 3 &&
        Array.isArray(src.matchColor.std) && src.matchColor.std.length === 3) {
        const mean = src.matchColor.mean.map((v) => Number.isFinite(Number(v)) ? Number(v) : 0);
        const std = src.matchColor.std.map((v) => Number.isFinite(Number(v)) ? Math.max(0.001, Number(v)) : 0.1);
        const strength = Number.isFinite(Number(src.matchColor.strength))
            ? _clamp(Number(src.matchColor.strength), 0, 1)
            : 0.7;
        matchColor = {
            mean,
            std,
            strength,
            sourceLabel: String(src.matchColor.sourceLabel || '').slice(0, 60),
        };
    }
    const lutPreset = typeof src.lutPreset === 'string' && LUT_PRESET_MAP[src.lutPreset] ? src.lutPreset : '';
    const duotonePreset = typeof src.duotonePreset === 'string' && DUOTONE_PRESET_MAP[src.duotonePreset] ? src.duotonePreset : '';
    return {
        exposure: num('exposure', -2, 2, 0),
        contrast: num('contrast', -1, 1, 0),
        highlights: num('highlights', -1, 1, 0),
        shadows: num('shadows', -1, 1, 0),
        temperature: num('temperature', -1, 1, 0),
        tint: num('tint', -1, 1, 0),
        saturation: num('saturation', -1, 1, 0),
        bw: Boolean(src.bw),
        vignette: num('vignette', 0, 1, 0),
        grain: num('grain', 0, 1, 0),
        blur: num('blur', 0, 12, 0),
        lutPreset,
        lutStrength: num('lutStrength', 0, 1, 0.75),
        customLut,
        duotonePreset,
        duotoneStrength: num('duotoneStrength', 0, 1, 0.85),
        matchColor,
    };
}

export function hasActiveImageFx(item) {
    if (!item || !item.fx || typeof item.fx !== 'object') return false;
    const f = item.fx;
    return Boolean(
        Math.abs(Number(f.exposure) || 0) > 0.005 ||
        Math.abs(Number(f.contrast) || 0) > 0.005 ||
        Math.abs(Number(f.highlights) || 0) > 0.005 ||
        Math.abs(Number(f.shadows) || 0) > 0.005 ||
        Math.abs(Number(f.temperature) || 0) > 0.005 ||
        Math.abs(Number(f.tint) || 0) > 0.005 ||
        Math.abs(Number(f.saturation) || 0) > 0.005 ||
        f.bw ||
        (Number(f.vignette) || 0) > 0.005 ||
        (Number(f.grain) || 0) > 0.005 ||
        (Number(f.blur) || 0) > 0.05 ||
        (f.lutPreset && LUT_PRESET_MAP[f.lutPreset] && (Number(f.lutStrength ?? 0.75) > 0.005)) ||
        (f.customLut && f.customLut.dataB64 && (Number(f.lutStrength ?? 0.75) > 0.005)) ||
        (f.duotonePreset && DUOTONE_PRESET_MAP[f.duotonePreset] && (Number(f.duotoneStrength ?? 0.85) > 0.005)) ||
        (f.matchColor && Array.isArray(f.matchColor.mean) && (Number(f.matchColor.strength ?? 0.7) > 0.005))
    );
}

// ── Color space helpers (sRGB <-> Linear <-> OKLab) ──────────────────────────

function _srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function _linearToSrgb(c) {
    const v = _clamp(c, 0, 1);
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Converts normalized sRGB (0..1) to OKLab [L, a, b]. */
export function rgbToOklab(r, g, b) {
    const lr = _srgbToLinear(_clamp(r, 0, 1));
    const lg = _srgbToLinear(_clamp(g, 0, 1));
    const lb = _srgbToLinear(_clamp(b, 0, 1));

    const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
    const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
    const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

    const l_ = Math.cbrt(l);
    const m_ = Math.cbrt(m);
    const s_ = Math.cbrt(s);

    return [
        0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
    ];
}

/** Converts OKLab [L, a, b] to normalized sRGB [r, g, b] in 0..1. */
export function oklabToRgb(L, a, b) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;

    const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

    return [_linearToSrgb(lr), _linearToSrgb(lg), _linearToSrgb(lb)];
}

/** Computes mean & std dev in OKLab across opaque-ish pixels in an RGBA buffer. */
export function computeOklabStatsFromRgba(rgba) {
    let count = 0;
    let sL = 0, sA = 0, sB = 0;
    let qL = 0, qA = 0, qB = 0;
    const len = rgba.length;
    const stride = len > 65536 * 4 ? 16 : 4;
    for (let i = 0; i < len; i += stride) {
        if (rgba[i + 3] < 32) continue;
        const [L, a, b] = rgbToOklab(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255);
        sL += L; sA += a; sB += b;
        qL += L * L; qA += a * a; qB += b * b;
        count += 1;
    }
    if (count === 0) return { mean: [0.5, 0, 0], std: [0.2, 0.05, 0.05] };
    const mL = sL / count, mA = sA / count, mB = sB / count;
    const sd = (q, m) => Math.max(0.012, Math.sqrt(Math.max(0, q / count - m * m)));
    return {
        mean: [_round2(mL * 100) / 100, _round2(mA * 100) / 100, _round2(mB * 100) / 100],
        std: [_round2(sd(qL, mL) * 100) / 100, _round2(sd(qA, mA) * 100) / 100, _round2(sd(qB, mB) * 100) / 100],
    };
}

/** Samples an HTMLImageElement / Canvas into OKLab statistics for Match Color. */
export function computeMatchColorStats(imgEl) {
    if (!imgEl || typeof document === 'undefined') return null;
    const nw = imgEl.naturalWidth || imgEl.width || 0;
    const nh = imgEl.naturalHeight || imgEl.height || 0;
    if (nw <= 0 || nh <= 0) return null;
    const maxDim = 96;
    const scale = Math.min(1, maxDim / Math.max(nw, nh));
    const sw = Math.max(1, Math.round(nw * scale));
    const sh = Math.max(1, Math.round(nh * scale));
    const cv = document.createElement('canvas');
    cv.width = sw;
    cv.height = sh;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try {
        ctx.drawImage(imgEl, 0, 0, sw, sh);
        const data = ctx.getImageData(0, 0, sw, sh).data;
        return computeOklabStatsFromRgba(data);
    } catch (_) {
        return null;
    }
}

// ── 10 Duotone Presets ───────────────────────────────────────────────────────

export const DUOTONE_PRESETS = Object.freeze([
    { id: 'noir', label: 'Noir', stops: ['#0F0F12', '#6C6C72', '#EFECE6'] },
    { id: 'crimson_ink', label: 'Crimson Ink', stops: ['#1A0B10', '#9E1F36', '#F8E7DA'] },
    { id: 'cyanotype', label: 'Cyanotype', stops: ['#0B1B2E', '#24669C', '#E4F1F8'] },
    { id: 'sepia', label: 'Sepia', stops: ['#23170F', '#8F6A45', '#F4E5CA'] },
    { id: 'cobalt_bone', label: 'Cobalt Bone', stops: ['#10257B', '#4B74C4', '#F3EFE4'] },
    { id: 'acid_lime', label: 'Acid Lime', stops: ['#0E1912', '#4D8E34', '#E5F87A'] },
    { id: 'sunset_gold', label: 'Sunset Gold', stops: ['#2B122A', '#B84A39', '#F5CB6C'] },
    { id: 'forest_cream', label: 'Forest Cream', stops: ['#0F241D', '#3D7156', '#F1ECE0'] },
    { id: 'infrared', label: 'Infrared', stops: ['#1B102E', '#C82D6B', '#F9E7D6'] },
    { id: 'thermal', label: 'Thermal', stops: ['#171347', '#D63D41', '#FBE67A'] },
]);

export const DUOTONE_PRESET_MAP = Object.freeze(
    Object.fromEntries(DUOTONE_PRESETS.map((p) => [p.id, p]))
);

// ── 12 Built-In 3D LUT Presets + .cube Parser ───────────────────────────────

function _gradePixel(r, g, b, fn) {
    const out = fn(r, g, b);
    return [_clamp(out[0], 0, 1), _clamp(out[1], 0, 1), _clamp(out[2], 0, 1)];
}

function _luma(r, g, b) {
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function _mix(a, b, t) {
    return a + (b - a) * t;
}

function _scurve(v, k) {
    const x = _clamp(v, 0, 1);
    const s = x * x * (3 - 2 * x);
    return _mix(x, s, k);
}

const _LUT_TRANSFORMS = {
    warm_print: (r, g, b) => {
        const l = _luma(r, g, b);
        const nr = _scurve(r, 0.28) * 1.04 + 0.025 * (1 - l);
        const ng = _scurve(g, 0.22) * 1.0 + 0.01 * (1 - l);
        const nb = _scurve(b, 0.25) * 0.9 + 0.02 * (1 - l);
        return [nr, ng, nb];
    },
    soft_portrait: (r, g, b) => {
        const l = _luma(r, g, b);
        const nr = _mix(l, r, 0.9) * 1.03 + 0.03;
        const ng = _mix(l, g, 0.88) * 1.01 + 0.02;
        const nb = _mix(l, b, 0.85) * 0.98 + 0.025;
        return [nr * 0.96 + 0.02, ng * 0.96 + 0.02, nb * 0.96 + 0.02];
    },
    cinema_slate: (r, g, b) => {
        const l = _luma(r, g, b);
        const nr = _scurve(_mix(l, r, 0.78), 0.35) * 0.95;
        const ng = _scurve(_mix(l, g, 0.8), 0.35) * 0.99 + 0.01 * (1 - l);
        const nb = _scurve(_mix(l, b, 0.86), 0.35) * 1.06 + 0.035 * (1 - l);
        return [nr, ng, nb];
    },
    tungsten_night: (r, g, b) => {
        const l = _luma(r, g, b);
        return [
            _scurve(r, 0.35) * 0.88 + 0.06 * l * l,
            _scurve(g, 0.3) * 0.96,
            _scurve(b, 0.3) * 1.18 + 0.05 * (1 - l),
        ];
    },
    classic_mono: (r, g, b) => {
        const l = _scurve(0.28 * r + 0.62 * g + 0.1 * b, 0.38);
        const lift = l * 0.96 + 0.02;
        return [lift, lift, lift];
    },
    street_mono: (r, g, b) => {
        const l = _scurve(0.24 * r + 0.68 * g + 0.08 * b, 0.68);
        return [l, l, l];
    },
    teal_orange: (r, g, b) => {
        const l = _luma(r, g, b);
        const sh = 1 - l;
        const hi = l;
        return [
            _scurve(r, 0.36) + hi * 0.1 - sh * 0.06,
            _scurve(g, 0.3) + hi * 0.01 + sh * 0.025,
            _scurve(b, 0.34) - hi * 0.09 + sh * 0.11,
        ];
    },
    bleach_bypass: (r, g, b) => {
        const l = _luma(r, g, b);
        const desat = 0.42;
        const cr = _scurve(_mix(l, r, desat), 0.72);
        const cg = _scurve(_mix(l, g, desat), 0.72);
        const cb = _scurve(_mix(l, b, desat), 0.72);
        return [cr * 1.02, cg * 1.02, cb * 1.04];
    },
    neo_noir: (r, g, b) => {
        const l = _luma(r, g, b);
        const c = _scurve(_mix(l, 0, 0), 0.65);
        return [
            _scurve(_mix(c, r, 0.45), 0.45) * 0.94,
            _scurve(_mix(c, g, 0.52), 0.45) * 0.98 + 0.02 * (1 - l),
            _scurve(_mix(c, b, 0.65), 0.45) * 1.08 + 0.045 * (1 - l),
        ];
    },
    golden_hour: (r, g, b) => {
        const l = _luma(r, g, b);
        return [
            _scurve(r, 0.25) * 1.12 + 0.03 * l,
            _scurve(g, 0.22) * 1.02 + 0.015 * l,
            _scurve(b, 0.2) * 0.8 + 0.015 * (1 - l),
        ];
    },
    faded_matte: (r, g, b) => {
        const lift = 0.09;
        const cr = _scurve(r, 0.15) * 0.84 + lift;
        const cg = _scurve(g, 0.15) * 0.83 + lift + 0.005;
        const cb = _scurve(b, 0.15) * 0.82 + lift + 0.015;
        const l = _luma(cr, cg, cb);
        return [_mix(l, cr, 0.82), _mix(l, cg, 0.82), _mix(l, cb, 0.82)];
    },
    cross_process: (r, g, b) => {
        return [
            _scurve(r, 0.65) * 1.05 - 0.02,
            _scurve(g, 0.45) * 1.02 + 0.03 * (1 - b),
            _scurve(b, -0.25) * 0.88 + 0.12 * (1 - r),
        ];
    },
};

export const LUT_PRESETS = Object.freeze([
    { id: 'warm_print', label: 'Warm Print' },
    { id: 'soft_portrait', label: 'Soft Portrait' },
    { id: 'cinema_slate', label: 'Cinema Slate' },
    { id: 'tungsten_night', label: 'Tungsten Night' },
    { id: 'classic_mono', label: 'Classic Mono' },
    { id: 'street_mono', label: 'Street Mono' },
    { id: 'teal_orange', label: 'Teal & Orange' },
    { id: 'bleach_bypass', label: 'Bleach Bypass' },
    { id: 'neo_noir', label: 'Neo Noir' },
    { id: 'golden_hour', label: 'Golden Hour' },
    { id: 'faded_matte', label: 'Faded Matte' },
    { id: 'cross_process', label: 'Cross Process' },
]);

export const LUT_PRESET_MAP = Object.freeze(
    Object.fromEntries(LUT_PRESETS.map((p) => [p.id, p]))
);

const _bakedLutCache = new Map();

function _getPresetLut(presetId) {
    if (_bakedLutCache.has(presetId)) return _bakedLutCache.get(presetId);
    const fn = _LUT_TRANSFORMS[presetId];
    if (!fn) return null;
    const size = 9;
    const data = new Float32Array(size * size * size * 3);
    let idx = 0;
    for (let bi = 0; bi < size; bi++) {
        const b = bi / (size - 1);
        for (let gi = 0; gi < size; gi++) {
            const g = gi / (size - 1);
            for (let ri = 0; ri < size; ri++) {
                const r = ri / (size - 1);
                const [or, og, ob] = _gradePixel(r, g, b, fn);
                data[idx++] = or;
                data[idx++] = og;
                data[idx++] = ob;
            }
        }
    }
    const lut = { name: presetId, size, data };
    _bakedLutCache.set(presetId, lut);
    return lut;
}

function _encodeFloat32ToBase64(floatArr) {
    const u8 = new Uint8Array(floatArr.length);
    for (let i = 0; i < floatArr.length; i++) {
        u8[i] = Math.round(_clamp(floatArr[i], 0, 1) * 255);
    }
    if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
        return Buffer.from(u8).toString('base64');
    }
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
        bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin);
}

function _decodeBase64ToFloat32(b64, expectedLen) {
    let bytes;
    if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
        bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    } else {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    if (bytes.length < expectedLen) return null;
    const out = new Float32Array(expectedLen);
    for (let i = 0; i < expectedLen; i++) out[i] = bytes[i] / 255;
    return out;
}

function _sampleLutTrilinear(lut, r, g, b) {
    const n = lut.size;
    const d = lut.data;
    const nm1 = n - 1;
    const fr = _clamp(r, 0, 1) * nm1;
    const fg = _clamp(g, 0, 1) * nm1;
    const fb = _clamp(b, 0, 1) * nm1;
    const r0 = Math.floor(fr), g0 = Math.floor(fg), b0 = Math.floor(fb);
    const r1 = Math.min(nm1, r0 + 1), g1 = Math.min(nm1, g0 + 1), b1 = Math.min(nm1, b0 + 1);
    const dr = fr - r0, dg = fg - g0, db = fb - b0;
    const idx = (ri, gi, bi) => ((bi * n + gi) * n + ri) * 3;
    const i000 = idx(r0, g0, b0), i100 = idx(r1, g0, b0);
    const i010 = idx(r0, g1, b0), i110 = idx(r1, g1, b0);
    const i001 = idx(r0, g0, b1), i101 = idx(r1, g0, b1);
    const i011 = idx(r0, g1, b1), i111 = idx(r1, g1, b1);
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
        const c00 = d[i000 + c] + (d[i100 + c] - d[i000 + c]) * dr;
        const c10 = d[i010 + c] + (d[i110 + c] - d[i010 + c]) * dr;
        const c01 = d[i001 + c] + (d[i101 + c] - d[i001 + c]) * dr;
        const c11 = d[i011 + c] + (d[i111 + c] - d[i011 + c]) * dr;
        const c0 = c00 + (c10 - c00) * dg;
        const c1 = c01 + (c11 - c01) * dg;
        out[c] = c0 + (c1 - c0) * db;
    }
    return out;
}

/** Parses an Adobe/Resolve .cube 3D LUT file into a compact serializable descriptor. */
export function parseCubeLut(text, fallbackName = 'Custom LUT') {
    const raw = String(text || '');
    const lines = raw.split(/\r?\n/);
    let name = fallbackName;
    let size = 0;
    let dMin = [0, 0, 0];
    let dMax = [1, 1, 1];
    const triplets = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#')) continue;
        if (line.toUpperCase().startsWith('TITLE')) {
            const m = line.match(/TITLE\s+"?([^"]+)"?/i);
            if (m && m[1]) name = m[1].trim().slice(0, 64);
            continue;
        }
        if (line.toUpperCase().startsWith('LUT_3D_SIZE')) {
            const n = parseInt(line.split(/\s+/)[1], 10);
            if (Number.isFinite(n) && n >= 2 && n <= 65) size = n;
            continue;
        }
        if (line.toUpperCase().startsWith('DOMAIN_MIN')) {
            const p = line.split(/\s+/).slice(1).map(Number);
            if (p.length >= 3 && p.every(Number.isFinite)) dMin = p.slice(0, 3);
            continue;
        }
        if (line.toUpperCase().startsWith('DOMAIN_MAX')) {
            const p = line.split(/\s+/).slice(1).map(Number);
            if (p.length >= 3 && p.every(Number.isFinite)) dMax = p.slice(0, 3);
            continue;
        }
        if (/^[A-Za-z_]/.test(line)) continue;
        const parts = line.split(/\s+/);
        if (parts.length >= 3) {
            const r = Number(parts[0]), g = Number(parts[1]), b = Number(parts[2]);
            if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
                triplets.push(
                    _clamp((r - dMin[0]) / ((dMax[0] - dMin[0]) || 1), 0, 1),
                    _clamp((g - dMin[1]) / ((dMax[1] - dMin[1]) || 1), 0, 1),
                    _clamp((b - dMin[2]) / ((dMax[2] - dMin[2]) || 1), 0, 1)
                );
            }
        }
    }

    if (size < 2) return null;
    const expected = size * size * size * 3;
    if (triplets.length < expected) return null;

    let srcData = new Float32Array(triplets.slice(0, expected));
    let outSize = size;
    let outData = srcData;
    if (size > 17) {
        // Downsample large 33^3/64^3 LUTs to 17^3 for compact local storage & fast Canvas processing.
        const srcLut = { name, size, data: srcData };
        outSize = 17;
        outData = new Float32Array(outSize * outSize * outSize * 3);
        let p = 0;
        for (let bi = 0; bi < outSize; bi++) {
            for (let gi = 0; gi < outSize; gi++) {
                for (let ri = 0; ri < outSize; ri++) {
                    const [nr, ng, nb] = _sampleLutTrilinear(srcLut, ri / (outSize - 1), gi / (outSize - 1), bi / (outSize - 1));
                    outData[p++] = nr;
                    outData[p++] = ng;
                    outData[p++] = nb;
                }
            }
        }
    }

    return {
        name,
        size: outSize,
        data: outData,
        dataB64: _encodeFloat32ToBase64(outData),
    };
}

function _resolveActiveLut(fx) {
    if (fx.customLut && fx.customLut.dataB64 && fx.customLut.size >= 2) {
        const key = `custom:${fx.customLut.size}:${fx.customLut.dataB64.slice(0, 32)}:${fx.customLut.dataB64.length}`;
        if (_bakedLutCache.has(key)) return _bakedLutCache.get(key);
        const decoded = _decodeBase64ToFloat32(fx.customLut.dataB64, fx.customLut.size ** 3 * 3);
        if (decoded) {
            const lut = { name: fx.customLut.name || 'Custom LUT', size: fx.customLut.size, data: decoded };
            if (_bakedLutCache.size > 48) _bakedLutCache.delete(_bakedLutCache.keys().next().value);
            _bakedLutCache.set(key, lut);
            return lut;
        }
    }
    if (fx.lutPreset && LUT_PRESET_MAP[fx.lutPreset]) {
        return _getPresetLut(fx.lutPreset);
    }
    return null;
}

// ── Image FX Pixel Processor & Bounded LRU Cache ────────────────────────────

const _fxCache = new Map();
const MAX_FX_CACHE_ENTRIES = 48;

function _hash2D(x, y) {
    let h = (x * 374761393 + y * 668265263) | 0;
    h = ((h ^ (h >> 13)) * 1274126177) | 0;
    return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

export function evictImageFxCache(imageId) {
    if (imageId == null) {
        _fxCache.clear();
        return;
    }
    const prefix = `${String(imageId)}|`;
    for (const key of _fxCache.keys()) {
        if (key.startsWith(prefix)) _fxCache.delete(key);
    }
}

export function getImageFxSignature(fx) {
    const f = normalizeImageFx(fx);
    const customTag = f.customLut ? `${f.customLut.size}:${f.customLut.dataB64.slice(0, 12)}` : '';
    const matchTag = f.matchColor ? `${f.matchColor.mean.join(',')}:${f.matchColor.std.join(',')}:${f.matchColor.strength}` : '';
    return [
        f.exposure, f.contrast, f.highlights, f.shadows,
        f.temperature, f.tint, f.saturation, f.bw ? 1 : 0,
        f.vignette, f.grain, f.blur,
        f.lutPreset, f.lutStrength, customTag,
        f.duotonePreset, f.duotoneStrength, matchTag,
    ].join(':');
}

function _parseDuotoneStops(presetId) {
    const preset = DUOTONE_PRESET_MAP[presetId];
    if (!preset) return null;
    return preset.stops.map((hex) => {
        const rgb = parseHexColor(hex) || [128, 128, 128];
        return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
    });
}

export function getProcessedImageDrawable(item, baseDrawable, { exporting = false, preview = false } = {}) {
    if (!item || !baseDrawable || !hasActiveImageFx(item) || typeof document === 'undefined') {
        return baseDrawable;
    }
    const nw = baseDrawable.naturalWidth || baseDrawable.width || 0;
    const nh = baseDrawable.naturalHeight || baseDrawable.height || 0;
    if (nw <= 0 || nh <= 0) return baseDrawable;

    const maxEdge = exporting ? 1600 : (preview ? 512 : 1024);
    const scale = Math.min(1, maxEdge / Math.max(nw, nh));
    const tw = Math.max(1, Math.round(nw * scale));
    const th = Math.max(1, Math.round(nh * scale));
    const fx = normalizeImageFx(item.fx);
    const cacheKey = `${item.imageId || item.id}|${tw}x${th}|${getImageFxSignature(fx)}`;

    if (_fxCache.has(cacheKey)) {
        const hit = _fxCache.get(cacheKey);
        _fxCache.delete(cacheKey);
        _fxCache.set(cacheKey, hit);
        return hit;
    }

    const cv = document.createElement('canvas');
    cv.width = tw;
    cv.height = th;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return baseDrawable;

    try {
        if (fx.blur > 0.05) {
            ctx.filter = `blur(${(fx.blur * scale).toFixed(2)}px)`;
        }
        ctx.drawImage(baseDrawable, 0, 0, tw, th);
        ctx.filter = 'none';

        const needPixelPass = Boolean(
            Math.abs(fx.exposure) > 0.005 ||
            Math.abs(fx.contrast) > 0.005 ||
            Math.abs(fx.highlights) > 0.005 ||
            Math.abs(fx.shadows) > 0.005 ||
            Math.abs(fx.temperature) > 0.005 ||
            Math.abs(fx.tint) > 0.005 ||
            Math.abs(fx.saturation) > 0.005 ||
            fx.bw ||
            fx.grain > 0.005 ||
            fx.lutPreset ||
            fx.customLut ||
            fx.duotonePreset ||
            fx.matchColor
        );

        if (needPixelPass) {
            const imgData = ctx.getImageData(0, 0, tw, th);
            const d = imgData.data;
            const expMul = Math.pow(2, fx.exposure);
            const contrastSlope = fx.contrast >= 0 ? (1 + fx.contrast * 1.45) : (1 + fx.contrast * 0.72);
            const satMul = fx.bw ? 0 : (1 + fx.saturation);
            const lut = _resolveActiveLut(fx);
            const lutStr = fx.lutStrength;
            const duoStops = fx.duotonePreset ? _parseDuotoneStops(fx.duotonePreset) : null;
            const duoStr = fx.duotoneStrength;
            const grainAmt = fx.grain * 0.16;

            let srcStats = null;
            let dstStats = null;
            if (fx.matchColor && fx.matchColor.strength > 0.005) {
                srcStats = computeOklabStatsFromRgba(d);
                dstStats = fx.matchColor;
            }

            const halfW = tw / 2;
            const halfH = th / 2;
            const invRad = 1 / Math.max(1, Math.hypot(halfW, halfH));
            const vigAmt = fx.vignette;

            for (let y = 0; y < th; y++) {
                for (let x = 0; x < tw; x++) {
                    const p = (y * tw + x) * 4;
                    if (d[p + 3] === 0) continue;

                    let r = (d[p] / 255) * expMul;
                    let g = (d[p + 1] / 255) * expMul;
                    let b = (d[p + 2] / 255) * expMul;

                    // Temperature / Tint
                    r += fx.temperature * 0.14 + fx.tint * 0.05;
                    g -= fx.tint * 0.08;
                    b -= fx.temperature * 0.14 - fx.tint * 0.04;

                    // Highlights / Shadows
                    const l0 = _luma(_clamp(r, 0, 1), _clamp(g, 0, 1), _clamp(b, 0, 1));
                    const shW = Math.pow(1 - l0, 2);
                    const hiW = Math.pow(l0, 2);
                    const hsDelta = fx.shadows * 0.28 * shW + fx.highlights * 0.28 * hiW;
                    r += hsDelta; g += hsDelta; b += hsDelta;

                    // Contrast
                    r = (r - 0.5) * contrastSlope + 0.5;
                    g = (g - 0.5) * contrastSlope + 0.5;
                    b = (b - 0.5) * contrastSlope + 0.5;

                    // Saturation / B&W
                    const l1 = _luma(_clamp(r, 0, 1), _clamp(g, 0, 1), _clamp(b, 0, 1));
                    r = _mix(l1, r, satMul);
                    g = _mix(l1, g, satMul);
                    b = _mix(l1, b, satMul);

                    r = _clamp(r, 0, 1);
                    g = _clamp(g, 0, 1);
                    b = _clamp(b, 0, 1);

                    // OKLab Match Color
                    if (srcStats && dstStats) {
                        const [L, A, B] = rgbToOklab(r, g, b);
                        const tL = dstStats.mean[0] + (L - srcStats.mean[0]) * (dstStats.std[0] / srcStats.std[0]);
                        const tA = dstStats.mean[1] + (A - srcStats.mean[1]) * (dstStats.std[1] / srcStats.std[1]);
                        const tB = dstStats.mean[2] + (B - srcStats.mean[2]) * (dstStats.std[2] / srcStats.std[2]);
                        const [mr, mg, mb] = oklabToRgb(tL, tA, tB);
                        const s = dstStats.strength;
                        r = _mix(r, mr, s);
                        g = _mix(g, mg, s);
                        b = _mix(b, mb, s);
                    }

                    // 3D LUT
                    if (lut && lutStr > 0.005) {
                        const [lr, lg, lb] = _sampleLutTrilinear(lut, r, g, b);
                        r = _mix(r, lr, lutStr);
                        g = _mix(g, lg, lutStr);
                        b = _mix(b, lb, lutStr);
                    }

                    // Duotone gradient map
                    if (duoStops && duoStr > 0.005) {
                        const lum = _clamp(_luma(r, g, b), 0, 1);
                        let dr, dg, db;
                        if (lum < 0.5) {
                            const t = lum * 2;
                            dr = _mix(duoStops[0][0], duoStops[1][0], t);
                            dg = _mix(duoStops[0][1], duoStops[1][1], t);
                            db = _mix(duoStops[0][2], duoStops[1][2], t);
                        } else {
                            const t = (lum - 0.5) * 2;
                            dr = _mix(duoStops[1][0], duoStops[2][0], t);
                            dg = _mix(duoStops[1][1], duoStops[2][1], t);
                            db = _mix(duoStops[1][2], duoStops[2][2], t);
                        }
                        r = _mix(r, dr, duoStr);
                        g = _mix(g, dg, duoStr);
                        b = _mix(b, db, duoStr);
                    }

                    // Vignette
                    if (vigAmt > 0.005) {
                        const dist = Math.hypot(x - halfW, y - halfH) * invRad;
                        const vf = 1 - _clamp((dist - 0.35) / 0.72, 0, 1) ** 2 * vigAmt * 0.85;
                        r *= vf; g *= vf; b *= vf;
                    }

                    // Film Grain
                    if (grainAmt > 0.001) {
                        const n = (_hash2D(x, y) - 0.5) * 2 * grainAmt;
                        r += n; g += n; b += n;
                    }

                    d[p] = Math.round(_clamp(r, 0, 1) * 255);
                    d[p + 1] = Math.round(_clamp(g, 0, 1) * 255);
                    d[p + 2] = Math.round(_clamp(b, 0, 1) * 255);
                }
            }
            ctx.putImageData(imgData, 0, 0);
        } else if (fx.vignette > 0.005) {
            const rad = Math.hypot(tw / 2, th / 2);
            const grad = ctx.createRadialGradient(tw / 2, th / 2, rad * 0.35, tw / 2, th / 2, rad);
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(1, `rgba(0,0,0,${(fx.vignette * 0.8).toFixed(3)})`);
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, tw, th);
        }
    } catch (_) {
        // Fallback cleanly on tainted images
        return baseDrawable;
    }

    _fxCache.set(cacheKey, cv);
    if (_fxCache.size > MAX_FX_CACHE_ENTRIES) {
        _fxCache.delete(_fxCache.keys().next().value);
    }
    return cv;
}

// ── Shape Clipping Masks (Canvas 2D + SVG Export) ───────────────────────────

function _starPoints(x, y, w, h) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = Math.abs(w) / 2;
    const ry = Math.abs(h) / 2;
    const pts = [];
    for (let i = 0; i < 10; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const k = i % 2 === 0 ? 1 : 0.44;
        pts.push([cx + Math.cos(ang) * rx * k, cy + Math.sin(ang) * ry * k]);
    }
    return pts;
}

function _hexPoints(x, y, w, h) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = Math.abs(w) / 2;
    const ry = Math.abs(h) / 2;
    const pts = [];
    for (let i = 0; i < 6; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 3;
        pts.push([cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry]);
    }
    return pts;
}

export function traceClipMaskPath(ctx, x, y, w, h, rawShape = 'rect', radius = 24) {
    const shape = normalizeMaskShape(rawShape);
    const aw = Math.abs(w);
    const ah = Math.abs(h);
    const x0 = w >= 0 ? x : x + w;
    const y0 = h >= 0 ? y : y + h;
    ctx.beginPath();

    if (shape === 'circle') {
        ctx.ellipse(x0 + aw / 2, y0 + ah / 2, aw / 2, ah / 2, 0, 0, Math.PI * 2);
        ctx.closePath();
        return;
    }
    if (shape === 'pill' || shape === 'rounded') {
        const r = shape === 'pill'
            ? Math.min(aw / 2, ah / 2)
            : _clamp(Number(radius) || 24, 0, Math.min(aw / 2, ah / 2));
        ctx.moveTo(x0 + r, y0);
        ctx.lineTo(x0 + aw - r, y0);
        ctx.arcTo(x0 + aw, y0, x0 + aw, y0 + r, r);
        ctx.lineTo(x0 + aw, y0 + ah - r);
        ctx.arcTo(x0 + aw, y0 + ah, x0 + aw - r, y0 + ah, r);
        ctx.lineTo(x0 + r, y0 + ah);
        ctx.arcTo(x0, y0 + ah, x0, y0 + ah - r, r);
        ctx.lineTo(x0, y0 + r);
        ctx.arcTo(x0, y0, x0 + r, y0, r);
        ctx.closePath();
        return;
    }
    if (shape === 'diamond') {
        ctx.moveTo(x0 + aw / 2, y0);
        ctx.lineTo(x0 + aw, y0 + ah / 2);
        ctx.lineTo(x0 + aw / 2, y0 + ah);
        ctx.lineTo(x0, y0 + ah / 2);
        ctx.closePath();
        return;
    }
    if (shape === 'hexagon') {
        const pts = _hexPoints(x0, y0, aw, ah);
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        return;
    }
    if (shape === 'star') {
        const pts = _starPoints(x0, y0, aw, ah);
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        return;
    }
    if (shape === 'arch') {
        const r = Math.min(aw / 2, ah);
        ctx.moveTo(x0, y0 + ah);
        ctx.lineTo(x0, y0 + r);
        ctx.ellipse(x0 + aw / 2, y0 + r, aw / 2, r, 0, Math.PI, 0, false);
        ctx.lineTo(x0 + aw, y0 + ah);
        ctx.closePath();
        return;
    }
    ctx.rect(x0, y0, aw, ah);
}

export function buildSvgClipMaskGeometry(x, y, w, h, rawShape = 'rect', radius = 24) {
    const shape = normalizeMaskShape(rawShape);
    const aw = Math.abs(w);
    const ah = Math.abs(h);
    const x0 = w >= 0 ? x : x + w;
    const y0 = h >= 0 ? y : y + h;
    const fmt = (n) => Number(n.toFixed(2));

    if (shape === 'circle') {
        return `<ellipse cx="${fmt(x0 + aw / 2)}" cy="${fmt(y0 + ah / 2)}" rx="${fmt(aw / 2)}" ry="${fmt(ah / 2)}" />`;
    }
    if (shape === 'pill' || shape === 'rounded') {
        const r = shape === 'pill'
            ? Math.min(aw / 2, ah / 2)
            : _clamp(Number(radius) || 24, 0, Math.min(aw / 2, ah / 2));
        return `<rect x="${fmt(x0)}" y="${fmt(y0)}" width="${fmt(aw)}" height="${fmt(ah)}" rx="${fmt(r)}" ry="${fmt(r)}" />`;
    }
    if (shape === 'diamond') {
        const pts = `${fmt(x0 + aw / 2)},${fmt(y0)} ${fmt(x0 + aw)},${fmt(y0 + ah / 2)} ${fmt(x0 + aw / 2)},${fmt(y0 + ah)} ${fmt(x0)},${fmt(y0 + ah / 2)}`;
        return `<polygon points="${pts}" />`;
    }
    if (shape === 'hexagon') {
        const pts = _hexPoints(x0, y0, aw, ah).map(([px, py]) => `${fmt(px)},${fmt(py)}`).join(' ');
        return `<polygon points="${pts}" />`;
    }
    if (shape === 'star') {
        const pts = _starPoints(x0, y0, aw, ah).map(([px, py]) => `${fmt(px)},${fmt(py)}`).join(' ');
        return `<polygon points="${pts}" />`;
    }
    if (shape === 'arch') {
        const r = Math.min(aw / 2, ah);
        return `<path d="M ${fmt(x0)} ${fmt(y0 + ah)} L ${fmt(x0)} ${fmt(y0 + r)} A ${fmt(aw / 2)} ${fmt(r)} 0 0 1 ${fmt(x0 + aw)} ${fmt(y0 + r)} L ${fmt(x0 + aw)} ${fmt(y0 + ah)} Z" />`;
    }
    return `<rect x="${fmt(x0)}" y="${fmt(y0)}" width="${fmt(aw)}" height="${fmt(ah)}" />`;
}

// ── Procedural Shader Fills (Cached Offscreen Canvas) ───────────────────────

export const SHADER_PRESETS = Object.freeze([
    { id: 'mesh_gradient', label: 'Mesh Gradient', colorA: '#241B2F', colorB: '#D4A359', colorC: '#3B6E8C', scale: 1.0, intensity: 0.75, seed: 3, opacity: 1 },
    { id: 'aurora', label: 'Aurora', colorA: '#0E1726', colorB: '#2EB8AC', colorC: '#9B7EDE', scale: 1.2, intensity: 0.8, seed: 7, opacity: 1 },
    { id: 'grain_gradient', label: 'Grain Gradient', colorA: '#1B1815', colorB: '#D4A359', colorC: '#8C4E3A', scale: 1.0, intensity: 0.65, seed: 11, opacity: 1 },
    { id: 'paper_texture', label: 'Paper Texture', colorA: '#EAE3D2', colorB: '#CFC3A9', colorC: '#8E7D64', scale: 1.4, intensity: 0.48, seed: 5, opacity: 1 },
    { id: 'halftone', label: 'Halftone', colorA: '#1A1715', colorB: '#D4A359', colorC: '#F4F1EA', scale: 1.3, intensity: 0.72, seed: 2, opacity: 1 },
    { id: 'dot_matrix', label: 'Dot Matrix', colorA: '#151413', colorB: '#4A433B', colorC: '#D4A359', scale: 1.2, intensity: 0.65, seed: 1, opacity: 1 },
    { id: 'voronoi', label: 'Voronoi', colorA: '#181C24', colorB: '#3D5A80', colorC: '#E0C088', scale: 1.2, intensity: 0.72, seed: 9, opacity: 1 },
    { id: 'noise_field', label: 'Noise Field', colorA: '#191716', colorB: '#4F453B', colorC: '#D4A359', scale: 1.4, intensity: 0.65, seed: 4, opacity: 1 },
    { id: 'liquid_metal', label: 'Liquid Metal', colorA: '#18191D', colorB: '#707786', colorC: '#E8EDF5', scale: 1.1, intensity: 0.85, seed: 6, opacity: 1 },
    { id: 'warp_stripes', label: 'Warp Stripes', colorA: '#1C1612', colorB: '#A35A36', colorC: '#D4A359', scale: 1.4, intensity: 0.72, seed: 8, opacity: 1 },
    { id: 'chromatic_glass', label: 'Chromatic Glass', colorA: '#101422', colorB: '#E06C75', colorC: '#4CC9F0', scale: 1.0, intensity: 0.8, seed: 13, opacity: 1 },
]);

export const SHADER_PRESET_MAP = Object.freeze(
    Object.fromEntries(SHADER_PRESETS.map((p) => [p.id, p]))
);

export function normalizeShaderFill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const presetId = String(raw.preset || '').trim();
    const def = SHADER_PRESET_MAP[presetId];
    if (!def) return null;
    const safeHex = (val, fallback) => (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(val || '').trim()) ? String(val).trim() : fallback);
    const out = {
        preset: def.id,
        colorA: safeHex(raw.colorA, def.colorA),
        colorB: safeHex(raw.colorB, def.colorB),
        colorC: safeHex(raw.colorC, def.colorC),
        scale: _clamp(Number.isFinite(Number(raw.scale)) ? Number(raw.scale) : def.scale, 0.3, 3.0),
        intensity: _clamp(Number.isFinite(Number(raw.intensity)) ? Number(raw.intensity) : def.intensity, 0.1, 1.0),
        seed: Math.round(_clamp(Number.isFinite(Number(raw.seed)) ? Number(raw.seed) : def.seed, 1, 999)),
        opacity: _clamp(Number.isFinite(Number(raw.opacity)) ? Number(raw.opacity) : def.opacity, 0.1, 1.0),
    };
    if (raw.colorTokens && typeof raw.colorTokens === 'object') {
        const cleanTokens = {};
        for (const k of ['colorA', 'colorB', 'colorC']) {
            const ref = raw.colorTokens[k];
            if (ref && typeof ref === 'object' && ref.paletteId != null && Number.isFinite(Number(ref.swatchIndex))) {
                cleanTokens[k] = {
                    paletteId: String(ref.paletteId),
                    swatchIndex: Math.max(0, Math.round(Number(ref.swatchIndex))),
                };
            }
        }
        if (Object.keys(cleanTokens).length > 0) out.colorTokens = cleanTokens;
    }
    return out;
}

const _shaderCache = new Map();
const MAX_SHADER_CACHE_ENTRIES = 40;

function _hexArr(hex, fallback) {
    const rgb = parseHexColor(hex) || parseHexColor(fallback) || [30, 30, 30];
    return [rgb[0], rgb[1], rgb[2]];
}

function _valNoise(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const h = (ix, iy) => _hash2D(ix + seed * 37, iy + seed * 101);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}

function _fbm(x, y, seed) {
    let val = 0, amp = 0.55, freq = 1;
    for (let i = 0; i < 3; i++) {
        val += amp * _valNoise(x * freq, y * freq, seed + i * 19);
        freq *= 2.02;
        amp *= 0.5;
    }
    return _clamp(val, 0, 1);
}

export function getProceduralShaderCanvas(item, width, height, { exporting = false } = {}) {
    if (!item || !item.shaderFill || typeof document === 'undefined') return null;
    const sh = normalizeShaderFill(item.shaderFill);
    if (!sh) return null;

    const aw = Math.max(16, Math.abs(Number(width) || 320));
    const ah = Math.max(16, Math.abs(Number(height) || 240));
    const aspect = _clamp(aw / ah, 0.25, 4.0);
    const aspectBucket = Math.round(aspect * 10) / 10;
    const maxEdge = exporting ? 960 : 320;
    const tw = aspectBucket >= 1 ? maxEdge : Math.max(32, Math.round(maxEdge * aspectBucket));
    const th = aspectBucket >= 1 ? Math.max(32, Math.round(maxEdge / aspectBucket)) : maxEdge;

    const key = `${sh.preset}|${sh.colorA}|${sh.colorB}|${sh.colorC}|${sh.scale.toFixed(2)}|${sh.intensity.toFixed(2)}|${sh.seed}|${tw}x${th}`;
    if (_shaderCache.has(key)) {
        const hit = _shaderCache.get(key);
        _shaderCache.delete(key);
        _shaderCache.set(key, hit);
        return hit;
    }

    const cv = document.createElement('canvas');
    cv.width = tw;
    cv.height = th;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;

    const img = ctx.createImageData(tw, th);
    const data = img.data;
    const cA = _hexArr(sh.colorA, '#1C1815');
    const cB = _hexArr(sh.colorB, '#D4A359');
    const cC = _hexArr(sh.colorC, '#3B6E8C');
    const sc = sh.scale;
    const int = sh.intensity;
    const sd = sh.seed;

    // Precompute Voronoi cell centers
    let vorPts = null;
    if (sh.preset === 'voronoi') {
        const cnt = Math.round(6 + sc * 5);
        vorPts = [];
        for (let i = 0; i < cnt; i++) {
            vorPts.push([_hash2D(i * 17, sd), _hash2D(sd, i * 29)]);
        }
    }

    const mix3 = (t1, t2) => {
        const wB = _clamp(t1, 0, 1);
        const wC = _clamp(t2, 0, 1);
        const wA = Math.max(0.001, 1 - wB * 0.65 - wC * 0.65);
        const sum = wA + wB + wC;
        return [
            (cA[0] * wA + cB[0] * wB + cC[0] * wC) / sum,
            (cA[1] * wA + cB[1] * wB + cC[1] * wC) / sum,
            (cA[2] * wA + cB[2] * wB + cC[2] * wC) / sum,
        ];
    };

    for (let y = 0; y < th; y++) {
        const v = y / th;
        for (let x = 0; x < tw; x++) {
            const u = x / tw;
            let rgb;
            if (sh.preset === 'mesh_gradient') {
                const bx = 0.25 + 0.15 * Math.sin(sd);
                const by = 0.3 + 0.15 * Math.cos(sd * 1.7);
                const cx = 0.78 - 0.12 * Math.cos(sd * 0.9);
                const cy = 0.72 - 0.12 * Math.sin(sd * 1.3);
                const db = Math.max(0, 1 - Math.hypot(u - bx, v - by) * (1.25 / sc));
                const dc = Math.max(0, 1 - Math.hypot(u - cx, v - cy) * (1.25 / sc));
                rgb = mix3(db * db * (1.2 + int * 0.8), dc * dc * (1.1 + int * 0.8));
            } else if (sh.preset === 'aurora') {
                const n = _fbm(u * 2.5 * sc, v * 1.5 * sc, sd);
                const ribbon = Math.sin((v * 5.2 + n * 2.4 * int + sd * 0.4)) * 0.5 + 0.5;
                const ribbon2 = Math.cos((u * 4.1 - v * 3.1 + n * 2.1 + sd)) * 0.5 + 0.5;
                rgb = mix3(Math.pow(ribbon, 2.2) * int * 1.4, Math.pow(ribbon2, 2.8) * int * 1.2);
            } else if (sh.preset === 'grain_gradient') {
                const g = _clamp((u * 0.65 + v * 0.7) * 0.95 + (_fbm(u * 2 * sc, v * 2 * sc, sd) - 0.5) * 0.45 * int, 0, 1);
                const gr = (_hash2D(x, y) - 0.5) * 28 * int;
                const t1 = _clamp(g * 1.5, 0, 1);
                const t2 = _clamp((g - 0.45) * 1.8, 0, 1);
                rgb = [
                    _mix(_mix(cA[0], cB[0], t1), cC[0], t2) + gr,
                    _mix(_mix(cA[1], cB[1], t1), cC[1], t2) + gr,
                    _mix(_mix(cA[2], cB[2], t1), cC[2], t2) + gr,
                ];
            } else if (sh.preset === 'paper_texture') {
                const f1 = _fbm(u * 8 * sc, v * 8 * sc, sd);
                const fiber = _hash2D(x, y) * 0.18 + Math.sin((y * 0.7 + f1 * 6)) * 0.03;
                const m = _clamp(f1 * int + fiber * 0.5, 0, 1);
                rgb = [
                    _mix(cA[0], cB[0], m) + (fiber - 0.09) * 40 * (cC[0] / 255),
                    _mix(cA[1], cB[1], m) + (fiber - 0.09) * 40 * (cC[1] / 255),
                    _mix(cA[2], cB[2], m) + (fiber - 0.09) * 40 * (cC[2] / 255),
                ];
            } else if (sh.preset === 'halftone') {
                const cell = Math.max(6, Math.round(16 / sc));
                const gx = ((x % cell) / cell) - 0.5;
                const gy = ((y % cell) / cell) - 0.5;
                const dist = Math.hypot(gx, gy);
                const rad = _clamp((u * 0.5 + v * 0.5) * 0.58 * int + 0.06, 0.04, 0.48);
                const edge = dist < rad ? 1 : 0;
                rgb = edge ? (dist < rad * 0.55 ? cC : cB) : cA;
            } else if (sh.preset === 'dot_matrix') {
                const cell = Math.max(8, Math.round(18 / sc));
                const gx = ((x % cell) / cell) - 0.5;
                const gy = ((y % cell) / cell) - 0.5;
                const n = _valNoise(Math.floor(x / cell) * 0.6, Math.floor(y / cell) * 0.6, sd);
                const rad = 0.22 + (n > 0.62 ? 0.14 * int : 0);
                rgb = Math.hypot(gx, gy) < rad ? (n > 0.68 ? cC : cB) : cA;
            } else if (sh.preset === 'voronoi' && vorPts) {
                let d1 = 9, d2 = 9;
                for (let k = 0; k < vorPts.length; k++) {
                    const dd = Math.hypot(u - vorPts[k][0], v - vorPts[k][1]);
                    if (dd < d1) { d2 = d1; d1 = dd; }
                    else if (dd < d2) d2 = dd;
                }
                const edge = Math.exp(-(d2 - d1) * 28 * sc);
                rgb = mix3(_clamp(d1 * 2.2 * int, 0, 1), edge * int * 1.4);
            } else if (sh.preset === 'noise_field') {
                const n = _fbm(u * 4 * sc, v * 4 * sc, sd);
                const bands = Math.abs(Math.sin(n * Math.PI * 6)) < 0.08 * int ? 1 : 0;
                rgb = bands ? cC : [_mix(cA[0], cB[0], n), _mix(cA[1], cB[1], n), _mix(cA[2], cB[2], n)];
            } else if (sh.preset === 'liquid_metal') {
                const w1 = _fbm(u * 3 * sc, v * 3 * sc, sd);
                const w2 = Math.sin((u * 8 + v * 5 + w1 * 7 * int));
                const spec = Math.pow(Math.max(0, w2), 3);
                const mid = w2 * 0.5 + 0.5;
                rgb = mix3(mid * 0.9, spec * 1.5 * int);
            } else if (sh.preset === 'warp_stripes') {
                const warp = _fbm(u * 2.5 * sc, v * 2.5 * sc, sd) * 1.6 * int;
                const s = Math.sin((u * 14 * sc + v * 4 + warp * 5)) * 0.5 + 0.5;
                const t = s > 0.66 ? 1 : (s > 0.33 ? 0.5 : 0);
                rgb = t === 1 ? cC : (t === 0.5 ? cB : cA);
            } else {
                // chromatic_glass
                const n = _fbm(u * 3 * sc, v * 3 * sc, sd);
                const ang = n * Math.PI * 2 + u * 2.5 - v * 2.0;
                const rWave = Math.sin(ang + 0.5 * int) * 0.5 + 0.5;
                const bWave = Math.cos(ang - 0.5 * int) * 0.5 + 0.5;
                rgb = mix3(rWave * int, bWave * int);
            }

            const p = (y * tw + x) * 4;
            data[p] = Math.round(_clamp(rgb[0], 0, 255));
            data[p + 1] = Math.round(_clamp(rgb[1], 0, 255));
            data[p + 2] = Math.round(_clamp(rgb[2], 0, 255));
            data[p + 3] = 255;
        }
    }

    ctx.putImageData(img, 0, 0);
    _shaderCache.set(key, cv);
    if (_shaderCache.size > MAX_SHADER_CACHE_ENTRIES) {
        _shaderCache.delete(_shaderCache.keys().next().value);
    }
    return cv;
}
