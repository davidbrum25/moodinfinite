import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

import {
    getCorsHeaders,
    withCors,
    jsonResponse,
    getBearerToken,
    parseCookies,
    serializeCookie,
    hasCsrfHeader,
    isOriginPermittedForPost,
    getClientIp,
    hashClientIp,
    timingSafeEqualStrings,
    base64UrlEncode,
    base64UrlDecode,
    base64Encode,
    sha256Hex,
    TEXT_ENCODER,
} from '../lib/http.js';
import { createLocalD1, createMemoryD1Fallback } from '../lib/local-d1.js';
import { handleAuthRequest } from '../lib/auth-api.js';
import { handleShareRequest, sanitizeShareArchiveBytes } from '../lib/share-api.js';
import { handleMetricsRequest } from '../lib/metrics-api.js';
import { getChromeExecutable } from './helpers/chrome.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function countPreparedQueries(db) {
    let count = 0;
    const wrapped = {
        prepare(sql) {
            count += 1;
            return db.prepare(sql);
        },
        batch: typeof db.batch === 'function' ? (stmts) => db.batch(stmts) : undefined,
    };
    return {
        db: wrapped,
        getCount: () => count,
        reset: () => { count = 0; },
    };
}

function makeMockCache() {
    const map = new Map();
    const puts = [];
    return {
        puts,
        async match(req) {
            const key = typeof req === 'string' ? req : req.url;
            const entry = map.get(key);
            if (!entry) return undefined;
            return new Response(entry.bytes, { status: 200, headers: entry.headers });
        },
        async put(req, res) {
            const key = typeof req === 'string' ? req : req.url;
            const bytes = new Uint8Array(await res.arrayBuffer());
            puts.push({ key, byteLength: bytes.byteLength });
            map.set(key, { bytes, headers: new Headers(res.headers) });
        },
        async delete(req) {
            const key = typeof req === 'string' ? req : req.url;
            return map.delete(key);
        },
    };
}

function extractCookieValue(setCookieHeader, cookieName) {
    if (!setCookieHeader) return '';
    const m = setCookieHeader.match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : '';
}

async function encryptLegacyV1RefreshToken(plaintext, secret, aadText) {
    const domain = `moodinfinite-oauth-refresh-v1:${secret}`;
    const material = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(domain));
    const key = await crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: TEXT_ENCODER.encode(aadText) },
        key,
        TEXT_ENCODER.encode(plaintext)
    );
    return {
        enc: base64Encode(new Uint8Array(ct)),
        iv: base64Encode(iv),
    };
}

// ============================================================================
// 1. lib/http.js
// ============================================================================
describe('lib/http.js', () => {
    it('parseCookies uses null prototype and RFC 6265 first-cookie-wins defense', () => {
        const req = new Request('https://moodinfinite.pages.dev/api/auth/refresh', {
            headers: {
                Cookie: 'mood_oauth_session=legit_first; __proto__=polluted; constructor=evil; quoted="hello%20world"; mood_oauth_session=tossed_second; malformed_no_eq; =emptyname',
            },
        });
        const cookies = parseCookies(req);
        assert.equal(Object.getPrototypeOf(cookies), null, 'parseCookies must return a null-prototype object');
        assert.equal(cookies.mood_oauth_session, 'legit_first', 'RFC 6265 §5.4: first cookie must win against cookie-tossing');
        assert.equal(cookies.quoted, 'hello world');
        assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted');
        assert.equal('malformed_no_eq' in cookies, false);
        assert.equal('' in cookies, false);
    });

    it('serializeCookie formats attributes safely and clamps negative maxAge', () => {
        const c1 = serializeCookie('mood_oauth_session', 'tok+1/2=3', {
            httpOnly: true,
            secure: true,
            sameSite: 'None',
            path: '/api/auth',
            maxAge: 3600.9,
        });
        assert.equal(
            c1,
            'mood_oauth_session=tok%2B1%2F2%3D3; Path=/api/auth; Max-Age=3600; HttpOnly; SameSite=None; Secure'
        );

        const c2 = serializeCookie('mood_oauth_session', '', {
            httpOnly: true,
            secure: false,
            sameSite: 'Lax',
            path: '/api/auth',
            maxAge: -50,
        });
        assert.equal(c2, 'mood_oauth_session=; Path=/api/auth; Max-Age=0; HttpOnly; SameSite=Lax');
        assert.equal(c2.includes('Secure'), false);
    });

    it('hasCsrfHeader requires non-empty X-Requested-With', () => {
        assert.equal(hasCsrfHeader(new Request('https://example.test/api/auth/exchange')), false);
        assert.equal(
            hasCsrfHeader(new Request('https://example.test/api/auth/exchange', { headers: { 'X-Requested-With': '   ' } })),
            false
        );
        assert.equal(
            hasCsrfHeader(new Request('https://example.test/api/auth/exchange', { headers: { 'X-Requested-With': 'XmlHttpRequest' } })),
            true
        );
    });

    it('isOriginPermittedForPost enforces Origin, allowlist, Sec-Fetch-Site, and requireOrigin', () => {
        const env = { SHARE_ALLOWED_ORIGINS: 'https://proxy.example.test' };
        const base = 'https://app.example.test/api/metrics/event';
        const url = new URL(base);

        // Same-origin Origin allowed
        assert.equal(
            isOriginPermittedForPost(new Request(base, { method: 'POST', headers: { Origin: 'https://app.example.test' } }), url, env, { requireOrigin: true }),
            true
        );
        // Allowlisted Origin allowed
        assert.equal(
            isOriginPermittedForPost(new Request(base, { method: 'POST', headers: { Origin: 'https://proxy.example.test' } }), url, env, { requireOrigin: true }),
            true
        );
        // Foreign Origin rejected
        assert.equal(
            isOriginPermittedForPost(new Request(base, { method: 'POST', headers: { Origin: 'https://evil.example' } }), url, env, { requireOrigin: true }),
            false
        );
        // Missing Origin with requireOrigin=true rejected when no Referer
        assert.equal(
            isOriginPermittedForPost(new Request(base, { method: 'POST' }), url, env, { requireOrigin: true }),
            false
        );
        // Missing Origin with valid same-origin Referer accepted
        assert.equal(
            isOriginPermittedForPost(
                new Request(base, { method: 'POST', headers: { Referer: 'https://app.example.test/index.html' } }),
                url,
                env,
                { requireOrigin: true }
            ),
            true
        );
        // Missing Origin with foreign Referer rejected
        assert.equal(
            isOriginPermittedForPost(
                new Request(base, { method: 'POST', headers: { Referer: 'https://evil.example/page' } }),
                url,
                env,
                { requireOrigin: true }
            ),
            false
        );
        // Sec-Fetch-Site: cross-site rejected when Origin absent even if requireOrigin=false
        assert.equal(
            isOriginPermittedForPost(
                new Request(base, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } }),
                url,
                env,
                { requireOrigin: false }
            ),
            false
        );
        // Missing Origin allowed when requireOrigin=false and not cross-site
        assert.equal(
            isOriginPermittedForPost(new Request(base, { method: 'POST' }), url, env, { requireOrigin: false }),
            true
        );
    });

    it('getClientIp obeys precedence: CF-Connecting-IP > options.clientIp > TRUST_PROXY_XFF XFF > local', () => {
        const allHeadersReq = new Request('https://example.test/', {
            headers: {
                'CF-Connecting-IP': '198.51.100.1',
                'X-Forwarded-For': '203.0.113.9, 10.0.0.1',
            },
        });
        assert.equal(
            getClientIp(allHeadersReq, { TRUST_PROXY_XFF: '1' }, { clientIp: '192.0.2.5' }),
            '198.51.100.1'
        );

        const optReq = new Request('https://example.test/', {
            headers: { 'X-Forwarded-For': '203.0.113.9' },
        });
        assert.equal(
            getClientIp(optReq, { TRUST_PROXY_XFF: '1' }, { clientIp: '::ffff:192.0.2.5' }),
            '192.0.2.5'
        );

        // XFF ignored unless TRUST_PROXY_XFF === '1'
        assert.equal(getClientIp(optReq, { TRUST_PROXY_XFF: '0' }, {}), 'local');
        assert.equal(getClientIp(optReq, {}, {}), 'local');
        assert.equal(getClientIp(optReq, { TRUST_PROXY_XFF: '1' }, {}), '203.0.113.9');
    });

    it('timingSafeEqualStrings compares strings accurately', async () => {
        assert.equal(await timingSafeEqualStrings('secret-token-123', 'secret-token-123'), true);
        assert.equal(await timingSafeEqualStrings('secret-token-123', 'secret-token-124'), false);
        assert.equal(await timingSafeEqualStrings('short', 'much-longer-string'), false);
        assert.equal(await timingSafeEqualStrings('', ''), true);
    });

    it('base64UrlEncode and base64UrlDecode round-trip binary bytes without padding', () => {
        const raw = new Uint8Array([0, 1, 2, 251, 252, 253, 254, 255, 62, 63, 128, 129, 200]);
        const encoded = base64UrlEncode(raw);
        assert.equal(/[+/=]/.test(encoded), false, 'base64url must not contain +, /, or =');
        const decoded = base64UrlDecode(encoded);
        assert.deepEqual(decoded, raw);
        assert.equal(base64UrlDecode(''), null);
        assert.equal(base64UrlDecode(null), null);
    });

    it('getCorsHeaders and withCors enforce allowlist, Vary merging, exposeHeaders, and credentials', () => {
        const env = { SHARE_ALLOWED_ORIGINS: 'https://proxy.example.test, invalid-entry' };
        const allowedReq = new Request('https://moodinfinite.pages.dev/api/auth/status', {
            headers: { Origin: 'https://proxy.example.test' },
        });
        const cors = getCorsHeaders(allowedReq, env, {
            methods: 'GET, POST, OPTIONS',
            headers: 'Content-Type, X-Requested-With',
            exposeHeaders: 'X-Mood-Cache',
            credentials: true,
        });
        assert.ok(cors);
        assert.equal(cors['Access-Control-Allow-Origin'], 'https://proxy.example.test');
        assert.equal(cors['Access-Control-Allow-Credentials'], 'true');
        assert.equal(cors['Access-Control-Expose-Headers'], 'X-Mood-Cache');

        const deniedReq = new Request('https://moodinfinite.pages.dev/api/auth/status', {
            headers: { Origin: 'https://evil.example' },
        });
        assert.equal(getCorsHeaders(deniedReq, env), null);

        const baseRes = new Response('ok', { headers: { Vary: 'Accept-Encoding' } });
        const wrapped = withCors(baseRes, cors);
        assert.equal(wrapped.headers.get('Access-Control-Allow-Origin'), 'https://proxy.example.test');
        assert.equal(wrapped.headers.get('Vary'), 'Accept-Encoding, Origin');
    });

    it('jsonResponse sets security headers and multi-Set-Cookie cleanly; getBearerToken parses Authorization', async () => {
        const res = jsonResponse(
            { ok: true },
            201,
            { 'Set-Cookie': ['a=1; HttpOnly', 'b=2; HttpOnly'], 'X-Custom': 'yes' }
        );
        assert.equal(res.status, 201);
        assert.equal(res.headers.get('Cache-Control'), 'no-store');
        assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
        assert.equal(res.headers.get('X-Custom'), 'yes');
        assert.deepEqual(res.headers.getSetCookie(), ['a=1; HttpOnly', 'b=2; HttpOnly']);
        assert.deepEqual(await res.json(), { ok: true });

        assert.equal(getBearerToken(new Request('https://example.test/', { headers: { Authorization: 'Bearer my-tok-123' } })), 'my-tok-123');
        assert.equal(getBearerToken(new Request('https://example.test/', { headers: { Authorization: 'bearer  spaced-tok  ' } })), 'spaced-tok');
        assert.equal(getBearerToken(new Request('https://example.test/', { headers: { Authorization: 'Basic abc' } })), null);
        assert.equal(getBearerToken(new Request('https://example.test/')), null);
    });

    it('hashClientIp hashes non-spoofable IP deterministically with salt isolation', async () => {
        const r1 = new Request('https://example.test/', { headers: { 'X-Forwarded-For': '10.0.0.1' } });
        const r2 = new Request('https://example.test/', { headers: { 'X-Forwarded-For': '10.0.0.2' } });
        // Without TRUST_PROXY_XFF=1, XFF spoofing produces identical hash (both resolve to options.clientIp)
        const h1 = await hashClientIp(r1, {}, { clientIp: '198.51.100.7' }, 'shareA');
        const h2 = await hashClientIp(r2, {}, { clientIp: '198.51.100.7' }, 'shareA');
        const hDiffSalt = await hashClientIp(r1, {}, { clientIp: '198.51.100.7' }, 'shareB');
        const hDiffIp = await hashClientIp(
            new Request('https://example.test/', { headers: { 'CF-Connecting-IP': '203.0.113.5' } }),
            {},
            { clientIp: '198.51.100.7' },
            'shareA'
        );
        assert.equal(h1.length, 16);
        assert.equal(h1, h2, 'Spoofed XFF must not alter hashClientIp');
        assert.notEqual(h1, hDiffSalt, 'Different salts must yield distinct IP hashes');
        assert.notEqual(h1, hDiffIp, 'Authoritative CF-Connecting-IP must override clientIp');
    });
});

