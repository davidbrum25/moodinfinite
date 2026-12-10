/**
 * Web-standard OAuth persistent session handler for Moodinfinite.
 * Exchanges authorization codes for encrypted Google refresh tokens in D1
 * and mints fresh short-lived access tokens without interrupting users.
 * Runs identically in Cloudflare Pages Functions and local Node.js (server.js).
 */

const DEFAULT_GOOGLE_CLIENT_ID = '437663034251-o3spsku9k6ud9p6un3og7s97vklt9vas.apps.googleusercontent.com';
const DEFAULT_CORS_ORIGINS = ['https://moodinfinite.pages.dev'];
const OAUTH_SESSION_MAX_IDLE_MS = 180 * 24 * 60 * 60 * 1000;
const OAUTH_MAX_SESSIONS_PER_USER = 25;
const OAUTH_PRUNE_LIMIT = 100;
const DEFAULT_AUTH_PRUNE_THROTTLE_MS = 15 * 60 * 1000;

let _lastAuthPruneMs = 0;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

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
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Auth-Session, X-Requested-With',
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

function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function base64Encode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64Decode(b64) {
    const binary = atob(String(b64 || ''));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

function base64UrlEncode(bytes) {
    return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateOpaqueSessionToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return base64UrlEncode(bytes);
}

async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(String(text || '')));
    return bytesToHex(new Uint8Array(digest));
}

async function deriveAesKey(secret) {
    const material = await crypto.subtle.digest(
        'SHA-256',
        TEXT_ENCODER.encode(`moodinfinite-oauth-refresh-v1:${String(secret || '')}`)
    );
    return crypto.subtle.importKey(
        'raw',
        material,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt']
    );
}

async function encryptRefreshToken(plaintext, secret, aadText) {
    const key = await deriveAesKey(secret);
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ciphertext = await crypto.subtle.encrypt(
        {
            name: 'AES-GCM',
            iv,
            additionalData: TEXT_ENCODER.encode(String(aadText || '')),
        },
        key,
        TEXT_ENCODER.encode(String(plaintext || ''))
    );
    return {
        enc: base64Encode(new Uint8Array(ciphertext)),
        iv: base64Encode(iv),
    };
}

async function decryptRefreshToken(encB64, ivB64, secret, aadText) {
    const key = await deriveAesKey(secret);
    const ciphertext = base64Decode(encB64);
    const iv = base64Decode(ivB64);
    const plainBuf = await crypto.subtle.decrypt(
        {
            name: 'AES-GCM',
            iv,
            additionalData: TEXT_ENCODER.encode(String(aadText || '')),
        },
        key,
        ciphertext
    );
    return TEXT_DECODER.decode(plainBuf);
}

async function readJsonBody(request, maxBytes = 16 * 1024) {
    const raw = await request.text();
    if (TEXT_ENCODER.encode(raw).byteLength > maxBytes) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    } catch {
        return null;
    }
}

function getTimeoutSignal(ms) {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

function extractSessionToken(request, body) {
    const fromHeader = (request.headers.get('X-Auth-Session') || '').trim();
    if (fromHeader) return fromHeader;
    const fromBody = typeof body?.sessionToken === 'string' ? body.sessionToken.trim() : '';
    return fromBody;
}

function isOriginPermittedForPost(request, url, env) {
    const origin = (request.headers.get('Origin') || '').trim();
    if (!origin) return true;
    if (origin === url.origin) return true;
    return parseAllowedCorsOrigins(env).has(origin);
}

function runInBackground(options, promise, { isCleanup = false } = {}) {
    const safePromise = Promise.resolve(promise).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(JSON.stringify({ message: 'auth background task failed', error: msg }));
    });
    if (isCleanup && options?.awaitCleanup) {
        return safePromise;
    }
    if (typeof options?.waitUntil === 'function') {
        try {
            options.waitUntil(safePromise);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(JSON.stringify({ message: 'auth waitUntil registration failed', error: msg }));
        }
    }
    return null;
}

async function pruneStaleOAuthSessions(db, nowMs, options = {}) {
    const throttleMs = typeof options.pruneThrottleMs === 'number'
        ? options.pruneThrottleMs
        : DEFAULT_AUTH_PRUNE_THROTTLE_MS;
    if (throttleMs > 0 && nowMs - _lastAuthPruneMs < throttleMs) {
        return;
    }
    _lastAuthPruneMs = nowMs;
    const cutoffIso = new Date(nowMs - OAUTH_SESSION_MAX_IDLE_MS).toISOString();
    await db
        .prepare(
            `DELETE FROM oauth_sessions
             WHERE token_hash IN (
                 SELECT token_hash FROM oauth_sessions
                 WHERE last_used_at < ?
                 ORDER BY last_used_at ASC
                 LIMIT ?
             )`
        )
        .bind(cutoffIso, OAUTH_PRUNE_LIMIT)
        .run();
}

