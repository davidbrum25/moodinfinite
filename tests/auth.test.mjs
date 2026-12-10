import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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

function getChromeExecutable() {
    const candidates = [
        process.env.CHROME_PATH,
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ].filter(Boolean);
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return undefined;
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
    console.log('1) Running Backend Auth API + AES-GCM Encryption + SQLite tests...');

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
        },
    });

    // Status & CORS checks
    const statusRes = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Origin: 'https://proxy.example.test' },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    const statusJson = await statusRes.json();
    assert.equal(statusJson.persistentAuth, true);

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

    const deniedStatus = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Origin: 'https://evil.example' },
    });
    assert.equal(deniedStatus.status, 200);
    assert.equal(deniedStatus.headers.get('access-control-allow-origin'), null);

    const deniedPost = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ code: 'code_test_1' }),
    });
    assert.equal(deniedPost.status, 403);

    // Code exchange
    const exchangeRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
        body: JSON.stringify({ code: 'code_test_1' }),
    });
    assert.equal(exchangeRes.status, 200);
    assert.equal(exchangeRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    const exchangeJson = await exchangeRes.json();
    assert.equal(exchangeJson.accessToken, 'tok_initial_1');
    assert.equal(exchangeJson.persistent, true);
    assert.ok(typeof exchangeJson.sessionToken === 'string' && exchangeJson.sessionToken.length >= 24);
    assert.equal(exchangeJson.user.email, 'david@example.com');

    // Inspect SQLite storage directly to ensure refresh token is encrypted at rest & session token is hashed
    const db = new DatabaseSync(dbPath);
    const rows = db.prepare('SELECT * FROM oauth_sessions WHERE google_sub = ?').all('sub-auth-1');
    assert.equal(rows.length, 1);
    const savedRow = rows[0];
    assert.notEqual(savedRow.token_hash, exchangeJson.sessionToken);
    assert.equal(savedRow.refresh_token_enc.includes('rt_plain_secret_123'), false, 'Plaintext refresh token must NEVER be stored');
    assert.ok(savedRow.refresh_token_iv && savedRow.refresh_token_iv.length > 8);

    // Refresh (verifies decryption, access token minting, and refresh token rotation)
    const refreshRes1 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Auth-Session': exchangeJson.sessionToken,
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

    // Transient upstream 500 must NOT delete persisted session
    await seedMock(baseUrl, { failNextRefreshStatus: { status: 500, error: 'backend_temporary_error' } });
    const transientRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': exchangeJson.sessionToken },
        body: '{}',
    });
    assert.equal(transientRes.status, 502);
    const rowAfterTransient = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = ?').get(savedRow.token_hash);
    assert.equal(Number(rowAfterTransient.cnt), 1, 'Transient 5xx must preserve persistent session');

    // Subsequent refresh succeeds using rotated refresh token
    const refreshRes2 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': exchangeJson.sessionToken },
        body: '{}',
    });
    assert.equal(refreshRes2.status, 200);
    const refreshJson2 = await refreshRes2.json();
    assert.ok(refreshJson2.accessToken.startsWith('refreshed_'));

    // Logout revokes upstream refresh token & deletes DB row
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': exchangeJson.sessionToken },
        body: '{}',
    });
    assert.equal(logoutRes.status, 200);
    const rowAfterLogout = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash = ?').get(savedRow.token_hash);
    assert.equal(Number(rowAfterLogout.cnt), 0, 'Logout must remove session row');
    const mockState = await getAuthMockState(baseUrl);
    assert.ok(mockState.revokedTokens.includes('rt_rotated_456'), 'Logout must revoke active refresh token with Google');

    const refreshAfterLogout = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': exchangeJson.sessionToken },
        body: '{}',
    });
    assert.equal(refreshAfterLogout.status, 401);

    // Upstream invalid_grant revokes & cleans up session row
    const exchangeRevoke = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'code_revoke_test' }),
    });
    assert.equal(exchangeRevoke.status, 200);
    const revokeSession = (await exchangeRevoke.json()).sessionToken;
    await seedMock(baseUrl, {
        refreshTokens: {
            rt_revoked_789: { revoked: true },
        },
    });
    const invalidGrantRes = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': revokeSession },
        body: '{}',
    });
    assert.equal(invalidGrantRes.status, 401);
    const invalidGrantJson = await invalidGrantRes.json();
    assert.equal(invalidGrantJson.code, 'REFRESH_REVOKED');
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'code_cleanup_user' }),
    });
    assert.equal(cleanupExchange.status, 200);
    const cleanupSessionTok = (await cleanupExchange.json()).sessionToken;
    assert.ok(cleanupSessionTok);

    const remainingStale = db.prepare("SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE token_hash LIKE 'stale_old_session_%'").get();
    assert.equal(Number(remainingStale.cnt), 0, 'Stale >180d oauth_sessions must be auto-pruned');
    const userSessionCount = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_sessions WHERE google_sub = ?').get('sub-cleanup-user');
    assert.equal(Number(userSessionCount.cnt), 25, 'Per-user oauth_sessions must stay capped at 25');

    // Re-seed one stale row & confirm /refresh also triggers stale session pruning
    insertSessionStmt.run('stale_old_session_3', 'sub-stale-other', 'old3@example.com', 'Old 3', null, 'enc', 'iv', staleIso, staleIso);
    const cleanupRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Session': cleanupSessionTok },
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
                expectedRedirectUri: 'https://proxy.example.test',
                user: { sub: 'sub-origin-1', name: 'Origin Retry', email: 'origin@example.com', picture: '' },
            },
        },
    });
    const originRetryRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
        body: JSON.stringify({ code: 'code_origin_redirect_test' }),
    });
    assert.equal(originRetryRes.status, 200, 'Exchange should retry with Origin on redirect_uri_mismatch');
    const originRetryJson = await originRetryRes.json();
    assert.equal(originRetryJson.accessToken, 'tok_origin_retry_1');
    assert.equal(originRetryJson.persistent, true);

    const invalidExchangeRes = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
        body: JSON.stringify({ code: 'code_does_not_exist_123' }),
    });
    assert.equal(invalidExchangeRes.status, 401);
    const invalidExchangeJson = await invalidExchangeRes.json();
    assert.equal(invalidExchangeJson.code, 'CODE_EXCHANGE_FAILED');
    assert.equal(invalidExchangeJson.googleError, 'invalid_grant');

    db.close();
    console.log('   OK: Backend Auth API + AES-GCM + SQLite tests passed.');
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
            req.continue();
        });

        await page.evaluateOnNewDocument(() => {
            window.__codePopupCalls = 0;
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
                            if (typeof cb === 'function') cb();
                        },
                    },
                },
            };
        });

        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => Boolean(window.CloudSync && window.__moodinfiniteBootReady === true));

        // 1. User signs in ONCE via Code Model
        const firstLogin = await page.evaluate(async () => {
            const ok = await window.CloudSync.signIn();
            const tok = await window.CloudSync.getAccessToken(false);
            return {
                ok,
                tok,
                isLoggedIn: window.CloudSync.isLoggedIn,
                sessionToken: window.localStorage.getItem('moodinfinite_cloud_session'),
                userJson: window.localStorage.getItem('moodinfinite_cloud_user'),
                codePopupCalls: window.__codePopupCalls,
            };
        });
        assert.equal(firstLogin.ok, true);
        assert.equal(firstLogin.tok, 'e2e_access_1');
        assert.equal(firstLogin.isLoggedIn, true);
        assert.ok(firstLogin.sessionToken && firstLogin.sessionToken.length >= 24);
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
            codePopupCalls: window.__codePopupCalls,
            unexpectedTokenPopup: Boolean(window.__unexpectedTokenPopup),
            emailUiText: document.getElementById('cloud-menu-email')?.textContent || '',
        }));
        assert.equal(afterRestart.isLoggedIn, true);
        assert.equal(afterRestart.email, 'e2e@example.com');
        assert.equal(afterRestart.token, 'e2e_access_refreshed');
        assert.equal(afterRestart.codePopupCalls, 0, 'Startup must refresh silently with 0 popups');
        assert.equal(afterRestart.unexpectedTokenPopup, false);
        assert.equal(afterRestart.emailUiText, 'e2e@example.com');

        // 3. Sign out clears persisted session & revokes token on backend
        await page.evaluate(() => {
            window.CloudSync.signOut();
        });
        await page.waitForFunction(() => window.localStorage.getItem('moodinfinite_cloud_session') === null);
        await new Promise((r) => setTimeout(r, 300));

        const stateAfterSignOut = await getAuthMockState(baseUrl);
        assert.ok(stateAfterSignOut.revokedTokens.includes('rt_e2e_1'), 'Sign out must revoke stored refresh token');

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