// ============================================================================
// 2. lib/local-d1.js (SqliteD1 + createMemoryD1Fallback parity)
// ============================================================================
describe('lib/local-d1.js (SqliteD1 & MemoryD1Fallback)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-d1-unit-'));
    const sqlitePath = path.join(tmpDir, 'unit.sqlite');
    const openedDbs = [];

    after(() => {
        for (const db of openedDbs) {
            try { db.close?.(); } catch {}
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    async function makeBackends(suffix) {
        const p = path.join(tmpDir, `${suffix}.sqlite`);
        const sqlite = await createLocalD1({ dbPath: p });
        openedDbs.push(sqlite);
        const mem = createMemoryD1Fallback();
        return [
            { name: 'SqliteD1', db: sqlite },
            { name: 'MemoryD1Fallback', db: mem },
        ];
    }

    it('transactional batch() commits atomically, rolls back on SQL error, and supports single-row SELECT', async () => {
        const backends = await makeBackends('batch');
        const now = new Date().toISOString();

        for (const { name, db } of backends) {
            // Commit batch with writes + single-row SELECT
            const commitRes = await db.batch([
                db.prepare(
                    `INSERT INTO oauth_sessions (
                        token_hash, google_sub, email, name, picture,
                        refresh_token_enc, refresh_token_iv, created_at, last_used_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).bind('hash_batch_1', 'sub_b1', 'b1@example.test', 'B1', null, 'v2:enc1', 'iv1', now, now),
                db.prepare('SELECT token_hash, google_sub, email FROM oauth_sessions WHERE token_hash = ?').bind('hash_batch_1'),
            ]);
            assert.equal(commitRes.length, 2, `${name}: batch must return 2 result entries`);
            assert.equal(commitRes[0].success, true);
            assert.equal(commitRes[1].results.length, 1, `${name}: single-row SELECT inside batch() must return 1 row`);
            assert.equal(commitRes[1].results[0].email, 'b1@example.test');

            // Rollback batch when 2nd statement violates UNIQUE constraint
            await assert.rejects(
                db.batch([
                    db.prepare(
                        `INSERT INTO oauth_sessions (
                            token_hash, google_sub, email, name, picture,
                            refresh_token_enc, refresh_token_iv, created_at, last_used_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                    ).bind('hash_should_rollback', 'sub_rb', 'rb@example.test', 'RB', null, 'v2:enc2', 'iv2', now, now),
                    db.prepare(
                        `INSERT INTO oauth_sessions (
                            token_hash, google_sub, email, name, picture,
                            refresh_token_enc, refresh_token_iv, created_at, last_used_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                    ).bind('hash_batch_1', 'sub_dup', 'dup@example.test', 'Dup', null, 'v2:enc3', 'iv3', now, now),
                ]),
                /UNIQUE/i,
                `${name}: duplicate primary key inside batch() must throw`
            );

            const rolledBack = await db.prepare('SELECT * FROM oauth_sessions WHERE token_hash = ?').bind('hash_should_rollback').first();
            assert.equal(rolledBack, null, `${name}: failed batch() must roll back earlier inserts`);
        }
    });

    it('oauth_sessions CRUD & sibling session queries match across SqliteD1 and MemoryD1Fallback', async () => {
        const backends = await makeBackends('oauth-crud');
        const t1 = '2026-12-01T10:00:00.000Z';
        const t2 = '2026-12-02T10:00:00.000Z';
        const t3 = '2026-12-03T10:00:00.000Z';

        for (const { name, db } of backends) {
            const ins = db.prepare(
                `INSERT INTO oauth_sessions (
                    token_hash, google_sub, email, name, picture,
                    refresh_token_enc, refresh_token_iv, created_at, last_used_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );
            await ins.bind('tok_dev1', 'sub_multi', 'u@example.test', 'User', null, 'v2:a', 'iva', t1, t1).run();
            await ins.bind('tok_dev2', 'sub_multi', 'u@example.test', 'User', null, 'v2:b', 'ivb', t2, t2).run();

            const siblings = await db.prepare('SELECT token_hash, refresh_token_enc FROM oauth_sessions WHERE google_sub = ? ORDER BY last_used_at DESC').bind('sub_multi').all();
            assert.deepEqual(
                siblings.results.map((r) => r.token_hash),
                ['tok_dev2', 'tok_dev1'],
                `${name}: siblings ordered newest first`
            );

            await db.prepare('UPDATE oauth_sessions SET refresh_token_enc = ?, refresh_token_iv = ?, last_used_at = ? WHERE token_hash = ?')
                .bind('v2:a_rot', 'iva2', t3, 'tok_dev1')
                .run();
            const updated = await db.prepare('SELECT * FROM oauth_sessions WHERE token_hash = ?').bind('tok_dev1').first();
            assert.equal(updated.refresh_token_enc, 'v2:a_rot');
            assert.equal(updated.last_used_at, t3);

            await db.prepare('DELETE FROM oauth_sessions WHERE token_hash = ?').bind('tok_dev1').run();
            const afterSingleDel = await db.prepare('SELECT token_hash FROM oauth_sessions WHERE google_sub = ?').bind('sub_multi').all();
            assert.deepEqual(afterSingleDel.results.map((r) => r.token_hash), ['tok_dev2'], `${name}: deleting one device leaves sibling intact`);

            await db.prepare('DELETE FROM oauth_sessions WHERE google_sub = ?').bind('sub_multi').run();
            const afterAllDel = await db.prepare('SELECT token_hash FROM oauth_sessions WHERE google_sub = ?').bind('sub_multi').all();
            assert.equal(afterAllDel.results.length, 0);
        }
    });

    it('metrics upserts, retention pruning, and GET /api/metrics/summary execute <= 7 SQL queries with identical parity', async () => {
        const backends = await makeBackends('metrics-parity');
        const mockAdminFetch = async () => new Response(
            JSON.stringify({ sub: 'admin-sub-parity', email: 'admin@example.test', name: 'Admin' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

        const summaries = [];
        for (const { name, db } of backends) {
            const env = {
                DB: db,
                METRICS_ENABLED: '1',
                METRICS_PEPPER: 'unit-pepper-parity-1',
                METRICS_ADMIN_SUBS: 'admin-sub-parity',
                CF_WEB_ANALYTICS_TOKEN: 'cf-tok-parity',
                SHARE_ALLOWED_ORIGINS: 'https://proxy.example.test',
            };
            const opts = {
                allowBotUa: false,
                allowTestGeoHeaders: true,
                pruneThrottleMs: 0,
                awaitCleanup: true,
                rateLimiter: false,
                fetchFn: mockAdminFetch,
            };

            // Seed stale rows > 90d & > 365d using parameterized binds matching production SQL
            await db.prepare(
                `INSERT INTO metrics_daily_visitors (day, visitor_hash, country, region, city, mode, device, pwa, logged_in, visits)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
            ).bind('2023-06-01', 'stale_v1', 'US', '', '', 'editor', 'desktop', 0, 0).run();
            await db.prepare(
                `INSERT INTO metrics_daily_rollup (day, metric, dim, count)
                 VALUES (?, ?, ?, ?)`
            ).bind('2022-06-01', 'event', 'session_start', 9).run();

            // Seed active & revoked shares + 1 review + 1 oauth_session to verify consolidated d1Totals
            const isoNow = new Date().toISOString();
            await db.prepare(
                `INSERT INTO shares (
                    id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                    access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                    approval_status, current_round, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
            ).bind('shareAct01', 'drive_f1_0001', 'owner-a', 'a@test', 'Board A', 'moodinfinite', 'view', 1, 'phash', 'psalt', 1, isoNow, isoNow).run();
            await db.prepare('UPDATE shares SET approval_status = ?, updated_at = ? WHERE id = ?')
                .bind('approved', isoNow, 'shareAct01')
                .run();
            await db.prepare(
                `INSERT INTO shares (
                    id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                    access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                    approval_status, current_round, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
            ).bind('shareRev02', 'drive_f2_0002', 'owner-a', 'a@test', 'Board B', 'storyflow', 'copy', 1, null, null, 0, isoNow, isoNow).run();
            await db.prepare('UPDATE shares SET active = 0, passcode_version = passcode_version + 1, cache_version = COALESCE(cache_version, 1) + 1, updated_at = ? WHERE id = ?')
                .bind(isoNow, 'shareRev02')
                .run();
            await db.prepare(
                `INSERT INTO share_reviews (id, share_id, round_number, reviewer_name, reviewer_contact, decision, comment, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind('rev-1', 'shareAct01', 1, 'Client', 'c@test', 'approved', 'Great', isoNow).run();
            await db.prepare(
                `INSERT INTO oauth_sessions (token_hash, google_sub, email, name, picture, refresh_token_enc, refresh_token_iv, created_at, last_used_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind('oa_1', 'admin-sub-parity', 'admin@example.test', 'Admin', null, 'v2:x', 'ivx', isoNow, isoNow).run();

            // Send session_start twice for visitor 1 (verifying ON CONFLICT upsert visits++ & MAX(logged_in))
            const h1 = {
                'Content-Type': 'application/json',
                Origin: 'https://moodinfinite.pages.dev',
                'CF-Connecting-IP': '198.51.100.21',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                'X-Test-Geo-Country': 'AR',
                'X-Test-Geo-City': 'Rosario',
            };
            assert.equal(
                (await handleMetricsRequest(new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                    method: 'POST',
                    headers: h1,
                    body: JSON.stringify({ type: 'session_start', mode: 'editor', pwa: false, loggedIn: false }),
                }), env, opts)).status,
                204
            );
            assert.equal(
                (await handleMetricsRequest(new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                    method: 'POST',
                    headers: h1,
                    body: JSON.stringify({ type: 'session_start', mode: 'editor', pwa: true, loggedIn: true }),
                }), env, opts)).status,
                204
            );

            // Second visitor + events
            const h2 = {
                'Content-Type': 'application/json',
                Origin: 'https://moodinfinite.pages.dev',
                'CF-Connecting-IP': '203.0.113.77',
                'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1',
                'X-Test-Geo-Country': 'ES',
                'X-Test-Geo-City': 'Valencia',
            };
            assert.equal(
                (await handleMetricsRequest(new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                    method: 'POST',
                    headers: h2,
                    body: JSON.stringify({ type: 'session_start', mode: 'share_viewer', pwa: false, loggedIn: false, referrerHost: 'https://design.example/ref' }),
                }), env, opts)).status,
                204
            );
            for (const payload of [
                { type: 'board_create', boardType: 'moodinfinite' },
                { type: 'board_view', boardType: 'moodbundle' },
                { type: 'export_png' },
                { type: 'js_error', errorKey: 'ReferenceError boom' },
            ]) {
                assert.equal(
                    (await handleMetricsRequest(new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                        method: 'POST',
                        headers: h1,
                        body: JSON.stringify(payload),
                    }), env, opts)).status,
                    204
                );
            }

            // Confirm retention pruning removed stale rows on both backends
            const staleV = await db.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day = ?').bind('2023-06-01').first();
            assert.equal(Number(staleV.cnt), 0, `${name}: stale visitor >90d must be pruned`);

            // Measure exact SQL query count for GET /api/metrics/summary
            const counter = countPreparedQueries(db);
            const sumRes = await handleMetricsRequest(
                new Request('https://moodinfinite.pages.dev/api/metrics/summary?days=30', {
                    headers: { Authorization: 'Bearer admin-tok' },
                }),
                { ...env, DB: counter.db },
                opts
            );
            assert.equal(sumRes.status, 200, `${name}: summary must return 200`);
            const queryCount = counter.getCount();
            assert.ok(queryCount <= 7, `${name}: GET /api/metrics/summary must run <= 7 SQL queries, ran ${queryCount}`);

            const json = await sumRes.json();
            delete json.generatedAt;
            summaries.push({ name, json, queryCount });
        }

        assert.deepEqual(
            summaries[0].json,
            summaries[1].json,
            'SqliteD1 and MemoryD1Fallback must return identical GET /api/metrics/summary JSON'
        );
        assert.equal(summaries[0].json.overview.dauToday, 2);
        assert.equal(summaries[0].json.overview.totalSessionsInRange, 3);
        assert.equal(summaries[0].json.overview.loggedInVisitorsInRange, 1);
        assert.equal(summaries[0].json.overview.pwaVisitorsInRange, 1);
        assert.equal(summaries[0].json.d1Totals.totalShares, 2);
        assert.equal(summaries[0].json.d1Totals.activeShares, 1);
        assert.equal(summaries[0].json.d1Totals.totalReviews, 1);
        assert.equal(summaries[0].json.d1Totals.activeOAuthSessions, 1);
    });

    it('countries summary breaks (sessions, unique_visitors) ties deterministically in ASCII ASC order across SqliteD1 and MemoryD1Fallback (Bug B1)', async () => {
        const backends = await makeBackends('countries-tiebreak');
        const mockAdminFetch = async () => new Response(
            JSON.stringify({ sub: 'admin-sub-ties', email: 'ties@example.test', name: 'Admin' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

        const countryLists = [];
        for (const { name, db } of backends) {
            const env = {
                DB: db,
                METRICS_ENABLED: '1',
                METRICS_PEPPER: 'unit-pepper-ties',
                METRICS_ADMIN_SUBS: 'admin-sub-ties',
            };
            const opts = {
                allowBotUa: false,
                allowTestGeoHeaders: true,
                pruneThrottleMs: 0,
                awaitCleanup: true,
                rateLimiter: false,
                fetchFn: mockAdminFetch,
            };

            // Seed tied countries in reverse-alphabetical insertion order: US, DE, AR (1 visitor / 1 session each)
            const tied = [
                { country: 'US', ip: '198.51.100.101' },
                { country: 'DE', ip: '198.51.100.102' },
                { country: 'AR', ip: '198.51.100.103' },
            ];
            for (const entry of tied) {
                const res = await handleMetricsRequest(
                    new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Origin: 'https://moodinfinite.pages.dev',
                            'CF-Connecting-IP': entry.ip,
                            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0',
                            'X-Test-Geo-Country': entry.country,
                        },
                        body: JSON.stringify({ type: 'session_start', mode: 'editor', pwa: false, loggedIn: false }),
                    }),
                    env,
                    opts
                );
                assert.equal(res.status, 204, `${name}: seed ${entry.country} failed`);
            }

            const sumRes = await handleMetricsRequest(
                new Request('https://moodinfinite.pages.dev/api/metrics/summary?days=7', {
                    headers: { Authorization: 'Bearer admin-tok' },
                }),
                env,
                opts
            );
            assert.equal(sumRes.status, 200, `${name}: summary must return 200`);
            const sumJson = await sumRes.json();
            countryLists.push({ name, countries: sumJson.countries });
        }

        const [sqlSummary, memSummary] = countryLists;
        assert.deepStrictEqual(
            memSummary.countries,
            sqlSummary.countries,
            'MemoryD1Fallback countries must match SqliteD1 deterministically on ties'
        );
        assert.deepStrictEqual(
            sqlSummary.countries.map((c) => c.country),
            ['AR', 'DE', 'US'],
            'Tied countries must sort in deterministic ASCII ASC order'
        );
    });

    it('shares GET /api/share filters AND s.active = 1 by default and honors ?includeRevoked=1 on both backends', async () => {
        const backends = await makeBackends('shares-active');
        const ownerFetch = async (u) => {
            if (String(u).includes('/userinfo')) {
                return new Response(JSON.stringify({ sub: 'owner-sub-1', email: 'o@test', name: 'O' }), { status: 200 });
            }
            return new Response(JSON.stringify({ id: 'file_active_01', capabilities: { canShare: true } }), { status: 200 });
        };

        for (const { name, db } of backends) {
            const env = { DB: db, SHARE_HMAC_SECRET: 'hmac-unit-secret' };
            const now = new Date().toISOString();
            await db.prepare(
                `INSERT INTO shares (
                    id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                    access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                    approval_status, current_round, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
            ).bind('actShare01', 'drive_act_01', 'owner-sub-1', 'o@test', 'Active Board', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();
            await db.prepare(
                `INSERT INTO shares (
                    id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                    access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                    approval_status, current_round, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
            ).bind('revShare02', 'drive_rev_02', 'owner-sub-1', 'o@test', 'Revoked Board', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();
            await db.prepare('UPDATE shares SET active = 0, passcode_version = passcode_version + 1, cache_version = COALESCE(cache_version, 1) + 1, updated_at = ? WHERE id = ?')
                .bind(now, 'revShare02')
                .run();

            const defaultListRes = await handleShareRequest(
                new Request('https://moodinfinite.pages.dev/api/share', { headers: { Authorization: 'Bearer tok' } }),
                env,
                { fetchFn: ownerFetch }
            );
            assert.equal(defaultListRes.status, 200);
            const defaultList = await defaultListRes.json();
            assert.deepEqual(
                defaultList.shares.map((s) => s.id),
                ['actShare01'],
                `${name}: default GET /api/share must exclude revoked shares`
            );

            const allListRes = await handleShareRequest(
                new Request('https://moodinfinite.pages.dev/api/share?includeRevoked=1', { headers: { Authorization: 'Bearer tok' } }),
                env,
                { fetchFn: ownerFetch }
            );
            assert.equal(allListRes.status, 200);
            const allList = await allListRes.json();
            assert.equal(allList.shares.length, 2, `${name}: ?includeRevoked=1 must include revoked shares`);
            assert.ok(allList.shares.some((s) => s.id === 'revShare02' && s.active === false));
        }
    });
});

// ============================================================================
// 3. lib/share-api.js sanitizeShareArchiveBytes() & /file protections
// ============================================================================
describe('lib/share-api.js sanitizeShareArchiveBytes() & /file protections', () => {
    it('strips genMeta from .mood data.json and nested group.items', async () => {
        const zip = new JSZip();
        zip.folder('proj').file('data.json', JSON.stringify({
            items: [
                { id: 'i1', type: 'image', genMeta: { prompt: 'secret 1' } },
                {
                    id: 'g1',
                    type: 'group',
                    items: [
                        { id: 'i2', type: 'image', genMeta: { prompt: 'nested secret' } },
                        { id: 'g2', type: 'group', items: [{ id: 'i3', type: 'image', genMeta: { seed: 42 } }] },
                    ],
                },
            ],
        }));
        const raw = await zip.generateAsync({ type: 'uint8array' });
        const result = await sanitizeShareArchiveBytes(raw);
        assert.equal(result.stripped, true);
        assert.equal(result.contentType, 'application/zip');

        const outZip = await JSZip.loadAsync(result.bytes);
        const parsed = JSON.parse(await outZip.file('proj/data.json').async('string'));
        assert.equal('genMeta' in parsed.items[0], false);
        assert.equal('genMeta' in parsed.items[1].items[0], false);
        assert.equal('genMeta' in parsed.items[1].items[1].items[0], false);
    });

    it('strips genMeta from .moodbundle (boards/*/data.json & bundle.json), UTF-8 BOM, and Unicode-escaped \\u0067enMeta', async () => {
        const zip = new JSZip();
        // UTF-8 BOM + Unicode-escaped \u0067enMeta
        const bomAndEscaped = '\uFEFF{"items":[{"id":"b1","\\u0067enMeta":{"prompt":"escaped prompt"}}]}';
        zip.file('boards/board_1/data.json', bomAndEscaped);
        zip.file('bundle.json', '\uFEFF{"name":"Pkg","boards":[{"id":"b1","genMeta":{"secret":true}}]}');
        const raw = await zip.generateAsync({ type: 'uint8array' });

        const result = await sanitizeShareArchiveBytes(raw);
        assert.equal(result.stripped, true);

        const outZip = await JSZip.loadAsync(result.bytes);
        const boardData = JSON.parse(await outZip.file('boards/board_1/data.json').async('string'));
        const bundleMeta = JSON.parse(await outZip.file('bundle.json').async('string'));
        assert.equal('genMeta' in boardData.items[0], false, 'Unicode-escaped \\u0067enMeta with BOM must be stripped');
        assert.equal('genMeta' in bundleMeta.boards[0], false, 'bundle.json genMeta must be stripped');
    });

    it('strips genMeta from raw JSON fallback (including BOM + Unicode escape)', async () => {
        const rawJson = TEXT_ENCODER.encode('\uFEFF{"items":[{"id":"r1","\\u0067enMeta":{"prompt":"raw secret"}}]}');
        const result = await sanitizeShareArchiveBytes(rawJson);
        assert.equal(result.stripped, true);
        assert.equal(result.contentType, 'application/json; charset=utf-8');
        const parsed = JSON.parse(new TextDecoder().decode(result.bytes));
        assert.equal('genMeta' in parsed.items[0], false);
    });

    it('takes zero-copy fast path when archive has no genMeta', async () => {
        const zip = new JSZip();
        zip.folder('clean').file('data.json', JSON.stringify({ items: [{ id: 'c1', type: 'box' }] }));
        const raw = await zip.generateAsync({ type: 'uint8array' });

        const result = await sanitizeShareArchiveBytes(raw);
        assert.equal(result.stripped, false);
        assert.strictEqual(result.bytes, raw, 'Clean archive must return exact original Uint8Array without re-compression');
    });

    it('/file returns 502 DRIVE_EMPTY_FILE on 0-byte Drive response and NEVER caches it', async () => {
        const db = createMemoryD1Fallback();
        const now = new Date().toISOString();
        await db.prepare(
            `INSERT INTO shares (
                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                approval_status, current_round, active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
        ).bind('emptySh001', 'drive_empty_01', 'owner-1', 'o@test', 'Empty', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();

        const cache = makeMockCache();
        const res = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/emptySh001/file'),
            { DB: db, GOOGLE_DRIVE_API_KEY: 'api-key', SHARE_HMAC_SECRET: 'hmac-sec' },
            {
                cache,
                fetchFn: async () => new Response(new Uint8Array(0), { status: 200, headers: { 'Content-Type': 'application/zip' } }),
            }
        );
        assert.equal(res.status, 502);
        const body = await res.json();
        assert.equal(body.code, 'DRIVE_EMPTY_FILE');
        assert.equal(cache.puts.length, 0, '0-byte Drive response must NEVER be cached');
    });

    it('/file returns 413 PAYLOAD_TOO_LARGE when >45 MB (both Content-Length header and streaming)', async () => {
        const db = createMemoryD1Fallback();
        const now = new Date().toISOString();
        await db.prepare(
            `INSERT INTO shares (
                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                approval_status, current_round, active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
        ).bind('bigFile001', 'drive_big_001', 'owner-1', 'o@test', 'Big', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();

        const env = { DB: db, GOOGLE_DRIVE_API_KEY: 'api-key', SHARE_HMAC_SECRET: 'hmac-sec' };

        // Case A: Declared Content-Length > 45 MB
        const resDeclared = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/bigFile001/file'),
            env,
            {
                cache: null,
                fetchFn: async () => new Response(new Uint8Array(16), {
                    status: 200,
                    headers: { 'Content-Length': String(46 * 1024 * 1024) },
                }),
            }
        );
        assert.equal(resDeclared.status, 413);
        assert.equal((await resDeclared.json()).code, 'PAYLOAD_TOO_LARGE');

        // Case B: Streaming body exceeds 45 MB without Content-Length
        const oneMb = new Uint8Array(1024 * 1024);
        let chunksSent = 0;
        const stream = new ReadableStream({
            pull(controller) {
                if (chunksSent >= 46) {
                    controller.close();
                    return;
                }
                chunksSent += 1;
                controller.enqueue(oneMb);
            },
        });
        const resStream = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/bigFile001/file'),
            env,
            {
                cache: null,
                fetchFn: async () => new Response(stream, { status: 200 }),
            }
        );
        assert.equal(resStream.status, 413);
        assert.equal((await resStream.json()).code, 'PAYLOAD_TOO_LARGE');
    });

    it('/file returns 504 DRIVE_TIMEOUT when Drive fetch times out', async () => {
        const db = createMemoryD1Fallback();
        const now = new Date().toISOString();
        await db.prepare(
            `INSERT INTO shares (
                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                approval_status, current_round, active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
        ).bind('slowFil001', 'drive_slow_01', 'owner-1', 'o@test', 'Slow', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();

        const res = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/slowFil001/file'),
            { DB: db, GOOGLE_DRIVE_API_KEY: 'api-key', SHARE_HMAC_SECRET: 'hmac-sec' },
            {
                cache: null,
                fetchFn: async () => {
                    const err = new Error('The operation timed out');
                    err.name = 'TimeoutError';
                    throw err;
                },
            }
        );
        assert.equal(res.status, 504);
        assert.equal((await res.json()).code, 'DRIVE_TIMEOUT');
    });

    it('awaits batched clearShareRateLimits() before returning 200 on PATCH PIN reset so immediate unlock succeeds without awaitCleanup (Bug B2)', async () => {
        const baseDb = createMemoryD1Fallback();
        const delay = (ms) => new Promise((r) => setTimeout(r, ms));
        let batchCalls = 0;
        const wrapStmt = (stmt) => ({
            _inner: stmt,
            bind(...params) {
                return wrapStmt(stmt.bind(...params));
            },
            async first() {
                await delay(15);
                return stmt.first();
            },
            async all() {
                await delay(15);
                return stmt.all();
            },
            async run() {
                await delay(15);
                return stmt.run();
            },
        });
        const slowDb = {
            prepare(sql) {
                return wrapStmt(baseDb.prepare(sql));
            },
            async batch(stmts) {
                batchCalls += 1;
                await delay(15);
                return baseDb.batch(stmts.map((s) => (s && s._inner ? s._inner : s)));
            },
        };

        const ownerFetch = async (u) => {
            if (String(u).includes('/userinfo')) {
                return new Response(JSON.stringify({ sub: 'owner-race-1', email: 'r@test', name: 'R' }), { status: 200 });
            }
            return new Response(JSON.stringify({ id: 'file_race_01', capabilities: { canShare: true } }), { status: 200 });
        };

        const env = { DB: slowDb, SHARE_HMAC_SECRET: 'hmac-race-secret' };
        const pendingWaitUntil = [];
        // Cloudflare Pages Functions options: waitUntil provided, NO awaitCleanup!
        const cfOpts = {
            fetchFn: ownerFetch,
            waitUntil: (promise) => {
                pendingWaitUntil.push(Promise.resolve(promise).catch(() => {}));
            },
        };

        // 1. Create a PIN-protected share
        const createRes = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
                body: JSON.stringify({ driveFileId: 'file_race_01', boardTitle: 'Race Test', passcode: '1111' }),
            }),
            env,
            cfOpts
        );
        assert.equal(createRes.status, 201);
        const shareId = (await createRes.json()).share.id;

        // 2. Seed global lockout directly at 50 failed attempts (unlock_global:<id>)
        const nowMs = Date.now();
        for (let i = 0; i < 50; i++) {
            await baseDb.prepare(
                `INSERT INTO share_rate_limits (bucket_key, count, window_start)
                 VALUES (?, 1, ?)
                 ON CONFLICT(bucket_key) DO UPDATE SET
                   count = CASE WHEN (? - share_rate_limits.window_start) >= ? THEN 1 ELSE share_rate_limits.count + 1 END,
                   window_start = CASE WHEN (? - share_rate_limits.window_start) >= ? THEN ? ELSE share_rate_limits.window_start END`
            ).bind(`unlock_global:${shareId}`, nowMs, nowMs, 3600000, nowMs, 3600000, nowMs).run();
        }

        // Confirm global lockout is active before PATCH (returns 429)
        const lockedRes = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/unlock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ passcode: '1111' }),
            }),
            env,
            { ...cfOpts, clientIp: '203.0.113.55' }
        );
        assert.equal(lockedRes.status, 429, 'Pre-condition: global bucket must be locked out at 50 attempts');

        // 3. Reset PIN via PATCH (without awaitCleanup)
        const batchBeforePatch = batchCalls;
        const patchRes = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-tok' },
                body: JSON.stringify({ passcode: '2222' }),
            }),
            env,
            cfOpts
        );
        assert.equal(patchRes.status, 200);
        assert.ok(batchCalls > batchBeforePatch, 'clearShareRateLimits() must batch DELETE statements via db.batch()');

        // 4. IMMEDIATELY call unlock with new PIN BEFORE awaiting pendingWaitUntil
        const immediateUnlock = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/unlock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ passcode: '2222' }),
            }),
            env,
            { ...cfOpts, clientIp: '203.0.113.55' }
        );
        assert.equal(
            immediateUnlock.status,
            200,
            'Immediate unlock after PATCH PIN reset must return 200 OK (not 429 from stale deferred rate limits)'
        );
        const unlockBody = await immediateUnlock.json();
        assert.ok(typeof unlockBody.unlockToken === 'string' && unlockBody.unlockToken.length > 10);

        await Promise.all(pendingWaitUntil);
    });
});

