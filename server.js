/**
 * Moodinfinite dev server
 * -----------------------
 * Mirrors Cloudflare Pages production headers (CSP, COOP, XCTO, XFO,
 * Referrer-Policy, Permissions-Policy), strict static asset allowlisting,
 * /vendor/* self-hosted library resolution, and 404.html fallback.
 *
 * Also mounts /api/auth/*, /api/share/*, and /api/metrics/* locally using
 * lib/*-api.js + lib/local-d1.js for parity with Cloudflare Pages Functions + D1.
 *
 * Usage: node server.js   (default port 3000)
 *        PORT=8080 node server.js
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { handleShareRequest } from './lib/share-api.js';
import { handleAuthRequest } from './lib/auth-api.js';
import { handleMetricsRequest, resetDefaultMetricsRateLimiter } from './lib/metrics-api.js';
import { createLocalD1 } from './lib/local-d1.js';
import { buildLucideIconsBundle } from './scripts/build.mjs';

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.dirname(url.fileURLToPath(import.meta.url));
const IS_TEST_MODE = process.env.MOOD_SHARE_TEST_MODE === '1';

const ALLOWED_ROOT_FILES = new Set([
    'index.html',
    'picker.html',
    'analytics.html',
    'privacy.html',
    'terms.html',
    '404.html',
    'google5b7d05c5585301d3.html',
    'manifest.webmanifest',
    'sw.js',
    'cloud.js',
    'fav_icon.png',
    'fav_icon_alternative.png',
]);

const ALLOWED_TOP_DIRS = new Set([
    'modules',
    'styles',
    'workflows',
    'icons',
    '_branding',
    '_screenshots',
    'vendor',
]);

const SENSITIVE_TOP_ENTRIES = new Set([
    'server.js',
    'package.json',
    'package-lock.json',
    'lib',
    'functions',
    'migrations',
    'tests',
    'scripts',
    'node_modules',
    '_media',
    'core',
    'dist',
    'coverage',
    '_headers',
    'LICENSE',
    'README.md',
    'ROADMAP.md',
    'SHARE_SETUP.md',
    'eslint.config.mjs',
    'jsconfig.json',
]);

const VENDOR_NODE_MODULES_MAP = new Map([
    ['jszip.min.js', path.join(ROOT, 'node_modules', 'jszip', 'dist', 'jszip.min.js')],
    ['jspdf.umd.min.js', path.join(ROOT, 'node_modules', 'jspdf', 'dist', 'jspdf.umd.min.js')],
    ['iconify-icon.min.js', path.join(ROOT, 'node_modules', 'iconify-icon', 'dist', 'iconify-icon.min.js')],
]);

let _cachedDevLucideIconsBuf = null;

// Synced with _headers for local <-> Cloudflare Pages parity
const HTML_CSP = [
    "default-src 'self'",
    "script-src 'self' https://accounts.google.com https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "media-src 'self' blob: data:",
    "connect-src 'self' data: blob: https://moodinfinite.pages.dev https://www.googleapis.com https://oauth2.googleapis.com https://accounts.google.com https://fonts.googleapis.com https://fonts.gstatic.com https://api.iconify.design https://cloudflareinsights.com https://*.cloudflareinsights.com http://127.0.0.1:* https://127.0.0.1:* http://localhost:* https://localhost:* ws://127.0.0.1:* wss://127.0.0.1:* ws://localhost:* wss://localhost:* http://*.local:* https://*.local:* ws://*.local:* wss://*.local:* https://*.ts.net wss://*.ts.net",
    "frame-src 'self' blob: https://accounts.google.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
].join('; ');

const STATIC_SECURITY_HEADERS = {
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
};

const MIME = {
    '.html' : 'text/html; charset=utf-8',
    '.js'   : 'application/javascript; charset=utf-8',
    '.css'  : 'text/css; charset=utf-8',
    '.json' : 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.png'  : 'image/png',
    '.jpg'  : 'image/jpeg',
    '.jpeg' : 'image/jpeg',
    '.gif'  : 'image/gif',
    '.webp' : 'image/webp',
    '.svg'  : 'image/svg+xml',
    '.ico'  : 'image/x-icon',
    '.woff' : 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf'  : 'font/ttf',
    '.otf'  : 'font/otf',
    '.bin'  : 'application/octet-stream',
    '.txt'  : 'text/plain; charset=utf-8',
    '.mp4'  : 'video/mp4',
    '.webm' : 'video/webm',
    '.zip'  : 'application/zip',
    '.mood' : 'application/octet-stream',
    '.moodbundle': 'application/octet-stream',
};

const dbPath = process.env.MOOD_SHARE_DB_PATH || path.join(ROOT, '.mood-share-local.sqlite');
const localD1 = await createLocalD1({ dbPath });
const localEnv = {
    DB: localD1,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || (IS_TEST_MODE ? 'test-google-client-secret' : ''),
    GOOGLE_DRIVE_API_KEY: process.env.GOOGLE_DRIVE_API_KEY || (IS_TEST_MODE ? 'test-drive-api-key' : ''),
    OAUTH_ENC_KEY: process.env.OAUTH_ENC_KEY || '',
    OAUTH_ENC_KEY_PREV: process.env.OAUTH_ENC_KEY_PREV || '',
    SHARE_HMAC_SECRET: process.env.SHARE_HMAC_SECRET || '',
    SHARE_HMAC_SECRET_PREV: process.env.SHARE_HMAC_SECRET_PREV || '',
    METRICS_PEPPER: process.env.METRICS_PEPPER || '',
    SHARE_TOKEN_SECRET: process.env.SHARE_TOKEN_SECRET || crypto.randomBytes(32).toString('hex'),
    SHARE_ALLOWED_ORIGINS: process.env.SHARE_ALLOWED_ORIGINS || (IS_TEST_MODE ? 'https://proxy.example.test' : ''),
    SHARE_PUBLIC_BASE_URL: process.env.SHARE_PUBLIC_BASE_URL || '',
    METRICS_ENABLED: process.env.METRICS_ENABLED || (IS_TEST_MODE ? '1' : '0'),
    METRICS_ADMIN_SUBS: process.env.METRICS_ADMIN_SUBS || '',
    METRICS_ADMIN_EMAILS: process.env.METRICS_ADMIN_EMAILS || '',
    CF_WEB_ANALYTICS_TOKEN: process.env.CF_WEB_ANALYTICS_TOKEN || '',
    TRUST_PROXY_XFF: process.env.TRUST_PROXY_XFF || '0',
};

function createLocalFileCache(maxEntries = 32) {
    const store = new Map();
    const toKey = (req) => (typeof req === 'string' ? req : String(req?.url || ''));

    return {
        async match(req) {
            const key = toKey(req);
            if (!key) return undefined;
            let entry = store.get(key);
            if (!entry) return undefined;
            if (entry.pending) {
                entry = await entry.pending;
            }
            if (!entry || Date.now() >= entry.expiresAt) {
                store.delete(key);
                return undefined;
            }
            return new Response(entry.bytes, {
                status: 200,
                headers: { 'Content-Type': entry.contentType || 'application/zip' },
            });
        },
        async put(req, res) {
            const key = toKey(req);
            if (!key || !res || res.status !== 200) return;
            const cacheControl = res.headers.get('Cache-Control') || '';
            const maxAgeMatch = cacheControl.match(/(?:^|,)\s*max-age=(\d+)/i);
            const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 0;
            if (!Number.isFinite(maxAgeSec) || maxAgeSec <= 0) return;
            const contentType = res.headers.get('Content-Type') || 'application/zip';

            const slot = { pending: null };
            const pending = (async () => {
                try {
                    const ab = await res.arrayBuffer();
                    if (store.get(key) !== slot) return null;
                    const resolved = {
                        bytes: new Uint8Array(ab),
                        contentType,
                        expiresAt: Date.now() + maxAgeSec * 1000,
                    };
                    store.set(key, resolved);
                    while (store.size > maxEntries) {
                        const oldest = store.keys().next().value;
                        if (oldest === undefined) break;
                        store.delete(oldest);
                    }
                    return resolved;
                } catch {
                    if (store.get(key) === slot) store.delete(key);
                    return null;
                }
            })();
            slot.pending = pending;
            store.set(key, slot);
            await pending;
        },
        async delete(req) {
            const key = toKey(req);
            return key ? store.delete(key) : false;
        },
        clear() {
            store.clear();
        },
    };
}

const localFileCache = createLocalFileCache();

const testMockRegistry = {
    tokens: new Map(),
    files: new Map(),
    authCodes: new Map(),
    refreshTokens: new Map(),
    driveMediaFetchCounts: new Map(),
    revokedTokens: [],
    failNextRefreshStatus: null,
};

function createTestFetch() {
    return async (targetUrl, init = {}) => {
        const u = String(targetUrl);
        if (u.startsWith('https://www.googleapis.com/oauth2/v3/userinfo')) {
            const headers = new Headers(init.headers || {});
            const auth = headers.get('Authorization') || '';
            const match = auth.match(/^Bearer\s+(.+)$/i);
            const tok = match ? match[1].trim() : '';
            const user = testMockRegistry.tokens.get(tok);
            if (!user) {
                return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 });
            }
            return new Response(JSON.stringify(user), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        if (u.startsWith('https://www.googleapis.com/drive/v3/files/')) {
            const parsed = new URL(u);
            const fileId = decodeURIComponent(parsed.pathname.split('/files/')[1] || '');
            const file = testMockRegistry.files.get(fileId);

            if (parsed.searchParams.get('alt') === 'media') {
                const prevCount = testMockRegistry.driveMediaFetchCounts.get(fileId) || 0;
                testMockRegistry.driveMediaFetchCounts.set(fileId, prevCount + 1);
                if (file?.driveStatus && file.driveStatus !== 200) {
                    return new Response('Mock Drive error', { status: file.driveStatus });
                }
                if (!file || !file.publicReadable) {
                    return new Response('Forbidden', { status: 403 });
                }
                const payload = file.bytes || Buffer.alloc(0);
                const stream = new ReadableStream({
                    start(controller) {
                        if (payload.length) controller.enqueue(new Uint8Array(payload));
                        controller.close();
                    },
                });
                return new Response(stream, {
                    status: 200,
                    headers: { 'Content-Type': 'application/zip' },
                });
            }

            const headers = new Headers(init.headers || {});
            const auth = headers.get('Authorization') || '';
            const match = auth.match(/^Bearer\s+(.+)$/i);
            const tok = match ? match[1].trim() : '';
            const user = testMockRegistry.tokens.get(tok);
            if (!user) return new Response('Unauthorized', { status: 401 });
            if (!file) return new Response('Not Found', { status: 404 });

            const ownerMismatch = file.ownerSub && file.ownerSub !== user.sub;
            const canShare = !ownerMismatch && file.canShare !== false;
            return new Response(JSON.stringify({
                id: fileId,
                name: file.name || 'board.mood',
                capabilities: { canShare, canEdit: canShare },
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        if (u === 'https://oauth2.googleapis.com/token') {
            const params = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
            const grantType = params.get('grant_type');
            if (grantType === 'authorization_code') {
                const code = params.get('code') || '';
                const redirectUri = params.get('redirect_uri') || '';
                const entry = testMockRegistry.authCodes.get(code);
                if (!entry) {
                    return new Response(JSON.stringify({ error: 'invalid_grant' }), {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                const expectedRedirectUri = entry.expectedRedirectUri || 'postmessage';
                if (redirectUri !== expectedRedirectUri) {
                    return new Response(JSON.stringify({ error: 'redirect_uri_mismatch' }), {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                testMockRegistry.authCodes.delete(code);
                if (entry.user) {
                    testMockRegistry.tokens.set(entry.accessToken, entry.user);
                }
                if (entry.refreshToken) {
                    testMockRegistry.refreshTokens.set(entry.refreshToken, {
                        user: entry.user || null,
                        expiresIn: entry.expiresIn || 3600,
                        nextAccessToken: entry.nextAccessToken || null,
                        rotateTo: entry.rotateTo || null,
                        revoked: false,
                    });
                }
                const out = {
                    access_token: entry.accessToken,
                    expires_in: entry.expiresIn || 3600,
                    token_type: 'Bearer',
                };
                if (entry.refreshToken) out.refresh_token = entry.refreshToken;
                return new Response(JSON.stringify(out), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }

            if (grantType === 'refresh_token') {
                if (testMockRegistry.failNextRefreshStatus) {
                    const failCfg = testMockRegistry.failNextRefreshStatus;
                    testMockRegistry.failNextRefreshStatus = null;
                    return new Response(JSON.stringify({ error: failCfg.error || 'upstream_error' }), {
                        status: failCfg.status || 500,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                const rt = params.get('refresh_token') || '';
                const entry = testMockRegistry.refreshTokens.get(rt);
                if (!entry || entry.revoked) {
                    return new Response(JSON.stringify({ error: 'invalid_grant' }), {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                const nextAccess = entry.nextAccessToken || `refreshed_${crypto.randomUUID()}`;
                entry.nextAccessToken = null;
                if (entry.user) {
                    testMockRegistry.tokens.set(nextAccess, entry.user);
                }
                const out = {
                    access_token: nextAccess,
                    expires_in: entry.expiresIn || 3600,
                    token_type: 'Bearer',
                };
                if (entry.rotateTo) {
                    const newRt = entry.rotateTo;
                    entry.rotateTo = null;
                    testMockRegistry.refreshTokens.delete(rt);
                    testMockRegistry.refreshTokens.set(newRt, entry);
                    out.refresh_token = newRt;
                }
                return new Response(JSON.stringify(out), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }

            return new Response(JSON.stringify({ error: 'unsupported_grant_type' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        if (u === 'https://oauth2.googleapis.com/revoke') {
            const params = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
            const tok = params.get('token') || '';
            testMockRegistry.revokedTokens.push(tok);
            const entry = testMockRegistry.refreshTokens.get(tok);
            if (entry) entry.revoked = true;
            return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        return globalThis.fetch(targetUrl, init);
    };
}

function readNodeRequestBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('Request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

async function handleApiNodeRequest(req, res, rawUrl, handlerFn = handleShareRequest) {
    const origin = `http://${req.headers.host || `${HOST}:${PORT}`}`;
    const fullUrl = new URL(rawUrl, origin);
    const method = (req.method || 'GET').toUpperCase();
    const body = (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') ? undefined : await readNodeRequestBody(req);

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
            v.forEach((entry) => headers.append(k, entry));
        } else {
            headers.set(k, v);
        }
    }

    const webReq = new Request(fullUrl.toString(), { method, headers, body });
    const webRes = await handlerFn(webReq, localEnv, {
        fetchFn: IS_TEST_MODE ? createTestFetch() : globalThis.fetch.bind(globalThis),
        cache: localFileCache,
        clientIp: req.socket?.remoteAddress || '127.0.0.1',
        pruneThrottleMs: IS_TEST_MODE ? 0 : undefined,
        awaitCleanup: IS_TEST_MODE,
        allowTestGeoHeaders: IS_TEST_MODE,
        allowBotUa: IS_TEST_MODE,
    });

    const outHeaders = {};
    webRes.headers.forEach((val, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        outHeaders[key] = val;
    });
    const setCookies = typeof webRes.headers.getSetCookie === 'function'
        ? webRes.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
        outHeaders['set-cookie'] = setCookies;
    } else {
        const singleCookie = webRes.headers.get('set-cookie');
        if (singleCookie) outHeaders['set-cookie'] = [singleCookie];
    }

    res.writeHead(webRes.status, outHeaders);
    if (!webRes.body) {
        res.end();
        return;
    }
    Readable.fromWeb(webRes.body).pipe(res);
}

function applyStaticSecurityHeaders(res, { cacheControl = 'no-cache, must-revalidate' } = {}) {
    for (const [k, v] of Object.entries(STATIC_SECURITY_HEADERS)) {
        res.setHeader(k, v);
    }
    res.setHeader('Cache-Control', cacheControl);
    // Match Cloudflare Pages _headers `/*` rule 1:1 across HTML, /sw.js, and static assets
    res.setHeader('Content-Security-Policy', HTML_CSP);
}

function serveNotFound(req, res, pathname) {
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/html')) {
        const notFoundPath = path.join(ROOT, '404.html');
        fs.readFile(notFoundPath, (err, data) => {
            if (err) {
                applyStaticSecurityHeaders(res, { isHtml: false });
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                return res.end('Not found: ' + pathname);
            }
            applyStaticSecurityHeaders(res, { isHtml: true });
            res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(data);
        });
        return;
    }
    applyStaticSecurityHeaders(res, { isHtml: false });
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found: ' + pathname);
}

function serveVendorAsset(vendorName, req, res, pathname) {
    if (!vendorName || vendorName.includes('/') || vendorName.includes('\\') || vendorName.includes('..')) {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
    }

    // 1. Prefer built dist/vendor/<file> if present
    const distVendorPath = path.join(ROOT, 'dist', 'vendor', vendorName);
    if (fs.existsSync(distVendorPath)) {
        return serveFile(distVendorPath, res, { cacheControl: 'public, max-age=86400' });
    }

    // 2. Fallback to node_modules/ for core vendor libraries
    const nmPath = VENDOR_NODE_MODULES_MAP.get(vendorName);
    if (nmPath && fs.existsSync(nmPath)) {
        return serveFile(nmPath, res, { cacheControl: 'public, max-age=86400' });
    }

    // 3. Dynamically generate & cache lucide-icons.js if dist/ has not been built yet
    if (vendorName === 'lucide-icons.js') {
        try {
            if (!_cachedDevLucideIconsBuf) {
                const built = buildLucideIconsBundle(ROOT);
                _cachedDevLucideIconsBuf = Buffer.from(built.code, 'utf8');
            }
            applyStaticSecurityHeaders(res, { isHtml: false, cacheControl: 'no-cache, must-revalidate' });
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            return res.end(_cachedDevLucideIconsBuf);
        } catch (err) {
            console.error('[Server] Failed to build lucide-icons.js on demand:', err?.message || err);
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Server error');
        }
    }

    return serveNotFound(req, res, pathname);
}

const server = http.createServer(async (req, res) => {
    const rawUrlPath = (req.url || '/').split('?')[0].split('#')[0];
    let pathname;
    try {
        pathname = decodeURIComponent(rawUrlPath);
    } catch {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad request');
    }

    if (pathname.includes('\0')) {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad request');
    }

    if (IS_TEST_MODE && pathname === '/__test__/share-mock' && (req.method || '').toUpperCase() === 'POST') {
        try {
            const raw = await readNodeRequestBody(req);
            const payload = JSON.parse(raw.toString('utf8') || '{}');
            if (payload.reset) {
                testMockRegistry.tokens.clear();
                testMockRegistry.files.clear();
                testMockRegistry.authCodes.clear();
                testMockRegistry.refreshTokens.clear();
                testMockRegistry.driveMediaFetchCounts.clear();
                testMockRegistry.revokedTokens.length = 0;
                testMockRegistry.failNextRefreshStatus = null;
                localFileCache.clear();
                resetDefaultMetricsRateLimiter();
            }
            if (payload.tokens && typeof payload.tokens === 'object') {
                for (const [tok, info] of Object.entries(payload.tokens)) {
                    if (info === null) testMockRegistry.tokens.delete(tok);
                    else testMockRegistry.tokens.set(tok, info);
                }
            }
            if (payload.files && typeof payload.files === 'object') {
                for (const [fid, info] of Object.entries(payload.files)) {
                    if (info === null) testMockRegistry.files.delete(fid);
                    else {
                        testMockRegistry.files.set(fid, {
                            ...info,
                            bytes: info.bytesBase64 ? Buffer.from(info.bytesBase64, 'base64') : Buffer.alloc(0),
                        });
                    }
                }
            }
            if (payload.authCodes && typeof payload.authCodes === 'object') {
                for (const [code, info] of Object.entries(payload.authCodes)) {
                    if (info === null) testMockRegistry.authCodes.delete(code);
                    else testMockRegistry.authCodes.set(code, info);
                }
            }
            if (payload.refreshTokens && typeof payload.refreshTokens === 'object') {
                for (const [rt, info] of Object.entries(payload.refreshTokens)) {
                    if (info === null) testMockRegistry.refreshTokens.delete(rt);
                    else testMockRegistry.refreshTokens.set(rt, info);
                }
            }
            if ('failNextRefreshStatus' in payload) {
                testMockRegistry.failNextRefreshStatus = payload.failNextRefreshStatus;
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ ok: true }));
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ error: err?.message || 'Invalid mock payload' }));
        }
    }

    if (IS_TEST_MODE && pathname === '/__test__/auth-mock-state' && (req.method || '').toUpperCase() === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            revokedTokens: testMockRegistry.revokedTokens,
        }));
    }

    if (IS_TEST_MODE && pathname === '/__test__/share-mock-state' && (req.method || '').toUpperCase() === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({
            driveMediaFetchCounts: Object.fromEntries(testMockRegistry.driveMediaFetchCounts),
        }));
    }

    if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) {
        try {
            await handleApiNodeRequest(req, res, req.url || pathname, handleAuthRequest);
        } catch (err) {
            console.error('[Server] Auth API error:', err);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
            }
        }
        return;
    }

    if (pathname === '/api/metrics' || pathname.startsWith('/api/metrics/')) {
        try {
            await handleApiNodeRequest(req, res, req.url || pathname, handleMetricsRequest);
        } catch (err) {
            console.error('[Server] Metrics API error:', err);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
            }
        }
        return;
    }

    if (pathname === '/api/share' || pathname.startsWith('/api/share/')) {
        try {
            await handleApiNodeRequest(req, res, req.url || pathname, handleShareRequest);
        } catch (err) {
            console.error('[Server] API error:', err);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
            }
        }
        return;
    }

    // Default to index.html
    if (pathname === '/' || pathname === '') pathname = '/index.html';

    // Reject path traversal attempts or backslashes outright with 403
    const rawSegments = pathname.split('/').filter(Boolean);
    if (
        pathname.includes('\\')
        || rawSegments.some((seg) => seg === '..' || seg === '.' || seg.startsWith('.'))
    ) {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
    }

    const filePath = path.resolve(ROOT, pathname.replace(/^\/+/, ''));
    const rel = path.relative(ROOT, filePath);
    const segments = rel.split(path.sep).filter(Boolean);

    if (
        rel.startsWith('..')
        || path.isAbsolute(rel)
        || segments.length === 0
        || segments.some((seg) => seg.startsWith('.'))
    ) {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
    }

    const top = segments[0];

    // Sensitive repository/backend paths ALWAYS return 403 Forbidden (even with Accept: text/html)
    if (SENSITIVE_TOP_ENTRIES.has(top) || top.startsWith('wrangler')) {
        applyStaticSecurityHeaders(res, { isHtml: false });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
    }

    // Self-hosted /vendor/* resolver (dist/vendor -> node_modules -> dynamic lucide-icons.js)
    if (top === 'vendor') {
        if (segments.length !== 2) {
            return serveNotFound(req, res, pathname);
        }
        return serveVendorAsset(segments[1], req, res, pathname);
    }

    const isPicker = top === 'picker.html' || top === 'picker';
    const resolvedFilePath = top === 'picker' ? path.join(ROOT, 'picker.html') : filePath;
    const isAllowedRootFile = segments.length === 1 && (ALLOWED_ROOT_FILES.has(top) || top === 'picker');
    const isAllowedSubpath = segments.length >= 2 && ALLOWED_TOP_DIRS.has(top);

    if (!isAllowedRootFile && !isAllowedSubpath) {
        // Any non-whitelisted path that actually exists on disk is blocked with 403;
        // genuinely nonexistent routes return 404 (with 404.html for HTML navigations).
        if (fs.existsSync(filePath)) {
            applyStaticSecurityHeaders(res, { isHtml: false });
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Forbidden');
        }
        return serveNotFound(req, res, pathname);
    }

    fs.stat(resolvedFilePath, (err, stat) => {
        if (err || !stat.isFile()) {
            return serveNotFound(req, res, pathname);
        }
        serveFile(resolvedFilePath, res, {
            extraHeaders: isPicker
                ? {
                    'Cross-Origin-Opener-Policy': 'unsafe-none',
                    'X-Robots-Tag': 'noindex, nofollow',
                }
                : null,
        });
    });
});

function serveFile(filePath, res, { cacheControl = 'no-cache, must-revalidate', extraHeaders = null } = {}) {
    const ext = path.extname(filePath).toLowerCase();
    const mimeType = MIME[ext] || 'application/octet-stream';
    const isHtml = ext === '.html';

    fs.readFile(filePath, (err, data) => {
        if (err) {
            applyStaticSecurityHeaders(res, { isHtml: false });
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Server error');
        }
        applyStaticSecurityHeaders(res, { isHtml, cacheControl });
        if (extraHeaders && typeof extraHeaders === 'object') {
            for (const [k, v] of Object.entries(extraHeaders)) {
                res.setHeader(k, v);
            }
        }
        res.writeHead(200, { 'Content-Type': mimeType });
        res.end(data);
    });
}

server.listen(PORT, HOST, () => {
    console.log(`\n  Moodinfinite dev server`);
    console.log(`  ➜  http://${HOST}:${PORT}/\n`);
});

function shutdown() {
    server.close(() => process.exit(0));
    if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
    }
    setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
