/**
 * Unified 8-Handle Transform Gizmo System (Scale, Edge Stretch, Rotate Dial & Telemetry)
 * Provides zoom-invariant geometry, generous touch hit areas, rotated SVG cursors,
 * and crisp double-contrast vector rendering for all transformable canvas items.
 */

export const NON_TRANSFORMABLE_TYPES = new Set([
    'arrow',
    'measure',
    'stroke',
    'reroute',
    'connector',
    'moodtone',
    'genNode',
    'textList',
]);

const DEFAULT_ACCENT = '#D4A359';
const ACCENT_HOVER = '#E2B670';
const COBALT_ACTIVE = '#2589BD';
const GRAPHITE_DARK = '#121110';
const CARD_DARK = '#181512';
const SMOKE_WHITE = '#F4F1EA';
const MONO_FONT = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const _cursorCache = new Map();

export function isItemTransformable(item) {
    return Boolean(item && !item.isPinned && !NON_TRANSFORMABLE_TYPES.has(item.type));
}

export function isItemScalable(item) {
    return isItemTransformable(item) && item.type !== 'comment' && item.type !== 'link';
}

export function isItemRotatable(item) {
    return isItemTransformable(item) && item.type !== 'video';
}

export function shouldShowTransformEdgeHandles(item, activeGizmo = null, freeScaleMode = false, editingCropItem = null) {
    if (!isItemScalable(item)) return false;
    if (editingCropItem && editingCropItem === item) return false;
    if (activeGizmo === 'rotate') return false;
    if (item.type === 'image') {
        return Boolean(activeGizmo === 'scale' || freeScaleMode);
    }
    return true;
}

export function worldToFrameLocal(worldPos, frame) {
    const dx = worldPos.x - frame.cx;
    const dy = worldPos.y - frame.cy;
    const cos = Math.cos(-(frame.rot || 0));
    const sin = Math.sin(-(frame.rot || 0));
    return {
        x: dx * cos - dy * sin,
        y: dx * sin + dy * cos,
    };
}

export function frameLocalToWorld(localPos, frame) {
    const cos = Math.cos(frame.rot || 0);
    const sin = Math.sin(frame.rot || 0);
    return {
        x: frame.cx + localPos.x * cos - localPos.y * sin,
        y: frame.cy + localPos.x * sin + localPos.y * cos,
    };
}

