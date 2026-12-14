/**
 * Web-standard OAuth persistent session handler for Moodinfinite.
 * Exchanges authorization codes for encrypted Google refresh tokens in D1
 * and mints fresh short-lived access tokens without interrupting users.
 * Runs identically in Cloudflare Pages Functions and local Node.js (server.js).
 */

import {
    parseAllowedCorsOrigins,
    getCorsHeaders,
    withCors,
    jsonResponse,
    errorResponse,
    readJsonBody,
    getTimeoutSignal,
    isHttpsRequest,
    isOriginPermittedForPost,
    hasCsrfHeader,
    parseCookies,
    serializeCookie,
    runInBackground,
    base64Encode,
    base64Decode,
    base64UrlEncode,
    sha256Hex,
    verifyGoogleUserInfo,
    TEXT_ENCODER,
    TEXT_DECODER,
} from './http.js';

const DEFAULT_GOOGLE_CLIENT_ID = '437663034251-o3spsku9k6ud9p6un3og7s97vklt9vas.apps.googleusercontent.com';
const OAUTH_SESSION_COOKIE = 'mood_oauth_session';
const OAUTH_SESSION_COOKIE_PATH = '/api/auth';
const OAUTH_SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 15552000s (180 days)
const OAUTH_SESSION_MAX_IDLE_MS = OAUTH_SESSION_MAX_AGE_SECONDS * 1000;
const OAUTH_MAX_SESSIONS_PER_USER = 25;
const OAUTH_PRUNE_LIMIT = 100;
const DEFAULT_AUTH_PRUNE_THROTTLE_MS = 15 * 60 * 1000;
const CIPHERTEXT_V2_PREFIX = 'v2:';

let _lastAuthPruneMs = 0;

function getPrimaryOAuthEncKey(env) {
    if (typeof env?.OAUTH_ENC_KEY === 'string' && env.OAUTH_ENC_KEY.trim()) {
        return env.OAUTH_ENC_KEY.trim();
    }
    if (typeof env?.SHARE_TOKEN_SECRET === 'string' && env.SHARE_TOKEN_SECRET.trim()) {
        return env.SHARE_TOKEN_SECRET.trim();
    }
    return '';
}

function getOAuthEncKeyring(env) {
    const candidates = [env?.OAUTH_ENC_KEY, env?.OAUTH_ENC_KEY_PREV, env?.SHARE_TOKEN_SECRET];
    const seen = new Set();
    const out = [];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const trimmed = candidate.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

function generateOpaqueSessionToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return base64UrlEncode(bytes);
}

async function deriveAesKey(secret, version = 'v2') {
    const domain = version === 'v1'
        ? `moodinfinite-oauth-refresh-v1:${String(secret || '')}`
        : `moodinfinite-oauth-refresh-v2:${String(secret || '')}`;
    const material = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(domain));
    return crypto.subtle.importKey(
        'raw',
        material,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt']
    );
}

async function encryptRefreshToken(plaintext, secret, aadText) {
    const key = await deriveAesKey(secret, 'v2');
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
        enc: `${CIPHERTEXT_V2_PREFIX}${base64Encode(new Uint8Array(ciphertext))}`,
        iv: base64Encode(iv),
    };
}

