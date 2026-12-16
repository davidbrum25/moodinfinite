/**
 * Web-standard Share API handler for Moodinfinite.
 * Runs identically in Cloudflare Pages Functions (Workers runtime + D1)
 * and locally in Node.js (server.js + lib/local-d1.js).
 */

import { patchZipJsonEntries } from './zip-patcher.js';
import {
    getCorsHeaders,
    withCors,
    jsonResponse,
    errorResponse,
    getBearerToken,
    readJsonBody,
    getTimeoutSignal,
    hashClientIp,
    runInBackground,
    bytesToHex,
    hexToBytes,
    base64UrlEncode,
    base64UrlDecode,
    timingSafeEqualStrings,
    verifyGoogleUserInfo,
    TEXT_ENCODER,
    TEXT_DECODER,
} from './http.js';

const ALLOWED_BOARD_TYPES = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt', 'moodbundle']);
const ALLOWED_ACCESS_MODES = new Set(['view', 'copy']);
const ALLOWED_DECISIONS = new Set(['approved', 'changes_requested']);

const SHARE_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;
const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

const SLUG_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
const UNLOCK_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_UNLOCK = 10;
const RATE_LIMIT_GLOBAL_UNLOCK_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX_UNLOCK_GLOBAL = 50;
const RATE_LIMIT_MAX_REVIEWS = 10;
const RATE_LIMIT_MAX_COMMENTS = 30;
const RATE_LIMIT_PRUNE_WINDOW_MS = Math.max(RATE_LIMIT_WINDOW_MS, RATE_LIMIT_GLOBAL_UNLOCK_WINDOW_MS);
const RATE_LIMIT_PRUNE_LIMIT = 100;
const DEFAULT_PRUNE_THROTTLE_MS = 5 * 60 * 1000;
const FILE_CACHE_TTL_SECONDS = 600;
const PBKDF2_ITERATIONS = 100_000;
const MAX_SHARE_ZIP_BYTES = 45 * 1024 * 1024;
const DRIVE_FILE_FETCH_TIMEOUT_MS = 15_000;

let _lastRateLimitPruneMs = 0;

function normalizePublicBaseUrl(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
        const parsed = new URL(raw.trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
        let pathname = parsed.pathname || '/';
        if (!pathname.endsWith('/')) pathname = `${pathname}/`;
        return new URL(pathname, parsed.origin).toString();
    } catch {
        return null;
    }
}

function getPrimaryShareHmacSecret(env) {
    if (typeof env?.SHARE_HMAC_SECRET === 'string' && env.SHARE_HMAC_SECRET.trim()) {
        return env.SHARE_HMAC_SECRET.trim();
    }
    if (typeof env?.SHARE_TOKEN_SECRET === 'string' && env.SHARE_TOKEN_SECRET.trim()) {
        return env.SHARE_TOKEN_SECRET.trim();
    }
    return '';
}

function getShareHmacSecrets(env) {
    const candidates = [env?.SHARE_HMAC_SECRET, env?.SHARE_HMAC_SECRET_PREV, env?.SHARE_TOKEN_SECRET];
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

function generateShareId(length = 10) {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < length; i++) {
        out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
    }
    return out;
}

function generateSaltHex(byteLength = 16) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return bytesToHex(bytes);
}

async function hashPasscode(passcode, saltHex) {
    const keyMaterial = await crypto.subtle.importKey(
        'raw',
        TEXT_ENCODER.encode(String(passcode)),
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
        {
            name: 'PBKDF2',
            salt: hexToBytes(saltHex),
            iterations: PBKDF2_ITERATIONS,
            hash: 'SHA-256',
        },
        keyMaterial,
        256
    );
    return bytesToHex(new Uint8Array(derived));
}

async function importHmacKey(secret, version = 'v2') {
    const material = version === 'v1'
        ? String(secret)
        : `moodinfinite-share-hmac-v2:${String(secret)}`;
    return crypto.subtle.importKey(
        'raw',
        TEXT_ENCODER.encode(material),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify']
    );
}

async function signUnlockToken(shareId, passcodeVersion, secret) {
    const expiresAt = Date.now() + UNLOCK_TOKEN_TTL_MS;
    const payload = JSON.stringify({ sid: shareId, ver: Number(passcodeVersion) || 0, exp: expiresAt, v: 2 });
    const payloadB64 = base64UrlEncode(TEXT_ENCODER.encode(payload));
    const key = await importHmacKey(secret, 'v2');
    const sigBuf = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(payloadB64));
    const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
    return {
        unlockToken: `${payloadB64}.${sigB64}`,
        expiresAt: new Date(expiresAt).toISOString(),
    };
}

async function verifyUnlockToken(token, expectedShareId, expectedVersion, env) {
    if (typeof token !== 'string' || !token) return false;
    const secrets = typeof env === 'string' ? [env] : getShareHmacSecrets(env);
    if (secrets.length === 0) return false;

    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sigB64] = parts;
    const sigBytes = base64UrlDecode(sigB64);
    const payloadBytes = base64UrlDecode(payloadB64);
    if (!sigBytes || !payloadBytes) return false;

    let sigMatch = false;
    for (const secret of secrets) {
        for (const version of ['v2', 'v1']) {
            const key = await importHmacKey(secret, version);
            const expectedSigBuf = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(payloadB64));
            const expectedSigB64 = base64UrlEncode(new Uint8Array(expectedSigBuf));
            if (await timingSafeEqualStrings(sigB64, expectedSigB64)) {
                sigMatch = true;
                break;
            }
        }
        if (sigMatch) break;
    }
    if (!sigMatch) return false;

    try {
        const parsed = JSON.parse(TEXT_DECODER.decode(payloadBytes));
        if (!parsed || typeof parsed !== 'object') return false;
        if (parsed.sid !== expectedShareId) return false;
        if (Number(parsed.ver) !== (Number(expectedVersion) || 0)) return false;
        if (!Number.isFinite(parsed.exp) || Date.now() > parsed.exp) return false;
        return true;
    } catch {
        return false;
    }
}

function hasGenMetaRecursive(node) {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
            if (hasGenMetaRecursive(node[i])) return true;
        }
        return false;
    }
    if (Object.prototype.hasOwnProperty.call(node, 'genMeta')) {
        return true;
    }
    for (const val of Object.values(node)) {
        if (val && typeof val === 'object' && hasGenMetaRecursive(val)) {
            return true;
        }
    }
    return false;
}

function stripGenMetaRecursive(node) {
    if (!node || typeof node !== 'object') return false;
    let stripped = false;
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
            if (stripGenMetaRecursive(node[i])) stripped = true;
        }
        return stripped;
    }
    if (Object.prototype.hasOwnProperty.call(node, 'genMeta')) {
        delete node.genMeta;
        stripped = true;
    }
    for (const val of Object.values(node)) {
        if (val && typeof val === 'object') {
            if (stripGenMetaRecursive(val)) stripped = true;
        }
    }
    return stripped;
}