export function getTransformHandles(item, frame, zoom = 1, opts = {}) {
    const safeZoom = Math.max(0.05, Number(zoom) || 1);
    const activeGizmo = opts.activeGizmo ?? null;
    const freeScaleMode = Boolean(opts.freeScaleMode);
    const editingCropItem = opts.editingCropItem ?? null;
    const isTouch = Boolean(opts.isTouch);

    if (!isItemTransformable(item) || !frame || (editingCropItem && editingCropItem === item)) {
        return { corners: [], edges: [], rotateTop: null, rotateZones: [], legacyRotate: null };
    }

    const left = frame.left;
    const right = frame.right;
    const top = frame.top;
    const bottom = frame.bottom;
    const midX = (left + right) / 2;
    const midY = (top + bottom) / 2;
    const screenW = Math.abs(frame.width) * safeZoom;
    const screenH = Math.abs(frame.height) * safeZoom;

    const corners = [];
    if (isItemScalable(item) && activeGizmo !== 'rotate') {
        corners.push(
            {
                kind: 'scale',
                handle: 'nw',
                dirX: -1,
                dirY: -1,
                axis: 'both',
                cursorAngleDeg: 135,
                x: left,
                y: top,
                anchorLocal: { x: left, y: top },
                pivotLocal: { x: right, y: bottom },
            },
            {
                kind: 'scale',
                handle: 'ne',
                dirX: 1,
                dirY: -1,
                axis: 'both',
                cursorAngleDeg: 45,
                x: right,
                y: top,
                anchorLocal: { x: right, y: top },
                pivotLocal: { x: left, y: bottom },
            },
            {
                kind: 'scale',
                handle: 'se',
                dirX: 1,
                dirY: 1,
                axis: 'both',
                cursorAngleDeg: 135,
                x: right,
                y: bottom,
                anchorLocal: { x: right, y: bottom },
                pivotLocal: { x: left, y: top },
            },
            {
                kind: 'scale',
                handle: 'sw',
                dirX: -1,
                dirY: 1,
                axis: 'both',
                cursorAngleDeg: 45,
                x: left,
                y: bottom,
                anchorLocal: { x: left, y: bottom },
                pivotLocal: { x: right, y: top },
            }
        );
    }

    const edges = [];
    if (shouldShowTransformEdgeHandles(item, activeGizmo, freeScaleMode, editingCropItem)) {
        const minSpan = activeGizmo === 'scale' ? 24 : 44;
        if (screenW >= minSpan) {
            edges.push(
                {
                    kind: 'scale',
                    handle: 'n',
                    dirX: 0,
                    dirY: -1,
                    axis: 'y',
                    cursorAngleDeg: 0,
                    x: midX,
                    y: top,
                    anchorLocal: { x: midX, y: top },
                    pivotLocal: { x: midX, y: bottom },
                },
                {
                    kind: 'scale',
                    handle: 's',
                    dirX: 0,
                    dirY: 1,
                    axis: 'y',
                    cursorAngleDeg: 0,
                    x: midX,
                    y: bottom,
                    anchorLocal: { x: midX, y: bottom },
                    pivotLocal: { x: midX, y: top },
                }
            );
        }
        if (screenH >= minSpan) {
            edges.push(
                {
                    kind: 'scale',
                    handle: 'e',
                    dirX: 1,
                    dirY: 0,
                    axis: 'x',
                    cursorAngleDeg: 90,
                    x: right,
                    y: midY,
                    anchorLocal: { x: right, y: midY },
                    pivotLocal: { x: left, y: midY },
                },
                {
                    kind: 'scale',
                    handle: 'w',
                    dirX: -1,
                    dirY: 0,
                    axis: 'x',
                    cursorAngleDeg: 90,
                    x: left,
                    y: midY,
                    anchorLocal: { x: left, y: midY },
                    pivotLocal: { x: right, y: midY },
                }
            );
        }
    }

    let rotateTop = null;
    const rotateZones = [];
    let legacyRotate = null;
    if (isItemRotatable(item) && activeGizmo !== 'scale') {
        const stemLen = isTouch ? 34 : 26;
        const topY = top - stemLen / safeZoom;
        rotateTop = {
            kind: 'rotate',
            handle: 'rotate-top',
            dirX: 0,
            dirY: 0,
            axis: 'rotate',
            cursorAngleDeg: 0,
            x: midX,
            y: topY,
            anchorLocal: { x: midX, y: topY },
            pivotLocal: { x: midX, y: midY },
        };
        if (!isTouch || activeGizmo === 'rotate') {
            rotateZones.push(
                { kind: 'rotate', handle: 'rotate-nw', dirX: 0, dirY: 0, axis: 'rotate', cursorAngleDeg: 315, x: left, y: top, anchorLocal: { x: left, y: top }, pivotLocal: { x: midX, y: midY } },
                { kind: 'rotate', handle: 'rotate-ne', dirX: 0, dirY: 0, axis: 'rotate', cursorAngleDeg: 45, x: right, y: top, anchorLocal: { x: right, y: top }, pivotLocal: { x: midX, y: midY } },
                { kind: 'rotate', handle: 'rotate-se', dirX: 0, dirY: 0, axis: 'rotate', cursorAngleDeg: 135, x: right, y: bottom, anchorLocal: { x: right, y: bottom }, pivotLocal: { x: midX, y: midY } },
                { kind: 'rotate', handle: 'rotate-sw', dirX: 0, dirY: 0, axis: 'rotate', cursorAngleDeg: 225, x: left, y: bottom, anchorLocal: { x: left, y: bottom }, pivotLocal: { x: midX, y: midY } }
            );
        }
        if (activeGizmo === 'rotate') {
            const lx = right;
            const ly = top - 20 / safeZoom;
            legacyRotate = {
                kind: 'rotate',
                handle: 'rotate-legacy',
                dirX: 0,
                dirY: 0,
                axis: 'rotate',
                cursorAngleDeg: 45,
                x: lx,
                y: ly,
                anchorLocal: { x: lx, y: ly },
                pivotLocal: { x: midX, y: midY },
            };
        }
    }

    return { corners, edges, rotateTop, rotateZones, legacyRotate };
}