async function decryptRefreshTokenRaw(encB64, ivB64, secret, version, aadText) {
    const key = await deriveAesKey(secret, version);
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

async function decryptRefreshTokenWithKeyring(encValue, ivB64, env, aadText) {
    if (typeof encValue !== 'string' || !encValue || typeof ivB64 !== 'string' || !ivB64) {
        throw new Error('Missing ciphertext or IV');
    }
    const keyring = getOAuthEncKeyring(env);
    if (keyring.length === 0) {
        throw new Error('No OAuth encryption key configured');
    }

    const isV2 = encValue.startsWith(CIPHERTEXT_V2_PREFIX);
    const payloadB64 = isV2 ? encValue.slice(CIPHERTEXT_V2_PREFIX.length) : encValue;
    const versionsToTry = isV2 ? ['v2'] : ['v1', 'v2'];
    const primaryKey = getPrimaryOAuthEncKey(env);

    for (const version of versionsToTry) {
        for (const secret of keyring) {
            try {
                const plaintext = await decryptRefreshTokenRaw(payloadB64, ivB64, secret, version, aadText);
                const needsReencrypt = version !== 'v2' || secret !== primaryKey;
                return { plaintext, needsReencrypt };
            } catch {
                // try next key/version
            }
        }
    }

    throw new Error('Failed to decrypt refresh token with configured keyring');
}

function buildSessionCookieHeader(request, url, env, tokenValue, maxAgeSeconds) {
    const https = isHttpsRequest(request, url);
    const origin = (request.headers.get('Origin') || '').trim();
    const isCrossOriginAllowed = Boolean(
        origin
        && origin !== url.origin
        && parseAllowedCorsOrigins(env).has(origin)
    );
    const sameSite = isCrossOriginAllowed && https ? 'None' : 'Lax';
    const secure = https;

    return serializeCookie(OAUTH_SESSION_COOKIE, tokenValue, {
        httpOnly: true,
        secure,
        sameSite,
        path: OAUTH_SESSION_COOKIE_PATH,
        maxAge: maxAgeSeconds,
    });
}

function buildClearSessionCookieHeader(request, url, env) {
    return buildSessionCookieHeader(request, url, env, '', 0);
}

function extractSessionToken(request, body) {
    const cookies = parseCookies(request);
    const fromCookie = typeof cookies[OAUTH_SESSION_COOKIE] === 'string'
        ? cookies[OAUTH_SESSION_COOKIE].trim()
        : '';
    if (fromCookie) return { token: fromCookie, source: 'cookie' };

    const fromHeader = (request.headers.get('X-Auth-Session') || '').trim();
    if (fromHeader) return { token: fromHeader, source: 'header' };

    const fromBody = typeof body?.sessionToken === 'string' ? body.sessionToken.trim() : '';
    if (fromBody) return { token: fromBody, source: 'body' };

    return { token: '', source: 'none' };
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
    const corsHeaders = getCorsHeaders(request, env, {
        methods: 'GET, POST, OPTIONS',
        headers: 'Authorization, Content-Type, X-Auth-Session, X-Requested-With',
        credentials: true,
    });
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
        const primaryKey = getPrimaryOAuthEncKey(env);

        // GET /api/auth/status
        if (route === 'status') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            const persistentAuth = Boolean(env?.DB && clientSecret && primaryKey);
            const cookies = parseCookies(request);
            const hasSession = Boolean(
                typeof cookies[OAUTH_SESSION_COOKIE] === 'string' && cookies[OAUTH_SESSION_COOKIE].trim()
            );
            return jsonResponse({
                persistentAuth,
                hasSession,
            });
        }

        if (method === 'POST') {
            if (!isOriginPermittedForPost(request, url, env)) {
                return errorResponse(403, 'Origen no autorizado.', 'ORIGIN_FORBIDDEN');
            }
            if (!hasCsrfHeader(request)) {
                return errorResponse(403, 'Cabecera anti-CSRF requerida.', 'CSRF_REQUIRED');
            }
        }

        // POST /api/auth/exchange
        if (route === 'exchange') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB || !clientSecret || !primaryKey) {
                return errorResponse(503, 'Autenticación persistente no configurada en el servidor.', 'AUTH_NOT_CONFIGURED');
            }

            const body = await readJsonBody(request, 16 * 1024);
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

            const userInfo = await verifyGoogleUserInfo(tokenData.access_token, fetchFn);
            if (!userInfo) {
                return errorResponse(502, 'No se pudo obtener el perfil de la cuenta de Google.', 'GOOGLE_UPSTREAM_ERROR');
            }

            const userProfile = {
                name: userInfo.name,
                email: userInfo.email,
                picture: userInfo.picture,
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
                        const dec = await decryptRefreshTokenWithKeyring(
                            prior.refresh_token_enc,
                            prior.refresh_token_iv,
                            env,
                            prior.token_hash
                        );
                        refreshToken = dec.plaintext;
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
                    persistent: false,
                    cookieSet: false,
                    user: userProfile,
                });
            }

            const sessionToken = generateOpaqueSessionToken();
            const tokenHash = await sha256Hex(sessionToken);
            const encrypted = await encryptRefreshToken(refreshToken, primaryKey, tokenHash);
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
            const bgCleanup = runInBackground(options, cleanupPromise, { label: 'auth', isCleanup: true });
            if (bgCleanup) await bgCleanup;

            const setCookie = buildSessionCookieHeader(request, url, env, sessionToken, OAUTH_SESSION_MAX_AGE_SECONDS);
            console.log(JSON.stringify({ message: 'oauth session created', persistent: true }));
            return jsonResponse(
                {
                    accessToken: tokenData.access_token,
                    expiresIn,
                    persistent: true,
                    cookieSet: true,
                    user: userProfile,
                },
                200,
                { 'Set-Cookie': setCookie }
            );
        }

        // POST /api/auth/refresh
        if (route === 'refresh') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!env?.DB || !clientSecret || !primaryKey) {
                return errorResponse(503, 'Autenticación persistente no configurada en el servidor.', 'AUTH_NOT_CONFIGURED');
            }

            const body = await readJsonBody(request, 16 * 1024, { allowEmpty: true });
            const { token: sessionToken, source } = extractSessionToken(request, body);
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
            let needsReencrypt = false;
            try {
                const dec = await decryptRefreshTokenWithKeyring(
                    sessionRow.refresh_token_enc,
                    sessionRow.refresh_token_iv,
                    env,
                    tokenHash
                );
                refreshToken = dec.plaintext;
                needsReencrypt = dec.needsReencrypt;
            } catch {
                // NEVER delete oauth_sessions row on AES-GCM decrypt failure so key-rotation
                // misconfigurations cannot wipe user sessions.
                console.error(JSON.stringify({ message: 'oauth decrypt failed (check OAUTH_ENC_KEY)' }));
                return errorResponse(401, 'Sesión inválida.', 'SESSION_INVALID');
            }

            if (!refreshToken) {
                console.error(JSON.stringify({ message: 'oauth decrypted empty refresh token' }));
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
                const clearCookie = buildClearSessionCookieHeader(request, url, env);
                return errorResponse(
                    401,
                    'Tu sesión de Google expiró o fue revocada. Iniciá sesión nuevamente.',
                    'REFRESH_REVOKED',
                    { 'Set-Cookie': clearCookie }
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
            const nextRefresh = rotatedRefresh && rotatedRefresh !== refreshToken ? rotatedRefresh : refreshToken;
            if ((rotatedRefresh && rotatedRefresh !== refreshToken) || needsReencrypt) {
                const reEncrypted = await encryptRefreshToken(nextRefresh, primaryKey, tokenHash);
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

            const bgCleanup = runInBackground(options, pruneStaleOAuthSessions(env.DB, Date.now(), options), {
                label: 'auth',
                isCleanup: true,
            });
            if (bgCleanup) await bgCleanup;

            const extraHeaders = {};
            if (source !== 'cookie') {
                // Transparently upgrade legacy header/body sessions to an HttpOnly cookie.
                extraHeaders['Set-Cookie'] = buildSessionCookieHeader(
                    request,
                    url,
                    env,
                    sessionToken,
                    OAUTH_SESSION_MAX_AGE_SECONDS
                );
            }

            const expiresIn = Number(tokenData.expires_in) > 0 ? Number(tokenData.expires_in) : 3600;
            return jsonResponse(
                {
                    accessToken: tokenData.access_token,
                    expiresIn,
                    cookieSet: true,
                    user: {
                        name: sessionRow.name || '',
                        email: sessionRow.email || '',
                        picture: sessionRow.picture || '',
                    },
                },
                200,
                extraHeaders
            );
        }

        // POST /api/auth/logout
        if (route === 'logout') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            const clearCookie = buildClearSessionCookieHeader(request, url, env);
            if (!env?.DB) {
                return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
            }

            const body = await readJsonBody(request, 16 * 1024, { allowEmpty: true });
            const { token: sessionToken } = extractSessionToken(request, body);
            if (!sessionToken || sessionToken.length < 16 || sessionToken.length > 256) {
                return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
            }

            const allDevices = body?.allDevices === true;
            const tokenHash = await sha256Hex(sessionToken);
            const sessionRow = await env.DB
                .prepare('SELECT token_hash, google_sub, refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE token_hash = ?')
                .bind(tokenHash)
                .first();

            let refreshToken = '';
            if (sessionRow && getOAuthEncKeyring(env).length > 0) {
                try {
                    const dec = await decryptRefreshTokenWithKeyring(
                        sessionRow.refresh_token_enc,
                        sessionRow.refresh_token_iv,
                        env,
                        tokenHash
                    );
                    refreshToken = dec.plaintext;
                } catch {
                    // ignore decryption failure during logout
                }
            }

            if (allDevices && sessionRow?.google_sub) {
                await env.DB.prepare('DELETE FROM oauth_sessions WHERE google_sub = ?').bind(sessionRow.google_sub).run();
            } else {
                await env.DB.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind(tokenHash).run();
            }

            let shouldRevokeUpstream = Boolean(refreshToken);
            if (shouldRevokeUpstream && !allDevices && sessionRow?.google_sub) {
                const siblingsRes = await env.DB
                    .prepare('SELECT token_hash, refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE google_sub = ?')
                    .bind(sessionRow.google_sub)
                    .all()
                    .catch(() => null);
                for (const sibling of siblingsRes?.results || []) {
                    try {
                        const dec = await decryptRefreshTokenWithKeyring(
                            sibling.refresh_token_enc,
                            sibling.refresh_token_iv,
                            env,
                            sibling.token_hash
                        );
                        if (dec.plaintext === refreshToken) {
                            shouldRevokeUpstream = false;
                            break;
                        }
                    } catch {
                        // ignore undecryptable sibling
                    }
                }
            }

            if (shouldRevokeUpstream) {
                const form = new URLSearchParams({ token: refreshToken });
                await fetchFn('https://oauth2.googleapis.com/revoke', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: form.toString(),
                    signal: getTimeoutSignal(5_000),
                }).catch(() => null);
            }

            console.log(JSON.stringify({ message: 'oauth session logged out', allDevices, revokedUpstream: shouldRevokeUpstream }));
            return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
        }

        return errorResponse(404, 'Ruta de autenticación no encontrada.', 'NOT_FOUND');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ message: 'auth api unhandled error', path: url.pathname, error: message }));
        return errorResponse(500, 'Error interno del servidor.', 'INTERNAL_ERROR');
    }
}
