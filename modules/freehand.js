// Layer 1 (Rank R10) — Velocity-Sensitive Calligraphic Freehand Engine & Path Cache (0 Imports)

export const DEFAULT_STROKE_WIDTH = 6;

const _strokeCache = new WeakMap();

export function sanitizeStrokePoints(points) {
    if (!Array.isArray(points)) return [];
    const out = [];
    for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        if (!pt || typeof pt !== 'object') continue;
        const x = Number(pt.x);
        const y = Number(pt.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const t = Number(pt.t);
        const p = Number(pt.p);
        out.push({
            x,
            y,
            t: Number.isFinite(t) ? t : null,
            p: Number.isFinite(p) ? p : null,
        });
    }
    return out;
}

function _circlePolygon(cx, cy, r, segments = 12) {
    const out = [];
    for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return out;
}

function _clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

export function getCalligraphicOutline(rawPoints, options = {}) {
    const pts = sanitizeStrokePoints(rawPoints);
    if (pts.length === 0) return [];

    const size = Math.max(0.75, Number(options.size) || DEFAULT_STROKE_WIDTH);
    const thinning = options.thinning !== undefined ? Number(options.thinning) : 0.55;
    const streamline = options.streamline !== undefined ? Number(options.streamline) : 0.45;
    const taperStart = options.taperStart !== undefined ? Number(options.taperStart) : 18;
    const taperEnd = options.taperEnd !== undefined ? Number(options.taperEnd) : 22;
    const simulatePressure = options.simulatePressure !== false;

    if (pts.length === 1) {
        return _circlePolygon(pts[0].x, pts[0].y, size * 0.5, 12);
    }

    // 1. Streamline EMA smoothing while keeping endpoints exact
    const streamed = [{ x: pts[0].x, y: pts[0].y, t: pts[0].t, p: pts[0].p }];
    const k = 1 - _clamp(streamline, 0, 0.85);
    for (let i = 1; i < pts.length; i++) {
        const prev = streamed[i - 1];
        const cur = pts[i];
        if (i === pts.length - 1) {
            streamed.push({ x: cur.x, y: cur.y, t: cur.t, p: cur.p });
        } else {
            streamed.push({
                x: prev.x + (cur.x - prev.x) * k,
                y: prev.y + (cur.y - prev.y) * k,
                t: cur.t,
                p: cur.p,
            });
        }
    }

    // 2. Cumulative arc length & velocity-sensitive pressure
    const n = streamed.length;
    const dists = new Float64Array(n);
    const pressures = new Float64Array(n);
    let totalLen = 0;
    let smoothedSpeed = 0;

    for (let i = 0; i < n; i++) {
        const cur = streamed[i];
        let segDist = 0;
        let speedNorm = 0;
        if (i > 0) {
            const prev = streamed[i - 1];
            segDist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
            totalLen += segDist;
            if (cur.t != null && prev.t != null) {
                const dt = _clamp(cur.t - prev.t, 4, 60);
                const vel = segDist / dt; // world px per ms
                speedNorm = _clamp(vel / 2.2, 0, 1);
            } else {
                speedNorm = _clamp(segDist / Math.max(18, size * 4), 0, 1);
            }
            smoothedSpeed = smoothedSpeed * 0.65 + speedNorm * 0.35;
        }
        dists[i] = totalLen;

        const hasHardwarePressure = cur.p != null && cur.p > 0 && Math.abs(cur.p - 0.5) > 1e-3;
        if (hasHardwarePressure) {
            pressures[i] = _clamp(cur.p, 0.12, 1.0);
        } else if (simulatePressure) {
            pressures[i] = _clamp(1 - smoothedSpeed * 0.78, 0.16, 1.0);
        } else {
            pressures[i] = 0.65;
        }
    }

    if (totalLen < 0.5) {
        return _circlePolygon(streamed[0].x, streamed[0].y, size * 0.5, 12);
    }

    // Smooth pressure profile cleanly along neighbors
    const smoothP = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const pPrev = pressures[Math.max(0, i - 1)];
        const pCur = pressures[i];
        const pNext = pressures[Math.min(n - 1, i + 1)];
        smoothP[i] = (pPrev + pCur * 2 + pNext) * 0.25;
    }

    // 3. Radius per point with smooth start/end tapers + tangent normals
    const effTaperStart = Math.min(taperStart, totalLen * 0.35);
    const effTaperEnd = Math.min(taperEnd, totalLen * 0.35);
    const leftPts = [];
    const rightPts = [];
    const normals = [];
    const radii = new Float64Array(n);

    for (let i = 0; i < n; i++) {
        const cur = streamed[i];
        const prev = streamed[Math.max(0, i - 1)];
        const next = streamed[Math.min(n - 1, i + 1)];
        let tx = next.x - prev.x;
        let ty = next.y - prev.y;
        const tLen = Math.hypot(tx, ty);
        if (tLen > 1e-5) {
            tx /= tLen;
            ty /= tLen;
        } else {
            tx = 1;
            ty = 0;
        }
        const nx = -ty;
        const ny = tx;
        normals.push({ tx, ty, nx, ny });

        const d = dists[i];
        const rem = totalLen - d;
        let tStartFactor = 1;
        if (effTaperStart > 0 && d < effTaperStart) {
            const u = _clamp(d / effTaperStart, 0, 1);
            const ease = 1 - Math.pow(1 - u, 2);
            tStartFactor = 0.22 + 0.78 * ease;
        }
        let tEndFactor = 1;
        if (effTaperEnd > 0 && rem < effTaperEnd) {
            const u = _clamp(rem / effTaperEnd, 0, 1);
            const ease = 1 - Math.pow(1 - u, 2);
            tEndFactor = 0.22 + 0.78 * ease;
        }

        const rBase = (size * 0.5) * (1 - thinning * (0.5 - smoothP[i]));
        const r = Math.max(0.22, rBase * Math.min(tStartFactor, tEndFactor));
        radii[i] = r;

        leftPts.push([cur.x + nx * r, cur.y + ny * r]);
        rightPts.push([cur.x - nx * r, cur.y - ny * r]);
    }

    // 4. Semicircular start & end caps
    const outline = [];
    const startCenter = streamed[0];
    const startNorm = normals[0];
    const startR = radii[0];
    const startBaseAngle = Math.atan2(-startNorm.ny, -startNorm.nx);
    for (let s = 1; s <= 4; s++) {
        const a = startBaseAngle + (s / 5) * Math.PI;
        outline.push([startCenter.x + Math.cos(a) * startR, startCenter.y + Math.sin(a) * startR]);
    }

    for (let i = 0; i < leftPts.length; i++) {
        outline.push(leftPts[i]);
    }

    const endCenter = streamed[n - 1];
    const endNorm = normals[n - 1];
    const endR = radii[n - 1];
    const endBaseAngle = Math.atan2(endNorm.ny, endNorm.nx);
    for (let s = 1; s <= 4; s++) {
        const a = endBaseAngle + (s / 5) * Math.PI;
        outline.push([endCenter.x + Math.cos(a) * endR, endCenter.y + Math.sin(a) * endR]);
    }

    for (let i = rightPts.length - 1; i >= 0; i--) {
        outline.push(rightPts[i]);
    }

    return outline;
}

