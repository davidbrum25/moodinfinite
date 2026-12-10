/**
 * Shared HTTP, CORS, cookie, IP hashing, CSRF, and Web Crypto helpers for
 * Moodinfinite backend API handlers (Cloudflare Pages Functions + Node.js parity).
 */

export const DEFAULT_CORS_ORIGINS = ['https://moodinfinite.pages.dev'];

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function parseAllowedCorsOrigins(env) {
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

export function getCorsHeaders(
    request,
    env,
    {
        methods = 'GET, POST, OPTIONS',
        headers = 'Authorization, Content-Type',
        exposeHeaders = '',
        credentials = false,
    } = {}
) {
    const origin = (request.headers.get('Origin') || '').trim();
    if (!origin) return null;
    const allowed = parseAllowedCorsOrigins(env);
    if (!allowed.has(origin)) return null;
    const out = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': methods,
        'Access-Control-Allow-Headers': headers,
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
    };
    if (exposeHeaders) {
        out['Access-Control-Expose-Headers'] = exposeHeaders;
    }
    if (credentials) {
        out['Access-Control-Allow-Credentials'] = 'true';
    }
    return out;
}

export function withCors(response, corsHeaders) {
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

export function jsonResponse(data, status = 200, extraHeaders = {}) {
    const headers = new Headers({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
    });

    if (extraHeaders instanceof Headers) {
        extraHeaders.forEach((value, key) => {
            if (key.toLowerCase() === 'set-cookie') headers.append(key, value);
            else headers.set(key, value);
        });
        if (typeof extraHeaders.getSetCookie === 'function') {
            const cookies = extraHeaders.getSetCookie();
            if (cookies.length > 0) {
                headers.delete('set-cookie');
                for (const c of cookies) headers.append('Set-Cookie', c);
            }
        }
    } else if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [key, value] of Object.entries(extraHeaders)) {
            if (value === undefined || value === null) continue;
            if (Array.isArray(value)) {
                for (const item of value) {
                    if (item !== undefined && item !== null) headers.append(key, String(item));
                }
            } else if (key.toLowerCase() === 'set-cookie') {
                headers.append(key, String(value));
            } else {
                headers.set(key, String(value));
            }
        }
    }

    return new Response(JSON.stringify(data), { status, headers });
}

export function errorResponse(status, error, code, extraHeaders = {}) {
    return jsonResponse({ error, code }, status, extraHeaders);
}