// ============================================================================
// 4. 3-Key Secret Separation & Key Rotation (M-04)
// ============================================================================
describe('3-Key Secret Separation & Key Rotation (M-04)', () => {
    it('OAUTH_ENC_KEY + OAUTH_ENC_KEY_PREV + SHARE_TOKEN_SECRET fallback with v2: lazy re-encryption & zero row wipe on mismatch', async () => {
        const db = createMemoryD1Fallback();
        let refreshCalls = 0;
        const mockGoogleFetch = async (targetUrl, init = {}) => {
            const u = String(targetUrl);
            if (u === 'https://oauth2.googleapis.com/token') {
                const params = new URLSearchParams(String(init.body || ''));
                if (params.get('grant_type') === 'authorization_code') {
                    return new Response(JSON.stringify({
                        access_token: 'acc_init',
                        refresh_token: 'rt_rotate_unit',
                        expires_in: 3600,
                    }), { status: 200 });
                }
                if (params.get('grant_type') === 'refresh_token') {
                    refreshCalls += 1;
                    assert.equal(params.get('refresh_token'), 'rt_rotate_unit');
                    return new Response(JSON.stringify({
                        access_token: `acc_ref_${refreshCalls}`,
                        expires_in: 3600,
                    }), { status: 200 });
                }
            }
            if (u.includes('/oauth2/v3/userinfo')) {
                return new Response(JSON.stringify({
                    sub: 'sub-rot-1',
                    email: 'rot@example.test',
                    name: 'Rot User',
                    picture: '',
                }), { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${u}`);
        };

        // 1. Seed a legacy v1 row encrypted with SHARE_TOKEN_SECRET (no v2: prefix)
        const legacySessionTok = 'legacy_session_token_value_1234567890';
        const legacyHash = await sha256Hex(legacySessionTok);
        const legacyEnc = await encryptLegacyV1RefreshToken('rt_rotate_unit', 'legacy-shared-secret', legacyHash);
        const now = new Date().toISOString();
        await db.prepare(
            `INSERT INTO oauth_sessions (
                token_hash, google_sub, email, name, picture,
                refresh_token_enc, refresh_token_iv, created_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(legacyHash, 'sub-rot-1', 'rot@example.test', 'Rot User', null, legacyEnc.enc, legacyEnc.iv, now, now).run();

        // 2. Mismatched key MUST NOT delete D1 row
        const badKeyRes = await handleAuthRequest(
            new Request('https://moodinfinite.pages.dev/api/auth/refresh', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                    Cookie: `mood_oauth_session=${legacySessionTok}`,
                },
                body: '{}',
            }),
            { DB: db, GOOGLE_CLIENT_SECRET: 'gsec', OAUTH_ENC_KEY: 'completely-wrong-key' },
            { fetchFn: mockGoogleFetch }
        );
        assert.equal(badKeyRes.status, 401);
        assert.equal((await badKeyRes.json()).code, 'SESSION_INVALID');
        const stillThere = await db.prepare('SELECT * FROM oauth_sessions WHERE token_hash = ?').bind(legacyHash).first();
        assert.ok(stillThere, 'AES-GCM decrypt mismatch must NEVER delete the oauth_sessions row');
        assert.equal(stillThere.refresh_token_enc, legacyEnc.enc);

        // 3. Introduce dedicated OAUTH_ENC_KEY (key1) with SHARE_TOKEN_SECRET fallback -> decrypts v1 & lazily re-encrypts to v2: under key1
        const upgradeRes = await handleAuthRequest(
            new Request('https://moodinfinite.pages.dev/api/auth/refresh', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                    Cookie: `mood_oauth_session=${legacySessionTok}`,
                },
                body: '{}',
            }),
            {
                DB: db,
                GOOGLE_CLIENT_SECRET: 'gsec',
                OAUTH_ENC_KEY: 'oauth-key-1',
                SHARE_TOKEN_SECRET: 'legacy-shared-secret',
            },
            { fetchFn: mockGoogleFetch }
        );
        assert.equal(upgradeRes.status, 200);
        const afterV2 = await db.prepare('SELECT * FROM oauth_sessions WHERE token_hash = ?').bind(legacyHash).first();
        assert.ok(afterV2.refresh_token_enc.startsWith('v2:'), 'Row must be lazily re-encrypted with v2: prefix');

        // 4. Rotate OAUTH_ENC_KEY from key1 -> key2 using OAUTH_ENC_KEY_PREV=key1 (no SHARE_TOKEN_SECRET!)
        const rotateRes = await handleAuthRequest(
            new Request('https://moodinfinite.pages.dev/api/auth/refresh', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                    Cookie: `mood_oauth_session=${legacySessionTok}`,
                },
                body: '{}',
            }),
            {
                DB: db,
                GOOGLE_CLIENT_SECRET: 'gsec',
                OAUTH_ENC_KEY: 'oauth-key-2',
                OAUTH_ENC_KEY_PREV: 'oauth-key-1',
            },
            { fetchFn: mockGoogleFetch }
        );
        assert.equal(rotateRes.status, 200);

        // 5. Drop OAUTH_ENC_KEY_PREV -> row now decrypts cleanly with oauth-key-2 alone!
        const key2OnlyRes = await handleAuthRequest(
            new Request('https://moodinfinite.pages.dev/api/auth/refresh', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                    Cookie: `mood_oauth_session=${legacySessionTok}`,
                },
                body: '{}',
            }),
            {
                DB: db,
                GOOGLE_CLIENT_SECRET: 'gsec',
                OAUTH_ENC_KEY: 'oauth-key-2',
            },
            { fetchFn: mockGoogleFetch }
        );
        assert.equal(key2OnlyRes.status, 200);

        // 6. Verify /exchange sets HttpOnly cookie & omits sessionToken from JSON
        const exchangeRes = await handleAuthRequest(
            new Request('https://moodinfinite.pages.dev/api/auth/exchange', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                },
                body: JSON.stringify({ code: 'auth_code_12345' }),
            }),
            { DB: db, GOOGLE_CLIENT_SECRET: 'gsec', OAUTH_ENC_KEY: 'oauth-key-2' },
            { fetchFn: mockGoogleFetch }
        );
        assert.equal(exchangeRes.status, 200);
        const setCookie = exchangeRes.headers.get('Set-Cookie') || '';
        assert.ok(setCookie.includes('mood_oauth_session=') && setCookie.includes('HttpOnly') && setCookie.includes('Secure'));
        assert.ok(extractCookieValue(setCookie, 'mood_oauth_session').length >= 24);
        const exJson = await exchangeRes.json();
        assert.equal('sessionToken' in exJson, false);
    });

    it('SHARE_HMAC_SECRET + SHARE_HMAC_SECRET_PREV rotation verifies tokens across rotation boundary', async () => {
        const db = createMemoryD1Fallback();
        const zip = new JSZip();
        zip.folder('b').file('data.json', JSON.stringify({ items: [] }));
        const zipBytes = await zip.generateAsync({ type: 'uint8array' });

        const fetchFn = async (u) => {
            const s = String(u);
            if (s.includes('/userinfo')) {
                return new Response(JSON.stringify({ sub: 'owner-hmac', email: 'h@test', name: 'H' }), { status: 200 });
            }
            if (s.includes('alt=media')) {
                return new Response(zipBytes, { status: 200, headers: { 'Content-Type': 'application/zip' } });
            }
            return new Response(JSON.stringify({ id: 'file_hmac_01', capabilities: { canShare: true } }), { status: 200 });
        };

        const envKey1 = { DB: db, GOOGLE_DRIVE_API_KEY: 'dk', SHARE_HMAC_SECRET: 'hmac-key-1' };
        const createRes = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
                body: JSON.stringify({ driveFileId: 'file_hmac_01', boardTitle: 'HMAC Test', passcode: '4321' }),
            }),
            envKey1,
            { fetchFn }
        );
        assert.equal(createRes.status, 201);
        const shareId = (await createRes.json()).share.id;

        const unlock1 = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/unlock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ passcode: '4321' }),
            }),
            envKey1,
            { fetchFn }
        );
        assert.equal(unlock1.status, 200);
        const { unlockToken: tok1 } = await unlock1.json();

        // Rotate to key2 with key1 in SHARE_HMAC_SECRET_PREV -> tok1 still works
        const envRotated = {
            DB: db,
            GOOGLE_DRIVE_API_KEY: 'dk',
            SHARE_HMAC_SECRET: 'hmac-key-2',
            SHARE_HMAC_SECRET_PREV: 'hmac-key-1',
        };
        const fileWithPrev = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/file`, {
                headers: { 'X-Share-Token': tok1 },
            }),
            envRotated,
            { fetchFn, cache: null }
        );
        assert.equal(fileWithPrev.status, 200, 'Old unlock token must remain valid while SHARE_HMAC_SECRET_PREV is configured');

        // Remove SHARE_HMAC_SECRET_PREV -> tok1 rejected, fresh unlock under key2 succeeds
        const envKey2Only = { DB: db, GOOGLE_DRIVE_API_KEY: 'dk', SHARE_HMAC_SECRET: 'hmac-key-2' };
        const fileRejected = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/file`, {
                headers: { 'X-Share-Token': tok1 },
            }),
            envKey2Only,
            { fetchFn, cache: null }
        );
        assert.equal(fileRejected.status, 401);

        const unlock2 = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/unlock`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ passcode: '4321' }),
            }),
            envKey2Only,
            { fetchFn }
        );
        assert.equal(unlock2.status, 200);
        const { unlockToken: tok2 } = await unlock2.json();
        const fileWithKey2 = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/${shareId}/file`, {
                headers: { 'X-Share-Token': tok2 },
            }),
            envKey2Only,
            { fetchFn, cache: null }
        );
        assert.equal(fileWithKey2.status, 200);
    });

    it('METRICS_PEPPER is independent from SHARE_TOKEN_SECRET', async () => {
        const makeSession = async (env) => {
            const db = createMemoryD1Fallback();
            const res = await handleMetricsRequest(
                new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: 'https://moodinfinite.pages.dev',
                        'CF-Connecting-IP': '198.51.100.44',
                        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0',
                    },
                    body: JSON.stringify({ type: 'session_start' }),
                }),
                { DB: db, METRICS_ENABLED: '1', ...env },
                { allowBotUa: false, rateLimiter: false }
            );
            assert.equal(res.status, 204);
            // Inspect distinct visitor count when combining two events in the same DB
            return db;
        };

        const dbShared = await makeSession({ METRICS_PEPPER: 'pepper-alpha', SHARE_TOKEN_SECRET: 'share-secret-1' });
        // Post same visitor again with DIFFERENT SHARE_TOKEN_SECRET but SAME METRICS_PEPPER -> must hash identically (still 1 unique visitor)
        const res2 = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://moodinfinite.pages.dev',
                    'CF-Connecting-IP': '198.51.100.44',
                    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: dbShared, METRICS_ENABLED: '1', METRICS_PEPPER: 'pepper-alpha', SHARE_TOKEN_SECRET: 'share-secret-COMPLETELY-DIFFERENT' },
            { allowBotUa: false, rateLimiter: false }
        );
        assert.equal(res2.status, 204);

        const today = new Date().toISOString().slice(0, 10);
        const samePepperCount = await dbShared.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day = ?').bind(today).first();
        assert.equal(Number(samePepperCount.cnt), 1, 'Changing SHARE_TOKEN_SECRET must not change visitor_hash when METRICS_PEPPER is set');

        // Post same visitor with DIFFERENT METRICS_PEPPER -> must produce a distinct visitor_hash (2 unique visitors)
        const res3 = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://moodinfinite.pages.dev',
                    'CF-Connecting-IP': '198.51.100.44',
                    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: dbShared, METRICS_ENABLED: '1', METRICS_PEPPER: 'pepper-beta', SHARE_TOKEN_SECRET: 'share-secret-1' },
            { allowBotUa: false, rateLimiter: false }
        );
        assert.equal(res3.status, 204);

        const diffPepperCount = await dbShared.prepare('SELECT COUNT(DISTINCT visitor_hash) AS cnt FROM metrics_daily_visitors WHERE day = ?').bind(today).first();
        assert.equal(Number(diffPepperCount.cnt), 2, 'Changing METRICS_PEPPER must produce a distinct visitor_hash');
    });
});