export function outlineToSvgPath(outline) {
    if (!Array.isArray(outline) || outline.length < 3) return '';
    const r2 = (v) => Math.round(v * 100) / 100;
    const len = outline.length;
    const parts = [];
    const firstMidX = r2((outline[len - 1][0] + outline[0][0]) / 2);
    const firstMidY = r2((outline[len - 1][1] + outline[0][1]) / 2);
    parts.push(`M${firstMidX},${firstMidY}`);

    for (let i = 0; i < len; i++) {
        const p0 = outline[i];
        const p1 = outline[(i + 1) % len];
        const mx = r2((p0[0] + p1[0]) / 2);
        const my = r2((p0[1] + p1[1]) / 2);
        parts.push(`Q${r2(p0[0])},${r2(p0[1])} ${mx},${my}`);
    }
    parts.push('Z');
    return parts.join('');
}

export function getStrokePathData(item) {
    if (!item || !Array.isArray(item.points)) {
        return { svgPath: '', path2D: null, outline: [], radius: DEFAULT_STROKE_WIDTH * 0.5 };
    }
    const len = item.points.length;
    const strokeWidth = Math.max(0.75, Number(item.strokeWidth) || DEFAULT_STROKE_WIDTH);
    const strokeStyle = item.strokeStyle || 'calligraphic';
    const first = len > 0 ? item.points[0] : null;
    const last = len > 0 ? item.points[len - 1] : null;
    const fx = first && typeof first === 'object' ? Number(first.x) : NaN;
    const fy = first && typeof first === 'object' ? Number(first.y) : NaN;
    const lx = last && typeof last === 'object' ? Number(last.x) : NaN;
    const ly = last && typeof last === 'object' ? Number(last.y) : NaN;

    const cached = _strokeCache.get(item);
    if (
        cached &&
        cached.len === len &&
        cached.strokeWidth === strokeWidth &&
        cached.strokeStyle === strokeStyle &&
        cached.fx === fx &&
        cached.fy === fy &&
        cached.lx === lx &&
        cached.ly === ly
    ) {
        return cached.data;
    }

    const outline = getCalligraphicOutline(item.points, { size: strokeWidth });
    const svgPath = outlineToSvgPath(outline);
    const path2D = (typeof Path2D !== 'undefined' && svgPath) ? new Path2D(svgPath) : null;
    const data = {
        svgPath,
        path2D,
        outline,
        radius: strokeWidth * 0.5,
    };

    _strokeCache.set(item, {
        len,
        strokeWidth,
        strokeStyle,
        fx,
        fy,
        lx,
        ly,
        data,
    });
    return data;
}