export function hitTestTransformGizmo(worldPos, item, frame, zoom = 1, opts = {}) {
    if (!worldPos || !Number.isFinite(worldPos.x) || !Number.isFinite(worldPos.y)) return null;
    if (!isItemTransformable(item) || !frame) return null;

    const safeZoom = Math.max(0.05, Number(zoom) || 1);
    const isTouch = Boolean(opts.isTouch);
    const handles = getTransformHandles(item, frame, safeZoom, opts);
    const local = worldToFrameLocal(worldPos, frame);
    const lx = local.x;
    const ly = local.y;

    const cornerHitR = (isTouch ? 24 : 13) / safeZoom;
    const rotateHitR = (isTouch ? 24 : 13) / safeZoom;
    const edgeHalfLen = (isTouch ? 24 : 16) / safeZoom;
    const edgeHalfThick = (isTouch ? 18 : 9) / safeZoom;
    const extRotateR = (isTouch ? 36 : 32) / safeZoom;

    // 1. Top rotation knob (highest priority)
    if (handles.rotateTop) {
        const d = Math.hypot(lx - handles.rotateTop.x, ly - handles.rotateTop.y);
        if (d <= rotateHitR) return handles.rotateTop;
    }

    // Legacy explicit rotate hotspot when activeGizmo === 'rotate'
    if (handles.legacyRotate) {
        const d = Math.hypot(lx - handles.legacyRotate.x, ly - handles.legacyRotate.y);
        if (d <= (16 / safeZoom)) return handles.legacyRotate;
    }

    // 2. Corners (closest wins; tie-break prioritizes se, nw, ne, sw)
    if (handles.corners.length > 0) {
        const priority = { se: 0, nw: 1, ne: 2, sw: 3 };
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < handles.corners.length; i++) {
            const c = handles.corners[i];
            const d = Math.hypot(lx - c.x, ly - c.y);
            if (d <= cornerHitR) {
                if (d < bestDist - 1e-4 || (Math.abs(d - bestDist) <= 1e-4 && (priority[c.handle] ?? 9) < (priority[best?.handle] ?? 9))) {
                    best = c;
                    bestDist = d;
                }
            }
        }
        if (best) return best;
    }

    // 3. Edges (closest wins)
    if (handles.edges.length > 0) {
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < handles.edges.length; i++) {
            const ed = handles.edges[i];
            const isHoriz = ed.axis === 'y'; // n or s bar stretches along Y
            const dx = Math.abs(lx - ed.x);
            const dy = Math.abs(ly - ed.y);
            const hit = isHoriz
                ? (dx <= edgeHalfLen && dy <= edgeHalfThick)
                : (dy <= edgeHalfLen && dx <= edgeHalfThick);
            if (hit) {
                const d = isHoriz ? dy : dx;
                if (d < bestDist) {
                    best = ed;
                    bestDist = d;
                }
            }
        }
        if (best) return best;
    }

    // 4. Exterior corner rotation zones (strictly outside box, with FP epsilon for rotated frames)
    const outEps = 1e-4;
    const isOutside = lx < frame.left - outEps || lx > frame.right + outEps || ly < frame.top - outEps || ly > frame.bottom + outEps;
    if (isOutside && handles.rotateZones.length > 0) {
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < handles.rotateZones.length; i++) {
            const rz = handles.rotateZones[i];
            const d = Math.hypot(lx - rz.x, ly - rz.y);
            if (d <= extRotateR && (opts.activeGizmo === 'rotate' || d > cornerHitR)) {
                if (d < bestDist) {
                    best = rz;
                    bestDist = d;
                }
            }
        }
        if (best) return best;
    }

    return null;
}

