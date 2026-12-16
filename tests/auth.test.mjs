import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';
import { handleAuthRequest } from '../lib/auth-api.js';
import { createLocalD1 } from '../lib/local-d1.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const INITIAL_OAUTH_ENC_KEY = 'oauth-enc-key-v1-test-0123456789abcdef';
const CSRF_HEADERS = { 'X-Requested-With': 'XmlHttpRequest' };

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

async function waitForServer(baseUrl, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`${baseUrl}/index.html`);
            if (res.ok) return;
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Server did not respond within ${timeoutMs}ms`);
}

function getSetCookies(res) {
    if (typeof res.headers.getSetCookie === 'function') {
        return res.headers.getSetCookie();
    }
    const single = res.headers.get('set-cookie');
    return single ? [single] : [];
}

function extractSessionCookie(res) {
    const cookies = getSetCookies(res);
    const match = cookies.find((c) => c.startsWith('mood_oauth_session='));
    if (!match) return { raw: '', token: '' };
    const valMatch = match.match(/^mood_oauth_session=([^;]*)/);
    return {
        raw: match,
        token: valMatch ? decodeURIComponent(valMatch[1]) : '',
    };
}

async function seedMock(baseUrl, payload) {
    const res = await fetch(`${baseUrl}/__test__/share-mock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200, 'Mock seed endpoint must succeed');
}

async function getAuthMockState(baseUrl) {
    const res = await fetch(`${baseUrl}/__test__/auth-mock-state`);
    assert.equal(res.status, 200);
    return res.json();
}

