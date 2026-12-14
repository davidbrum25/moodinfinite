/**
 * Privacy-first, cookie-free analytics API handler for Moodinfinite.
 * Stores aggregated daily rollups and rotating-hash daily unique visitors in D1,
 * extracting coarse edge geo from Cloudflare `request.cf` without storing IPs or raw UAs.
 * Runs identically in Cloudflare Pages Functions (D1) and local Node.js (server.js).
 */

import {
    getCorsHeaders,
    withCors,
    jsonResponse,
    errorResponse,
    getBearerToken,
    readJsonBody,
    getClientIp,
    hashClientIp,
    isOriginPermittedForPost,
    runInBackground,
    sha256HexPrefix,
    verifyGoogleUserInfo,
} from './http.js';

const ALLOWED_EVENTS = new Set([
    'session_start',
    'board_create',
    'board_view',
    'export_png',
    'export_pdf',
    'export_mood',
    'share_create',
    'share_copy',
    'share_review',
    'drive_sync',
    'comfy_run',
    'js_error',
]);
const ALLOWED_BOARD_TYPES = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt', 'moodbundle']);
const ALLOWED_MODES = new Set(['editor', 'share_viewer']);

const VISITOR_RETENTION_DAYS = 90;
const ROLLUP_RETENTION_DAYS = 365;
const PRUNE_LIMIT = 200;
const DEFAULT_PRUNE_THROTTLE_MS = 15 * 60 * 1000;

const METRICS_RATE_LIMIT_MAX = 60;
const METRICS_RATE_LIMIT_WINDOW_MS = 60_000;
const METRICS_RATE_LIMIT_MAX_ENTRIES = 2000;

const TOP_DIM_LIMITS = {
    city: 25,
    board: 10,
    event: 20,
    device: 10,
    browser: 10,
    os: 10,
    referrer: 20,
    mode: 10,
    error: 15,
};

let _lastMetricsPruneMs = 0;

function checkFixedWindowMap(store, key, nowMs, limit, windowMs, maxEntries) {
    let entry = store.get(key);
    if (entry && (nowMs - entry.windowStart) >= windowMs) {
        store.delete(key);
        entry = undefined;
    }

    if (!entry) {
        if (store.size >= maxEntries) {
            for (const [k, v] of store.entries()) {
                if ((nowMs - v.windowStart) >= windowMs) {
                    store.delete(k);
                }
            }
        }
        while (store.size >= maxEntries) {
            const oldestKey = store.keys().next().value;
            if (oldestKey === undefined) break;
            store.delete(oldestKey);
        }
        store.set(key, { count: 1, windowStart: nowMs });
        return {
            allowed: true,
            remaining: Math.max(0, limit - 1),
            retryAfterSeconds: 0,
        };
    }

    if (entry.count >= limit) {
        const remainingMs = Math.max(1000, windowMs - (nowMs - entry.windowStart));
        return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
        };
    }

    entry.count += 1;
    return {
        allowed: true,
        remaining: Math.max(0, limit - entry.count),
        retryAfterSeconds: 0,
    };
}

export function createMetricsRateLimiter({
    limit = METRICS_RATE_LIMIT_MAX,
    windowMs = METRICS_RATE_LIMIT_WINDOW_MS,
    maxEntries = METRICS_RATE_LIMIT_MAX_ENTRIES,
    store = new Map(),
} = {}) {
    const safeLimit = Math.max(1, Math.floor(Number(limit) || METRICS_RATE_LIMIT_MAX));
    const safeWindowMs = Math.max(1000, Math.floor(Number(windowMs) || METRICS_RATE_LIMIT_WINDOW_MS));
    const safeMaxEntries = Math.max(1, Math.floor(Number(maxEntries) || METRICS_RATE_LIMIT_MAX_ENTRIES));
    const backingStore = store instanceof Map ? store : new Map();

    return {
        store: backingStore,
        limit: safeLimit,
        windowMs: safeWindowMs,
        maxEntries: safeMaxEntries,
        check(key, nowMs = Date.now()) {
            return checkFixedWindowMap(backingStore, key, nowMs, safeLimit, safeWindowMs, safeMaxEntries);
        },
    };
}

