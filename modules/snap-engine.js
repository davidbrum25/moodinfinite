// Layer 1 (Rank R10) — Pure Geometry Smart Snap & Gap Alignment Engine (0 Imports)

export const SNAP_THRESHOLD_SCREEN_PX = 8;
export const SNAP_RELEASE_SCREEN_PX = 11;

export function collectSnapTargets(candidates, excludeSet, getBoxFn) {
    const out = [];
    if (!Array.isArray(candidates) || typeof getBoxFn !== 'function') return out;
    for (let i = 0; i < candidates.length; i++) {
        const it = candidates[i];
        if (!it || (excludeSet && excludeSet.has(it))) continue;
        if (it.layerHidden || it.isHidden) continue;
        if (it.type === 'connector' || it.type === 'reroute' || it.type === 'stroke') continue;
        const b = getBoxFn(it);
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
        const w = Math.max(0, Number.isFinite(b.width) ? b.width : 0);
        const h = Math.max(0, Number.isFinite(b.height) ? b.height : 0);
        if (w < 1 && h < 1) continue;
        out.push({
            id: it.id,
            left: b.x,
            cx: b.x + w / 2,
            right: b.x + w,
            top: b.y,
            cy: b.y + h / 2,
            bottom: b.y + h,
            width: w,
            height: h,
        });
    }
    return out;
}

function _axisEdgeMatches(movingAnchors, movingCrossMin, movingCrossMax, targets, axis, thresh, releaseThresh, prevPos) {
    let bestDelta = 0;
    let bestAbs = Infinity;
    let bestPos = NaN;
    let matchedAny = false;

    for (let ti = 0; ti < targets.length; ti++) {
        const t = targets[ti];
        const tAnchors = axis === 'x' ? [t.left, t.cx, t.right] : [t.top, t.cy, t.bottom];
        for (let ai = 0; ai < movingAnchors.length; ai++) {
            const ma = movingAnchors[ai];
            for (let bi = 0; bi < tAnchors.length; bi++) {
                const ta = tAnchors[bi];
                const rawDelta = ta - ma;
                const absDelta = Math.abs(rawDelta);
                const limit = (Number.isFinite(prevPos) && Math.abs(ta - prevPos) < 1e-3) ? releaseThresh : thresh;
                if (absDelta <= limit && absDelta < bestAbs - 1e-6) {
                    bestAbs = absDelta;
                    bestDelta = rawDelta;
                    bestPos = ta;
                    matchedAny = true;
                }
            }
        }
    }

    if (!matchedAny) return null;

    let minCross = movingCrossMin;
    let maxCross = movingCrossMax;
    const points = [
        axis === 'x'
            ? { x: bestPos, y: (movingCrossMin + movingCrossMax) / 2 }
            : { x: (movingCrossMin + movingCrossMax) / 2, y: bestPos },
    ];

    const eps = Math.max(0.25, thresh * 0.08);
    for (let ti = 0; ti < targets.length; ti++) {
        const t = targets[ti];
        const tAnchors = axis === 'x' ? [t.left, t.cx, t.right] : [t.top, t.cy, t.bottom];
        let hits = false;
        for (let bi = 0; bi < tAnchors.length; bi++) {
            if (Math.abs(tAnchors[bi] - bestPos) <= eps) {
                hits = true;
                break;
            }
        }
        if (!hits) continue;
        if (axis === 'x') {
            minCross = Math.min(minCross, t.top);
            maxCross = Math.max(maxCross, t.bottom);
            points.push({ x: bestPos, y: t.cy });
        } else {
            minCross = Math.min(minCross, t.left);
            maxCross = Math.max(maxCross, t.right);
            points.push({ x: t.cx, y: bestPos });
        }
    }

    return {
        delta: bestDelta,
        pos: bestPos,
        guide: {
            type: 'line',
            axis,
            pos: bestPos,
            start: minCross,
            end: maxCross,
            points,
        },
    };
}