function isZipSignature(bytes) {
    return bytes.byteLength >= 4
        && bytes[0] === 0x50
        && bytes[1] === 0x4b
        && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
        && (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08);
}

/**
 * Strips all `genMeta` fields recursively from `.mood` and `.moodbundle` archives
 * (or raw JSON board fallbacks) before delivering or caching shared files.
 * Zero-copy fast path when no `genMeta` is present.
 */
export async function sanitizeShareArchiveBytes(rawBytes) {
    const input = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || 0);
    if (input.byteLength === 0) {
        return { bytes: input, stripped: false, contentType: 'application/zip' };
    }

    if (isZipSignature(input)) {
        let stripped = false;
        const patched = await patchZipJsonEntries(
            input,
            (key) => (
                key === 'data.json'
                || key.endsWith('/data.json')
                || key === 'bundle.json'
                || key.endsWith('/bundle.json')
            ),
            (key, text) => {
                const cleanText = text && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
                if (!cleanText || (!cleanText.includes('genMeta') && !cleanText.includes('\\u'))) return null;
                let parsed;
                try {
                    parsed = JSON.parse(cleanText);
                } catch {
                    return null;
                }
                if (!hasGenMetaRecursive(parsed)) return null;
                stripGenMetaRecursive(parsed);
                stripped = true;
                return JSON.stringify(parsed);
            }
        );

        return {
            bytes: patched.bytes,
            stripped: Boolean(stripped && patched.modified),
            contentType: 'application/zip',
        };
    }

    // Non-ZIP fallback: check if payload is raw JSON containing genMeta
    try {
        const text = TEXT_DECODER.decode(input);
        const cleanText = text && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
        const trimmed = cleanText.trimStart();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const parsed = JSON.parse(cleanText);
            if (hasGenMetaRecursive(parsed)) {
                stripGenMetaRecursive(parsed);
                return {
                    bytes: TEXT_ENCODER.encode(JSON.stringify(parsed)),
                    stripped: true,
                    contentType: 'application/json; charset=utf-8',
                };
            }
            return { bytes: input, stripped: false, contentType: 'application/json; charset=utf-8' };
        }
    } catch {
        // non-JSON binary payload; return untouched
    }

    return { bytes: input, stripped: false, contentType: 'application/zip' };
}

async function readResponseBytesWithLimit(response, maxBytes) {
    if (!response.body || typeof response.body.getReader !== 'function') {
        const buf = new Uint8Array(await response.arrayBuffer());
        if (buf.byteLength > maxBytes) {
            return { tooLarge: true, bytes: null };
        }
        return { tooLarge: false, bytes: buf };
    }

    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                return { tooLarge: true, bytes: null };
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return { tooLarge: false, bytes: out };
}

function resolveEdgeCache(options) {
    if (options && 'cache' in options) {
        return options.cache || null;
    }
    try {
        if (typeof caches !== 'undefined' && caches?.default) {
            return caches.default;
        }
    } catch {
        // Ignore runtimes without Cache API
    }
    return null;
}

function buildFileCacheKey(requestUrl, share) {
    const cacheVersion = Math.max(1, Number(share?.cache_version) || 1);
    const keyUrl = new URL(
        `/__mood_share_cache/v1/${encodeURIComponent(share.id)}/${encodeURIComponent(share.drive_file_id)}`,
        requestUrl.origin
    );
    keyUrl.searchParams.set('cv', String(cacheVersion));
    return new Request(keyUrl.toString(), { method: 'GET' });
}

function purgeLocalEdgeCacheEntry(cache, requestUrl, share, options) {
    if (!cache || typeof cache.delete !== 'function' || !share?.id || !share?.drive_file_id) return;
    runInBackground(options, cache.delete(buildFileCacheKey(requestUrl, share)), { label: 'share' });
}

async function pruneExpiredRateLimits(db, now, options = {}) {
    const throttleMs = typeof options.pruneThrottleMs === 'number'
        ? options.pruneThrottleMs
        : DEFAULT_PRUNE_THROTTLE_MS;
    if (throttleMs > 0 && now - _lastRateLimitPruneMs < throttleMs) {
        return;
    }
    _lastRateLimitPruneMs = now;
    const cutoff = now - RATE_LIMIT_PRUNE_WINDOW_MS;
    await db
        .prepare(
            `DELETE FROM share_rate_limits
             WHERE bucket_key IN (
                 SELECT bucket_key FROM share_rate_limits
                 WHERE window_start < ?
                 ORDER BY window_start ASC
                 LIMIT ?
             )`
        )
        .bind(cutoff, RATE_LIMIT_PRUNE_LIMIT)
        .run();
}