const DEFAULT_METRICS_RATE_LIMITER = createMetricsRateLimiter();
export function resetDefaultMetricsRateLimiter() {
    DEFAULT_METRICS_RATE_LIMITER.store.clear();
}
const _configRateLimiters = new WeakMap();

async function evaluateMetricsRateLimit(key, nowMs, options = {}) {
    const injected = options?.rateLimiter;
    if (injected === false) {
        return { allowed: true, retryAfterSeconds: 0 };
    }
    if (injected && typeof injected.check === 'function') {
        const result = await injected.check(key, nowMs);
        if (typeof result === 'boolean') {
            return {
                allowed: result,
                retryAfterSeconds: result ? 0 : Math.ceil(METRICS_RATE_LIMIT_WINDOW_MS / 1000),
            };
        }
        return {
            allowed: Boolean(result?.allowed),
            retryAfterSeconds: Number(result?.retryAfterSeconds) || Math.ceil(METRICS_RATE_LIMIT_WINDOW_MS / 1000),
        };
    }
    if (injected instanceof Map) {
        const limit = Math.max(1, Math.floor(Number(options.rateLimitMax) || METRICS_RATE_LIMIT_MAX));
        const windowMs = Math.max(1000, Math.floor(Number(options.rateLimitWindowMs) || METRICS_RATE_LIMIT_WINDOW_MS));
        const maxEntries = Math.max(1, Math.floor(Number(options.rateLimitMaxEntries) || METRICS_RATE_LIMIT_MAX_ENTRIES));
        return checkFixedWindowMap(injected, key, nowMs, limit, windowMs, maxEntries);
    }
    if (injected && typeof injected === 'object') {
        let limiter = _configRateLimiters.get(injected);
        if (!limiter) {
            limiter = createMetricsRateLimiter({
                limit: injected.limit ?? injected.maxRequests ?? METRICS_RATE_LIMIT_MAX,
                windowMs: injected.windowMs ?? METRICS_RATE_LIMIT_WINDOW_MS,
                maxEntries: injected.maxEntries ?? METRICS_RATE_LIMIT_MAX_ENTRIES,
                store: injected.store instanceof Map ? injected.store : new Map(),
            });
            _configRateLimiters.set(injected, limiter);
        }
        return limiter.check(key, nowMs);
    }
    return DEFAULT_METRICS_RATE_LIMITER.check(key, nowMs);
}