function _computeAxisGapSnap(movingStart, movingSize, movingCrossStart, movingCrossEnd, targets, axis, thresh) {
    const overlap = [];
    for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const crossA = axis === 'x' ? t.top : t.left;
        const crossB = axis === 'x' ? t.bottom : t.right;
        if (crossB > movingCrossStart && crossA < movingCrossEnd) {
            overlap.push(t);
        }
    }
    if (overlap.length < 2) return null;

    const movingEnd = movingStart + movingSize;
    const startKey = axis === 'x' ? 'left' : 'top';
    const endKey = axis === 'x' ? 'right' : 'bottom';
    const crossMidKey = axis === 'x' ? 'cy' : 'cx';

    let leftNeighbor = null;
    let rightNeighbor = null;
    const beforeList = [];
    const afterList = [];

    for (let i = 0; i < overlap.length; i++) {
        const t = overlap[i];
        if (t[endKey] <= movingStart + thresh) {
            beforeList.push(t);
            if (!leftNeighbor || t[endKey] > leftNeighbor[endKey]) leftNeighbor = t;
        }
        if (t[startKey] >= movingEnd - thresh) {
            afterList.push(t);
            if (!rightNeighbor || t[startKey] < rightNeighbor[startKey]) rightNeighbor = t;
        }
    }

    // Case 1: Centered cleanly between left & right neighbors
    if (leftNeighbor && rightNeighbor && leftNeighbor !== rightNeighbor) {
        const totalAvail = rightNeighbor[startKey] - leftNeighbor[endKey] - movingSize;
        if (totalAvail >= 8) {
            const equalGap = totalAvail / 2;
            const desiredStart = leftNeighbor[endKey] + equalGap;
            const delta = desiredStart - movingStart;
            if (Math.abs(delta) <= thresh) {
                const crossPos = (movingCrossStart + movingCrossEnd) / 2;
                return {
                    delta,
                    guides: [
                        { type: 'gap', axis, start: leftNeighbor[endKey], end: desiredStart, crossPos, gap: equalGap },
                        { type: 'gap', axis, start: desiredStart + movingSize, end: rightNeighbor[startKey], crossPos, gap: equalGap },
                    ],
                };
            }
        }
    }

    // Case 2: Equal gap extending a pair to the left
    if (beforeList.length >= 2) {
        beforeList.sort((a, b) => a[startKey] - b[startKey]);
        let bestCand = null;
        let bestAbs = Infinity;
        for (let i = 0; i < beforeList.length - 1; i++) {
            const A = beforeList[i];
            const B = beforeList[i + 1];
            const gap = B[startKey] - A[endKey];
            if (gap < 4) continue;
            const desiredStart = B[endKey] + gap;
            const delta = desiredStart - movingStart;
            const absD = Math.abs(delta);
            if (absD <= thresh && absD < bestAbs) {
                bestAbs = absD;
                bestCand = {
                    delta,
                    guides: [
                        { type: 'gap', axis, start: A[endKey], end: B[startKey], crossPos: (A[crossMidKey] + B[crossMidKey]) / 2, gap },
                        { type: 'gap', axis, start: B[endKey], end: desiredStart, crossPos: (movingCrossStart + movingCrossEnd) / 2, gap },
                    ],
                };
            }
        }
        if (bestCand) return bestCand;
    }

    // Case 3: Equal gap extending a pair to the right
    if (afterList.length >= 2) {
        afterList.sort((a, b) => a[startKey] - b[startKey]);
        let bestCand = null;
        let bestAbs = Infinity;
        for (let i = 0; i < afterList.length - 1; i++) {
            const A = afterList[i];
            const B = afterList[i + 1];
            const gap = B[startKey] - A[endKey];
            if (gap < 4) continue;
            const desiredEnd = A[startKey] - gap;
            const delta = desiredEnd - movingEnd;
            const absD = Math.abs(delta);
            if (absD <= thresh && absD < bestAbs) {
                bestAbs = absD;
                bestCand = {
                    delta,
                    guides: [
                        { type: 'gap', axis, start: desiredEnd, end: A[startKey], crossPos: (movingCrossStart + movingCrossEnd) / 2, gap },
                        { type: 'gap', axis, start: A[endKey], end: B[startKey], crossPos: (A[crossMidKey] + B[crossMidKey]) / 2, gap },
                    ],
                };
            }
        }
        if (bestCand) return bestCand;
    }

    return null;
}