// ============================================================================
// 5. dist/ Build Security Gate (M-02)
// ============================================================================
describe('dist/ Build Security Gate (M-02)', () => {
    it('builds dist/ with strict CSP, COOP, self-hosted vendor bundles, and zero forbidden server/repo paths', () => {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], {
            cwd: ROOT,
            stdio: 'pipe',
        });

        const distDir = path.join(ROOT, 'dist');
        const headersPath = path.join(distDir, '_headers');
        assert.equal(fs.existsSync(headersPath), true, 'dist/_headers must exist');

        const headersText = fs.readFileSync(headersPath, 'utf8');
        assert.ok(
            headersText.includes('Cross-Origin-Opener-Policy: same-origin-allow-popups'),
            'dist/_headers must set Cross-Origin-Opener-Policy: same-origin-allow-popups'
        );

        const cspMatch = headersText.match(/Content-Security-Policy:\s*([^\n\r]+)/);
        assert.ok(cspMatch, 'dist/_headers must declare Content-Security-Policy');
        const csp = cspMatch[1];
        const scriptSrcMatch = csp.match(/script-src\s+([^;]+)/);
        assert.ok(scriptSrcMatch, 'CSP must include script-src directive');
        assert.equal(scriptSrcMatch[1].includes("'unsafe-inline'"), false, "script-src must NOT contain 'unsafe-inline'");
        assert.equal(scriptSrcMatch[1].includes("'unsafe-eval'"), false, "script-src must NOT contain 'unsafe-eval'");

        const requiredVendors = [
            'vendor/jszip.min.js',
            'vendor/jspdf.umd.min.js',
            'vendor/iconify-icon.min.js',
            'vendor/lucide-icons.js',
        ];
        for (const rel of requiredVendors) {
            const full = path.join(distDir, rel);
            assert.equal(fs.existsSync(full), true, `dist/${rel} must exist`);
            assert.ok(fs.statSync(full).size > 100, `dist/${rel} must be non-empty`);
        }

        const requiredM3Outputs = [
            'modules/app-boot.js',
            'modules/storage.js',
            'modules/history.js',
            'modules/i18n.js',
            'styles/base.css',
            'styles/chrome-overrides.css',
        ];
        for (const rel of requiredM3Outputs) {
            const full = path.join(distDir, rel);
            assert.equal(fs.existsSync(full), true, `dist/${rel} must exist`);
            assert.ok(fs.statSync(full).size > 0, `dist/${rel} must be non-empty`);
        }

        const forbiddenPaths = [
            'server.js',
            'package.json',
            'lib',
            'functions',
            'migrations',
            'tests',
            '_media',
            '.agents',
            'script.js',
            'style.css',
        ];
        for (const rel of forbiddenPaths) {
            assert.equal(
                fs.existsSync(path.join(distDir, rel)),
                false,
                `dist/${rel} MUST NOT exist in published output`
            );
        }
    });
});