function mapShareComment(row) {
    if (!row) return null;
    return {
        id: row.id,
        shareId: row.share_id,
        boardId: row.board_id || null,
        x: Number(row.x) || 0,
        y: Number(row.y) || 0,
        authorName: row.author_name,
        authorRole: row.author_role || 'viewer',
        body: row.body,
        resolved: Boolean(Number(row.resolved)),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export async function clearShareRateLimits(db, shareId) {
    const prefixes = [`unlock:${shareId}:`, `reviews:${shareId}:`, `comments:${shareId}:`];
    const statements = [
        ...prefixes.map((prefix) => {
            const upperBound = `${prefix.slice(0, -1)};`;
            return db
                .prepare('DELETE FROM share_rate_limits WHERE bucket_key >= ? AND bucket_key < ?')
                .bind(prefix, upperBound);
        }),
        db
            .prepare('DELETE FROM share_rate_limits WHERE bucket_key = ?')
            .bind(`unlock_global:${shareId}`),
    ];
    if (typeof db.batch === 'function') {
        await db.batch(statements);
        return;
    }
    for (const stmt of statements) {
        await stmt.run();
    }
}

async function isRateLimited(db, bucketKey, maxAttempts, windowMs, options = {}) {
    const row = await db
        .prepare('SELECT count, window_start FROM share_rate_limits WHERE bucket_key = ?')
        .bind(bucketKey)
        .first();
    if (!row) return false;
    const now = Date.now();
    if (now - Number(row.window_start) >= windowMs) {
        const bg = runInBackground(options, clearRateLimit(db, bucketKey), { label: 'share', isCleanup: true });
        if (bg) await bg;
        return false;
    }
    return Number(row.count) >= maxAttempts;
}

async function recordRateLimitAttempt(db, bucketKey, windowMs, options = {}) {
    const now = Date.now();
    await db
        .prepare(
            `INSERT INTO share_rate_limits (bucket_key, count, window_start)
             VALUES (?, 1, ?)
             ON CONFLICT(bucket_key) DO UPDATE SET
               count = CASE
                 WHEN (? - share_rate_limits.window_start) >= ? THEN 1
                 ELSE share_rate_limits.count + 1
               END,
               window_start = CASE
                 WHEN (? - share_rate_limits.window_start) >= ? THEN ?
                 ELSE share_rate_limits.window_start
               END`
        )
        .bind(bucketKey, now, now, windowMs, now, windowMs, now)
        .run();

    const bg = runInBackground(options, pruneExpiredRateLimits(db, now, options), { label: 'share', isCleanup: true });
    if (bg) await bg;
}

async function clearRateLimit(db, bucketKey) {
    await db.prepare('DELETE FROM share_rate_limits WHERE bucket_key = ?').bind(bucketKey).run();
}

async function verifyGoogleOwner(request, fetchFn) {
    const token = getBearerToken(request);
    if (!token) return null;
    const info = await verifyGoogleUserInfo(token, fetchFn);
    if (!info) return null;
    return {
        sub: info.sub,
        email: info.email || null,
        name: info.name || null,
        token,
    };
}

async function verifyDriveOwnership(driveFileId, accessToken, fetchFn) {
    try {
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=id,name,capabilities(canShare,canEdit)`;
        const res = await fetchFn(url, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: getTimeoutSignal(8_000),
        });
        if (!res.ok) return false;
        const data = await res.json();
        if (!data || data.id !== driveFileId) return false;
        if (data.capabilities && data.capabilities.canShare === false) return false;
        return true;
    } catch {
        return false;
    }
}

function mapPublicShare(row, unlocked) {
    return {
        id: row.id,
        boardTitle: row.board_title,
        boardType: row.board_type,
        accessMode: row.access_mode,
        allowApproval: Number(row.allow_approval) === 1,
        hasPasscode: Boolean(row.passcode_hash),
        unlocked: Boolean(unlocked),
        approvalStatus: row.approval_status,
        currentRound: Number(row.current_round) || 1,
        active: Number(row.active) === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function mapOwnerShare(row) {
    const mapped = {
        ...mapPublicShare(row, true),
        driveFileId: row.drive_file_id,
        ownerEmail: row.owner_email || null,
        cacheVersion: Math.max(1, Number(row.cache_version) || 1),
        cacheTtlSeconds: FILE_CACHE_TTL_SECONDS,
    };
    if (row.review_count !== undefined) {
        mapped.reviewCount = Number(row.review_count) || 0;
        mapped.currentRoundReviewCount = Number(row.current_round_review_count) || 0;
        mapped.latestReviewAt = row.latest_review_at || null;
        mapped.latestReviewerName = row.latest_reviewer_name || null;
        mapped.latestDecision = row.latest_decision || null;
    }
    return mapped;
}

function mapReview(row) {
    return {
        id: row.id,
        shareId: row.share_id,
        roundNumber: Number(row.round_number) || 1,
        reviewerName: row.reviewer_name,
        reviewerContact: row.reviewer_contact || null,
        decision: row.decision,
        comment: row.comment || '',
        createdAt: row.created_at,
    };
}

async function fetchReviewsForShare(db, shareId) {
    const result = await db
        .prepare(
            `SELECT id, share_id, round_number, reviewer_name, reviewer_contact, decision, comment, created_at
             FROM share_reviews
             WHERE share_id = ?
             ORDER BY created_at DESC, rowid DESC`
        )
        .bind(shareId)
        .all();
    return (result?.results || []).map(mapReview);
}

function normalizeBoardTitle(value) {
    if (typeof value !== 'string') return 'Tablero compartido';
    const trimmed = value.trim().slice(0, 120);
    return trimmed || 'Tablero compartido';
}

function parseBooleanFlag(val, fallback) {
    if (val === undefined) return fallback;
    if (typeof val === 'boolean') return val;
    if (val === 1 || val === '1' || val === 'true') return true;
    if (val === 0 || val === '0' || val === 'false') return false;
    return null;
}

function validatePasscodeValue(passcode) {
    if (passcode === undefined) return { action: 'keep' };
    if (passcode === null || passcode === '') return { action: 'clear' };
    if (typeof passcode !== 'string') return { error: 'La clave debe ser texto.' };
    if (passcode.length < 4 || passcode.length > 64) {
        return { error: 'La clave debe tener entre 4 y 64 caracteres.' };
    }
    return { action: 'set', value: passcode };
}

export async function handleShareRequest(request, env, options = {}) {
    const corsHeaders = getCorsHeaders(request, env, {
        methods: 'GET, POST, PATCH, DELETE, OPTIONS',
        headers: 'Authorization, Content-Type, X-Share-Token',
        exposeHeaders: 'X-Mood-Share-Mode, X-Mood-Cache, X-Mood-Cache-Version, X-Mood-GenMeta-Stripped',
    });
    if (request.method.toUpperCase() === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: corsHeaders || { Allow: 'GET, POST, PATCH, DELETE, OPTIONS' },
        });
    }
    const res = await routeShareRequest(request, env, options);
    return withCors(res, corsHeaders);
}

async function routeShareRequest(request, env, options = {}) {
    const fetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    try {
        if (!env || !env.DB) {
            console.error(JSON.stringify({ message: 'missing D1 DB binding', path: url.pathname }));
            return errorResponse(503, 'Base de datos D1 (DB) no configurada.', 'DB_UNAVAILABLE');
        }

        const primaryHmacSecret = getPrimaryShareHmacSecret(env);
        const relPath = url.pathname.replace(/^\/api\/share\/?/, '');
        const segments = relPath ? relPath.split('/').filter(Boolean) : [];

        // ─── Collection: /api/share ──────────────────────────────────────────
        if (segments.length === 0) {
            if (method === 'GET') {
                const owner = await verifyGoogleOwner(request, fetchFn);
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para ver tus links.', 'AUTH_REQUIRED');

                const includeRevoked = url.searchParams.get('includeRevoked') === '1';
                const whereClause = includeRevoked
                    ? 'WHERE s.owner_sub = ?'
                    : 'WHERE s.owner_sub = ? AND s.active = 1';

                const result = await env.DB
                    .prepare(
                        `SELECT
                            s.*,
                            (SELECT COUNT(*) FROM share_reviews r WHERE r.share_id = s.id) AS review_count,
                            (SELECT COUNT(*) FROM share_reviews r WHERE r.share_id = s.id AND r.round_number = s.current_round) AS current_round_review_count,
                            (SELECT r.created_at FROM share_reviews r WHERE r.share_id = s.id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS latest_review_at,
                            (SELECT r.reviewer_name FROM share_reviews r WHERE r.share_id = s.id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS latest_reviewer_name,
                            (SELECT r.decision FROM share_reviews r WHERE r.share_id = s.id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS latest_decision
                         FROM shares s
                         ${whereClause}
                         ORDER BY s.updated_at DESC`
                    )
                    .bind(owner.sub)
                    .all();

                const shares = (result?.results || []).map(mapOwnerShare);
                return jsonResponse({ shares, publicBaseUrl: normalizePublicBaseUrl(env?.SHARE_PUBLIC_BASE_URL) });
            }

            if (method === 'POST') {
                const owner = await verifyGoogleOwner(request, fetchFn);
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para compartir.', 'AUTH_REQUIRED');

                const body = await readJsonBody(request);
                if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');

                const driveFileId = typeof body.driveFileId === 'string' ? body.driveFileId.trim() : '';
                if (!DRIVE_FILE_ID_RE.test(driveFileId)) {
                    return errorResponse(400, 'ID de archivo de Drive inválido.', 'INVALID_FILE_ID');
                }

                const boardType = typeof body.boardType === 'string' ? body.boardType.trim() : 'moodinfinite';
                if (!ALLOWED_BOARD_TYPES.has(boardType)) {
                    return errorResponse(400, 'Tipo de tablero no soportado.', 'INVALID_BOARD_TYPE');
                }

                const accessMode = typeof body.accessMode === 'string' ? body.accessMode.trim() : 'view';
                if (!ALLOWED_ACCESS_MODES.has(accessMode)) {
                    return errorResponse(400, 'Modo de acceso inválido.', 'INVALID_ACCESS_MODE');
                }

                const allowApproval = parseBooleanFlag(body.allowApproval, true);
                if (allowApproval === null) {
                    return errorResponse(400, 'Valor inválido para allowApproval.', 'INVALID_ALLOW_APPROVAL');
                }

                const passcodeCheck = validatePasscodeValue(body.passcode);
                if (passcodeCheck.error) {
                    return errorResponse(400, passcodeCheck.error, 'INVALID_PASSCODE_FORMAT');
                }
                if (passcodeCheck.action === 'set' && !primaryHmacSecret) {
                    return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
                }

                const ownsFile = await verifyDriveOwnership(driveFileId, owner.token, fetchFn);
                if (!ownsFile) {
                    return errorResponse(403, 'No tenés permisos para compartir este archivo de Google Drive.', 'DRIVE_FORBIDDEN');
                }

                const boardTitle = normalizeBoardTitle(body.boardTitle);
                const now = new Date().toISOString();

                const existing = await env.DB
                    .prepare('SELECT * FROM shares WHERE owner_sub = ? AND drive_file_id = ?')
                    .bind(owner.sub, driveFileId)
                    .first();

                if (existing) {
                    const edgeCache = resolveEdgeCache(options);
                    purgeLocalEdgeCacheEntry(edgeCache, url, existing, options);

                    let nextPassHash = existing.passcode_hash;
                    let nextPassSalt = existing.passcode_salt;
                    let nextPassVer = Number(existing.passcode_version) || 0;

                    if (passcodeCheck.action === 'clear') {
                        if (nextPassHash !== null) nextPassVer += 1;
                        nextPassHash = null;
                        nextPassSalt = null;
                    } else if (passcodeCheck.action === 'set') {
                        nextPassSalt = generateSaltHex();
                        nextPassHash = await hashPasscode(passcodeCheck.value, nextPassSalt);
                        nextPassVer += 1;
                    }

                    await env.DB
                        .prepare(
                            `UPDATE shares
                             SET owner_email = ?,
                                 board_title = ?,
                                 board_type = ?,
                                 access_mode = ?,
                                 allow_approval = ?,
                                 passcode_hash = ?,
                                 passcode_salt = ?,
                                 passcode_version = ?,
                                 cache_version = COALESCE(cache_version, 1) + 1,
                                 active = 1,
                                 updated_at = ?
                             WHERE id = ?`
                        )
                        .bind(
                            owner.email,
                            boardTitle,
                            boardType,
                            accessMode,
                            allowApproval ? 1 : 0,
                            nextPassHash,
                            nextPassSalt,
                            nextPassVer,
                            now,
                            existing.id
                        )
                        .run();

                    if (passcodeCheck.action === 'set' || passcodeCheck.action === 'clear') {
                        await clearShareRateLimits(env.DB, existing.id);
                    }

                    const updated = await env.DB.prepare('SELECT * FROM shares WHERE id = ?').bind(existing.id).first();
                    const reviews = await fetchReviewsForShare(env.DB, existing.id);
                    console.log(JSON.stringify({ message: 'share updated', shareId: existing.id, boardType, accessMode }));
                    return jsonResponse({ share: mapOwnerShare(updated), reviews, publicBaseUrl: normalizePublicBaseUrl(env?.SHARE_PUBLIC_BASE_URL) }, 200);
                }

                let passHash = null;
                let passSalt = null;
                let passVer = 0;
                if (passcodeCheck.action === 'set') {
                    passSalt = generateSaltHex();
                    passHash = await hashPasscode(passcodeCheck.value, passSalt);
                    passVer = 1;
                }

                let createdId = null;
                for (let attempt = 0; attempt < 5; attempt++) {
                    const candidateId = generateShareId(10);
                    try {
                        await env.DB
                            .prepare(
                                `INSERT INTO shares (
                                    id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                                    access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                                    approval_status, current_round, active, created_at, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
                            )
                            .bind(
                                candidateId,
                                driveFileId,
                                owner.sub,
                                owner.email,
                                boardTitle,
                                boardType,
                                accessMode,
                                allowApproval ? 1 : 0,
                                passHash,
                                passSalt,
                                passVer,
                                now,
                                now
                            )
                            .run();
                        createdId = candidateId;
                        break;
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        if (!msg.toLowerCase().includes('unique') || attempt === 4) throw err;
                    }
                }

                const created = await env.DB.prepare('SELECT * FROM shares WHERE id = ?').bind(createdId).first();
                console.log(JSON.stringify({ message: 'share created', shareId: createdId, boardType, accessMode }));
                return jsonResponse({ share: mapOwnerShare(created), reviews: [], publicBaseUrl: normalizePublicBaseUrl(env?.SHARE_PUBLIC_BASE_URL) }, 201);
            }

            return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
        }

        // ─── Item routes: /api/share/:shareId[/subroute[/commentId]] ──────────
        const shareId = segments[0];
        const isCommentItemRoute = segments.length === 3 && segments[1] === 'comments';
        if (!SHARE_ID_RE.test(shareId) || (segments.length > 2 && !isCommentItemRoute)) {
            return errorResponse(404, 'Ruta de link compartido no válida.', 'NOT_FOUND');
        }

        const subRoute = segments[1] || null;
        const commentId = isCommentItemRoute ? segments[2] : null;
        const share = await env.DB.prepare('SELECT * FROM shares WHERE id = ?').bind(shareId).first();

        // /api/share/:shareId
        if (!subRoute) {
            if (method === 'GET') {
                const owner = getBearerToken(request) ? await verifyGoogleOwner(request, fetchFn) : null;
                const isOwner = Boolean(owner && share && share.owner_sub === owner.sub);

                if (!share || (Number(share.active) !== 1 && !isOwner)) {
                    return errorResponse(404, 'Este link compartido no existe o fue revocado.', 'NOT_FOUND');
                }

                if (isOwner) {
                    const reviews = await fetchReviewsForShare(env.DB, share.id);
                    return jsonResponse({ share: mapOwnerShare(share), reviews, isOwner: true });
                }

                let unlocked = !share.passcode_hash;
                if (share.passcode_hash) {
                    const unlockHeader = request.headers.get('X-Share-Token');
                    if (unlockHeader && getShareHmacSecrets(env).length > 0) {
                        unlocked = await verifyUnlockToken(
                            unlockHeader,
                            share.id,
                            share.passcode_version,
                            env
                        );
                    }
                }
                return jsonResponse({ share: mapPublicShare(share, unlocked), isOwner: false });
            }

            if (method === 'PATCH') {
                const owner = await verifyGoogleOwner(request, fetchFn);
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para editar el link.', 'AUTH_REQUIRED');
                if (!share) return errorResponse(404, 'Este link compartido no existe.', 'NOT_FOUND');
                if (share.owner_sub !== owner.sub) {
                    return errorResponse(403, 'No sos el dueño de este link compartido.', 'FORBIDDEN');
                }

                const body = await readJsonBody(request);
                if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');

                let nextTitle = share.board_title;
                if (body.boardTitle !== undefined) {
                    nextTitle = normalizeBoardTitle(body.boardTitle);
                }

                let nextType = share.board_type;
                if (body.boardType !== undefined) {
                    if (typeof body.boardType !== 'string' || !ALLOWED_BOARD_TYPES.has(body.boardType)) {
                        return errorResponse(400, 'Tipo de tablero no soportado.', 'INVALID_BOARD_TYPE');
                    }
                    nextType = body.boardType;
                }

                let nextAccessMode = share.access_mode;
                if (body.accessMode !== undefined) {
                    if (typeof body.accessMode !== 'string' || !ALLOWED_ACCESS_MODES.has(body.accessMode)) {
                        return errorResponse(400, 'Modo de acceso inválido.', 'INVALID_ACCESS_MODE');
                    }
                    nextAccessMode = body.accessMode;
                }

                const nextAllowApproval = parseBooleanFlag(body.allowApproval, Number(share.allow_approval) === 1);
                if (nextAllowApproval === null) {
                    return errorResponse(400, 'Valor inválido para allowApproval.', 'INVALID_ALLOW_APPROVAL');
                }

                const nextActive = parseBooleanFlag(body.active, Number(share.active) === 1);
                if (nextActive === null) {
                    return errorResponse(400, 'Valor inválido para active.', 'INVALID_ACTIVE');
                }

                const passcodeCheck = validatePasscodeValue(body.passcode);
                if (passcodeCheck.error) {
                    return errorResponse(400, passcodeCheck.error, 'INVALID_PASSCODE_FORMAT');
                }
                if (passcodeCheck.action === 'set' && !primaryHmacSecret) {
                    return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
                }

                let nextPassHash = share.passcode_hash;
                let nextPassSalt = share.passcode_salt;
                let nextPassVer = Number(share.passcode_version) || 0;
                if (passcodeCheck.action === 'clear') {
                    if (nextPassHash !== null) nextPassVer += 1;
                    nextPassHash = null;
                    nextPassSalt = null;
                } else if (passcodeCheck.action === 'set') {
                    nextPassSalt = generateSaltHex();
                    nextPassHash = await hashPasscode(passcodeCheck.value, nextPassSalt);
                    nextPassVer += 1;
                }

                const shouldResetCache = body.action === 'reset_cache' || body.action === 'new_round';
                const nextCacheVersion = Math.max(1, Number(share.cache_version) || 1) + (shouldResetCache ? 1 : 0);

                let nextRound = Number(share.current_round) || 1;
                let nextApprovalStatus = share.approval_status;
                if (body.action === 'new_round') {
                    nextRound += 1;
                    nextApprovalStatus = 'pending';
                }

                const now = new Date().toISOString();
                await env.DB
                    .prepare(
                        `UPDATE shares
                         SET board_title = ?,
                             board_type = ?,
                             access_mode = ?,
                             allow_approval = ?,
                             passcode_hash = ?,
                             passcode_salt = ?,
                             passcode_version = ?,
                             cache_version = ?,
                             current_round = ?,
                             approval_status = ?,
                             active = ?,
                             updated_at = ?
                         WHERE id = ?`
                    )
                    .bind(
                        nextTitle,
                        nextType,
                        nextAccessMode,
                        nextAllowApproval ? 1 : 0,
                        nextPassHash,
                        nextPassSalt,
                        nextPassVer,
                        nextCacheVersion,
                        nextRound,
                        nextApprovalStatus,
                        nextActive ? 1 : 0,
                        now,
                        share.id
                    )
                    .run();

                if (passcodeCheck.action === 'set' || passcodeCheck.action === 'clear') {
                    await clearShareRateLimits(env.DB, share.id);
                }

                if (shouldResetCache) {
                    const edgeCache = resolveEdgeCache(options);
                    purgeLocalEdgeCacheEntry(edgeCache, url, share, options);
                    console.log(JSON.stringify({ message: 'share cache reset', shareId: share.id, cacheVersion: nextCacheVersion }));
                }

                const updated = await env.DB.prepare('SELECT * FROM shares WHERE id = ?').bind(share.id).first();
                const reviews = await fetchReviewsForShare(env.DB, share.id);
                console.log(JSON.stringify({ message: 'share patched', shareId: share.id, action: body.action || 'update' }));
                return jsonResponse({
                    share: mapOwnerShare(updated),
                    reviews,
                    cacheReset: shouldResetCache,
                    publicBaseUrl: normalizePublicBaseUrl(env?.SHARE_PUBLIC_BASE_URL),
                });
            }

            if (method === 'DELETE') {
                const owner = await verifyGoogleOwner(request, fetchFn);
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para revocar el link.', 'AUTH_REQUIRED');
                if (!share) return errorResponse(404, 'Este link compartido no existe.', 'NOT_FOUND');
                if (share.owner_sub !== owner.sub) {
                    return errorResponse(403, 'No sos el dueño de este link compartido.', 'FORBIDDEN');
                }

                const edgeCache = resolveEdgeCache(options);
                purgeLocalEdgeCacheEntry(edgeCache, url, share, options);

                const now = new Date().toISOString();
                await env.DB
                    .prepare(
                        `UPDATE shares
                         SET active = 0,
                             passcode_version = passcode_version + 1,
                             cache_version = COALESCE(cache_version, 1) + 1,
                             updated_at = ?
                         WHERE id = ?`
                    )
                    .bind(now, share.id)
                    .run();

                await clearShareRateLimits(env.DB, share.id);

                console.log(JSON.stringify({ message: 'share revoked', shareId: share.id }));
                return jsonResponse({ ok: true, id: share.id });
            }

            return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
        }

        // /api/share/:shareId/unlock
        if (subRoute === 'unlock') {
            if (method !== 'POST') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!share || Number(share.active) !== 1) {
                return errorResponse(404, 'Este link compartido no existe o fue revocado.', 'NOT_FOUND');
            }
            if (!share.passcode_hash || !share.passcode_salt) {
                return errorResponse(400, 'Este link no requiere clave.', 'PASSCODE_NOT_SET');
            }
            if (!primaryHmacSecret) {
                return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
            }

            const ipHash = await hashClientIp(request, env, options, share.id);
            const ipBucketKey = `unlock:${share.id}:${ipHash}`;
            const globalBucketKey = `unlock_global:${share.id}`;

            const [ipLimited, globalLimited] = await Promise.all([
                isRateLimited(env.DB, ipBucketKey, RATE_LIMIT_MAX_UNLOCK, RATE_LIMIT_WINDOW_MS, options),
                isRateLimited(env.DB, globalBucketKey, RATE_LIMIT_MAX_UNLOCK_GLOBAL, RATE_LIMIT_GLOBAL_UNLOCK_WINDOW_MS, options),
            ]);
            if (ipLimited || globalLimited) {
                return errorResponse(
                    429,
                    globalLimited
                        ? 'Demasiados intentos incorrectos en este tablero. Probá en una hora.'
                        : 'Demasiados intentos incorrectos. Probá en 15 minutos.',
                    'RATE_LIMITED',
                    { 'Retry-After': globalLimited ? '3600' : '900' }
                );
            }

            const recordUnlockFailure = async () => {
                await recordRateLimitAttempt(env.DB, ipBucketKey, RATE_LIMIT_WINDOW_MS, options);
                await recordRateLimitAttempt(env.DB, globalBucketKey, RATE_LIMIT_GLOBAL_UNLOCK_WINDOW_MS, options);
            };

            const body = await readJsonBody(request);
            const passcode = typeof body?.passcode === 'string' ? body.passcode : '';
            if (!passcode) {
                await recordUnlockFailure();
                return errorResponse(401, 'Clave incorrecta.', 'INVALID_PASSCODE');
            }

            const candidateHash = await hashPasscode(passcode, share.passcode_salt);
            const valid = await timingSafeEqualStrings(candidateHash, share.passcode_hash);
            if (!valid) {
                await recordUnlockFailure();
                return errorResponse(401, 'Clave incorrecta.', 'INVALID_PASSCODE');
            }

            await clearRateLimit(env.DB, ipBucketKey);
            const signed = await signUnlockToken(share.id, share.passcode_version, primaryHmacSecret);
            return jsonResponse(signed);
        }

        // /api/share/:shareId/file
        if (subRoute === 'file') {
            if (method !== 'GET') return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
            if (!share || Number(share.active) !== 1) {
                return errorResponse(404, 'Este link compartido no existe o fue revocado.', 'NOT_FOUND');
            }

            if (share.passcode_hash) {
                if (getShareHmacSecrets(env).length === 0) {
                    return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
                }
                const unlockToken = request.headers.get('X-Share-Token');
                const ok = await verifyUnlockToken(
                    unlockToken,
                    share.id,
                    share.passcode_version,
                    env
                );
                if (!ok) {
                    return errorResponse(401, 'Se requiere clave para abrir este tablero.', 'UNLOCK_REQUIRED');
                }
            }

            if (!env.GOOGLE_DRIVE_API_KEY) {
                return errorResponse(503, 'GOOGLE_DRIVE_API_KEY no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
            }

            const edgeCache = resolveEdgeCache(options);
            const cacheVersion = Math.max(1, Number(share.cache_version) || 1);
            const cacheKey = edgeCache ? buildFileCacheKey(url, share) : null;

            if (edgeCache && cacheKey) {
                const cached = await edgeCache.match(cacheKey).catch(() => null);
                if (cached && cached.ok) {
                    return new Response(cached.body, {
                        status: 200,
                        headers: {
                            'Content-Type': cached.headers.get('Content-Type') || 'application/zip',
                            'Cache-Control': 'no-store',
                            'X-Content-Type-Options': 'nosniff',
                            'X-Mood-Share-Mode': share.access_mode,
                            'X-Mood-Cache': 'HIT',
                            'X-Mood-Cache-Version': String(cacheVersion),
                            'X-Mood-GenMeta-Stripped': '1',
                        },
                    });
                }
            }

            const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(share.drive_file_id)}?alt=media&key=${encodeURIComponent(env.GOOGLE_DRIVE_API_KEY)}`;
            let driveRes;
            try {
                driveRes = await fetchFn(driveUrl, {
                    signal: getTimeoutSignal(DRIVE_FILE_FETCH_TIMEOUT_MS),
                });
            } catch (err) {
                const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
                console.error(JSON.stringify({
                    message: isTimeout ? 'drive fetch timed out' : 'drive fetch network error',
                    shareId: share.id,
                    error: err?.message || String(err),
                }));
                if (isTimeout) {
                    return errorResponse(504, 'Tiempo de espera agotado al descargar el tablero desde Google Drive.', 'DRIVE_TIMEOUT');
                }
                return errorResponse(502, 'Error al descargar el tablero desde Google Drive.', 'DRIVE_ERROR');
            }

            if (!driveRes.ok) {
                console.error(JSON.stringify({
                    message: 'drive fetch failed',
                    shareId: share.id,
                    status: driveRes.status,
                }));
                if (driveRes.status === 403 || driveRes.status === 404) {
                    return errorResponse(410, 'El archivo ya no está accesible en Google Drive.', 'DRIVE_UNAVAILABLE');
                }
                return errorResponse(502, 'Error al descargar el tablero desde Google Drive.', 'DRIVE_ERROR');
            }

            const declaredLen = driveRes.headers.get('Content-Length');
            if (declaredLen && /^\d+$/.test(declaredLen) && Number(declaredLen) > MAX_SHARE_ZIP_BYTES) {
                await driveRes.body?.cancel?.().catch(() => {});
                return errorResponse(413, 'El archivo supera el límite máximo permitido de 45 MB.', 'PAYLOAD_TOO_LARGE');
            }

            let readResult;
            try {
                readResult = await readResponseBytesWithLimit(driveRes, MAX_SHARE_ZIP_BYTES);
            } catch (err) {
                const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
                console.error(JSON.stringify({
                    message: 'drive body read failed',
                    shareId: share.id,
                    error: err?.message || String(err),
                }));
                if (isTimeout) {
                    return errorResponse(504, 'Tiempo de espera agotado leyendo el tablero desde Google Drive.', 'DRIVE_TIMEOUT');
                }
                return errorResponse(502, 'Error al leer el tablero desde Google Drive.', 'DRIVE_ERROR');
            }

            if (readResult.tooLarge) {
                return errorResponse(413, 'El archivo supera el límite máximo permitido de 45 MB.', 'PAYLOAD_TOO_LARGE');
            }

            const rawBytes = readResult.bytes;
            if (!rawBytes || rawBytes.byteLength === 0) {
                console.error(JSON.stringify({ message: 'drive returned empty file', shareId: share.id }));
                return errorResponse(502, 'El archivo recibido desde Google Drive está vacío.', 'DRIVE_EMPTY_FILE');
            }

            let sanitized;
            try {
                sanitized = await sanitizeShareArchiveBytes(rawBytes);
            } catch (err) {
                console.error(JSON.stringify({
                    message: 'share archive sanitization failed',
                    shareId: share.id,
                    error: err?.message || String(err),
                }));
                return errorResponse(502, 'El archivo del tablero compartido está dañado o no es válido.', 'DRIVE_INVALID_ARCHIVE');
            }

            const outBytes = sanitized.bytes;
            const contentType = sanitized.contentType || 'application/zip';

            if (edgeCache && cacheKey && outBytes.byteLength > 0) {
                const cacheHeaders = {
                    'Content-Type': contentType,
                    'Content-Length': String(outBytes.byteLength),
                    'Cache-Control': `public, max-age=${FILE_CACHE_TTL_SECONDS}`,
                    'X-Content-Type-Options': 'nosniff',
                    'X-Mood-GenMeta-Stripped': '1',
                };
                runInBackground(
                    options,
                    edgeCache.put(cacheKey, new Response(outBytes, { status: 200, headers: cacheHeaders })),
                    { label: 'share' }
                );
            }

            return new Response(outBytes, {
                status: 200,
                headers: {
                    'Content-Type': contentType,
                    'Content-Length': String(outBytes.byteLength),
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'X-Mood-Share-Mode': share.access_mode,
                    'X-Mood-Cache': 'MISS',
                    'X-Mood-Cache-Version': String(cacheVersion),
                    'X-Mood-GenMeta-Stripped': '1',
                },
            });
        }

        // /api/share/:shareId/reviews
        if (subRoute === 'reviews') {
            if (method === 'GET') {
                const owner = await verifyGoogleOwner(request, fetchFn);
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para ver las revisiones.', 'AUTH_REQUIRED');
                if (!share) return errorResponse(404, 'Este link compartido no existe.', 'NOT_FOUND');
                if (share.owner_sub !== owner.sub) {
                    return errorResponse(403, 'No sos el dueño de este link compartido.', 'FORBIDDEN');
                }

                const reviews = await fetchReviewsForShare(env.DB, share.id);
                return jsonResponse({
                    reviews,
                    approvalStatus: share.approval_status,
                    currentRound: Number(share.current_round) || 1,
                });
            }

            if (method === 'POST') {
                if (!share || Number(share.active) !== 1) {
                    return errorResponse(404, 'Este link compartido no existe o fue revocado.', 'NOT_FOUND');
                }
                if (Number(share.allow_approval) !== 1) {
                    return errorResponse(403, 'Las aprobaciones están desactivadas para este tablero.', 'APPROVAL_DISABLED');
                }

                if (share.passcode_hash) {
                    if (getShareHmacSecrets(env).length === 0) {
                        return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
                    }
                    const unlockToken = request.headers.get('X-Share-Token');
                    const ok = await verifyUnlockToken(
                        unlockToken,
                        share.id,
                        share.passcode_version,
                        env
                    );
                    if (!ok) {
                        return errorResponse(401, 'Se requiere clave para enviar una revisión.', 'UNLOCK_REQUIRED');
                    }
                }

                const ipHash = await hashClientIp(request, env, options, share.id);
                const bucketKey = `reviews:${share.id}:${ipHash}`;
                if (await isRateLimited(env.DB, bucketKey, RATE_LIMIT_MAX_REVIEWS, RATE_LIMIT_WINDOW_MS, options)) {
                    return errorResponse(429, 'Demasiadas revisiones enviadas recientemente. Esperá unos minutos.', 'RATE_LIMITED');
                }

                const body = await readJsonBody(request);
                if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');

                const reviewerName = typeof body.reviewerName === 'string' ? body.reviewerName.trim() : '';
                if (reviewerName.length < 1 || reviewerName.length > 80) {
                    return errorResponse(400, 'Ingresá tu nombre (entre 1 y 80 caracteres).', 'INVALID_REVIEWER_NAME');
                }

                const decision = typeof body.decision === 'string' ? body.decision.trim() : '';
                if (!ALLOWED_DECISIONS.has(decision)) {
                    return errorResponse(400, 'Decisión inválida.', 'INVALID_DECISION');
                }

                const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
                if (comment.length > 2000) {
                    return errorResponse(400, 'El comentario no puede superar los 2000 caracteres.', 'COMMENT_TOO_LONG');
                }
                if (decision === 'changes_requested' && comment.length === 0) {
                    return errorResponse(400, 'Contanos qué cambios necesitás antes de enviar.', 'COMMENT_REQUIRED');
                }

                let reviewerContact = null;
                if (typeof body.reviewerContact === 'string') {
                    const trimmedContact = body.reviewerContact.trim().slice(0, 120);
                    if (trimmedContact) reviewerContact = trimmedContact;
                }

                await recordRateLimitAttempt(env.DB, bucketKey, RATE_LIMIT_WINDOW_MS, options);

                const reviewId = crypto.randomUUID();
                const roundNumber = Number(share.current_round) || 1;
                const now = new Date().toISOString();

                await env.DB
                    .prepare(
                        `INSERT INTO share_reviews (
                            id, share_id, round_number, reviewer_name, reviewer_contact, decision, comment, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
                    )
                    .bind(reviewId, share.id, roundNumber, reviewerName, reviewerContact, decision, comment, now)
                    .run();

                await env.DB
                    .prepare('UPDATE shares SET approval_status = ?, updated_at = ? WHERE id = ?')
                    .bind(decision, now, share.id)
                    .run();

                const review = {
                    id: reviewId,
                    shareId: share.id,
                    roundNumber,
                    reviewerName,
                    reviewerContact,
                    decision,
                    comment,
                    createdAt: now,
                };
                console.log(JSON.stringify({ message: 'review submitted', shareId: share.id, decision, roundNumber }));
                return jsonResponse({
                    review,
                    approvalStatus: decision,
                    currentRound: roundNumber,
                }, 201);
            }

            return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
        }

        // /api/share/:shareId/comments and /api/share/:shareId/comments/:commentId
        if (subRoute === 'comments') {
            if (!share) {
                return errorResponse(404, 'Este link compartido no existe.', 'NOT_FOUND');
            }

            const owner = getBearerToken(request) ? await verifyGoogleOwner(request, fetchFn) : null;
            const isOwner = Boolean(owner && share.owner_sub === owner.sub);

            if ((method === 'GET' || method === 'POST') && Number(share.active) !== 1 && !isOwner) {
                return errorResponse(404, 'Este link compartido no existe o fue revocado.', 'NOT_FOUND');
            }

            if (method === 'GET' || (method === 'POST' && !commentId)) {
                if (share.passcode_hash && !isOwner) {
                    if (getShareHmacSecrets(env).length === 0) {
                        return errorResponse(503, 'SHARE_HMAC_SECRET no está configurado en el servidor.', 'SERVER_MISCONFIGURED');
                    }
                    const unlockToken = request.headers.get('X-Share-Token');
                    const ok = await verifyUnlockToken(unlockToken, share.id, share.passcode_version, env);
                    if (!ok) {
                        return errorResponse(401, 'Se requiere clave para ver o enviar comentarios.', 'UNLOCK_REQUIRED');
                    }
                }
            }

            if (method === 'GET' && !commentId) {
                const boardIdParam = url.searchParams.get('boardId');
                const query = (boardIdParam && boardIdParam.trim())
                    ? env.DB.prepare('SELECT * FROM share_comments WHERE share_id = ? AND board_id = ? ORDER BY created_at ASC').bind(share.id, boardIdParam.trim())
                    : env.DB.prepare('SELECT * FROM share_comments WHERE share_id = ? ORDER BY created_at ASC').bind(share.id);
                const result = await query.all();
                const rows = Array.isArray(result?.results) ? result.results : [];
                return jsonResponse({ comments: rows.map(mapShareComment) });
            }

            if (method === 'POST' && !commentId) {
                if (!isOwner) {
                    const ipHash = await hashClientIp(request, env, options, share.id);
                    const bucketKey = `comments:${share.id}:${ipHash}`;
                    if (await isRateLimited(env.DB, bucketKey, RATE_LIMIT_MAX_COMMENTS, RATE_LIMIT_WINDOW_MS, options)) {
                        return errorResponse(429, 'Demasiados comentarios enviados recientemente. Esperá unos minutos.', 'RATE_LIMITED');
                    }
                    await recordRateLimitAttempt(env.DB, bucketKey, RATE_LIMIT_WINDOW_MS, options);
                }

                const body = await readJsonBody(request);
                if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');

                const x = Number(body.x);
                const y = Number(body.y);
                if (!Number.isFinite(x) || !Number.isFinite(y)) {
                    return errorResponse(400, 'Coordenadas (x, y) inválidas.', 'INVALID_COORDS');
                }

                const rawAuthor = typeof body.authorName === 'string' ? body.authorName.trim() : '';
                const authorName = rawAuthor || (isOwner ? (owner.name || 'Owner') : '');
                if (authorName.length < 1 || authorName.length > 80) {
                    return errorResponse(400, 'Ingresá tu nombre (entre 1 y 80 caracteres).', 'INVALID_AUTHOR_NAME');
                }

                const commentText = typeof body.body === 'string' ? body.body.trim() : '';
                if (commentText.length < 1 || commentText.length > 1500) {
                    return errorResponse(400, 'El comentario debe tener entre 1 y 1500 caracteres.', 'INVALID_COMMENT_BODY');
                }

                const boardId = (typeof body.boardId === 'string' && body.boardId.trim())
                    ? body.boardId.trim().slice(0, 120)
                    : null;
                const authorRole = isOwner ? 'owner' : 'viewer';
                const newCommentId = crypto.randomUUID();
                const now = new Date().toISOString();

                await env.DB
                    .prepare(
                        `INSERT INTO share_comments (
                            id, share_id, board_id, x, y, author_name, author_role, body, resolved, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
                    )
                    .bind(newCommentId, share.id, boardId, x, y, authorName, authorRole, commentText, now, now)
                    .run();

                return jsonResponse({
                    comment: {
                        id: newCommentId,
                        shareId: share.id,
                        boardId,
                        x,
                        y,
                        authorName,
                        authorRole,
                        body: commentText,
                        resolved: false,
                        createdAt: now,
                        updatedAt: now,
                    },
                }, 201);
            }

            if ((method === 'PATCH' || method === 'DELETE') && commentId) {
                if (!owner) return errorResponse(401, 'Iniciá sesión con Google para moderar comentarios.', 'AUTH_REQUIRED');
                if (!isOwner) return errorResponse(403, 'Solo el dueño del link puede editar o borrar comentarios.', 'FORBIDDEN');

                const existing = await env.DB
                    .prepare('SELECT * FROM share_comments WHERE id = ? AND share_id = ?')
                    .bind(commentId, share.id)
                    .first();
                if (!existing) {
                    return errorResponse(404, 'Comentario no encontrado.', 'COMMENT_NOT_FOUND');
                }

                if (method === 'DELETE') {
                    await env.DB
                        .prepare('DELETE FROM share_comments WHERE id = ? AND share_id = ?')
                        .bind(commentId, share.id)
                        .run();
                    return jsonResponse({ ok: true, deletedId: commentId });
                }

                const body = await readJsonBody(request);
                if (!body) return errorResponse(400, 'Solicitud JSON inválida.', 'INVALID_BODY');
                const nextResolved = body.resolved !== undefined ? (body.resolved ? 1 : 0) : (Number(existing.resolved) ? 1 : 0);
                const now = new Date().toISOString();

                if (typeof body.body === 'string') {
                    const nextBody = body.body.trim();
                    if (nextBody.length < 1 || nextBody.length > 1500) {
                        return errorResponse(400, 'El comentario debe tener entre 1 y 1500 caracteres.', 'INVALID_COMMENT_BODY');
                    }
                    await env.DB
                        .prepare('UPDATE share_comments SET resolved = ?, body = ?, updated_at = ? WHERE id = ? AND share_id = ?')
                        .bind(nextResolved, nextBody, now, commentId, share.id)
                        .run();
                } else {
                    await env.DB
                        .prepare('UPDATE share_comments SET resolved = ?, updated_at = ? WHERE id = ? AND share_id = ?')
                        .bind(nextResolved, now, commentId, share.id)
                        .run();
                }

                const updated = await env.DB
                    .prepare('SELECT * FROM share_comments WHERE id = ? AND share_id = ?')
                    .bind(commentId, share.id)
                    .first();
                return jsonResponse({ comment: mapShareComment(updated) });
            }

            return errorResponse(405, 'Método no permitido.', 'METHOD_NOT_ALLOWED');
        }

        return errorResponse(404, 'Ruta no encontrada.', 'NOT_FOUND');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ message: 'share api unhandled error', path: url.pathname, error: message }));
        return errorResponse(500, 'Error interno del servidor.', 'INTERNAL_ERROR');
    }
}