export function getTransformCursor(hit, itemRotation = 0, scaleX = 1, scaleY = 1) {
    if (!hit) return 'default';
    const rotDeg = ((Number(itemRotation) || 0) * 180) / Math.PI;
    const baseDeg = Number(hit.cursorAngleDeg) || 0;
    const sx = (Number(scaleX) || 1) < 0 ? -1 : 1;
    const sy = (Number(scaleY) || 1) < 0 ? -1 : 1;
    const effAngle = hit.kind === 'rotate'
        ? (((baseDeg + rotDeg) % 360) + 360) % 360
        : (((baseDeg + rotDeg) % 180) + 180) % 180;
    const qDeg = Math.round(effAngle / 5) * 5;
    const key = `${hit.kind}|${qDeg}|${sx}|${sy}`;

    if (_cursorCache.has(key)) return _cursorCache.get(key);

    let fallback = 'default';
    if (hit.kind === 'rotate') {
        fallback = 'grab';
    } else if (qDeg >= 22.5 && qDeg < 67.5) {
        fallback = 'nesw-resize';
    } else if (qDeg >= 67.5 && qDeg < 112.5) {
        fallback = 'ew-resize';
    } else if (qDeg >= 112.5 && qDeg < 157.5) {
        fallback = 'nwse-resize';
    } else {
        fallback = 'ns-resize';
    }

    let svg = '';
    if (hit.kind === 'rotate') {
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">`
            + `<g transform="translate(12 12) rotate(${qDeg}) translate(-12 -12)">`
            + `<path d="M7.5 13.5a5.5 5.5 0 0 1 8.5-4.5l1.8-1.8V12h-4.8l1.6-1.6a3.5 3.5 0 0 0-5.1 3.1" fill="none" stroke="${GRAPHITE_DARK}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`
            + `<path d="M7.5 13.5a5.5 5.5 0 0 1 8.5-4.5l1.8-1.8V12h-4.8l1.6-1.6a3.5 3.5 0 0 0-5.1 3.1" fill="none" stroke="${SMOKE_WHITE}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`
            + `<circle cx="12" cy="12" r="1.4" fill="${DEFAULT_ACCENT}" stroke="${GRAPHITE_DARK}" stroke-width="0.9"/>`
            + `</g></svg>`;
    } else {
        svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">`
            + `<g transform="translate(12 12) rotate(${qDeg}) scale(${sx} ${sy}) translate(-12 -12)">`
            + `<path d="M12 4L8.2 8.2h2.5v7.6H8.2L12 20l3.8-4.2h-2.5V8.2h2.5z" fill="${SMOKE_WHITE}" stroke="${GRAPHITE_DARK}" stroke-width="1.6" stroke-linejoin="miter"/>`
            + `</g></svg>`;
    }

    const value = `url('data:image/svg+xml;utf8,${encodeURIComponent(svg)}') 12 12, ${fallback}`;
    if (_cursorCache.size > 160) _cursorCache.clear();
    _cursorCache.set(key, value);
    return value;
}

function _drawSquareHandle(ctx, x, y, size, zoom, strokeColor, fillColor) {
    const hs = size / 2;
    ctx.fillStyle = fillColor;
    ctx.fillRect(x - hs, y - hs, size, size);
    ctx.strokeStyle = GRAPHITE_DARK;
    ctx.lineWidth = 2.6 / zoom;
    ctx.strokeRect(x - hs, y - hs, size, size);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.4 / zoom;
    ctx.strokeRect(x - hs, y - hs, size, size);
}