async function runBackendAuthTests(baseUrl, dbPath) {
    console.log('1) Running Backend Auth API + HttpOnly Cookie + CSRF + Multi-Device + Key Rotation tests...');

    await seedMock(baseUrl, {
        reset: true,
        authCodes: {
            code_test_1: {
                accessToken: 'tok_initial_1',
                refreshToken: 'rt_plain_secret_123',
                rotateTo: 'rt_rotated_456',
                nextAccessToken: 'tok_refreshed_1',
                expiresIn: 3600,
                user: { sub: 'sub-auth-1', name: 'David Auth', email: 'david@example.com', picture: 'https://example.com/p.png' },
            },
            code_revoke_test: {
                accessToken: 'tok_initial_2',
                refreshToken: 'rt_revoked_789',
                expiresIn: 3600,
                user: { sub: 'sub-auth-2', name: 'Second User', email: 'two@example.com', picture: '' },
            },
            code_multi_dev_1: {
                accessToken: 'tok_dev_1',
                refreshToken: 'rt_shared_multi_device',
                expiresIn: 3600,
                user: { sub: 'sub-multi-dev', name: 'Multi Device', email: 'multi@example.com', picture: '' },
            },
            code_multi_dev_2: {
                accessToken: 'tok_dev_2',
                // No new refresh token returned on 2nd device -> reuses stored refresh_token for same sub
                expiresIn: 3600,
                user: { sub: 'sub-multi-dev', name: 'Multi Device', email: 'multi@example.com', picture: '' },
            },
            code_multi_all_1: {
                accessToken: 'tok_all_1',
                refreshToken: 'rt_all_devices_revoke',
                expiresIn: 3600,
                user: { sub: 'sub-all-dev', name: 'All Dev', email: 'alldev@example.com', picture: '' },
            },
            code_multi_all_2: {
                accessToken: 'tok_all_2',
                expiresIn: 3600,
                user: { sub: 'sub-all-dev', name: 'All Dev', email: 'alldev@example.com', picture: '' },
            },
            code_key_rot: {
                accessToken: 'tok_rot_init',
                refreshToken: 'rt_key_rotation_secret',
                expiresIn: 3600,
                user: { sub: 'sub-key-rot', name: 'Key Rot', email: 'keyrot@example.com', picture: '' },
            },
        },
    });

    // Status & CORS checks (including Access-Control-Allow-Credentials)
    const statusRes = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Origin: 'https://proxy.example.test' },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    assert.equal(statusRes.headers.get('access-control-allow-credentials'), 'true');
    const statusJson = await statusRes.json();
    assert.equal(statusJson.persistentAuth, true);
    assert.equal(statusJson.hasSession, false);

    const preflight = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://proxy.example.test',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Content-Type, X-Auth-Session, X-Requested-With',
        },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');

    const deniedStatus = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Origin: 'https://evil.example' },
    });
    assert.equal(deniedStatus.status, 200);
    assert.equal(deniedStatus.headers.get('access-control-allow-origin'), null);

    // Foreign Origin rejected even with CSRF header
    const deniedPost = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Origin: 'https://evil.example' },
        body: JSON.stringify({ code: 'code_test_1' }),
    });
    assert.equal(deniedPost.status, 403);
    assert.equal((await deniedPost.json()).code, 'ORIGIN_FORBIDDEN');

    // M-38: Negative CSRF tests — POST /api/auth/{exchange,refresh,logout} without X-Requested-With must fail 403 CSRF_REQUIRED
    for (const ep of ['/api/auth/exchange', '/api/auth/refresh', '/api/auth/logout']) {
        const noCsrf = await fetch(`${baseUrl}${ep}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
            body: JSON.stringify(ep.endsWith('exchange') ? { code: 'code_test_1' } : {}),
        });
        assert.equal(noCsrf.status, 403, `${ep} without X-Requested-With must return 403`);
        const noCsrfJson = await noCsrf.json();
        assert.equal(noCsrfJson.code, 'CSRF_REQUIRED', `${ep} must return CSRF_REQUIRED`);
    }

    // Code exchange -> sets HttpOnly SameSite=Lax cookie and omits sessionToken from JSON body (M-04)
    const exchangeRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Origin: 'https://proxy.example.test' },
        body: JSON.stringify({ code: 'code_test_1' }),
    });
    assert.equal(exchangeRes.status, 200);
    assert.equal(exchangeRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    const cookie1 = extractSessionCookie(exchangeRes);
    assert.ok(cookie1.raw.includes('mood_oauth_session='), 'Set-Cookie must include mood_oauth_session');
    assert.ok(cookie1.raw.includes('HttpOnly'), 'Set-Cookie must include HttpOnly');
    assert.ok(cookie1.raw.includes('SameSite=Lax'), `Expected SameSite=Lax on HTTP local dev, got: ${cookie1.raw}`);
    assert.ok(cookie1.raw.includes('Path=/api/auth'), `Expected Path=/api/auth, got: ${cookie1.raw}`);
    assert.ok(cookie1.token.length >= 24, 'Session cookie token must be opaque >= 24 chars');

    const exchangeJson = await exchangeRes.json();
    assert.equal(exchangeJson.accessToken, 'tok_initial_1');
    assert.equal(exchangeJson.persistent, true);
    assert.equal(exchangeJson.cookieSet, true);
    assert.equal('sessionToken' in exchangeJson, false, '/exchange JSON MUST NOT leak sessionToken');
    assert.equal(exchangeJson.user.email, 'david@example.com');

    // GET /api/auth/status reflects hasSession=true when Cookie is sent
    const statusWithCookie = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Cookie: `mood_oauth_session=${cookie1.token}` },
    });
    assert.equal(statusWithCookie.status, 200);
    assert.equal((await statusWithCookie.json()).hasSession, true);

    // Inspect SQLite storage directly to ensure refresh token is v2: encrypted at rest & session token is hashed
    const db = new DatabaseSync(dbPath);
    const rows = db.prepare('SELECT * FROM oauth_sessions WHERE google_sub = ?').all('sub-auth-1');
    assert.equal(rows.length, 1);
    const savedRow = rows[0];
    assert.notEqual(savedRow.token_hash, cookie1.token);
    assert.ok(savedRow.refresh_token_enc.startsWith('v2:'), 'Encrypted refresh token must use v2: format');
    assert.equal(savedRow.refresh_token_enc.includes('rt_plain_secret_123'), false, 'Plaintext refresh token must NEVER be stored');
    assert.ok(savedRow.refresh_token_iv && savedRow.refresh_token_iv.length > 8);

    // Refresh via Cookie (verifies decryption, access token minting, and refresh token rotation)
    const refreshRes1 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...CSRF_HEADERS,
            Cookie: `mood_oauth_session=${cookie1.token}`,
            Origin: 'https://proxy.example.test',
        },
        body: '{}',
    });
    assert.equal(refreshRes1.status, 200);
    assert.equal(refreshRes1.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    const refreshJson1 = await refreshRes1.json();
    assert.equal(refreshJson1.accessToken, 'tok_refreshed_1');
    assert.equal(refreshJson1.user.email, 'david@example.com');

    const rotatedRow = db.prepare('SELECT refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE token_hash = ?').get(savedRow.token_hash);
    assert.notEqual(rotatedRow.refresh_token_iv, savedRow.refresh_token_iv, 'Rotated refresh token should re-encrypt with a fresh IV');

    // Legacy X-Auth-Session header auto-upgrades to HttpOnly cookie on /refresh (M-04)
    const legacyUpgradeRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...CSRF_HEADERS,
            'X-Auth-Session': cookie1.token,
        },
        body: '{}',
    });
    assert.equal(legacyUpgradeRes.status, 200);
    const upgradedCookie = extractSessionCookie(legacyUpgradeRes);
    assert.equal(upgradedCookie.token, cookie1.token, 'Legacy X-Auth-Session refresh must auto-upgrade to Set-Cookie');
    assert.ok(upgradedCookie.raw.includes('HttpOnly') && upgradedCookie.raw.includes('SameSite=Lax'));

    // Transient upstream 500 must NOT delete persisted session
    await seedMock(baseUrl, { failNextRefreshStatus: { status: 500, error: 'backend_temporary_error' } });
    const transientRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${cookie1.token}` },
        body: '{}',
    });
    assert.equal(transientRes.status, 502);
    const rowAfterTransient = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = ?').get(savedRow.token_hash);
    assert.equal(Number(rowAfterTransient.cnt), 1, 'Transient 5xx must preserve persistent session');

    // Subsequent refresh succeeds using rotated refresh token
    const refreshRes2 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${cookie1.token}` },
        body: '{}',
    });
    assert.equal(refreshRes2.status, 200);
    const refreshJson2 = await refreshRes2.json();
    assert.ok(refreshJson2.accessToken.startsWith('refreshed_'));

    // Logout via Cookie revokes upstream refresh token, clears cookie (Max-Age=0), & deletes DB row
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${cookie1.token}` },
        body: '{}',
    });
    assert.equal(logoutRes.status, 200);
    const clearCookie = extractSessionCookie(logoutRes);
    assert.ok(clearCookie.raw.includes('Max-Age=0') && clearCookie.raw.includes('HttpOnly'), 'Logout must clear HttpOnly cookie');
    const rowAfterLogout = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = ?').get(savedRow.token_hash);
    assert.equal(Number(rowAfterLogout.cnt), 0, 'Logout must remove session row');
    const mockState = await getAuthMockState(baseUrl);
    assert.ok(mockState.revokedTokens.includes('rt_rotated_456'), 'Logout must revoke active refresh token with Google');

    const refreshAfterLogout = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${cookie1.token}` },
        body: '{}',
    });
    assert.equal(refreshAfterLogout.status, 401);

    // M-21: Multi-device logout — Device 1 logout leaves Device 2 alive WITHOUT revoking at Google;
    // final device logout revokes at Google; allDevices: true revokes all devices immediately.
    const dev1Ex = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_multi_dev_1' }),
    });
    assert.equal(dev1Ex.status, 200);
    const dev1Cookie = extractSessionCookie(dev1Ex).token;

    const dev2Ex = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_multi_dev_2' }),
    });
    assert.equal(dev2Ex.status, 200);
    const dev2Cookie = extractSessionCookie(dev2Ex).token;
    assert.notEqual(dev1Cookie, dev2Cookie);

    const multiRowsBefore = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE google_sub = ?').get('sub-multi-dev');
    assert.equal(Number(multiRowsBefore.cnt), 2);

    // Device 1 logs out (single device)
    const dev1Logout = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${dev1Cookie}` },
        body: '{}',
    });
    assert.equal(dev1Logout.status, 200);
    const stateAfterDev1Logout = await getAuthMockState(baseUrl);
    assert.equal(
        stateAfterDev1Logout.revokedTokens.includes('rt_shared_multi_device'),
        false,
        'Device 1 logout MUST NOT revoke Google refresh grant while Device 2 still uses it'
    );

    // Device 2 can still refresh cleanly!
    const dev2Refresh = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${dev2Cookie}` },
        body: '{}',
    });
    assert.equal(dev2Refresh.status, 200, 'Device 2 must remain alive after Device 1 logout');

    // Final device (Device 2) logs out -> now Google grant IS revoked
    const dev2Logout = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${dev2Cookie}` },
        body: '{}',
    });
    assert.equal(dev2Logout.status, 200);
    const stateAfterDev2Logout = await getAuthMockState(baseUrl);
    assert.ok(
        stateAfterDev2Logout.revokedTokens.includes('rt_shared_multi_device'),
        'Final device logout must revoke Google refresh grant'
    );

    // allDevices: true deletes BOTH sessions and revokes at Google immediately
    const allDev1 = extractSessionCookie(await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_multi_all_1' }),
    })).token;
    const allDev2 = extractSessionCookie(await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_multi_all_2' }),
    })).token;
    assert.ok(allDev1 && allDev2);

    const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${allDev1}` },
        body: JSON.stringify({ allDevices: true }),
    });
    assert.equal(logoutAllRes.status, 200);
    const allDevRows = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE google_sub = ?').get('sub-all-dev');
    assert.equal(Number(allDevRows.cnt), 0, 'allDevices: true must delete all sibling sessions');
    const stateAfterAllLogout = await getAuthMockState(baseUrl);
    assert.ok(stateAfterAllLogout.revokedTokens.includes('rt_all_devices_revoke'), 'allDevices: true must revoke Google grant');

    // M-04: OAUTH_ENC_KEY rotation without wiping D1 rows (tested directly against the SQLite DB)
    const rotEx = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_key_rot' }),
    });
    assert.equal(rotEx.status, 200);
    const rotCookie = extractSessionCookie(rotEx).token;
    const rotRowBefore = db.prepare('SELECT token_hash, refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE google_sub = ?').get('sub-key-rot');
    assert.ok(rotRowBefore && rotRowBefore.refresh_token_enc.startsWith('v2:'));

    const d1Rot = await createLocalD1({ dbPath });
    try {
        const mockRotFetch = async (u, init = {}) => {
            if (String(u) === 'https://oauth2.googleapis.com/token') {
                const params = new URLSearchParams(String(init.body || ''));
                assert.equal(params.get('refresh_token'), 'rt_key_rotation_secret');
                return new Response(JSON.stringify({ access_token: 'tok_after_rot', expires_in: 3600 }), { status: 200 });
            }
            throw new Error(`Unexpected fetch: ${u}`);
        };

        // Wrong OAUTH_ENC_KEY must return 401 SESSION_INVALID and NEVER delete the SQLite row
        const badKeyRes = await handleAuthRequest(
            new Request(`${baseUrl}/api/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${rotCookie}` },
                body: '{}',
            }),
            { DB: d1Rot, GOOGLE_CLIENT_SECRET: 'test-google-client-secret', OAUTH_ENC_KEY: 'wrong-key-must-not-wipe' },
            { fetchFn: mockRotFetch }
        );
        assert.equal(badKeyRes.status, 401);
        assert.equal((await badKeyRes.json()).code, 'SESSION_INVALID');
        const rowCountAfterMismatch = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = ?').get(rotRowBefore.token_hash);
        assert.equal(Number(rowCountAfterMismatch.cnt), 1, 'Decrypt mismatch must NEVER wipe D1 row');

        // Rotate key with OAUTH_ENC_KEY_PREV -> decrypts and lazily re-encrypts under new key
        const newEncKey = 'oauth-enc-key-v2-rotated-fedcba9876543210';
        const rotatedRes = await handleAuthRequest(
            new Request(`${baseUrl}/api/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${rotCookie}` },
                body: '{}',
            }),
            {
                DB: d1Rot,
                GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
                OAUTH_ENC_KEY: newEncKey,
                OAUTH_ENC_KEY_PREV: INITIAL_OAUTH_ENC_KEY,
            },
            { fetchFn: mockRotFetch }
        );
        assert.equal(rotatedRes.status, 200);
        const rotRowAfter = db.prepare('SELECT refresh_token_enc, refresh_token_iv FROM oauth_sessions WHERE token_hash = ?').get(rotRowBefore.token_hash);
        assert.ok(rotRowAfter.refresh_token_enc.startsWith('v2:'));
        assert.notEqual(rotRowAfter.refresh_token_iv, rotRowBefore.refresh_token_iv, 'Key rotation must lazily re-encrypt row');

        // Without OAUTH_ENC_KEY_PREV, new key alone now succeeds
        const newKeyOnlyRes = await handleAuthRequest(
            new Request(`${baseUrl}/api/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${rotCookie}` },
                body: '{}',
            }),
            {
                DB: d1Rot,
                GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
                OAUTH_ENC_KEY: newEncKey,
            },
            { fetchFn: mockRotFetch }
        );
        assert.equal(newKeyOnlyRes.status, 200);
    } finally {
        d1Rot.close();
    }

    // Upstream invalid_grant revokes & cleans up session row + clears cookie
    const exchangeRevoke = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_revoke_test' }),
    });
    assert.equal(exchangeRevoke.status, 200);
    const revokeCookie = extractSessionCookie(exchangeRevoke).token;
    await seedMock(baseUrl, {
        refreshTokens: {
            rt_revoked_789: { revoked: true },
        },
    });
    const invalidGrantRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${revokeCookie}` },
        body: '{}',
    });
    assert.equal(invalidGrantRes.status, 401);
    const invalidGrantJson = await invalidGrantRes.json();
    assert.equal(invalidGrantJson.code, 'REFRESH_REVOKED');
    assert.ok(extractSessionCookie(invalidGrantRes).raw.includes('Max-Age=0'), 'invalid_grant must clear cookie');
    const rowAfterRevoke = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE google_sub = ?').get('sub-auth-2');
    assert.equal(Number(rowAfterRevoke.cnt), 0);

    // OAuth auto-cleanup: stale sessions (>180d idle) are pruned & per-user cap (<=25) is enforced
    await seedMock(baseUrl, {
        authCodes: {
            code_cleanup_user: {
                accessToken: 'tok_cleanup_1',
                refreshToken: 'rt_cleanup_1',
                expiresIn: 3600,
                user: { sub: 'sub-cleanup-user', name: 'Cleanup User', email: 'cleanup@example.com', picture: '' },
            },
        },
    });
    const staleIso = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
    const insertSessionStmt = db.prepare(
        `INSERT INTO oauth_sessions (
            token_hash, google_sub, email, name, picture,
            refresh_token_enc, refresh_token_iv, created_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertSessionStmt.run('stale_old_session_1', 'sub-stale-other', 'old1@example.com', 'Old 1', null, 'enc', 'iv', staleIso, staleIso);
    insertSessionStmt.run('stale_old_session_2', 'sub-stale-other', 'old2@example.com', 'Old 2', null, 'enc', 'iv', staleIso, staleIso);

    for (let i = 0; i < 27; i++) {
        const ts = new Date(Date.now() - (i + 1) * 60 * 1000).toISOString();
        insertSessionStmt.run(
            `cap_session_${i}`,
            'sub-cleanup-user',
            'cleanup@example.com',
            'Cleanup User',
            null,
            'enc',
            'iv',
            ts,
            ts
        );
    }

    const cleanupExchange = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_cleanup_user' }),
    });
    assert.equal(cleanupExchange.status, 200);
    const cleanupSessionTok = extractSessionCookie(cleanupExchange).token;
    assert.ok(cleanupSessionTok);

    const remainingStale = db.prepare("SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash LIKE 'stale_old_session_%'").get();
    assert.equal(Number(remainingStale.cnt), 0, 'Stale >180d oauth_sessions must be auto-pruned');
    const userSessionCount = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE google_sub = ?').get('sub-cleanup-user');
    assert.equal(Number(userSessionCount.cnt), 25, 'Per-user oauth_sessions must stay capped at 25');

    // Re-seed one stale row & confirm /refresh also triggers stale session pruning
    insertSessionStmt.run('stale_old_session_3', 'sub-stale-other', 'old3@example.com', 'Old 3', null, 'enc', 'iv', staleIso, staleIso);
    const cleanupRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS, Cookie: `mood_oauth_session=${cleanupSessionTok}` },
        body: '{}',
    });
    assert.equal(cleanupRefresh.status, 200);
    const remainingStale2 = db.prepare("SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = 'stale_old_session_3'").get();
    assert.equal(Number(remainingStale2.cnt), 0, 'Refresh must also prune >180d stale sessions');

    // Origin retry on redirect_uri_mismatch & googleError surface on failure
    await seedMock(baseUrl, {
        authCodes: {
            code_origin_redirect_test: {
                accessToken: 'tok_origin_retry_1',
                refreshToken: 'rt_origin_retry_1',
                expiresIn: 3600,
                expectedRedirectUri: baseUrl,
                user: { sub: 'sub-origin-1', name: 'Origin Retry', email: 'origin@example.com', picture: '' },
            },
        },
    });
    const originRetryRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_origin_redirect_test' }),
    });
    assert.equal(originRetryRes.status, 200, 'Exchange should retry with Origin on redirect_uri_mismatch');
    const originRetryJson = await originRetryRes.json();
    assert.equal(originRetryJson.accessToken, 'tok_origin_retry_1');
    assert.equal(originRetryJson.persistent, true);

    const invalidExchangeRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...CSRF_HEADERS },
        body: JSON.stringify({ code: 'code_does_not_exist_123' }),
    });
    assert.equal(invalidExchangeRes.status, 401);
    const invalidExchangeJson = await invalidExchangeRes.json();
    assert.equal(invalidExchangeJson.code, 'CODE_EXCHANGE_FAILED');
    assert.equal(invalidExchangeJson.googleError, 'invalid_grant');

    db.close();
    console.log('   OK: Backend Auth API + HttpOnly Cookie + CSRF + Multi-Device + Key Rotation tests passed.');
}

async function runBrowserAuthE2ETests(baseUrl) {
    console.log('2) Running Puppeteer Persistent Login & Zero-Popup Restart E2E tests...');

    const browser = await puppeteer.launch({
        headless: true,
        executablePath: getChromeExecutable(),
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const pageErrors = [];
    try {
        await seedMock(baseUrl, {
            reset: true,
            authCodes: {
                code_e2e_1: {
                    accessToken: 'e2e_access_1',
                    refreshToken: 'rt_e2e_1',
                    nextAccessToken: 'e2e_access_refreshed',
                    expiresIn: 3600,
                    user: { sub: 'e2e-auth-sub', name: 'E2E User', email: 'e2e@example.com', picture: '' },
                },
            },
        });

        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

        await page.setRequestInterception(true);
        page.on('request', (req) => {
            if (req.url().startsWith('https://accounts.google.com/gsi/client')) {
                req.respond({ status: 200, contentType: 'application/javascript', body: '' });
                return;
            }
            if (req.url().startsWith('https://www.googleapis.com/')) {
                req.respond({ status: 200, contentType: 'application/json', body: '{"files":[]}' });
                return;
            }
            req.continue();
        });

        await page.evaluateOnNewDocument(() => {
            window.__codePopupCalls = 0;
            window.__clientRevokeCalls = 0;
            window.google = {
                accounts: {
                    oauth2: {
                        initTokenClient(cfg) {
                            return {
                                requestAccessToken() {
                                    window.__unexpectedTokenPopup = true;
                                    cfg.error_callback?.({ error: 'unexpected_token_client' });
                                },
                            };
                        },
                        initCodeClient(cfg) {
                            return {
                                requestCode() {
                                    window.__codePopupCalls += 1;
                                    if (window.sessionStorage.getItem('test_fail_on_popup') === '1') {
                                        throw new Error('Unexpected popup on restart!');
                                    }
                                    cfg.callback({ code: 'code_e2e_1' });
                                },
                            };
                        },
                        revoke(_tok, cb) {
                            window.__clientRevokeCalls += 1;
                            if (typeof cb === 'function') cb();
                        },
                    },
                },
            };
        });

        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => Boolean(window.CloudSync && window.__moodinfiniteBootReady === true));

        // 1. User signs in ONCE via Code Model -> HttpOnly cookie set, localStorage session token stays null (M-04)
        const firstLogin = await page.evaluate(async () => {
            const ok = await window.CloudSync.signIn();
            const tok = await window.CloudSync.getAccessToken(false);
            return {
                ok,
                tok,
                isLoggedIn: window.CloudSync.isLoggedIn,
                legacySessionToken: window.localStorage.getItem('moodinfinite_cloud_session'),
                sessionHint: window.localStorage.getItem('moodinfinite_cloud_session_hint'),
                documentCookie: document.cookie,
                userJson: window.localStorage.getItem('moodinfinite_cloud_user'),
                codePopupCalls: window.__codePopupCalls,
            };
        });
        assert.equal(firstLogin.ok, true);
        assert.equal(firstLogin.tok, 'e2e_access_1');
        assert.equal(firstLogin.isLoggedIn, true);
        assert.equal(firstLogin.legacySessionToken, null, 'M-04: localStorage must NOT store OAuth session token');
        assert.equal(firstLogin.sessionHint, '1', 'Non-sensitive session hint must be stored');
        assert.equal(firstLogin.documentCookie.includes('mood_oauth_session'), false, 'HttpOnly cookie must not be readable from document.cookie');
        assert.equal(firstLogin.codePopupCalls, 1);

        // 2. Simulate full browser/PC restart: wipe in-memory token & short-lived cache, reload page,
        //    and forbid any interactive popup!
        await page.evaluate(() => {
            window.sessionStorage.clear();
            window.sessionStorage.setItem('test_fail_on_popup', '1');
        });
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => Boolean(window.CloudSync && window.__moodinfiniteBootReady === true));

        await page.waitForFunction(async () => {
            const tok = await window.CloudSync.getAccessToken(false);
            return tok === 'e2e_access_refreshed';
        }, { timeout: 10000 });

        const afterRestart = await page.evaluate(async () => ({
            isLoggedIn: window.CloudSync.isLoggedIn,
            email: window.CloudSync.userInfo?.email || '',
            token: await window.CloudSync.getAccessToken(false),
            legacySessionToken: window.localStorage.getItem('moodinfinite_cloud_session'),
            codePopupCalls: window.__codePopupCalls,
            unexpectedTokenPopup: Boolean(window.__unexpectedTokenPopup),
            emailUiText: document.getElementById('cloud-menu-email')?.textContent || '',
        }));
        assert.equal(afterRestart.isLoggedIn, true);
        assert.equal(afterRestart.email, 'e2e@example.com');
        assert.equal(afterRestart.token, 'e2e_access_refreshed');
        assert.equal(afterRestart.legacySessionToken, null);
        assert.equal(afterRestart.codePopupCalls, 0, 'Startup must refresh silently with 0 popups');
        assert.equal(afterRestart.unexpectedTokenPopup, false);
        assert.equal(afterRestart.emailUiText, 'e2e@example.com');

        // 3. Sign out clears persisted session, does NOT call client-side google.accounts.oauth2.revoke (M-21),
        //    and revokes token on backend (since this is the sole active device)
        await page.evaluate(() => {
            window.CloudSync.signOut();
        });
        await page.waitForFunction(() => (
            window.localStorage.getItem('moodinfinite_cloud_session') === null
            && window.localStorage.getItem('moodinfinite_cloud_session_hint') === null
        ));
        await new Promise((r) => setTimeout(r, 300));

        const clientRevokeCalls = await page.evaluate(() => window.__clientRevokeCalls);
        assert.equal(clientRevokeCalls, 0, 'M-21: Persistent signOut must NOT call client-side google.accounts.oauth2.revoke');

        const stateAfterSignOut = await getAuthMockState(baseUrl);
        assert.ok(stateAfterSignOut.revokedTokens.includes('rt_e2e_1'), 'Sign out of sole device must revoke stored refresh token on backend');

        await ctx.close();
        assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
        console.log('   OK: Browser Persistent Login E2E tests passed with 0 pageerrors.');
    } finally {
        await browser.close();
    }
}

async function main() {
    const port = await findFreePort();
    const dbPath = path.join(os.tmpdir(), `mood-auth-test-${Date.now()}-${process.pid}.sqlite`);
    const baseUrl = `http://127.0.0.1:${port}`;

    const proc = spawn('node', ['server.js'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: '127.0.0.1',
            MOOD_SHARE_TEST_MODE: '1',
            MOOD_SHARE_DB_PATH: dbPath,
            GOOGLE_DRIVE_API_KEY: 'test-drive-api-key',
            GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
            OAUTH_ENC_KEY: INITIAL_OAUTH_ENC_KEY,
            SHARE_TOKEN_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.stderr.on('data', (d) => process.stderr.write(d));

    try {
        await waitForServer(baseUrl);
        await runBackendAuthTests(baseUrl, dbPath);
        await runBrowserAuthE2ETests(baseUrl);
        console.log('\nALL AUTH TESTS PASSED!');
    } finally {
        proc.kill('SIGTERM');
        await new Promise((resolve) => proc.once('exit', resolve));
        for (const suffix of ['', '-wal', '-shm']) {
            try { fs.unlinkSync(`${dbPath}${suffix}`); } catch (_) {}
        }
    }
}

main().catch((err) => {
    console.error('AUTH TEST FAILED:', err);
    process.exit(1);
});