async function enforceUserSessionCap(db, googleSub, maxSessions = OAUTH_MAX_SESSIONS_PER_USER) {
    await db
        .prepare(
            `DELETE FROM oauth_sessions
             WHERE token_hash IN (
                 SELECT token_hash FROM oauth_sessions
                 WHERE google_sub = ?
                 ORDER BY last_used_at DESC
                 LIMIT 100 OFFSET ?
             )`
        )
        .bind(googleSub, maxSessions)
        .run();
}

export async function handleAuthRequest(request, env, options = {}) {
    const corsHeaders = getCorsHeaders(request, env);
    if (request.method.toUpperCase() === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: corsHeaders || { Allow: 'GET, POST, OPTIONS' },
        });
    }
    const res = await routeAuthRequest(request, env, options);
    return withCors(res, corsHeaders);
}

async function routeAuthRequest(request, env, options = {}) {
    const fetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const clientId = String(env?.GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID).trim();
    const clientSecret = String(env?.GOOGLE_CLIENT_SECRET || '').trim();

    try {
        const relPath = url.pathname.replace(/^\/api\/auth\/?/, '');
        const route = relPath.replace(/\/+$/, '');

        // GET /api/auth/status
        if (route === 'status') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            return jsonResponse({
                persistentAuth: Boolean(env?.DB && clientSecret && env?.SHARE_TOKEN_SECRET),
            });
        }

        if (method === 'POST' && !isOriginPermittedForPost(request, url, env)) {
            return errorResponse(403, 'Origen no autorizado.', 'ORIGIN_FORBIDDEN');
        }

        // POST /api/auth/exchange
        if (route === 'exchange') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB || !clientSecret || !env?.SHARE_TOKEN_SECRET) {
                return errorResponse(503, 'Autenticación persistente no configurada en el servidor.', 'AUTH_NOT_CONFIGURED');
            }

            const body = await readJsonBody(request);
            if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');

            const code = typeof body.code === 'string' ? body.code.trim() : '';
            if (code.length < 8 || code.length > 2048) {
                return errorResponse(400, 'Código de autorización inválido.', 'INVALID_CODE');
            }

            const postAuthCodeExchange = async (redirectUri) => {
                const form = new URLSearchParams({
                    grant_type: 'authorization_code',
                    code,
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri,
                });
                const res = await fetchFn('https://oauth2.googleapis.com/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: form.toString(),
                    signal: getTimeoutSignal(10_000),
                });
                const data = await res.json().catch(() => null);
                return { res, data };
            };

            let tokenRes;
            let tokenData = null;
            try {
                ({ res: tokenRes, data: tokenData } = await postAuthCodeExchange('postmessage'));
                if (!tokenRes.ok && tokenData?.error === 'redirect_uri_mismatch') {
                    const fallbackOrigin = (request.headers.get('Origin') || '').trim() || url.origin;
                    if (fallbackOrigin && fallbackOrigin !== 'postmessage') {
                        ({ res: tokenRes, data: tokenData } = await postAuthCodeExchange(fallbackOrigin));
                    }
                }
            } catch (err) {
                console.error(JSON.stringify({ message: 'oauth code exchange network error', error: err?.message || String(err) }));
                return errorResponse(502, 'Error de red al autenticar con Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            if (!tokenRes.ok || !tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
                const googleError = typeof tokenData?.error === 'string' && tokenData.error ? tokenData.error : 'unknown';
                console.error(JSON.stringify({
                    message: 'oauth code exchange failed',
                    status: tokenRes.status,
                    googleError,
                }));
                return jsonResponse({
                    error: 'No se pudo completar el inicio de sesión con Google.',
                    code: 'CODE_EXCHANGE_FAILED',
                    googleError,
                }, 401);
            }

            let userInfo = null;
            try {
                const userRes = await fetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
                    headers: { Authorization: `Bearer ${tokenData.access_token}` },
                    signal: getTimeoutSignal(8_000),
                });
                if (userRes.ok) {
                    userInfo = await userRes.json().catch(() => null);
                }
            } catch (err) {
                console.error(JSON.stringify({ message: 'oauth userinfo network error', error: err?.message || String(err) }));
                return errorResponse(502, 'Error consultando perfil de Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            if (!userInfo || typeof userInfo.sub !== 'string' || !userInfo.sub) {
                return errorResponse(502, 'No se pudo obtener el perfil de la cuenta de Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            const userProfile = {
                name: typeof userInfo.name === 'string' ? userInfo.name : '',
                email: typeof userInfo.email === 'string' ? userInfo.email : '',
                picture: typeof userInfo.picture === 'string' ? userInfo.picture : '',
            };
            const expiresIn = Number(tokenData.expires_in) > 0 ? Number(tokenData.expires_in) : 3600;

            let refreshToken = typeof tokenData.refresh_token === 'string' ? tokenData.refresh_token.trim() : '';
            if (!refreshToken) {
                const prior = await env.DB
                    .prepare(
                        `SELECT token_hash, refresh_token_enc, refresh_token_iv
                         FROM oauth_sessions
                         WHERE google_sub = ?
                         ORDER BY last_used_at DESC
                         LIMIT 1`
                    )
                    .bind(userInfo.sub)
                    .first();
                if (prior?.refresh_token_enc && prior?.refresh_token_iv && prior?.token_hash) {
                    try {
                        refreshToken = await decryptRefreshToken(
                            prior.refresh_token_enc,
                            prior.refresh_token_iv,
                            env.SHARE_TOKEN_SECRET,
                            prior.token_hash
                        );
                    } catch {
                        refreshToken = '';
                    }
                }
            }

            if (!refreshToken) {
                console.log(JSON.stringify({ message: 'oauth exchange ephemeral (no refresh token)' }));
                return jsonResponse({
                    accessToken: tokenData.access_token,
                    expiresIn,
                    sessionToken: null,
                    persistent: false,
                    user: userProfile,
                });
            }

            const sessionToken = generateOpaqueSessionToken();
            const tokenHash = await sha256Hex(sessionToken);
            const encrypted = await encryptRefreshToken(refreshToken, env.SHARE_TOKEN_SECRET, tokenHash);
            const now = new Date().toISOString();

            await env.DB
                .prepare(
                    `INSERT INTO oauth_sessions (
                        token_hash, google_sub, email, name, picture,
                        refresh_token_enc, refresh_token_iv, created_at, last_used_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                    tokenHash,
                    userInfo.sub,
                    userProfile.email || null,
                    userProfile.name || null,
                    userProfile.picture || null,
                    encrypted.enc,
                    encrypted.iv,
                    now,
                    now
                )
                .run();

            const cleanupPromise = (async () => {
                await enforceUserSessionCap(env.DB, userInfo.sub);
                await pruneStaleOAuthSessions(env.DB, Date.now(), options);
            })();
            const bgCleanup = runInBackground(options, cleanupPromise, { isCleanup: true });
            if (bgCleanup) await bgCleanup;

            console.log(JSON.stringify({ message: 'oauth session created', persistent: true }));
            return jsonResponse({
                accessToken: tokenData.access_token,
                expiresIn,
                sessionToken,
                persistent: true,
                user: userProfile,
            });
        }

        // POST /api/auth/refresh
        if (route === 'refresh') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB || !clientSecret || !env?.SHARE_TOKEN_SECRET) {
                return errorResponse(503, 'Autenticación persistente no configurada en el servidor.', 'AUTH_NOT_CONFIGURED');
            }

            const body = await readJsonBody(request);
            const sessionToken = extractSessionToken(request, body);
            if (!sessionToken || sessionToken.length < 16 || sessionToken.length > 256) {
                return errorResponse(401, 'Sesión inválida.', 'SESSION_INVALID');
            }

            const tokenHash = await sha256Hex(sessionToken);
            const sessionRow = await env.DB
                .prepare('SELECT * FROM oauth_sessions WHERE token_hash = ?')
                .bind(tokenHash)
                .first();
            if (!sessionRow) {
                return errorResponse(401, 'Sesión expirada o cerrada.', 'SESSION_INVALID');
            }

            let refreshToken;
            try {
                refreshToken = await decryptRefreshToken(
                    sessionRow.refresh_token_enc,
                    sessionRow.refresh_token_iv,
                    env.SHARE_TOKEN_SECRET,
                    tokenHash
                );
            } catch {
                await env.DB.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind(tokenHash).run();
                return errorResponse(401, 'Sesión inválida.', 'SESSION_INVALID');
            }

            if (!refreshToken) {
                await env.DB.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind(tokenHash).run();
                return errorResponse(401, 'Sesión inválida.', 'SESSION_INVALID');
            }

            const form = new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
                client_id: clientId,
                client_secret: clientSecret,
            });

            let tokenRes;
            let tokenData = null;
            try {
                tokenRes = await fetchFn('https://oauth2.googleapis.com/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: form.toString(),
                    signal: getTimeoutSignal(10_000),
                });
                tokenData = await tokenRes.json().catch(() => null);
            } catch (err) {
                console.error(JSON.stringify({ message: 'oauth refresh network error', error: err?.message || String(err) }));
                return errorResponse(502, 'Error temporal renovando sesión con Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            if ((tokenRes.status === 400 || tokenRes.status === 401) && tokenData?.error === 'invalid_grant') {
                await env.DB.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind(tokenHash).run();
                console.log(JSON.stringify({ message: 'oauth session revoked upstream (invalid_grant)' }));
                return errorResponse(
                    401,
                    'Tu sesión de Google expiró o fue revocada. Iniciá sesión nuevamente.',
                    'REFRESH_REVOKED'
                );
            }

            if (!tokenRes.ok || !tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
                console.error(JSON.stringify({
                    message: 'oauth refresh upstream error',
                    status: tokenRes.status,
                    googleError: tokenData?.error || 'unknown',
                }));
                return errorResponse(502, 'Error temporal renovando sesión con Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            const now = new Date().toISOString();
            const rotatedRefresh = typeof tokenData.refresh_token === 'string' ? tokenData.refresh_token.trim() : '';
            if (rotatedRefresh && rotatedRefresh !== refreshToken) {
                const reEncrypted = await encryptRefreshToken(rotatedRefresh, env.SHARE_TOKEN_SECRET, tokenHash);
                await env.DB
                    .prepare(
                        `UPDATE oauth_sessions
                         SET refresh_token_enc = ?, refresh_token_iv = ?, last_used_at = ?
                         WHERE token_hash = ?`
                    )
                    .bind(reEncrypted.enc, reEncrypted.iv, now, tokenHash)
                    .run();
            } else {
                await env.DB
                    .prepare('UPDATE oauth_sessions SET last_used_at = ? WHERE token_hash = ?')
                    .bind(now, tokenHash)
                    .run();
            }

            const bgCleanup = runInBackground(options, pruneStaleOAuthSessions(env.DB, Date.now(), options), { isCleanup: true });
            if (bgCleanup) await bgCleanup;

            const expiresIn = Number(tokenData.expires_in) > 0 ? Number(tokenData.expires_in) : 3600;
            return jsonResponse({
                accessToken: tokenData.access_token,
                expiresIn,
                user: {
                    name: sessionRow.name || '',
                    email: sessionRow.email || '',
                    picture: sessionRow.picture || '',
                },
            });
        }

        // POST /api/auth/logout
        if (route === 'logout') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB) {
                return jsonResponse({ ok: true });
            }

            const body = await readJsonBody(request);
            const sessionToken = extractSessionToken(request, body);
            if (!sessionToken || sessionToken.length < 16 || sessionToken.length > 256) {
                return jsonResponse({ ok: true });
            }

            const tokenHash = await sha256Hex(sessionToken);
            const sessionRow = await env.DB
                .prepare('SELECT refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE token_hash = ?')
                .bind(tokenHash)
                .first();

            if (sessionRow && env.SHARE_TOKEN_SECRET) {
                try {
                    const refreshToken = await decryptRefreshToken(
                        sessionRow.refresh_token_enc,
                        sessionRow.refresh_token_iv,
                        env.SHARE_TOKEN_SECRET,
                        tokenHash
                    );
                    if (refreshToken) {
                        const form = new URLSearchParams({ token: refreshToken });
                        await fetchFn('https://oauth2.googleapis.com/revoke', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: form.toString(),
                            signal: getTimeoutSignal(5_000),
                        }).catch(() => null);
                    }
                } catch {
                    // ignore decryption or upstream revoke failure during logout
                }
            }

            await env.DB.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind(tokenHash).run();
            console.log(JSON.stringify({ message: 'oauth session logged out' }));
            return jsonResponse({ ok: true });
        }

        return errorResponse(404, 'Ruta de autenticación no encontrada.', 'NOT_FOUND');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ message: 'auth api unhandled error', path: url.pathname, error: message }));
        return errorResponse(500, 'Error interno del servidor.', 'INTERNAL_ERROR');
    }
}
