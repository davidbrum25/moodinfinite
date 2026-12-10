/**
 * Privacy-first, cookie-free analytics API handler for Moodinfinite.
 * Stores aggregated daily rollups and rotating-hash daily unique visitors in D1,
 * extracting coarse edge geo from Cloudflare `request.cf` without storing IPs or raw UAs.
 * Runs identically in Cloudflare Pages Functions (D1) and local Node.js (server.js).
 */

const DEFAULT_CORS_ORIGINS = ['https://moodinfinite.pages.dev'];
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
const ALLOWED_BOARD_TYPES = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt']);
const ALLOWED_MODES = new Set(['editor', 'share_viewer']);

const VISITOR_RETENTION_DAYS = 90;
const ROLLUP_RETENTION_DAYS = 365;
const PRUNE_LIMIT = 200;
const DEFAULT_PRUNE_THROTTLE_MS = 15 * 60 * 1000;

let _lastMetricsPruneMs = 0;

const TEXT_ENCODER = new TextEncoder();

function parseAllowedCorsOrigins(env) {
    const allowed = new Set(DEFAULT_CORS_ORIGINS);
    const raw = typeof env?.SHARE_ALLOWED_ORIGINS === 'string' ? env.SHARE_ALLOWED_ORIGINS : '';
    for (const entry of raw.split(',')) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                allowed.add(parsed.origin);
            }
        } catch {
            // ignore invalid origin entries
        }
    }
    return allowed;
}

function getCorsHeaders(request, env) {
    const origin = (request.headers.get('Origin') || '').trim();
    if (!origin) return null;
    const allowed = parseAllowedCorsOrigins(env);
    if (!allowed.has(origin)) return null;
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
    };
}

function withCors(response, corsHeaders) {
    if (!corsHeaders) return response;
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders)) {
        if (key.toLowerCase() === 'vary') {
            const prev = headers.get('Vary');
            if (!prev) headers.set('Vary', value);
            else if (!prev.toLowerCase().includes(value.toLowerCase())) {
                headers.set('Vary', `${prev}, ${value}`);
            }
        } else {
            headers.set(key, value);
        }
    }
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...extraHeaders,
        },
    });
}

function errorResponse(status, error, code) {
    return jsonResponse({ error, code }, status);
}

function isOriginPermittedForPost(request, url, env) {
    const origin = (request.headers.get('Origin') || '').trim();
    if (!origin) return true;
    if (origin === url.origin) return true;
    return parseAllowedCorsOrigins(env).has(origin);
}

