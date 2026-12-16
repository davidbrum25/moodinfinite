// Layer 0 (Rank R0) — Ephemeral Laser Pointer Engine ("Scribble Sessions")
// Zero-import module usable on both #moodboard-overlay-canvas (world coords) and #presentation-laser-canvas (screen coords).

export const LASER_GROUP_WINDOW_MS = 1100;
export const LASER_HOLD_MS = 350;
export const LASER_FADE_MS = 750;
export const LASER_TOTAL_RELEASE_MS = LASER_HOLD_MS + LASER_FADE_MS;
export const LASER_TRAIL_MAX_MS = 950;

function _now() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

export function createLaserController() {
    const _contexts = new Map();

    function _ensureContext(ctxId) {
        const key = String(ctxId || 'canvas');
        let ctxState = _contexts.get(key);
        if (!ctxState) {
            ctxState = {
                id: key,
                sessions: [],
                activeSession: null,
                activeStroke: null,
                dirtyCallback: null,
                rafId: 0,
            };
            _contexts.set(key, ctxState);
        }
        return ctxState;
    }

    function _notify(ctxState) {
        if (typeof ctxState.dirtyCallback === 'function') {
            try { ctxState.dirtyCallback(); } catch (_) {}
        }
    }

    function _pruneAndStep(ctxState, now) {
        const alive = [];
        for (let i = 0; i < ctxState.sessions.length; i++) {
            const session = ctxState.sessions[i];
            if (!session) continue;
            if (session.isDrawing) {
                for (let s = 0; s < session.strokes.length; s++) {
                    const st = session.strokes[s];
                    if (st !== ctxState.activeStroke) continue;
                    // While actively holding down, gently expire very old tail points so long circles stay crisp
                    if (st.points.length > 16) {
                        const cutoff = now - LASER_TRAIL_MAX_MS;
                        while (st.points.length > 12 && st.points[0].t < cutoff) {
                            st.points.shift();
                        }
                    }
                }
                alive.push(session);
                continue;
            }
            const elapsed = now - (session.releasedAt || now);
            if (elapsed < LASER_TOTAL_RELEASE_MS) {
                alive.push(session);
            }
        }
        ctxState.sessions = alive;
        if (ctxState.activeSession && !ctxState.sessions.includes(ctxState.activeSession)) {
            ctxState.activeSession = null;
        }
        return ctxState.sessions.length > 0;
    }

    function _scheduleTick(ctxState) {
        if (ctxState.rafId || typeof requestAnimationFrame !== 'function') return;
        const tick = () => {
            ctxState.rafId = 0;
            const now = _now();
            const stillActive = _pruneAndStep(ctxState, now);
            _notify(ctxState);
            if (stillActive) {
                _scheduleTick(ctxState);
            }
        };
        ctxState.rafId = requestAnimationFrame(tick);
    }

    function setDirtyCallback(ctxId, fn) {
        const ctxState = _ensureContext(ctxId);
        ctxState.dirtyCallback = typeof fn === 'function' ? fn : null;
    }

    function beginStroke(ctxId, pt, zoom = 1) {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
        const ctxState = _ensureContext(ctxId);
        const now = _now();
        _pruneAndStep(ctxState, now);

        let session = ctxState.activeSession;
        const canContinueSession = session && (
            session.isDrawing ||
            (now - (session.releasedAt || 0)) <= LASER_GROUP_WINDOW_MS
        );

        if (!canContinueSession) {
            session = {
                id: `laser_${now}_${Math.random().toString(36).slice(2, 6)}`,
                isDrawing: true,
                releasedAt: 0,
                strokes: [],
            };
            ctxState.sessions.push(session);
            ctxState.activeSession = session;
        } else {
            session.isDrawing = true;
            session.releasedAt = 0;
        }

        const stroke = {
            points: [{ x: Number(pt.x), y: Number(pt.y), t: now }],
            zoomAtStart: Number(zoom) || 1,
        };
        session.strokes.push(stroke);
        ctxState.activeStroke = stroke;

        _notify(ctxState);
        _scheduleTick(ctxState);
        return session;
    }

    function appendPoint(ctxId, pt, zoom = 1) {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
        const ctxState = _ensureContext(ctxId);
        const stroke = ctxState.activeStroke;
        if (!stroke || !ctxState.activeSession) return false;
        const pts = stroke.points;
        const last = pts[pts.length - 1];
        const minStep = 1.5 / Math.max(0.1, Number(zoom) || 1);
        if (last) {
            const d = Math.hypot(pt.x - last.x, pt.y - last.y);
            if (d < minStep) return false;
        }
        const now = _now();
        pts.push({ x: Number(pt.x), y: Number(pt.y), t: now });
        _pruneAndStep(ctxState, now);
        _notify(ctxState);
        _scheduleTick(ctxState);
        return true;
    }

    function endStroke(ctxId) {
        const ctxState = _ensureContext(ctxId);
        const now = _now();
        if (ctxState.activeSession) {
            ctxState.activeSession.isDrawing = false;
            ctxState.activeSession.releasedAt = now;
        }
        ctxState.activeStroke = null;
        _notify(ctxState);
        if (ctxState.sessions.length > 0) {
            _scheduleTick(ctxState);
        }
    }

    function clear(ctxId) {
        const ctxState = _ensureContext(ctxId);
        if (ctxState.rafId && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(ctxState.rafId);
            ctxState.rafId = 0;
        }
        ctxState.sessions = [];
        ctxState.activeSession = null;
        ctxState.activeStroke = null;
        _notify(ctxState);
    }

    function hasActive(ctxId) {
        const ctxState = _ensureContext(ctxId);
        return _pruneAndStep(ctxState, _now());
    }

    function getStateSnapshot(ctxId) {
        const ctxState = _ensureContext(ctxId);
        _pruneAndStep(ctxState, _now());
        return {
            sessions: ctxState.sessions.length,
            strokes: ctxState.sessions.reduce((acc, s) => acc + s.strokes.length, 0),
            points: ctxState.sessions.reduce(
                (acc, s) => acc + s.strokes.reduce((stAcc, st) => stAcc + st.points.length, 0),
                0
            ),
            isDrawing: Boolean(ctxState.activeStroke),
        };
    }

    function draw(ctx, ctxId, zoom = 1, nowOverride = null) {
        if (!ctx) return;
        const ctxState = _ensureContext(ctxId);
        const now = Number.isFinite(nowOverride) ? nowOverride : _now();
        if (!_pruneAndStep(ctxState, now)) return;

        const z = Math.max(0.05, Number(zoom) || 1);
        const zoomScale = 1 / Math.pow(z, 0.72);
        const baseWidth = Math.max(2.2, Math.min(28, 5.2 * zoomScale));

        ctx.save();
        try {
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.shadowBlur = 0;
            ctx.shadowColor = 'transparent';

            for (let sIdx = 0; sIdx < ctxState.sessions.length; sIdx++) {
                const session = ctxState.sessions[sIdx];
                let sessionAlpha = 1;
                if (!session.isDrawing && session.releasedAt > 0) {
                    const elapsed = now - session.releasedAt;
                    if (elapsed > LASER_HOLD_MS) {
                        const tFade = Math.min(1, Math.max(0, (elapsed - LASER_HOLD_MS) / LASER_FADE_MS));
                        sessionAlpha = Math.max(0, 1 - tFade * tFade * (3 - 2 * tFade));
                    }
                }
                if (sessionAlpha <= 0.01) continue;

                for (let k = 0; k < session.strokes.length; k++) {
                    const stroke = session.strokes[k];
                    const pts = stroke.points;
                    if (!pts || pts.length === 0) continue;

                    if (pts.length === 1) {
                        const p = pts[0];
                        ctx.beginPath();
                        ctx.arc(p.x, p.y, baseWidth * 1.15, 0, Math.PI * 2);
                        ctx.fillStyle = `rgba(239, 68, 68, ${(0.28 * sessionAlpha).toFixed(3)})`;
                        ctx.fill();

                        ctx.beginPath();
                        ctx.arc(p.x, p.y, baseWidth * 0.62, 0, Math.PI * 2);
                        ctx.fillStyle = `rgba(255, 240, 240, ${(0.95 * sessionAlpha).toFixed(3)})`;
                        ctx.fill();
                        continue;
                    }

                    // Pass 1: clean outer crimson halo without expensive shadowBlur
                    const n = pts.length;
                    for (let i = 1; i < n; i++) {
                        const p0 = pts[i - 1];
                        const p1 = pts[i];
                        const frac = i / (n - 1);
                        const taper = 0.28 + 0.72 * Math.sqrt(frac);
                        ctx.beginPath();
                        ctx.moveTo(p0.x, p0.y);
                        ctx.lineTo(p1.x, p1.y);
                        ctx.strokeStyle = `rgba(239, 68, 68, ${(0.24 * sessionAlpha * (0.4 + 0.6 * frac)).toFixed(3)})`;
                        ctx.lineWidth = baseWidth * 2.2 * taper;
                        ctx.stroke();
                    }

                    // Pass 2: vibrant crimson beam
                    for (let i = 1; i < n; i++) {
                        const p0 = pts[i - 1];
                        const p1 = pts[i];
                        const frac = i / (n - 1);
                        const taper = 0.25 + 0.75 * Math.sqrt(frac);
                        ctx.beginPath();
                        ctx.moveTo(p0.x, p0.y);
                        ctx.lineTo(p1.x, p1.y);
                        ctx.strokeStyle = `rgba(239, 68, 68, ${(0.94 * sessionAlpha).toFixed(3)})`;
                        ctx.lineWidth = baseWidth * taper;
                        ctx.stroke();
                    }

                    // Pass 3: luminous hot core along head half
                    const coreStart = Math.max(1, Math.floor(n * 0.25));
                    for (let i = coreStart; i < n; i++) {
                        const p0 = pts[i - 1];
                        const p1 = pts[i];
                        const frac = i / (n - 1);
                        ctx.beginPath();
                        ctx.moveTo(p0.x, p0.y);
                        ctx.lineTo(p1.x, p1.y);
                        ctx.strokeStyle = `rgba(255, 242, 242, ${(0.88 * sessionAlpha * frac).toFixed(3)})`;
                        ctx.lineWidth = Math.max(1, baseWidth * 0.42 * frac);
                        ctx.stroke();
                    }

                    // Bright tip emitter while actively pointing
                    if (session.isDrawing && stroke === ctxState.activeStroke) {
                        const tip = pts[n - 1];
                        ctx.beginPath();
                        ctx.arc(tip.x, tip.y, baseWidth * 0.9, 0, Math.PI * 2);
                        ctx.fillStyle = 'rgba(255, 245, 245, 0.95)';
                        ctx.fill();
                    }
                }
            }
        } finally {
            ctx.restore();
        }
    }

    return {
        setDirtyCallback,
        beginStroke,
        appendPoint,
        endStroke,
        clear,
        hasActive,
        getStateSnapshot,
        draw,
    };
}

export const LaserManager = createLaserController();