export function computeMoveSnap(movingBox, targets, zoom = 1, opts = {}) {
    const safeZoom = Math.max(0.1, Number(zoom) || 1);
    const thresh = SNAP_THRESHOLD_SCREEN_PX / safeZoom;
    const releaseThresh = SNAP_RELEASE_SCREEN_PX / safeZoom;
    const axisLock = opts.axisLock || null;
    const gridSize = Number(opts.gridSize) || 0;
    const useGridFallback = Boolean(opts.useGridFallback);
    const prevSnap = opts.prevSnap || null;

    const mLeft = Number(movingBox.left ?? movingBox.x) || 0;
    const mW = Math.max(0, Number(movingBox.width) || 0);
    const mTop = Number(movingBox.top ?? movingBox.y) || 0;
    const mH = Math.max(0, Number(movingBox.height) || 0);
    const mRight = mLeft + mW;
    const mBottom = mTop + mH;
    const mCx = mLeft + mW / 2;
    const mCy = mTop + mH / 2;

    let dx = 0;
    let dy = 0;
    let snappedX = false;
    let snappedY = false;
    let snapPosX = NaN;
    let snapPosY = NaN;
    const guides = [];

    if (axisLock !== 'y' && Array.isArray(targets) && targets.length > 0) {
        const edgeX = _axisEdgeMatches(
            [mLeft, mCx, mRight], mTop, mBottom,
            targets, 'x', thresh, releaseThresh, prevSnap ? prevSnap.snapPosX : NaN
        );
        if (edgeX) {
            dx = edgeX.delta;
            snappedX = true;
            snapPosX = edgeX.pos;
            guides.push(edgeX.guide);
        } else {
            const gapX = _computeAxisGapSnap(mLeft, mW, mTop, mBottom, targets, 'x', thresh);
            if (gapX) {
                dx = gapX.delta;
                snappedX = true;
                guides.push(...gapX.guides);
            }
        }
    }

    if (axisLock !== 'x' && Array.isArray(targets) && targets.length > 0) {
        const edgeY = _axisEdgeMatches(
            [mTop, mCy, mBottom], mLeft + dx, mRight + dx,
            targets, 'y', thresh, releaseThresh, prevSnap ? prevSnap.snapPosY : NaN
        );
        if (edgeY) {
            dy = edgeY.delta;
            snappedY = true;
            snapPosY = edgeY.pos;
            guides.push(edgeY.guide);
        } else {
            const gapY = _computeAxisGapSnap(mTop, mH, mLeft + dx, mRight + dx, targets, 'y', thresh);
            if (gapY) {
                dy = gapY.delta;
                snappedY = true;
                guides.push(...gapY.guides);
            }
        }
    }

    if (useGridFallback && gridSize > 0) {
        if (!snappedX && axisLock !== 'y') {
            dx = Math.round(mLeft / gridSize) * gridSize - mLeft;
        }
        if (!snappedY && axisLock !== 'x') {
            dy = Math.round(mTop / gridSize) * gridSize - mTop;
        }
    }

    return { dx, dy, snappedX, snappedY, snapPosX, snapPosY, guides };
}