function _drawEdgeBarHandle(ctx, x, y, horiz, len, thick, zoom, strokeColor, fillColor) {
    const w = horiz ? len : thick;
    const h = horiz ? thick : len;
    ctx.fillStyle = fillColor;
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = GRAPHITE_DARK;
    ctx.lineWidth = 2.4 / zoom;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.3 / zoom;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
}

function _drawRotateProtractor(ctx, frame, zoom, accent, telemetry, isRotating, rotateSnap15) {
    const midX = (frame.left + frame.right) / 2;
    const midY = (frame.top + frame.bottom) / 2;
    const diagHalf = Math.hypot(frame.width, frame.height) * 0.5;
    const ringR = Math.max(44 / zoom, Math.min(diagHalf + 18 / zoom, 220 / zoom));

    ctx.save();
    try {
        ctx.translate(midX, midY);

        // Swept sector while actively rotating
        if (isRotating && telemetry && telemetry.kind === 'rotate' && Number.isFinite(telemetry.startAngle) && Number.isFinite(telemetry.currentAngle)) {
            const delta = telemetry.currentAngle - telemetry.startAngle;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, ringR, -delta - Math.PI / 2, -Math.PI / 2, delta < 0);
            ctx.closePath();
            ctx.fillStyle = 'rgba(212, 163, 89, 0.14)';
            ctx.fill();
        }

        // Architectural hairline ring
        ctx.beginPath();
        ctx.arc(0, 0, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(18, 17, 16, 0.5)';
        ctx.lineWidth = 2.4 / zoom;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(0, 0, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = rotateSnap15 ? accent : 'rgba(212, 163, 89, 0.48)';
        ctx.lineWidth = 1 / zoom;
        ctx.stroke();

        // 24 ticks at 15-degree intervals; stronger cardinal ticks
        for (let i = 0; i < 24; i++) {
            const ang = (i * Math.PI) / 12;
            const isCardinal = i % 6 === 0;
            const tickLen = (isCardinal ? 9 : 4.5) / zoom;
            const inner = ringR - tickLen / 2;
            const outer = ringR + tickLen / 2;
            const c = Math.cos(ang);
            const s = Math.sin(ang);
            ctx.beginPath();
            ctx.moveTo(c * inner, s * inner);
            ctx.lineTo(c * outer, s * outer);
            ctx.strokeStyle = isCardinal ? accent : 'rgba(244, 241, 234, 0.28)';
            ctx.lineWidth = (isCardinal ? 1.5 : 1) / zoom;
            ctx.stroke();
        }
    } finally {
        ctx.restore();
    }
}

function _drawCenterCrosshair(ctx, x, y, zoom) {
    const r = 6 / zoom;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y + r);
    ctx.strokeStyle = GRAPHITE_DARK;
    ctx.lineWidth = 2.8 / zoom;
    ctx.stroke();

    ctx.strokeStyle = SMOKE_WHITE;
    ctx.lineWidth = 1.3 / zoom;
    ctx.stroke();
}

function _drawRotateGlyph(ctx, x, y, r, zoom, strokeColor) {
    ctx.save();
    try {
        ctx.translate(x, y);
        const ar = r * 0.56;
        ctx.beginPath();
        ctx.arc(0, 0, ar, -Math.PI * 0.85, Math.PI * 0.65);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = Math.max(1.1 / zoom, 0.9 / zoom);
        ctx.lineCap = 'round';
        ctx.stroke();

        // Arrowhead at end of arc
        const endA = Math.PI * 0.65;
        const ax = Math.cos(endA) * ar;
        const ay = Math.sin(endA) * ar;
        const tip = r * 0.28;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - tip * 0.35, ay - tip * 0.95);
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + tip * 0.85, ay - tip * 0.2);
        ctx.stroke();
    } finally {
        ctx.restore();
    }
}