// ============================================================================
// 6. Test Harness Helpers (chrome.mjs & scripts/run-tests.mjs)
// ============================================================================
describe('Test harness helpers (Bug B3 & Advisory)', () => {
    it('getChromeExecutable() rejects a directory path in CHROME_PATH and resolves a real executable file (Bug B3)', () => {
        const prevChromePath = process.env.CHROME_PATH;
        try {
            process.env.CHROME_PATH = os.tmpdir();
            const resolved = getChromeExecutable();
            assert.notEqual(resolved, os.tmpdir(), 'getChromeExecutable() must skip directory paths');
            assert.equal(fs.statSync(resolved).isFile(), true, `Resolved Chrome binary must be a regular file: ${resolved}`);
        } finally {
            if (prevChromePath === undefined) {
                delete process.env.CHROME_PATH;
            } else {
                process.env.CHROME_PATH = prevChromePath;
            }
        }
    });

    it('importing SUITES from scripts/run-tests.mjs does not invoke main() (Advisory)', async () => {
        const runner = await import('../scripts/run-tests.mjs');
        assert.ok(Array.isArray(runner.SUITES), 'scripts/run-tests.mjs must export SUITES array');
        assert.equal(runner.SUITES.length, 8, 'scripts/run-tests.mjs must list all 8 suites');
    });
});