export function computeScaleSnap(origBox, rawBox, targets, zoom = 1, opts = {}) {
    const safeZoom = Math.max(0.1, Number(zoom) || 1);
    const thresh = SNAP_THRESHOLD_SCREEN_PX / safeZoom;
    const proportional = opts.proportional !== undefined ? Boolean(opts.proportional) : true;

    const origW = Math.max(1, Number(origBox.width) || 1);
    const origH = Math.max(1, Number(origBox.height) || 1);
    const rawLeft = Number(rawBox.x ?? rawBox.left) || 0;
    const rawTop = Number(rawBox.y ?? rawBox.top) || 0;
    const rawW = Math.max(1, Number(rawBox.width) || 1);
    const rawH = Math.max(1, Number(rawBox.height) || 1);
    const rawRight = rawLeft + rawW;
    const rawBottom = rawTop + rawH;

    let candX = null;
    let bestAbsX = Infinity;
    let candY = null;
    let bestAbsY = Infinity;

    if (Array.isArray(targets)) {
        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            const anchorsX = [t.left, t.cx, t.right];
            for (let ai = 0; ai < anchorsX.length; ai++) {
                const ta = anchorsX[ai];
                const d = ta - rawRight;
                const absD = Math.abs(d);
                if (absD <= thresh && rawW + d >= 10 && absD < bestAbsX) {
                    bestAbsX = absD;
                    candX = {
                        absDelta: absD,
                        width: rawW + d,
                        ratio: (rawW + d) / origW,
                        guide: {
                            type: 'line',
                            axis: 'x',
                            pos: ta,
                            start: Math.min(rawTop, t.top),
                            end: Math.max(rawBottom, t.bottom),
                            points: [{ x: ta, y: (rawTop + rawBottom) / 2 }, { x: ta, y: t.cy }],
                        },
                    };
                }
            }
            if (t.width > 5) {
                const dW = t.width - rawW;
                const absDW = Math.abs(dW);
                if (absDW <= thresh && t.width >= 10 && absDW < bestAbsX) {
                    bestAbsX = absDW;
                    candX = {
                        absDelta: absDW,
                        width: t.width,
                        ratio: t.width / origW,
                        guide: {
                            type: 'gap',
                            axis: 'x',
                            start: t.left,
                            end: t.right,
                            crossPos: t.top - 10 / safeZoom,
                            gap: t.width,
                        },
                    };
                }
            }

            const anchorsY = [t.top, t.cy, t.bottom];
            for (let ai = 0; ai < anchorsY.length; ai++) {
                const ta = anchorsY[ai];
                const d = ta - rawBottom;
                const absD = Math.abs(d);
                if (absD <= thresh && rawH + d >= 10 && absD < bestAbsY) {
                    bestAbsY = absD;
                    candY = {
                        absDelta: absD,
                        height: rawH + d,
                        ratio: (rawH + d) / origH,
                        guide: {
                            type: 'line',
                            axis: 'y',
                            pos: ta,
                            start: Math.min(rawLeft, t.left),
                            end: Math.max(rawRight, t.right),
                            points: [{ x: (rawLeft + rawRight) / 2, y: ta }, { x: t.cx, y: ta }],
                        },
                    };
                }
            }
            if (t.height > 5) {
                const dH = t.height - rawH;
                const absDH = Math.abs(dH);
                if (absDH <= thresh && t.height >= 10 && absDH < bestAbsY) {
                    bestAbsY = absDH;
                    candY = {
                        absDelta: absDH,
                        height: t.height,
                        ratio: t.height / origH,
                        guide: {
                            type: 'gap',
                            axis: 'y',
                            start: t.top,
                            end: t.bottom,
                            crossPos: t.left - 10 / safeZoom,
                            gap: t.height,
                        },
                    };
                }
            }
        }
    }

    const guides = [];
    if (proportional) {
        let scaleRatio = rawW / origW;
        let snappedX = false;
        let snappedY = false;
        if (candX && (!candY || candX.absDelta <= candY.absDelta)) {
            scaleRatio = Math.max(0.05, candX.ratio);
            snappedX = true;
            guides.push(candX.guide);
            if (candY && Math.abs(candY.ratio - scaleRatio) * origH <= thresh * 0.35) {
                snappedY = true;
                guides.push(candY.guide);
            }
        } else if (candY) {
            scaleRatio = Math.max(0.05, candY.ratio);
            snappedY = true;
            guides.push(candY.guide);
            if (candX && Math.abs(candX.ratio - scaleRatio) * origW <= thresh * 0.35) {
                snappedX = true;
                guides.push(candX.guide);
            }
        }
        return {
            scaleRatio,
            width: origW * scaleRatio,
            height: origH * scaleRatio,
            guides,
            snappedX,
            snappedY,
        };
    }

    const width = candX ? candX.width : rawW;
    const height = candY ? candY.height : rawH;
    if (candX) guides.push(candX.guide);
    if (candY) guides.push(candY.guide);
    return {
        width: Math.max(10, width),
        height: Math.max(10, height),
        guides,
        snappedX: Boolean(candX),
        snappedY: Boolean(candY),
    };
}
