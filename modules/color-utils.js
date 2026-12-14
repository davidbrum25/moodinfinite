// Layer 0 (Rank R0) — Pure Color Utilities (Zero DOM/State Imports)
// Preserves all M2 non-string color safety guards verbatim.

export function getTagColor(tag) {
    const lowerTag = String(tag || '').toLowerCase();
    const styleKeywords = ['style', 'art', 'cinematic', 'anime', 'painting', 'drawing', 'render', 'unreal', 'octane', 'photography'];
    const charKeywords = ['character', 'boy', 'girl', 'man', 'woman', 'concept', 'sheet', 'pose'];
    const lightKeywords = ['light', 'dark', 'sun', 'shadow', 'bright', 'neon', 'glow'];

    if (styleKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(66, 158, 255, 0.15)', border: 'var(--switch-bg-checked)' }; // Blue
    if (charKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(34, 197, 94, 0.15)', border: '#22c55e' }; // Green
    if (lightKeywords.some(k => lowerTag.includes(k))) return { bg: 'rgba(234, 179, 8, 0.15)', border: '#eab308' }; // Yellow
    return { bg: 'rgba(255, 255, 255, 0.1)', border: 'var(--border-color)' }; // Default
}

export function getLuminance(hex) {
    if (typeof hex !== 'string' || !hex) return 0;
    hex = hex.replace('#', '').trim();
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return 0;
    const r = parseInt(hex.substring(0, 2), 16) / 255;
    const g = parseInt(hex.substring(2, 4), 16) / 255;
    const b = parseInt(hex.substring(4, 6), 16) / 255;
    const a = [r, g, b].map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.722;
}

export function getDarkMineralInk(bgHex, { dark = '#121110', light = '#F4F1EA' } = {}) {
    if (typeof getContrastTextColor === 'function') {
        return getContrastTextColor(bgHex) === '#000000' ? dark : light;
    }
    return getLuminance(bgHex) > 0.179 ? dark : light;
}

export function getContrastColor(hex) {
    if (typeof hex !== 'string' || !hex) return '#121110';
    let clean = hex.trim();
    if (clean.indexOf('#') === 0) { clean = clean.slice(1); }
    if (clean.length === 3) { clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]; }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) { return '#121110'; }
    const r = parseInt(clean.slice(0, 2), 16), g = parseInt(clean.slice(2, 4), 16), b = parseInt(clean.slice(4, 6), 16), yiq = ((r * 299) + (g * 587) + (b * 114)) / 1000;
    return (yiq >= 128) ? '#262626' : '#ffffff';
}

export function contrastInk(hex) {
    const lum = getLuminance(hex);
    const darkLum = getLuminance('#121110');
    const lightLum = getLuminance('#F4F1EA');
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return ratio(lum, darkLum) >= ratio(lum, lightLum) ? '#121110' : '#F4F1EA';
}

// WCAG relative luminance. getLuminance weights blue at 0.722, so button pairs use this copy.
export const READABLE_CONTRAST = 4.6;