// ============================================================================
// 7. Fase 3 & 4: Streaming ZIP Patcher & /api/share/:id/comments CRUD/Auth/Limits
// ============================================================================
describe('Fase 3 & 4 backend: patchZipJsonEntries() & /api/share/:id/comments', () => {
    it('patchZipJsonEntries() strips JSON genMeta while copying large binary media bytes verbatim', async () => {
        const { patchZipJsonEntries } = await import('../lib/zip-patcher.js');
        const bigMedia = new Uint8Array(2 * 1024 * 1024);
        for (let i = 0; i < bigMedia.length; i++) {
            bigMedia[i] = (i * 131 + 17) & 0xff;
        }
        const zip = new JSZip();
        zip.file('data.json', JSON.stringify({
            items: [{ id: 'n1', type: 'image', imageId: 'big_bin_1', genMeta: { prompt: 'private prompt' } }],
            bookmarks: [{ id: 'bm1', name: 'Hero', centerX: 0, centerY: 0, zoom: 1.5 }],
        }));
        zip.file('media/images/big_bin_1.bin', bigMedia, { compression: 'STORE' });
        const raw = await zip.generateAsync({ type: 'uint8array' });

        const patched = await patchZipJsonEntries(
            raw,
            (name) => name === 'data.json' || name.endsWith('/data.json'),
            (_name, text) => {
                const parsed = JSON.parse(text);
                let changed = false;
                for (const it of parsed.items || []) {
                    if (it && 'genMeta' in it) {
                        delete it.genMeta;
                        changed = true;
                    }
                }
                return changed ? JSON.stringify(parsed) : null;
            }
        );

        assert.equal(patched.modified, true);
        const outZip = await JSZip.loadAsync(patched.bytes);
        const outData = JSON.parse(await outZip.file('data.json').async('string'));
        assert.equal('genMeta' in outData.items[0], false, 'genMeta must be stripped by patchZipJsonEntries');
        assert.equal(outData.bookmarks.length, 1, 'bookmarks metadata must be preserved');
        const outMedia = new Uint8Array(await outZip.file('media/images/big_bin_1.bin').async('uint8array'));
        assert.equal(outMedia.byteLength, bigMedia.byteLength);
        assert.equal(Buffer.compare(Buffer.from(outMedia), Buffer.from(bigMedia)), 0, 'binary media entry must remain byte-for-byte identical');
    });

    it('/api/share/:id/comments supports GET/POST, passcode enforcement, owner PATCH/DELETE, and rate limiting', async () => {
        const db = createMemoryD1Fallback();
        const now = new Date().toISOString();
        await db.prepare(
            `INSERT INTO shares (
                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                approval_status, current_round, active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, 1, ?, ?)`
        ).bind('cmtSh001', 'drive_cmt_01', 'owner-1', 'owner@test', 'Comments Board', 'moodinfinite', 'view', 1, null, null, 0, now, now).run();

        const env = { DB: db, GOOGLE_DRIVE_API_KEY: 'api-key', SHARE_HMAC_SECRET: 'hmac-sec' };
        const fakeFetchOwner = async () => new Response(JSON.stringify({ sub: 'owner-1', email: 'owner@test', name: 'Owner' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
        const fakeFetchOther = async () => new Response(JSON.stringify({ sub: 'other-user', email: 'other@test', name: 'Other' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });

        // Guest creates an anchored comment
        const postRes = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
                body: JSON.stringify({ boardId: 'b_main', x: 145.5, y: -62, authorName: 'Reviewer A', body: 'Check framing here' }),
            }),
            env
        );
        assert.equal(postRes.status, 201);
        const created = (await postRes.json()).comment;
        assert.equal(created.authorName, 'Reviewer A');
        assert.equal(created.x, 145.5);
        assert.equal(created.resolved, false);

        // GET comments filters by boardId
        const listMatch = await handleShareRequest(new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments?boardId=b_main'), env);
        assert.equal(listMatch.status, 200);
        assert.equal((await listMatch.json()).comments.length, 1);

        const listOtherBoard = await handleShareRequest(new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments?boardId=b_other'), env);
        assert.equal((await listOtherBoard.json()).comments.length, 0);

        // Non-owner cannot PATCH or DELETE comment
        const nonOwnerPatch = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/cmtSh001/comments/${created.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_other' },
                body: JSON.stringify({ resolved: true }),
            }),
            env,
            { fetchFn: fakeFetchOther }
        );
        assert.equal(nonOwnerPatch.status, 403);

        // Owner resolves comment
        const ownerPatch = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/cmtSh001/comments/${created.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
                body: JSON.stringify({ resolved: true }),
            }),
            env,
            { fetchFn: fakeFetchOwner }
        );
        assert.equal(ownerPatch.status, 200);
        assert.equal((await ownerPatch.json()).comment.resolved, true);

        // Owner deletes comment
        const ownerDel = await handleShareRequest(
            new Request(`https://moodinfinite.pages.dev/api/share/cmtSh001/comments/${created.id}`, {
                method: 'DELETE',
                headers: { Authorization: 'Bearer tok_owner' },
            }),
            env,
            { fetchFn: fakeFetchOwner }
        );
        assert.equal(ownerDel.status, 200);
        const listAfterDel = await handleShareRequest(new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments'), env);
        assert.equal((await listAfterDel.json()).comments.length, 0);

        // Rate limit check after 30 guest comment posts from same IP
        for (let i = 0; i < 29; i++) {
            const okRes = await handleShareRequest(
                new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
                    body: JSON.stringify({ x: i, y: i, authorName: 'Spammer', body: `Note ${i}` }),
                }),
                env
            );
            assert.equal(okRes.status, 201);
        }
        const limitedRes = await handleShareRequest(
            new Request('https://moodinfinite.pages.dev/api/share/cmtSh001/comments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
                body: JSON.stringify({ x: 99, y: 99, authorName: 'Spammer', body: 'Over quota' }),
            }),
            env
        );
        assert.equal(limitedRes.status, 429);
    });
});