function getTimeoutSignal(ms) {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256HexPrefix(text, byteCount = 8) {
    const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(String(text || '')));
    return bytesToHex(new Uint8Array(digest).slice(0, byteCount));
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

async function computeVisitorHash(request, monthKey, secret) {
    const ip = request.headers.get('CF-Connecting-IP')
        || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
        || 'local';
    const ua = (request.headers.get('User-Agent') || '').slice(0, 200);
    const pepper = typeof secret === 'string' && secret ? secret : 'mood-metrics-local';
    return sha256HexPrefix(`${ip}|${ua}|${monthKey}|${pepper}`, 8);
}

async function readJsonBody(request, maxBytes = 4096) {
    try {
        const text = await request.text();
        if (!text || TEXT_ENCODER.encode(text).byteLength > maxBytes) return null;
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function getBearerToken(request) {
    const auth = request.headers.get('Authorization') || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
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

    let info = null;
    try {
        const res = await fetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${token}` },
            signal: getTimeoutSignal(8000),
        });
        if (!res.ok) return { authenticated: false, isAdmin: false, user: null };
        info = await res.json().catch(() => null);
    } catch {
        return { authenticated: false, isAdmin: false, user: null };
    }

    if (!info || typeof info.sub !== 'string' || !info.sub) {
        return { authenticated: false, isAdmin: false, user: null };
    }

    const user = {
        sub: info.sub,
        email: typeof info.email === 'string' ? info.email : '',
        name: typeof info.name === 'string' ? info.name : '',
        picture: typeof info.picture === 'string' ? info.picture : '',
    };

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

function runInBackground(options, promise, { isCleanup = false } = {}) {
    const safePromise = Promise.resolve(promise).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(JSON.stringify({ message: 'metrics background task failed', error: msg }));
    });
    if (isCleanup && options?.awaitCleanup) {
        return safePromise;
    }
    if (typeof options?.waitUntil === 'function') {
        try {
            options.waitUntil(safePromise);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(JSON.stringify({ message: 'metrics waitUntil failed', error: msg }));
        }
    }
    return null;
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

    await db
        .prepare(
            `DELETE FROM metrics_daily_visitors
             WHERE rowid IN (
                 SELECT rowid FROM metrics_daily_visitors
                 WHERE day < ?
                 ORDER BY day ASC
                 LIMIT ?
             )`
        )
        .bind(visitorCutoff, PRUNE_LIMIT)
        .run();

    await db
        .prepare(
            `DELETE FROM metrics_daily_rollup
             WHERE rowid IN (
                 SELECT rowid FROM metrics_daily_rollup
                 WHERE day < ?
                 ORDER BY day ASC
                 LIMIT ?
             )`
        )
        .bind(rollupCutoff, PRUNE_LIMIT)
        .run();
}

async function bumpRollup(db, day, metric, dim, delta = 1) {
    await db
        .prepare(
            `INSERT INTO metrics_daily_rollup (day, metric, dim, count)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(day, metric, dim) DO UPDATE SET
               count = metrics_daily_rollup.count + excluded.count`
        )
        .bind(day, metric, dim, delta)
        .run();
}

export async function handleMetricsRequest(request, env, options = {}) {
    const corsHeaders = getCorsHeaders(request, env);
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
            if (!isOriginPermittedForPost(request, url, env)) {
                return errorResponse(403, 'Origen no autorizado.', 'ORIGIN_FORBIDDEN');
            }
            if (!env?.DB || env?.METRICS_ENABLED !== '1') {
                return new Response(null, { status: 204 });
            }

            const ua = request.headers.get('User-Agent') || '';
            if (!options.allowBotUa && isBotUserAgent(ua)) {
                return new Response(null, { status: 204 });
            }

            const body = await readJsonBody(request);
            if (!body) return errorResponse(400, 'Payload JSON inválido.', 'INVALID_BODY');

            const type = typeof body.type === 'string' ? body.type.trim() : '';
            if (!ALLOWED_EVENTS.has(type)) {
                return errorResponse(400, 'Tipo de evento inválido.', 'INVALID_EVENT_TYPE');
            }

            const nowMs = Date.now();
            const day = utcDayString(nowMs);
            const monthKey = day.slice(0, 7);

            if (type === 'session_start') {
                const visitorHash = await computeVisitorHash(request, monthKey, env.SHARE_TOKEN_SECRET);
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

                await env.DB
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
                    .run();

                await bumpRollup(env.DB, day, 'event', 'session_start', 1);
                await bumpRollup(env.DB, day, 'country', geo.country, 1);
                if (geo.city || geo.region) {
                    const cityLabel = `${geo.country} · ${geo.city || geo.region}`.slice(0, 64);
                    await bumpRollup(env.DB, day, 'city', cityLabel, 1);
                }
                await bumpRollup(env.DB, day, 'device', device, 1);
                await bumpRollup(env.DB, day, 'browser', browser, 1);
                await bumpRollup(env.DB, day, 'os', os, 1);
                await bumpRollup(env.DB, day, 'mode', mode, 1);
                await bumpRollup(env.DB, day, 'pwa', pwa ? 'standalone' : 'browser', 1);
                await bumpRollup(env.DB, day, 'referrer', referrerHost, 1);
            } else if (type === 'js_error') {
                await bumpRollup(env.DB, day, 'event', 'js_error', 1);
                await bumpRollup(env.DB, day, 'error', sanitizeErrorKey(body.errorKey), 1);
            } else {
                await bumpRollup(env.DB, day, 'event', type, 1);
                const boardType = typeof body.boardType === 'string' ? body.boardType.trim() : '';
                if ((type === 'board_create' || type === 'board_view') && ALLOWED_BOARD_TYPES.has(boardType)) {
                    await bumpRollup(env.DB, day, 'board', boardType, 1);
                }
            }

            const bgCleanup = runInBackground(options, pruneStaleMetrics(env.DB, nowMs, options), { isCleanup: true });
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

            const [
                dauRow,
                wauRow,
                mauRow,
                overviewRow,
                dailyVisitorRows,
                dailyEventRows,
                countryRows,
                cityRows,
                boardRows,
                eventRows,
                deviceRows,
                browserRows,
                osRows,
                referrerRows,
                modeRows,
                errorRows,
                shareTotalsRow,
                reviewTotalsRow,
                oauthTotalsRow,
            ] = await Promise.all([
                env.DB.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day = ?')
                    .bind(todayDay).first(),
                env.DB.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day >= ? AND day <= ?')
                    .bind(day7Ago, todayDay).first(),
                env.DB.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day >= ? AND day <= ?')
                    .bind(day30Ago, todayDay).first(),
                env.DB.prepare(
                    `SELECT
                        COUNT(DISTINCT visitor_hash) AS unique_visitors,
                        COALESCE(SUM(visits), 0) AS total_sessions,
                        COUNT(DISTINCT CASE WHEN logged_in = 1 THEN visitor_hash END) AS logged_in_visitors,
                        COUNT(DISTINCT CASE WHEN pwa = 1 THEN visitor_hash END) AS pwa_visitors
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?`
                ).bind(fromDay, todayDay).first(),
                env.DB.prepare(
                    `SELECT day, COUNT(DISTINCT visitor_hash) AS unique_visitors, COALESCE(SUM(visits), 0) AS sessions
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?
                     GROUP BY day
                     ORDER BY day ASC`
                ).bind(fromDay, todayDay).all(),
                env.DB.prepare(
                    `SELECT day, metric, dim, COALESCE(SUM(count), 0) AS total
                     FROM metrics_daily_rollup
                     WHERE day >= ? AND day <= ?
                       AND ((metric = 'mode' AND dim = 'share_viewer') OR metric = 'event')
                     GROUP BY day, metric, dim`
                ).bind(fromDay, todayDay).all(),
                env.DB.prepare(
                    `SELECT country, COUNT(DISTINCT visitor_hash) AS unique_visitors, COALESCE(SUM(visits), 0) AS sessions
                     FROM metrics_daily_visitors
                     WHERE day >= ? AND day <= ?
                     GROUP BY country
                     ORDER BY sessions DESC, unique_visitors DESC
                     LIMIT 30`
                ).bind(fromDay, todayDay).all(),
                queryTopDims(env.DB, fromDay, todayDay, 'city', 25),
                queryTopDims(env.DB, fromDay, todayDay, 'board', 10),
                queryTopDims(env.DB, fromDay, todayDay, 'event', 20),
                queryTopDims(env.DB, fromDay, todayDay, 'device', 10),
                queryTopDims(env.DB, fromDay, todayDay, 'browser', 10),
                queryTopDims(env.DB, fromDay, todayDay, 'os', 10),
                queryTopDims(env.DB, fromDay, todayDay, 'referrer', 20),
                queryTopDims(env.DB, fromDay, todayDay, 'mode', 10),
                queryTopDims(env.DB, fromDay, todayDay, 'error', 15),
                env.DB.prepare(
                    `SELECT
                        COUNT(*) AS total_shares,
                        COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS active_shares,
                        COALESCE(SUM(CASE WHEN active = 1 AND passcode_hash IS NOT NULL THEN 1 ELSE 0 END), 0) AS pin_shares,
                        COUNT(DISTINCT owner_sub) AS unique_share_owners,
                        COALESCE(SUM(CASE WHEN active = 1 AND approval_status = 'approved' THEN 1 ELSE 0 END), 0) AS approved_shares
                     FROM shares`
                ).first().catch(() => null),
                env.DB.prepare('SELECT COUNT(*) AS total_reviews FROM share_reviews').first().catch(() => null),
                env.DB.prepare(
                    'SELECT COUNT(*) AS active_sessions, COUNT(DISTINCT google_sub) AS unique_users FROM oauth_sessions'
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

            return jsonResponse({
                days,
                range: { from: fromDay, to: todayDay },
                generatedAt: new Date(nowMs).toISOString(),
                cfBeaconConfigured: Boolean(typeof env?.CF_WEB_ANALYTICS_TOKEN === 'string' && env.CF_WEB_ANALYTICS_TOKEN.trim()),
                adminEmail: check.user.email || null,
                overview: {
                    dauToday: Number(dauRow?.cnt) || 0,
                    wau7d: Number(wauRow?.cnt) || 0,
                    mau30d: Number(mauRow?.cnt) || 0,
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
                cities: mapDimList(cityRows),
                boards: mapDimList(boardRows),
                events: mapDimList(eventRows),
                devices: mapDimList(deviceRows),
                browsers: mapDimList(browserRows),
                os: mapDimList(osRows),
                referrers: mapDimList(referrerRows),
                modes: mapDimList(modeRows),
                topErrors: mapDimList(errorRows),
                d1Totals: {
                    totalShares: Number(shareTotalsRow?.total_shares) || 0,
                    activeShares: Number(shareTotalsRow?.active_shares) || 0,
                    pinProtectedShares: Number(shareTotalsRow?.pin_shares) || 0,
                    uniqueShareOwners: Number(shareTotalsRow?.unique_share_owners) || 0,
                    approvedShares: Number(shareTotalsRow?.approved_shares) || 0,
                    totalReviews: Number(reviewTotalsRow?.total_reviews) || 0,
                    activeOAuthSessions: Number(oauthTotalsRow?.active_sessions) || 0,
                    uniqueOAuthUsers: Number(oauthTotalsRow?.unique_users) || 0,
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

async function queryTopDims(db, fromDay, toDay, metric, limit) {
    return db
        .prepare(
            `SELECT dim, COALESCE(SUM(count), 0) AS total
             FROM metrics_daily_rollup
             WHERE day >= ? AND day <= ? AND metric = ?
             GROUP BY dim
             ORDER BY total DESC, dim ASC
             LIMIT ?`
        )
        .bind(fromDay, toDay, metric, limit)
        .all();
}

function mapDimList(result) {
    return (result?.results || []).map((r) => ({
        key: String(r.dim || ''),
        count: Number(r.total) || 0,
    }));
}