function _drawTelemetryBadge(ctx, frame, zoom, telemetry, primaryAccent) {
    if (!telemetry) return;
    const isFreeScale = telemetry.kind === 'scale' && telemetry.free;
    const borderCol = isFreeScale ? COBALT_ACTIVE : primaryAccent;

    let mainText = '';
    let tagText = '';
    if (telemetry.kind === 'rotate') {
        mainText = `${telemetry.deg}°`;
        if (telemetry.snapped) tagText = 'SNAP';
    } else if (telemetry.kind === 'scale') {
        mainText = `${telemetry.width} × ${telemetry.height}`;
        const parts = [telemetry.free ? 'FREE' : 'LOCK'];
        if (telemetry.centered) parts.push('CENTER');
        tagText = parts.join(' · ');
    }
    if (!mainText) return;

    // Position badge unrotated below the bottommost corner of the rotated frame
    const cos = Math.cos(frame.rot || 0);
    const sin = Math.sin(frame.rot || 0);
    const localCorners = [
        [frame.left, frame.top],
        [frame.right, frame.top],
        [frame.right, frame.bottom],
        [frame.left, frame.bottom],
    ];
    let maxY = -Infinity;
    let avgX = 0;
    for (let i = 0; i < 4; i++) {
        const lx = localCorners[i][0];
        const ly = localCorners[i][1];
        const wx = frame.cx + lx * cos - ly * sin;
        const wy = frame.cy + lx * sin + ly * cos;
        avgX += wx;
        if (wy > maxY) maxY = wy;
    }
    avgX /= 4;

    ctx.save();
    try {
        // Draw in unrotated world space scaled inverse to zoom so text is always crisp 11px
        ctx.translate(avgX, maxY + 18 / zoom);
        ctx.scale(1 / zoom, 1 / zoom);

        ctx.font = `600 11px ${MONO_FONT}`;
        const mainW = ctx.measureText(mainText).width;
        ctx.font = `600 10px ${MONO_FONT}`;
        const tagW = tagText ? ctx.measureText(tagText).width : 0;
        const padX = 8;
        const gap = tagText ? 7 : 0;
        const boxW = Math.ceil(padX * 2 + mainW + gap + tagW);
        const boxH = 22;
        const bx = -boxW / 2;
        const by = 0;

        ctx.fillStyle = CARD_DARK;
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

        // Subtle 1px top architectural highlight
        ctx.fillStyle = 'rgba(244, 241, 234, 0.14)';
        ctx.fillRect(bx + 1, by + 1, boxW - 2, 1);

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `600 11px ${MONO_FONT}`;
        ctx.fillStyle = SMOKE_WHITE;
        ctx.fillText(mainText, bx + padX, by + boxH / 2 + 0.5);

        if (tagText) {
            ctx.font = `600 10px ${MONO_FONT}`;
            ctx.fillStyle = isFreeScale ? '#68B5E0' : primaryAccent;
            ctx.fillText(tagText, bx + padX + mainW + gap, by + boxH / 2 + 0.5);
        }
    } finally {
        ctx.restore();
    }
}