function utcDayString(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

function addUtcDays(baseMs, deltaDays) {
    const d = new Date(baseMs);
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return utcDayString(d.getTime());
}

function isBotUserAgent(ua) {
    if (!ua) return true;
    return /bot|crawler|spider|slurp|bingpreview|headlesschrome|lighthouse|pingdom|uptime|curl\/|wget\//i.test(ua);
}

function parseDevice(ua) {
    if (/ipad|tablet|playbook|silk|(android(?!.*mobi))/i.test(ua)) return 'tablet';
    if (/mobi|iphone|ipod|android.*mobile|windows phone|blackberry/i.test(ua)) return 'mobile';
    return 'desktop';
}

function parseBrowser(ua) {
    if (/edg\//i.test(ua)) return 'edge';
    if (/opr\/|opera/i.test(ua)) return 'opera';
    if (/firefox\/|fxios\//i.test(ua)) return 'firefox';
    if (/chrome\/|crios\//i.test(ua) && !/edg\//i.test(ua)) return 'chrome';
    if (/safari\//i.test(ua) && !/chrome\/|crios\/|android/i.test(ua)) return 'safari';
    return 'other';
}

function parseOs(ua) {
    if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
    if (/android/i.test(ua)) return 'android';
    if (/windows/i.test(ua)) return 'windows';
    if (/mac os x|macintosh/i.test(ua)) return 'macos';
    if (/linux/i.test(ua)) return 'linux';
    return 'other';
}

function sanitizeGeoText(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
}

function extractGeo(request, options = {}) {
    const cf = request?.cf && typeof request.cf === 'object' ? request.cf : {};
    let rawCountry = cf.country;
    let rawRegion = cf.region;
    let rawCity = cf.city;

    if (options.allowTestGeoHeaders) {
        if (!rawCountry) rawCountry = request.headers.get('X-Test-Geo-Country');
        if (!rawRegion) rawRegion = request.headers.get('X-Test-Geo-Region');
        if (!rawCity) rawCity = request.headers.get('X-Test-Geo-City');
    }

    const countryUpper = typeof rawCountry === 'string' ? rawCountry.trim().toUpperCase() : '';
    const country = /^[A-Z]{2}$/.test(countryUpper) && countryUpper !== 'XX' && countryUpper !== 'T1'
        ? countryUpper
        : 'ZZ';

    return {
        country,
        region: sanitizeGeoText(rawRegion),
        city: sanitizeGeoText(rawCity),
    };
}

function sanitizeReferrerHost(raw, requestOriginHost) {
    if (typeof raw !== 'string' || !raw.trim()) return 'direct';
    let host = raw.trim().toLowerCase();
    try {
        if (host.includes('://')) {
            host = new URL(host).hostname.toLowerCase();
        } else {
            host = host.split('/')[0].split(':')[0];
        }
    } catch {
        return 'direct';
    }
    host = host.replace(/^www\./, '').slice(0, 80);
    if (!host || !/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) return 'direct';
    if (host === 'localhost' || host === '127.0.0.1') return 'direct';
    const cleanReqHost = String(requestOriginHost || '').toLowerCase().replace(/^www\./, '');
    if (cleanReqHost && host === cleanReqHost) return 'direct';
    if (host.endsWith('.pages.dev') || host === 'moodinfinite.pages.dev') return 'direct';
    return host;
}

function sanitizeErrorKey(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return 'unknown_error';
    const cleaned = raw
        .replace(/https?:\/\/\S+/gi, '[url]')
        .replace(/\S+@\S+\.\S+/g, '[email]')
        .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[id]')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return cleaned || 'unknown_error';
}

function getMetricsPepper(env) {
    if (typeof env?.METRICS_PEPPER === 'string' && env.METRICS_PEPPER.trim()) {
        return env.METRICS_PEPPER.trim();
    }
    if (typeof env?.SHARE_TOKEN_SECRET === 'string' && env.SHARE_TOKEN_SECRET.trim()) {
        return env.SHARE_TOKEN_SECRET.trim();
    }
    return 'mood-metrics-local';
}

async function computeVisitorHash(request, monthKey, env, options) {
    const ip = getClientIp(request, env, options);
    const ua = (request.headers.get('User-Agent') || '').slice(0, 200);
    const pepper = getMetricsPepper(env);
    return sha256HexPrefix(`${ip}|${ua}|${monthKey}|${pepper}`, 8);
}

function parseCsvSet(raw, { lowercase = false } = {}) {
    const out = new Set();
    if (typeof raw !== 'string' || !raw.trim()) return out;
    for (const part of raw.split(',')) {
        const clean = part.trim();
        if (!clean) continue;
        out.add(lowercase ? clean.toLowerCase() : clean);
    }
    return out;
}

async function verifyAdminUser(request, env, fetchFn) {
    const token = getBearerToken(request);
    if (!token) return { authenticated: false, isAdmin: false, user: null };

    const user = await verifyGoogleUserInfo(token, fetchFn);
    if (!user) return { authenticated: false, isAdmin: false, user: null };

    const allowedSubs = parseCsvSet(env?.METRICS_ADMIN_SUBS);
    const allowedEmails = parseCsvSet(env?.METRICS_ADMIN_EMAILS, { lowercase: true });
    if (allowedSubs.size === 0 && allowedEmails.size === 0) {
        return { authenticated: true, isAdmin: false, user };
    }

    const subOk = allowedSubs.has(user.sub);
    const emailOk = Boolean(user.email) && allowedEmails.has(user.email.toLowerCase());
    return {
        authenticated: true,
        isAdmin: subOk || emailOk,
        user,
    };
}

async function pruneStaleMetrics(db, nowMs, options = {}) {
    const throttleMs = typeof options.pruneThrottleMs === 'number'
        ? options.pruneThrottleMs
        : DEFAULT_PRUNE_THROTTLE_MS;
    if (throttleMs > 0 && nowMs - _lastMetricsPruneMs < throttleMs) {
        return;
    }
    _lastMetricsPruneMs = nowMs;

    const visitorCutoff = addUtcDays(nowMs, -VISITOR_RETENTION_DAYS);
    const rollupCutoff = addUtcDays(nowMs, -ROLLUP_RETENTION_DAYS);

    const pruneVisitorsStmt = db
        .prepare(
            `DELETE FROM metrics_daily_visitors
             WHERE rowid IN (
                 SELECT rowid FROM metrics_daily_visitors
                 WHERE day < ?
                 ORDER BY day ASC
                 LIMIT ?
             )`
        )
        .bind(visitorCutoff, PRUNE_LIMIT);

    const pruneRollupStmt = db
        .prepare(
            `DELETE FROM metrics_daily_rollup
             WHERE rowid IN (
                 SELECT rowid FROM metrics_daily_rollup
                 WHERE day < ?
                 ORDER BY day ASC
                 LIMIT ?
             )`
        )
        .bind(rollupCutoff, PRUNE_LIMIT);

    if (typeof db.batch === 'function') {
        await db.batch([pruneVisitorsStmt, pruneRollupStmt]);
    } else {
        await pruneVisitorsStmt.run();
        await pruneRollupStmt.run();
    }
}

function prepareRollupBump(db, day, metric, dim, delta = 1) {
    return db
        .prepare(
            `INSERT INTO metrics_daily_rollup (day, metric, dim, count)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(day, metric, dim) DO UPDATE SET
               count = metrics_daily_rollup.count + excluded.count`
        )
        .bind(day, metric, dim, delta);
}

export async function handleMetricsRequest(request, env, options = {}) {
    const corsHeaders = getCorsHeaders(request, env, {
        methods: 'GET, POST, OPTIONS',
        headers: 'Authorization, Content-Type',
    });
    if (request.method.toUpperCase() === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: corsHeaders || { Allow: 'GET, POST, OPTIONS' },
        });
    }
    const res = await routeMetricsRequest(request, env, options);
    return withCors(res, corsHeaders);
}

async function routeMetricsRequest(request, env, options = {}) {
    const fetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    try {
        const relPath = url.pathname.replace(/^\/api\/metrics\/?/, '');
        const route = relPath.replace(/\/+$/, '');

        // GET /api/metrics/config
        if (route === 'config') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            const cfBeaconToken = typeof env?.CF_WEB_ANALYTICS_TOKEN === 'string'
                ? env.CF_WEB_ANALYTICS_TOKEN.trim()
                : '';
            return jsonResponse({
                enabled: Boolean(env?.DB && env?.METRICS_ENABLED === '1'),
                cfBeaconToken: cfBeaconToken || null,
            });
        }

        // GET /api/metrics/me
        if (route === 'me') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            const check = await verifyAdminUser(request, env, fetchFn);
            if (!check.authenticated) {
                return errorResponse(401, 'Iniciá sesión con Google para verificar acceso.', 'AUTH_REQUIRED');
            }
            if (!check.isAdmin) {
                return jsonResponse({ isAdmin: false });
            }
            return jsonResponse({
                isAdmin: true,
                email: check.user.email || undefined,
            });
        }

        // POST /api/metrics/event
        if (route === 'event') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!isOriginPermittedForPost(request, url, env, { requireOrigin: !options.allowMissingOrigin })) {
                return errorResponse(403, 'Origen no autorizado.', 'ORIGIN_FORBIDDEN');
            }
            if (!env?.DB || env?.METRICS_ENABLED !== '1') {
                return new Response(null, { status: 204 });
            }

            const nowMs = typeof options.now === 'function' ? Number(options.now()) : Date.now();
            const rateKey = await hashClientIp(request, env, options, 'metrics-event');
            const rl = await evaluateMetricsRateLimit(rateKey, nowMs, options);
            if (!rl.allowed) {
                return errorResponse(429, 'Too many requests', 'RATE_LIMITED', {
                    'Retry-After': String(Math.max(1, Math.ceil(Number(rl.retryAfterSeconds) || 60))),
                });
            }

            const ua = request.headers.get('User-Agent') || '';
            if (!options.allowBotUa && isBotUserAgent(ua)) {
                return new Response(null, { status: 204 });
            }

            const body = await readJsonBody(request, 4096);
            if (!body) return errorResponse(400, 'Payload JSON inválido.', 'INVALID_BODY');

            const type = typeof body.type === 'string' ? body.type.trim() : '';
            if (!ALLOWED_EVENTS.has(type)) {
                return errorResponse(400, 'Tipo de evento inválido.', 'INVALID_EVENT_TYPE');
            }

            const day = utcDayString(nowMs);
            const monthKey = day.slice(0, 7);
            const stmts = [];

            if (type === 'session_start') {
                const visitorHash = await computeVisitorHash(request, monthKey, env, options);
                const geo = extractGeo(request, options);
                const device = parseDevice(ua);
                const browser = parseBrowser(ua);
                const os = parseOs(ua);
                const mode = typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode.trim())
                    ? body.mode.trim()
                    : 'editor';
                const pwa = body.pwa === true || body.pwa === 1 ? 1 : 0;
                const loggedIn = body.loggedIn === true || body.loggedIn === 1 ? 1 : 0;
                const referrerHost = sanitizeReferrerHost(body.referrerHost, url.hostname);

                stmts.push(
                    env.DB
                        .prepare(
                            `INSERT INTO metrics_daily_visitors (
                                day, visitor_hash, country, region, city, mode, device, pwa, logged_in, visits
                             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                             ON CONFLICT(day, visitor_hash) DO UPDATE SET
                               visits = metrics_daily_visitors.visits + 1,
                               logged_in = MAX(metrics_daily_visitors.logged_in, excluded.logged_in),
                               pwa = MAX(metrics_daily_visitors.pwa, excluded.pwa)`
                        )
                        .bind(day, visitorHash, geo.country, geo.region, geo.city, mode, device, pwa, loggedIn)
                );

                stmts.push(prepareRollupBump(env.DB, day, 'event', 'session_start', 1));
                stmts.push(prepareRollupBump(env.DB, day, 'country', geo.country, 1));
                if (geo.city || geo.region) {
                    const cityLabel = `${geo.country} · ${geo.city || geo.region}`.slice(0, 64);
                    stmts.push(prepareRollupBump(env.DB, day, 'city', cityLabel, 1));
                }
                stmts.push(prepareRollupBump(env.DB, day, 'device', device, 1));
                stmts.push(prepareRollupBump(env.DB, day, 'browser', browser, 1));
                stmts.push(prepareRollupBump(env.DB, day, 'os', os, 1));
                stmts.push(prepareRollupBump(env.DB, day, 'mode', mode, 1));
                stmts.push(prepareRollupBump(env.DB, day, 'pwa', pwa ? 'standalone' : 'browser', 1));
                stmts.push(prepareRollupBump(env.DB, day, 'referrer', referrerHost, 1));
            } else if (type === 'js_error') {
                stmts.push(prepareRollupBump(env.DB, day, 'event', 'js_error', 1));
                stmts.push(prepareRollupBump(env.DB, day, 'error', sanitizeErrorKey(body.errorKey), 1));
            } else {
                stmts.push(prepareRollupBump(env.DB, day, 'event', type, 1));
                const boardType = typeof body.boardType === 'string' ? body.boardType.trim() : '';
                if ((type === 'board_create' || type === 'board_view') && ALLOWED_BOARD_TYPES.has(boardType)) {
                    stmts.push(prepareRollupBump(env.DB, day, 'board', boardType, 1));
                }
            }

            if (typeof env.DB.batch === 'function') {
                await env.DB.batch(stmts);
            } else {
                for (const stmt of stmts) {
                    await stmt.run();
                }
            }

            const bgCleanup = runInBackground(options, pruneStaleMetrics(env.DB, nowMs, options), {
                label: 'metrics',
                isCleanup: true,
            });
            if (bgCleanup) await bgCleanup;

            return new Response(null, { status: 204 });
        }

        // GET /api/metrics/summary
        if (route === 'summary') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB) {
                return errorResponse(503, 'Base de datos D1 (DB) no configurada.', 'DB_UNAVAILABLE');
            }

            const check = await verifyAdminUser(request, env, fetchFn);
            if (!check.authenticated) {
                return errorResponse(401, 'Iniciá sesión con Google para ver las métricas.', 'AUTH_REQUIRED');
            }
            if (!check.isAdmin) {
                return errorResponse(403, 'Esta cuenta no tiene permisos de administrador.', 'ADMIN_FORBIDDEN');
            }

            const parsedDays = Number(url.searchParams.get('days'));
            const days = Number.isFinite(parsedDays)
                ? Math.min(90, Math.max(1, Math.round(parsedDays)))
                : 30;

            const nowMs = Date.now();
            const todayDay = utcDayString(nowMs);
            const fromDay = addUtcDays(nowMs, -(days - 1));
            const day7Ago = addUtcDays(nowMs, -6);
            const day30Ago = addUtcDays(nowMs, -29);

            const minOverviewDay = fromDay < day30Ago ? fromDay : day30Ago;

            const [
                overviewRow,
                dailyVisitorRows,
                dailyEventRows,
                countryRows,
                topDimRows,
                d1TotalsRow,
            ] = await Promise.all([
                // 1. Consolidated DAU / WAU / MAU + range overview on metrics_daily_visitors
                env.DB.prepare(
                    `SELECT
                        COUNT(DISTINCT CASE WHEN day = ? THEN visitor_hash END) AS dau_today,
                        COUNT(DISTINCT CASE WHEN day >= ? THEN visitor_hash END) AS wau_7d,
                        COUNT(DISTINCT CASE WHEN day >= ? THEN visitor_hash END) AS mau_30d,
                        COUNT(DISTINCT CASE WHEN day >= ? THEN visitor_hash END) AS unique_visitors,
                        COALESCE(SUM(CASE WHEN day >= ? THEN visits ELSE 0 END), 0) AS total_sessions,
                        COUNT(DISTINCT CASE WHEN day >= ? AND logged_in = 1 THEN visitor_hash END) AS logged_in_visitors,
                        COUNT(DISTINCT CASE WHEN day >= ? AND pwa = 1 THEN visitor_hash END) AS pwa_visitors
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?`
                ).bind(
                    todayDay,
                    day7Ago,
                    day30Ago,
                    fromDay,
                    fromDay,
                    fromDay,
                    fromDay,
                    minOverviewDay,
                    todayDay
                ).first(),
                // 2. Daily unique visitors & sessions series
                env.DB.prepare(
                    `SELECT day, COUNT(DISTINCT visitor_hash) AS unique_visitors, COALESCE(SUM(visits), 0) AS sessions
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?
                     GROUP BY day
                     ORDER BY day ASC`
                ).bind(fromDay, todayDay).all(),
                // 3. Daily share_viewer & event breakdown
                env.DB.prepare(
                    `SELECT day, metric, dim, COALESCE(SUM(count), 0) AS total
                     FROM metrics_daily_rollup
                     WHERE day >= ? AND day <= ?
                       AND ((metric = 'mode' AND dim = 'share_viewer') OR metric = 'event')
                     GROUP BY day, metric, dim`
                ).bind(fromDay, todayDay).all(),
                // 4. Country breakdown (unique visitors + sessions)
                env.DB.prepare(
                    `SELECT country, COUNT(DISTINCT visitor_hash) AS unique_visitors, COALESCE(SUM(visits), 0) AS sessions
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?
                     GROUP BY country
                     ORDER BY sessions DESC, unique_visitors DESC, country ASC
                     LIMIT 30`
                ).bind(fromDay, todayDay).all(),
                // 5. Consolidated top dimensions rollup (replaces 9 separate queryTopDims calls)
                env.DB.prepare(
                    `SELECT metric, dim, COALESCE(SUM(count), 0) AS total
                     FROM metrics_daily_rollup
                     WHERE day >= ? AND day <= ?
                       AND metric IN ('city', 'board', 'event', 'device', 'browser', 'os', 'referrer', 'mode', 'error')
                     GROUP BY metric, dim
                     ORDER BY metric ASC, total DESC, dim ASC`
                ).bind(fromDay, todayDay).all(),
                // 6. Consolidated D1 entity totals (shares + share_reviews + oauth_sessions)
                env.DB.prepare(
                    `SELECT
                        s.total_shares,
                        s.active_shares,
                        s.pin_shares,
                        s.unique_share_owners,
                        s.approved_shares,
                        (SELECT COUNT(*) FROM share_reviews) AS total_reviews,
                        o.active_sessions,
                        o.unique_users
                     FROM (
                        SELECT
                            COUNT(*) AS total_shares,
                            COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS active_shares,
                            COALESCE(SUM(CASE WHEN active = 1 AND passcode_hash IS NOT NULL THEN 1 ELSE 0 END), 0) AS pin_shares,
                            COUNT(DISTINCT owner_sub) AS unique_share_owners,
                            COALESCE(SUM(CASE WHEN active = 1 AND approval_status = 'approved' THEN 1 ELSE 0 END), 0) AS approved_shares
                        FROM shares
                     ) s
                     CROSS JOIN (
                        SELECT
                            COUNT(*) AS active_sessions,
                            COUNT(DISTINCT google_sub) AS unique_users
                        FROM oauth_sessions
                     ) o`
                ).first().catch(() => null),
            ]);

            const visitorsByDay = new Map();
            for (const r of dailyVisitorRows?.results || []) {
                visitorsByDay.set(r.day, {
                    uniqueVisitors: Number(r.unique_visitors) || 0,
                    sessions: Number(r.sessions) || 0,
                });
            }

            const extrasByDay = new Map();
            for (const r of dailyEventRows?.results || []) {
                if (!extrasByDay.has(r.day)) {
                    extrasByDay.set(r.day, { shareViewerSessions: 0, exports: 0, errors: 0 });
                }
                const entry = extrasByDay.get(r.day);
                const val = Number(r.total) || 0;
                if (r.metric === 'mode' && r.dim === 'share_viewer') {
                    entry.shareViewerSessions += val;
                } else if (r.metric === 'event' && (r.dim === 'export_png' || r.dim === 'export_pdf' || r.dim === 'export_mood')) {
                    entry.exports += val;
                } else if (r.metric === 'event' && r.dim === 'js_error') {
                    entry.errors += val;
                }
            }

            const dailySeries = [];
            for (let i = days - 1; i >= 0; i--) {
                const dayStr = addUtcDays(nowMs, -i);
                const v = visitorsByDay.get(dayStr) || { uniqueVisitors: 0, sessions: 0 };
                const e = extrasByDay.get(dayStr) || { shareViewerSessions: 0, exports: 0, errors: 0 };
                dailySeries.push({
                    day: dayStr,
                    uniqueVisitors: v.uniqueVisitors,
                    sessions: v.sessions,
                    shareViewerSessions: e.shareViewerSessions,
                    exports: e.exports,
                    errors: e.errors,
                });
            }

            const topDims = buildTopDimsByMetric(topDimRows?.results || []);

            return jsonResponse({
                days,
                range: { from: fromDay, to: todayDay },
                generatedAt: new Date(nowMs).toISOString(),
                cfBeaconConfigured: Boolean(typeof env?.CF_WEB_ANALYTICS_TOKEN === 'string' && env.CF_WEB_ANALYTICS_TOKEN.trim()),
                adminEmail: check.user.email || null,
                overview: {
                    dauToday: Number(overviewRow?.dau_today) || 0,
                    wau7d: Number(overviewRow?.wau_7d) || 0,
                    mau30d: Number(overviewRow?.mau_30d) || 0,
                    uniqueVisitorsInRange: Number(overviewRow?.unique_visitors) || 0,
                    totalSessionsInRange: Number(overviewRow?.total_sessions) || 0,
                    loggedInVisitorsInRange: Number(overviewRow?.logged_in_visitors) || 0,
                    pwaVisitorsInRange: Number(overviewRow?.pwa_visitors) || 0,
                },
                dailySeries,
                countries: (countryRows?.results || []).map((r) => ({
                    country: r.country || 'ZZ',
                    uniqueVisitors: Number(r.unique_visitors) || 0,
                    sessions: Number(r.sessions) || 0,
                })),
                cities: topDims.city,
                boards: topDims.board,
                events: topDims.event,
                devices: topDims.device,
                browsers: topDims.browser,
                os: topDims.os,
                referrers: topDims.referrer,
                modes: topDims.mode,
                topErrors: topDims.error,
                d1Totals: {
                    totalShares: Number(d1TotalsRow?.total_shares) || 0,
                    activeShares: Number(d1TotalsRow?.active_shares) || 0,
                    pinProtectedShares: Number(d1TotalsRow?.pin_shares) || 0,
                    uniqueShareOwners: Number(d1TotalsRow?.unique_share_owners) || 0,
                    approvedShares: Number(d1TotalsRow?.approved_shares) || 0,
                    totalReviews: Number(d1TotalsRow?.total_reviews) || 0,
                    activeOAuthSessions: Number(d1TotalsRow?.active_sessions) || 0,
                    uniqueOAuthUsers: Number(d1TotalsRow?.unique_users) || 0,
                },
            });
        }

        return errorResponse(404, 'Ruta de métricas no encontrada.', 'NOT_FOUND');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ message: 'metrics api unhandled error', path: url.pathname, error: message }));
        return errorResponse(500, 'Error interno del servidor.', 'INTERNAL_ERROR');
    }
}

function buildTopDimsByMetric(rows) {
    const buckets = {};
    for (const metric of Object.keys(TOP_DIM_LIMITS)) {
        buckets[metric] = [];
    }

    for (const r of rows) {
        const metric = String(r.metric || '');
        if (!Object.prototype.hasOwnProperty.call(TOP_DIM_LIMITS, metric)) continue;
        buckets[metric].push({
            key: String(r.dim || ''),
            count: Number(r.total) || 0,
        });
    }

    for (const [metric, limit] of Object.entries(TOP_DIM_LIMITS)) {
        buckets[metric].sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
        });
        if (buckets[metric].length > limit) {
            buckets[metric] = buckets[metric].slice(0, limit);
        }
    }

    return buckets;
}