export function getBearerToken(request) {
    const auth = request.headers.get('Authorization') || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

export async function readJsonBody(request, maxBytes = 32_768, { allowEmpty = false } = {}) {
    try {
        const raw = await request.text();
        if (TEXT_ENCODER.encode(raw).byteLength > maxBytes) {
            return null;
        }
        if (!raw || !raw.trim()) {
            return allowEmpty ? {} : null;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function getTimeoutSignal(ms) {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

export function isHttpsRequest(request, url) {
    const parsedUrl = url || new URL(request.url);
    if (parsedUrl.protocol === 'https:') return true;
    const xfp = (request.headers.get('X-Forwarded-Proto') || '').split(',')[0].trim().toLowerCase();
    if (xfp === 'https') return true;
    const cfVisitor = request.headers.get('CF-Visitor') || '';
    if (cfVisitor.includes('"https"')) return true;
    return false;
}

export function getClientIp(request, env = {}, options = {}) {
    const cfIp = (request.headers.get('CF-Connecting-IP') || '').trim();
    if (cfIp) return cfIp;

    const optIp = typeof options?.clientIp === 'string' ? options.clientIp.trim() : '';
    if (optIp) return optIp.replace(/^::ffff:/i, '');

    if (env?.TRUST_PROXY_XFF === '1') {
        const xff = (request.headers.get('X-Forwarded-For') || '').split(',')[0]?.trim();
        if (xff) return xff;
    }

    return 'local';
}

export async function hashClientIp(request, env = {}, options = {}, salt = '') {
    const ip = getClientIp(request, env, options);
    const input = salt ? `${ip}|${salt}` : ip;
    return sha256HexPrefix(input, 8);
}

export function isOriginPermittedForPost(request, url, env, { requireOrigin = false } = {}) {
    const parsedUrl = url || new URL(request.url);
    const origin = (request.headers.get('Origin') || '').trim();
    const secFetchSite = (request.headers.get('Sec-Fetch-Site') || '').trim().toLowerCase();
    const allowed = parseAllowedCorsOrigins(env);

    if (origin) {
        if (origin === parsedUrl.origin) return true;
        if (allowed.has(origin)) return true;
        return false;
    }

    if (secFetchSite === 'cross-site') {
        return false;
    }

    if (!requireOrigin) {
        return true;
    }

    const referer = (request.headers.get('Referer') || '').trim();
    if (referer) {
        try {
            const refOrigin = new URL(referer).origin;
            if (refOrigin === parsedUrl.origin || allowed.has(refOrigin)) {
                return true;
            }
        } catch {
            // invalid referer
        }
    }

    return false;
}

export function hasCsrfHeader(request) {
    const val = (request.headers.get('X-Requested-With') || '').trim();
    return val.length > 0;
}

export function parseCookies(request) {
    const out = Object.create(null);
    const raw = request.headers.get('Cookie') || '';
    if (!raw) return out;
    for (const part of raw.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx <= 0) continue;
        const name = part.slice(0, eqIdx).trim();
        if (!name) continue;
        if (Object.prototype.hasOwnProperty.call(out, name)) continue;
        let val = part.slice(eqIdx + 1).trim();
        if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
            val = val.slice(1, -1);
        }
        try {
            out[name] = decodeURIComponent(val);
        } catch {
            out[name] = val;
        }
    }
    return out;
}

export function serializeCookie(
    name,
    value,
    {
        httpOnly = true,
        secure = false,
        sameSite = 'Lax',
        path = '/',
        maxAge,
    } = {}
) {
    const parts = [`${name}=${encodeURIComponent(String(value ?? ''))}`];
    if (path) parts.push(`Path=${path}`);
    if (typeof maxAge === 'number' && Number.isFinite(maxAge)) {
        parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
    }
    if (httpOnly) parts.push('HttpOnly');
    if (sameSite) parts.push(`SameSite=${sameSite}`);
    if (secure) parts.push('Secure');
    return parts.join('; ');
}

export function runInBackground(options, promise, { label = 'background', isCleanup = false } = {}) {
    const safePromise = Promise.resolve(promise).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(JSON.stringify({ message: `${label} background task failed`, error: msg }));
    });
    if (isCleanup && options?.awaitCleanup) {
        return safePromise;
    }
    if (typeof options?.waitUntil === 'function') {
        try {
            options.waitUntil(safePromise);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(JSON.stringify({ message: `${label} waitUntil registration failed`, error: msg }));
        }
    }
    return null;
}

export function bytesToHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex) {
    if (typeof hex !== 'string' || hex.length % 2 !== 0) return new Uint8Array(0);
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

export function base64Encode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

export function base64Decode(b64) {
    const binary = atob(String(b64 || ''));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

export function base64UrlEncode(bytes) {
    return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str) {
    if (typeof str !== 'string' || !str) return null;
    try {
        const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
        return base64Decode(padded);
    } catch {
        return null;
    }
}

export async function sha256Bytes(value) {
    const buf = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(String(value ?? '')));
    return new Uint8Array(buf);
}

export async function sha256Hex(value) {
    return bytesToHex(await sha256Bytes(value));
}

export async function sha256HexPrefix(value, byteCount = 8) {
    const bytes = await sha256Bytes(value);
    return bytesToHex(bytes.slice(0, byteCount));
}

export async function timingSafeEqualStrings(a, b) {
    const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
    if (typeof crypto.subtle.timingSafeEqual === 'function') {
        return crypto.subtle.timingSafeEqual(hashA, hashB);
    }
    let diff = 0;
    for (let i = 0; i < hashA.length; i++) {
        diff |= hashA[i] ^ hashB[i];
    }
    return diff === 0;
}

export async function verifyGoogleUserInfo(accessToken, fetchFn) {
    if (!accessToken || typeof accessToken !== 'string') return null;
    try {
        const res = await fetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: getTimeoutSignal(8_000),
        });
        if (!res.ok) return null;
        const info = await res.json().catch(() => null);
        if (!info || typeof info.sub !== 'string' || !info.sub) return null;
        return {
            sub: info.sub,
            email: typeof info.email === 'string' ? info.email : '',
            name: typeof info.name === 'string' ? info.name : '',
            picture: typeof info.picture === 'string' ? info.picture : '',
        };
    } catch {
        return null;
    }
}

export { TEXT_ENCODER, TEXT_DECODER };