export function drawTransformGizmo(ctx, item, frame, opts = {}) {
    if (!ctx || !item || !frame) return;
    const zoom = Math.max(0.05, Number(opts.zoom) || 1);
    const accent = opts.accentColor || DEFAULT_ACCENT;
    const activeGizmo = opts.activeGizmo ?? null;
    const hoveredHandle = opts.hoveredHandle ?? null;
    const transformingGizmo = opts.transformingGizmo ?? null;
    const freeScaleMode = Boolean(opts.freeScaleMode);
    const rotateSnap15 = Boolean(opts.rotateSnap15);
    const isTouch = Boolean(opts.isTouch);
    const telemetry = opts.telemetry ?? null;
    const isTransforming = Boolean(opts.isTransforming);
    const showCropBars = Boolean(opts.showCropBars);
    const hoveredCropHandle = opts.hoveredCropHandle ?? null;

    const activeHandleName = (isTransforming && transformingGizmo?.handle) || hoveredHandle?.handle || '';
    const isRotating = isTransforming && transformingGizmo?.kind === 'rotate';
    const isScalingCornerProp = isTransforming && transformingGizmo?.kind === 'scale' && transformingGizmo.dirX !== 0 && transformingGizmo.dirY !== 0 && telemetry && !telemetry.free;
    const borderColor = freeScaleMode ? COBALT_ACTIVE : accent;
    const midX = (frame.left + frame.right) / 2;
    const midY = (frame.top + frame.bottom) / 2;

    ctx.save();
    try {
        ctx.translate(frame.cx, frame.cy);
        ctx.rotate(frame.rot || 0);

        // 1. Crisp double-contrast selection bounding frame (strict 0px square)
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(18, 17, 16, 0.55)';
        ctx.lineWidth = 3 / zoom;
        ctx.strokeRect(frame.left, frame.top, frame.width, frame.height);

        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1.5 / zoom;
        ctx.strokeRect(frame.left, frame.top, frame.width, frame.height);

        if (!isItemTransformable(item)) return;

        // 2. Proportional diagonal guide while scaling proportionally from a corner
        if (isScalingCornerProp) {
            const p = {
                x: transformingGizmo.dirX < 0 ? frame.right : frame.left,
                y: transformingGizmo.dirY < 0 ? frame.bottom : frame.top,
            };
            const a = {
                x: transformingGizmo.dirX < 0 ? frame.left : frame.right,
                y: transformingGizmo.dirY < 0 ? frame.top : frame.bottom,
            };
            ctx.save();
            ctx.setLineDash([4 / zoom, 4 / zoom]);
            ctx.strokeStyle = 'rgba(212, 163, 89, 0.5)';
            ctx.lineWidth = 1 / zoom;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(a.x, a.y);
            ctx.stroke();
            ctx.restore();
        }

        // 3. Protractor ring & crosshair in Rotate mode or active rotation
        if (activeGizmo === 'rotate' || isRotating) {
            _drawRotateProtractor(ctx, frame, zoom, accent, telemetry, isRotating, rotateSnap15);
            _drawCenterCrosshair(ctx, midX, midY, zoom);
        } else if (isTransforming && telemetry?.kind === 'scale' && telemetry.centered) {
            _drawCenterCrosshair(ctx, midX, midY, zoom);
        }

        const handles = getTransformHandles(item, frame, zoom, {
            activeGizmo,
            freeScaleMode,
            isTouch,
        });

        // 4. Image Clip Mask 2.0 direct side-crop bars (harmonized v1.3 styling)
        if (showCropBars && !isTransforming) {
            const hw = frame.width / 2;
            const hh = frame.height / 2;
            if (hw >= 8 && hh >= 8) {
                const barHalfW = Math.max(8 / zoom, Math.min(24 / zoom, hw * 0.45));
                const barHalfH = Math.max(8 / zoom, Math.min(24 / zoom, hh * 0.45));
                const thick = (isTouch ? 6.5 : 4.5) / zoom;
                const bars = [
                    { id: 'n', x: -barHalfW, y: frame.top - thick / 2, w: barHalfW * 2, h: thick, horiz: true },
                    { id: 's', x: -barHalfW, y: frame.bottom - thick / 2, w: barHalfW * 2, h: thick, horiz: true },
                    { id: 'w', x: frame.left - thick / 2, y: -barHalfH, w: thick, h: barHalfH * 2, horiz: false },
                    { id: 'e', x: frame.right - thick / 2, y: -barHalfH, w: thick, h: barHalfH * 2, horiz: false },
                ];
                for (let i = 0; i < bars.length; i++) {
                    const b = bars[i];
                    const isHov = hoveredCropHandle === b.id;
                    ctx.fillStyle = isHov ? accent : SMOKE_WHITE;
                    ctx.fillRect(b.x, b.y, b.w, b.h);
                    ctx.strokeStyle = CARD_DARK;
                    ctx.lineWidth = 1.4 / zoom;
                    ctx.strokeRect(b.x, b.y, b.w, b.h);
                    // Subtle center tick inside crop bar to distinguish from free-scale bars
                    ctx.fillStyle = CARD_DARK;
                    if (b.horiz) ctx.fillRect(b.x + b.w / 2 - 1 / zoom, b.y + thick * 0.25, 2 / zoom, thick * 0.5);
                    else ctx.fillRect(b.x + thick * 0.25, b.y + b.h / 2 - 1 / zoom, thick * 0.5, 2 / zoom);
                }
            }
        }

        // 5. Edge stretch bars (0px strict rectangle)
        const edgeLen = (isTouch ? 24 : 16) / zoom;
        const edgeThick = (isTouch ? 7 : 4.5) / zoom;
        for (let i = 0; i < handles.edges.length; i++) {
            const ed = handles.edges[i];
            const isAct = activeHandleName === ed.handle;
            const useCobalt = isAct || freeScaleMode;
            const strokeCol = useCobalt ? COBALT_ACTIVE : accent;
            const fillCol = isAct ? (freeScaleMode ? COBALT_ACTIVE : ACCENT_HOVER) : SMOKE_WHITE;
            const len = isAct ? edgeLen + 2 / zoom : edgeLen;
            const thick = isAct ? edgeThick + 1 / zoom : edgeThick;
            _drawEdgeBarHandle(ctx, ed.x, ed.y, ed.axis === 'y', len, thick, zoom, strokeCol, fillCol);
        }

        // 6. Corner scale handles (0px strict squares)
        const baseCornerSize = (isTouch ? 12 : 8.5) / zoom;
        for (let i = 0; i < handles.corners.length; i++) {
            const c = handles.corners[i];
            const isAct = activeHandleName === c.handle;
            const strokeCol = freeScaleMode ? COBALT_ACTIVE : (isAct ? ACCENT_HOVER : accent);
            const fillCol = isAct ? (freeScaleMode ? COBALT_ACTIVE : ACCENT_HOVER) : SMOKE_WHITE;
            const size = isAct ? baseCornerSize + 2 / zoom : baseCornerSize;
            _drawSquareHandle(ctx, c.x, c.y, size, zoom, strokeCol, fillCol);
        }

        // 7. Top-center dedicated Rotation knob (circular dial)
        if (handles.rotateTop) {
            const rt = handles.rotateTop;
            const isAct = activeHandleName === 'rotate-top' || isRotating || (hoveredHandle && hoveredHandle.kind === 'rotate');
            const knobR = (isTouch ? 11 : 7) / zoom + (isAct ? 1.5 / zoom : 0);

            // Vertical stem
            ctx.beginPath();
            ctx.moveTo(midX, frame.top);
            ctx.lineTo(midX, rt.y + knobR);
            ctx.strokeStyle = 'rgba(18, 17, 16, 0.55)';
            ctx.lineWidth = 2.8 / zoom;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(midX, frame.top);
            ctx.lineTo(midX, rt.y + knobR);
            ctx.strokeStyle = isAct ? ACCENT_HOVER : accent;
            ctx.lineWidth = 1.4 / zoom;
            ctx.stroke();

            // Outer contrast halo + mineral dial core
            ctx.beginPath();
            ctx.arc(rt.x, rt.y, knobR, 0, Math.PI * 2);
            ctx.fillStyle = isAct ? accent : CARD_DARK;
            ctx.fill();
            ctx.strokeStyle = GRAPHITE_DARK;
            ctx.lineWidth = 2.6 / zoom;
            ctx.stroke();
            ctx.strokeStyle = isAct ? SMOKE_WHITE : accent;
            ctx.lineWidth = 1.4 / zoom;
            ctx.stroke();

            _drawRotateGlyph(ctx, rt.x, rt.y, knobR, zoom, isAct ? GRAPHITE_DARK : SMOKE_WHITE);
        }
    } finally {
        ctx.restore();
    }

    // 8. Unrotated JetBrains Mono telemetry HUD during active transform
    if (isTransforming && telemetry) {
        _drawTelemetryBadge(ctx, frame, zoom, telemetry, accent);
    }
}