export function parseHexColor(hex) {
    if (typeof hex !== 'string' || !hex) return null;
    let h = hex.trim().replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function hexFromRgb(rgb) {
    return '#' + rgb.map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
}

export function wcagLinear(channel) {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function wcagLuminance(hex) {
    const rgb = parseHexColor(hex);
    if (!rgb) return 0;
    return wcagLinear(rgb[0]) * 0.2126 + wcagLinear(rgb[1]) * 0.7152 + wcagLinear(rgb[2]) * 0.0722;
}

export function wcagContrast(a, b) {
    const hi = Math.max(wcagLuminance(a), wcagLuminance(b));
    const lo = Math.min(wcagLuminance(a), wcagLuminance(b));
    return (hi + 0.05) / (lo + 0.05);
}

export function mixHex(a, b, t) {
    const A = parseHexColor(a);
    const B = parseHexColor(b);
    if (!A || !B) return a;
    return hexFromRgb(A.map((v, i) => v * (1 - t) + B[i] * t));
}

export function readableFillPair(accent) {
    const source = parseHexColor(accent) ? accent : '#D4A359';
    const dark = '#121110';
    const light = '#F4F1EA';
    const darkRatio = wcagContrast(dark, source);
    const lightRatio = wcagContrast(light, source);
    const preferDark = darkRatio >= lightRatio;
    const ink = preferDark ? dark : light;
    if ((preferDark ? darkRatio : lightRatio) >= READABLE_CONTRAST) return { bg: source, fg: ink };
    const toward = preferDark ? '#ffffff' : '#000000';
    let lo = 0;
    let hi = 1;
    let bg = source;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const next = mixHex(source, toward, mid);
        if (wcagContrast(ink, next) >= READABLE_CONTRAST) {
            bg = next;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let guard = 0;
    while (wcagContrast(ink, bg) < 4.55 && guard < 8) {
        hi = Math.min(1, hi + 0.02);
        bg = mixHex(source, toward, hi);
        guard += 1;
    }
    return { bg, fg: ink };
}

export function readableInkOn(color, background) {
    const source = parseHexColor(color) ? color : '#F4F1EA';
    const surface = parseHexColor(background) ? background : '#24201B';
    if (wcagContrast(source, surface) >= READABLE_CONTRAST) return source;
    const toward = wcagContrast('#F4F1EA', surface) >= wcagContrast('#121110', surface) ? '#F4F1EA' : '#121110';
    let lo = 0;
    let hi = 1;
    let best = toward;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        const next = mixHex(source, toward, mid);
        if (wcagContrast(next, surface) >= READABLE_CONTRAST) {
            best = next;
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let guard = 0;
    while (wcagContrast(best, surface) < 4.55 && guard < 8) {
        hi = Math.min(1, hi + 0.02);
        best = mixHex(source, toward, hi);
        guard += 1;
    }
    return best;
}

export function chromeBarColor() {
    return '#24201B';
}

// Same choice as the active tab close (getContrastColor), then nudged if that
// pair is still under 4.5 on the painted surface.
export function pageContrastInk(background) {
    const surface = parseHexColor(background) ? background : '#24201B';
    const ink = readableInkOn(getContrastColor(surface), surface);
    if (wcagContrast(ink, surface) >= 4.5) return ink;
    const toward = wcagContrast('#000000', surface) >= wcagContrast('#ffffff', surface) ? '#000000' : '#ffffff';
    return readableInkOn(toward, surface);
}

export function ganttChromeSurface() {
    return '#24201B';
}

export function ganttTodaySurface(chrome) {
    // .gantt-col-header.is-today paints rgba(37, 137, 189, 0.16) over the header.
    return mixHex(chrome, '#2589BD', 0.16);
}

// Shared export theme. Dark is the default for the sheet; light is used for print and for PDF pages.
// Gold text on light backgrounds uses goldText (#7A5C22); #D4A359 is only a rule or fill there.
// Cobalt is only used for borders and links on the dark background, and its darker variant on light.
// Flat chrome reuses the dark surface, text, and muted colors. The 1px edge is #7A6E60:
// #3A342C against #24201B is 1.32:1, and #7A6E60 is 3.26:1.
export const MOODFLOW_EXPORT_THEME = Object.freeze({
    dark: Object.freeze({ bg: '#121110', surface: '#24201B', text: '#F4F1EA', muted: '#B8AFA0', gold: '#D4A359', goldText: '#D4A359', cobalt: '#2589BD', onGold: '#121110' }),
    light: Object.freeze({ bg: '#F8F6F0', surface: '#EFEBE0', text: '#121110', muted: '#5C5548', gold: '#D4A359', goldText: '#7A5C22', cobalt: '#1C6A96', onGold: '#121110' }),
    sketchColor: '#ff4d6a',
    fontsHref: 'https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800;900&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap',
    headingStack: "'Outfit', 'Segoe UI', Arial, sans-serif",
    bodyStack: "'Plus Jakarta Sans', 'Segoe UI', Arial, sans-serif",
});

export const FLAT_UI_CHROME = Object.freeze({ hover: '#3A342C', border: '#7A6E60' });

export function hexToRgba(e, t) {
    if (typeof e !== 'string') return `rgba(0,0,0,${t})`;
    const clean = e.trim();
    let o = 0, a = 0, i = 0;
    if (clean.length == 4) { o = '0x' + clean[1] + clean[1]; a = '0x' + clean[2] + clean[2]; i = '0x' + clean[3] + clean[3]; }
    else if (clean.length == 7) { o = '0x' + clean[1] + clean[2]; a = '0x' + clean[3] + clean[4]; i = '0x' + clean[5] + clean[6]; }
    return `rgba(${+o || 0},${+a || 0},${+i || 0},${t})`;
}

export function rgbToHex(e, t, o) {
    return '#' + ((1 << 24) + (e << 16) + (t << 8) + o).toString(16).slice(1);
}

export function padZero(e, t) {
    t = t || 2;
    const o = (new Array(t + 1)).join('0');
    return (o + e).slice(-t);
}

export function invertColor(e) {
    if (typeof e !== 'string' || !e) return '#ffffff';
    let clean = e.trim();
    if (clean.indexOf('#') === 0) clean = clean.slice(1);
    if (clean.length === 3) clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
    const t = (255 - parseInt(clean.slice(0, 2), 16)).toString(16);
    const o = (255 - parseInt(clean.slice(2, 4), 16)).toString(16);
    const a = (255 - parseInt(clean.slice(4, 6), 16)).toString(16);
    return '#' + padZero(t) + padZero(o) + padZero(a);
}

export function hexToHsl(hex) {
    if (typeof hex !== 'string') return { h: 0, s: 0, l: 0 };
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return { h: 0, s: 0, l: 0 };
    const r = parseInt(result[1], 16) / 255;
    const g = parseInt(result[2], 16) / 255;
    const b = parseInt(result[3], 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s;
    const l = (max + min) / 2;
    if (max === min) {
        h = s = 0;
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        }
        h /= 6;
    }
    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToHex(h, s, l) {
    l /= 100;
    const a = s * Math.min(l, 1 - l) / 100;
    const f = n => {
        const k = (n + h / 30) % 12;
        const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

export function paletteFromImage(img, count) {
    const want = count || 5;
    const size = 24;
    const sample = document.createElement('canvas');
    sample.width = size;
    sample.height = size;
    const g = sample.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    const data = g.getImageData(0, 0, size, size).data;
    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const quant = (v) => Math.min(255, Math.round(v / 16) * 16);
        const r = quant(data[i]);
        const gc = quant(data[i + 1]);
        const b = quant(data[i + 2]);
        const key = (r << 16) | (gc << 8) | b;
        buckets.set(key, (buckets.get(key) || 0) + 1);
    }
    return [...buckets.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, want)
        .map(([key]) => '#' + key.toString(16).padStart(6, '0'));
}

export function hexToRgb(hex) {
    if (typeof hex !== 'string') return '';
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}` : '';
}

export function hexToCmyk(hex) {
    if (typeof hex !== 'string') return '';
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return '';
    const r = parseInt(result[1], 16) / 255;
    const g = parseInt(result[2], 16) / 255;
    const b = parseInt(result[3], 16) / 255;
    const k = 1 - Math.max(r, g, b);
    if (k === 1) return '0, 0, 0, 100';
    const c = Math.round(((1 - r - k) / (1 - k)) * 100);
    const m = Math.round(((1 - g - k) / (1 - k)) * 100);
    const y = Math.round(((1 - b - k) / (1 - k)) * 100);
    return `${c}, ${m}, ${y}, ${Math.round(k * 100)}`;
}

export function generatePalette(baseHex, mode, lockedColors) {
    if (typeof baseHex !== 'string' || !baseHex.trim()) {
        baseHex = '#D4A359';
    } else {
        let cleanBase = baseHex.trim().replace(/^#/, '');
        if (cleanBase.length === 3) cleanBase = cleanBase[0] + cleanBase[0] + cleanBase[1] + cleanBase[1] + cleanBase[2] + cleanBase[2];
        baseHex = /^[0-9a-fA-F]{6}$/.test(cleanBase) ? ('#' + cleanBase) : '#D4A359';
    }
    const hsl = hexToHsl(baseHex);
    let colors = [];

    if (mode === 'shades') {
        const l = hsl.l;
        if (l === 0) {
            colors = [baseHex, hslToHex(hsl.h, hsl.s, 12), hslToHex(hsl.h, hsl.s, 25), hslToHex(hsl.h, hsl.s, 50), hslToHex(hsl.h, hsl.s, 75)];
        } else if (l === 100) {
            colors = [hslToHex(hsl.h, hsl.s, 25), hslToHex(hsl.h, hsl.s, 50), hslToHex(hsl.h, hsl.s, 75), hslToHex(hsl.h, hsl.s, 88), baseHex];
        } else {
            let l0, l1, l3, l4;
            if (l >= 45) {
                l1 = l - 20;
                l0 = l - 40;
            } else {
                l1 = Math.max(5, Math.round(l * 0.6));
                l0 = Math.max(0, Math.round(l * 0.25));
                if (l1 >= l) l1 = Math.max(3, l - 1);
                if (l0 >= l1) l0 = Math.max(0, l1 - 3);
            }
            if (l <= 55) {
                l3 = l + 20;
                l4 = l + 40;
            } else {
                l3 = Math.min(95, Math.round(l + (100 - l) * 0.4));
                l4 = Math.min(100, Math.round(l + (100 - l) * 0.75));
                if (l3 <= l) l3 = Math.min(97, l + 1);
                if (l4 <= l3) l4 = Math.min(100, l3 + 3);
            }
            colors = [
                hslToHex(hsl.h, hsl.s, l0),
                hslToHex(hsl.h, hsl.s, l1),
                baseHex,
                hslToHex(hsl.h, hsl.s, l3),
                hslToHex(hsl.h, hsl.s, l4)
            ];
        }
    } else if (mode === 'tones') {
        const s = hsl.s;
        if (s === 0) {
            colors = [baseHex, hslToHex(hsl.h, 15, hsl.l), hslToHex(hsl.h, 30, hsl.l), hslToHex(hsl.h, 55, hsl.l), hslToHex(hsl.h, 80, hsl.l)];
        } else if (s === 100) {
            colors = [hslToHex(hsl.h, 25, hsl.l), hslToHex(hsl.h, 50, hsl.l), hslToHex(hsl.h, 75, hsl.l), hslToHex(hsl.h, 88, hsl.l), baseHex];
        } else {
            let s0, s1, s3, s4;
            if (s >= 45) {
                s1 = s - 20;
                s0 = s - 40;
            } else {
                s1 = Math.max(5, Math.round(s * 0.6));
                s0 = Math.max(0, Math.round(s * 0.25));
                if (s1 >= s) s1 = Math.max(3, s - 1);
                if (s0 >= s1) s0 = Math.max(0, s1 - 3);
            }
            if (s <= 55) {
                s3 = s + 20;
                s4 = s + 40;
            } else {
                s3 = Math.min(95, Math.round(s + (100 - s) * 0.4));
                s4 = Math.min(100, Math.round(s + (100 - s) * 0.75));
                if (s3 <= s) s3 = Math.min(97, s + 1);
                if (s4 <= s3) s4 = Math.min(100, s3 + 3);
            }
            colors = [
                hslToHex(hsl.h, s0, hsl.l),
                hslToHex(hsl.h, s1, hsl.l),
                baseHex,
                hslToHex(hsl.h, s3, hsl.l),
                hslToHex(hsl.h, s4, hsl.l)
            ];
        }
    } else if (mode === 'harmonies') {
        // Analogous: ±15°, ±30° around the base
        colors = [
            hslToHex((hsl.h - 30 + 360) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h - 15 + 360) % 360, hsl.s, hsl.l),
            baseHex,
            hslToHex((hsl.h + 15) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l)
        ];
    } else if (mode === 'complementary') {
        // Base, base-warm split, midpoint, comp-cool split, complement (180°)
        const comp = (hsl.h + 180) % 360;
        colors = [
            baseHex,
            hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 90) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 150) % 360, hsl.s, hsl.l),
            hslToHex(comp, hsl.s, hsl.l)
        ];
    } else if (mode === 'split-complementary') {
        // Base + two colors flanking its complement (150° and 210°)
        const splitA = (hsl.h + 150) % 360;
        const splitB = (hsl.h + 210) % 360;
        colors = [
            hslToHex(splitA, hsl.s, Math.max(5, hsl.l - 15)),
            hslToHex(splitA, hsl.s, hsl.l),
            baseHex,
            hslToHex(splitB, hsl.s, hsl.l),
            hslToHex(splitB, hsl.s, Math.min(95, hsl.l + 15))
        ];
    } else if (mode === 'triadic') {
        // Three hues at 120° intervals, with lighter/darker variants
        const t1 = (hsl.h + 120) % 360;
        const t2 = (hsl.h + 240) % 360;
        colors = [
            hslToHex(t2, hsl.s, hsl.l),
            hslToHex(t2, hsl.s, Math.min(95, hsl.l + 15)),
            baseHex,
            hslToHex(t1, hsl.s, Math.min(95, hsl.l + 15)),
            hslToHex(t1, hsl.s, hsl.l)
        ];
    } else if (mode === 'tetradic') {
        // Four hues at 90° intervals
        colors = [
            baseHex,
            hslToHex((hsl.h + 90) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 180) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 270) % 360, hsl.s, hsl.l),
            hslToHex((hsl.h + 45) % 360, hsl.s, Math.min(95, hsl.l + 10))
        ];
    } else if (mode === 'monochromatic') {
        const l = hsl.l;
        const step = (offset, sDelta = 0) => hslToHex(
            hsl.h,
            Math.max(8, Math.min(100, hsl.s + sDelta)),
            Math.max(8, Math.min(94, l + offset))
        );
        colors = [
            step(-28, 6),
            step(-14, 3),
            baseHex,
            step(14, -4),
            step(28, -8),
        ];
    } else if (mode === 'tints') {
        colors = [
            mixHex(baseHex, '#121110', 0.45),
            mixHex(baseHex, '#121110', 0.2),
            baseHex,
            mixHex(baseHex, '#ffffff', 0.35),
            mixHex(baseHex, '#ffffff', 0.68),
        ];
    }

    // Ensure all adjacent generated swatches have distinct hex values
    for (let i = 0; i < colors.length - 1; i++) {
        if (colors[i].toLowerCase() === colors[i + 1].toLowerCase()) {
            const targetIdx = (colors[i].toLowerCase() === baseHex.toLowerCase()) ? i + 1 : i;
            const parsed = hexToHsl(colors[targetIdx]);
            const nudgedL = parsed.l > 50 ? Math.max(0, parsed.l - 4) : Math.min(100, parsed.l + 4);
            const nudged = hslToHex(parsed.h, parsed.s, nudgedL);
            if (nudged.toLowerCase() !== (targetIdx === i ? colors[i + 1] : colors[i]).toLowerCase()) {
                colors[targetIdx] = nudged;
            } else {
                const val = parseInt(colors[targetIdx].slice(1), 16);
                colors[targetIdx] = '#' + (val > 0 ? (val - 0x010101) : 0x010101).toString(16).padStart(6, '0');
            }
        }
    }

    // Apply locked colors — locked slots keep their existing value
    if (Array.isArray(lockedColors) && lockedColors.length) {
        lockedColors.forEach((lockedHex, i) => {
            if (typeof lockedHex === 'string' && lockedHex && i < colors.length) colors[i] = lockedHex;
        });
    }

    return colors;
}

export function getContrastTextColor(hex) {
    if (typeof hex !== 'string' || !hex) return '#000000';
    let clean = hex.replace('#', '').trim();
    if (clean.length === 3) {
        clean = clean.split('').map(c => c + c).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#000000';
    const r = parseInt(clean.substring(0, 2), 16) / 255;
    const g = parseInt(clean.substring(2, 4), 16) / 255;
    const b = parseInt(clean.substring(4, 6), 16) / 255;

    const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const L = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

    const contrastWhite = 1.05 / (L + 0.05);
    const contrastBlack = (L + 0.05) / 0.05;

    return contrastBlack >= contrastWhite ? '#000000' : '#ffffff';
}

export function moodflowHexToRgb(hex) {
    if (typeof hex !== 'string' || !hex) return [0, 0, 0];
    const clean = hex.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
    const n = parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
