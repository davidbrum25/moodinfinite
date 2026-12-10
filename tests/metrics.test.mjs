import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { handleMetricsRequest } from '../lib/metrics-api.js';
import { createLocalD1 } from '../lib/local-d1.js';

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
    assert.equal(res.status, 200, 'seedMock failed');
}

async function runUnitChecks() {
    console.log('1) Running handleMetricsRequest unit security & bot checks...');
    const tmpDb = path.join(os.tmpdir(), `mood-metrics-unit-${Date.now()}.sqlite`);
    const db = await createLocalD1({ dbPath: tmpDb });

    try {
        const mockUserFetch = async () => new Response(JSON.stringify({
            sub: 'unit-sub-1',
            email: 'unit@example.test',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });

        // Fail-closed when admin env vars are empty
        const failClosedRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/summary', {
                headers: { Authorization: 'Bearer some-tok' },
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { fetchFn: mockUserFetch }
        );
        assert.equal(failClosedRes.status, 403, 'Empty admin allowlist must fail closed with 403');

        const meFailClosed = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/me', {
                headers: { Authorization: 'Bearer some-tok' },
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { fetchFn: mockUserFetch }
        );
        assert.equal(meFailClosed.status, 200);
        assert.deepEqual(await meFailClosed.json(), { isAdmin: false });

        // Bot User-Agent filtering when allowBotUa is false
        const botRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false }
        );
        assert.equal(botRes.status, 204);
        const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM metrics_daily_visitors').first();
        assert.equal(Number(countRow.cnt), 0, 'Bot traffic must be ignored');

        // Header-based X-Test-Geo-Country ignored when allowTestGeoHeaders is false
        const nonTestGeoRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                    'X-Test-Geo-Country': 'JP',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false, allowTestGeoHeaders: false }
        );
        assert.equal(nonTestGeoRes.status, 204);
        const visitorRow = await db.prepare('SELECT country FROM metrics_daily_visitors LIMIT 1').first();
        assert.equal(visitorRow.country, 'ZZ', 'Untrusted X-Test-Geo headers must be ignored outside test mode');
    } finally {
        fs.rmSync(tmpDb, { force: true });
    }
}

async function runApiAndRetentionTests(baseUrl, dbPath) {
    console.log('2) Running Metrics API + Geo + PII + Retention tests...');

    await seedMock(baseUrl, {
        reset: true,
        tokens: {
            tok_admin: { sub: 'admin_sub_1', email: 'owner@example.test', name: 'Admin' },
            tok_alt_admin: { sub: 'other_sub', email: 'admin-alt@example.test', name: 'Alt Admin' },
            tok_regular: { sub: 'regular_sub_9', email: 'user@example.test', name: 'Regular' },
        },
        authCodes: {
            code_admin_dash: {
                accessToken: 'tok_admin_session_1',
                refreshToken: 'rt_admin_dash_1',
                nextAccessToken: 'tok_admin',
                expiresIn: 3600,
                user: { sub: 'admin_sub_1', email: 'owner@example.test', name: 'Admin', picture: '' },
            },
        },
    });

    // Config + CORS
    const cfgRes = await fetch(`${baseUrl}/api/metrics/config`, {
        headers: { Origin: 'https://proxy.example.test' },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    const cfg = await cfgRes.json();
    assert.deepEqual(cfg, { enabled: true, cfBeaconToken: 'test_rum_token_abc123' });

    // /me authorization checks
    assert.equal((await fetch(`${baseUrl}/api/metrics/me`)).status, 401);
    const meUser = await (await fetch(`${baseUrl}/api/metrics/me`, {
        headers: { Authorization: 'Bearer tok_regular' },
    })).json();
    assert.deepEqual(meUser, { isAdmin: false });

    const meAdmin = await (await fetch(`${baseUrl}/api/metrics/me`, {
        headers: { Authorization: 'Bearer tok_admin' },
    })).json();
    assert.equal(meAdmin.isAdmin, true);
    assert.equal(meAdmin.email, 'owner@example.test');

    const meAltAdmin = await (await fetch(`${baseUrl}/api/metrics/me`, {
        headers: { Authorization: 'Bearer tok_alt_admin' },
    })).json();
    assert.equal(meAltAdmin.isAdmin, true);

    // Event validation & origin rejection
    const forbiddenPost = await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.net' },
        body: JSON.stringify({ type: 'session_start' }),
    });
    assert.equal(forbiddenPost.status, 403);

    const badEvent = await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
        body: JSON.stringify({ type: 'unknown_event_xyz' }),
    });
    assert.equal(badEvent.status, 400);

    // Visitor 1: AR Desktop Chrome, twice on same visitor
    const v1Headers = {
        'Content-Type': 'application/json',
        Origin: 'https://proxy.example.test',
        'CF-Connecting-IP': '198.51.100.10',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
        'X-Test-Geo-Country': 'AR',
        'X-Test-Geo-City': 'Buenos Aires',
    };
    assert.equal((await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: v1Headers,
        body: JSON.stringify({ type: 'session_start', mode: 'editor', pwa: false, loggedIn: false }),
    })).status, 204);
    assert.equal((await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: v1Headers,
        body: JSON.stringify({ type: 'session_start', mode: 'editor', pwa: false, loggedIn: true }),
    })).status, 204);

    // Visitor 2: ES iPhone Safari PWA share_viewer + referrer URL
    assert.equal((await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Origin: 'https://proxy.example.test',
            'CF-Connecting-IP': '203.0.113.55',
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
            'X-Test-Geo-Country': 'ES',
            'X-Test-Geo-City': 'Madrid',
        },
        body: JSON.stringify({
            type: 'session_start',
            mode: 'share_viewer',
            pwa: true,
            loggedIn: false,
            referrerHost: 'https://www.studio.example/board?token=secret123',
        }),
    })).status, 204);

    // Functional events + sanitized JS error
    const eventsToPost = [
        { type: 'board_create', boardType: 'moodinfinite' },
        { type: 'board_view', boardType: 'storyflow' },
        { type: 'export_png', boardType: 'moodinfinite' },
        { type: 'export_pdf', boardType: 'storyflow' },
        { type: 'export_mood', boardType: 'moodprompt' },
        { type: 'share_create' },
        { type: 'share_copy' },
        { type: 'share_review' },
        { type: 'drive_sync' },
        { type: 'comfy_run' },
        {
            type: 'js_error',
            errorKey: 'TypeError https://secret.example/x?k=1 david@example.com tok_ABCDEFGHIJKLMNOPQRSTUVWXYZ12',
        },
    ];
    for (const payload of eventsToPost) {
        const res = await fetch(`${baseUrl}/api/metrics/event`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
            body: JSON.stringify(payload),
        });
        assert.equal(res.status, 204);
    }

    // Seed stale rows > 90d / > 365d to verify auto-pruning + check no raw PII stored
    const sqlite = new DatabaseSync(dbPath);
    sqlite.prepare(
        `INSERT INTO metrics_daily_visitors (day, visitor_hash, country, region, city, mode, device, pwa, logged_in, visits)
         VALUES ('2024-01-01', 'stalehash1234', 'US', '', '', 'editor', 'desktop', 0, 0, 1)`
    ).run();
    sqlite.prepare(
        `INSERT INTO metrics_daily_rollup (day, metric, dim, count)
         VALUES ('2023-01-01', 'event', 'session_start', 5)`
    ).run();
    sqlite.close();

    // Trigger event to run rolling prune (pruneThrottleMs: 0 in test mode)
    assert.equal((await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'drive_sync' }),
    })).status, 204);

    const sqliteCheck = new DatabaseSync(dbPath);
    const staleVis = sqliteCheck.prepare("SELECT COUNT(*) AS cnt FROM metrics_daily_visitors WHERE day = '2024-01-01'").get();
    const staleRol = sqliteCheck.prepare("SELECT COUNT(*) AS cnt FROM metrics_daily_rollup WHERE day = '2023-01-01'").get();
    const allVisitors = sqliteCheck.prepare('SELECT * FROM metrics_daily_visitors').all();
    sqliteCheck.close();

    assert.equal(Number(staleVis.cnt), 0, 'Stale visitors >90d must be pruned automatically');
    assert.equal(Number(staleRol.cnt), 0, 'Stale rollups >365d must be pruned automatically');
    const serializedVisitors = JSON.stringify(allVisitors);
    assert.ok(!serializedVisitors.includes('198.51.100.10'), 'Raw IP must never be stored');
    assert.ok(!serializedVisitors.includes('203.0.113.55'), 'Raw IP must never be stored');
    assert.ok(!serializedVisitors.includes('Mozilla/5.0'), 'Raw User-Agent must never be stored');

    // Summary checks
    assert.equal((await fetch(`${baseUrl}/api/metrics/summary`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/metrics/summary`, {
        headers: { Authorization: 'Bearer tok_regular' },
    })).status, 403);

    const sumRes = await fetch(`${baseUrl}/api/metrics/summary?days=30`, {
        headers: { Authorization: 'Bearer tok_admin' },
    });
    assert.equal(sumRes.status, 200);
    const summary = await sumRes.json();

    assert.equal(summary.days, 30);
    assert.equal(summary.cfBeaconConfigured, true);
    assert.equal(summary.dailySeries.length, 30);
    assert.ok(summary.overview.dauToday >= 2);
    assert.ok(summary.overview.wau7d >= 2);
    assert.ok(summary.overview.mau30d >= 2);
    assert.ok(summary.overview.totalSessionsInRange >= 3);
    assert.ok(summary.overview.loggedInVisitorsInRange >= 1);
    assert.ok(summary.overview.pwaVisitorsInRange >= 1);

    const countryCodes = new Set(summary.countries.map((c) => c.country));
    assert.ok(countryCodes.has('AR') && countryCodes.has('ES'), 'Countries must include AR and ES');
    const cityKeys = new Set(summary.cities.map((c) => c.key));
    assert.ok(cityKeys.has('AR · Buenos Aires') && cityKeys.has('ES · Madrid'));
    const refKeys = new Set(summary.referrers.map((r) => r.key));
    assert.ok(refKeys.has('studio.example'), 'Referrer host must be stripped to hostname only');
    const boardKeys = new Set(summary.boards.map((b) => b.key));
    assert.ok(boardKeys.has('moodinfinite') && boardKeys.has('storyflow'));
    const errorKeyText = summary.topErrors.map((e) => e.key).join('\n');
    assert.ok(!errorKeyText.includes('secret.example') && !errorKeyText.includes('david@example.com'));
    assert.ok(errorKeyText.includes('[url]') && errorKeyText.includes('[email]') && errorKeyText.includes('[id]'));
    assert.equal(typeof summary.d1Totals.totalShares, 'number');
    assert.equal(typeof summary.d1Totals.activeOAuthSessions, 'number');
}

async function runBrowserE2ETests(baseUrl) {
    console.log('3) Running Puppeteer E2E tests (beacon, menu gating, analytics.html)...');
    const browser = await puppeteer.launch({
        headless: true,
        executablePath: getChromeExecutable(),
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    try {
        // Part A: index.html telemetry, beacon injection & admin menu gating
        const page = await browser.newPage();
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        // Block real Cloudflare network script request while still letting DOM injection proceed
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            if (req.url().includes('cloudflareinsights.com') || req.url().includes('accounts.google.com/gsi')) {
                req.abort();
            } else {
                req.continue();
            }
        });

        await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => Boolean(window.MoodMetrics), { timeout: 8000 });
        await page.waitForSelector('script[src*="cloudflareinsights.com/beacon.min.js"]', { timeout: 8000 });

        const beaconToken = await page.$eval(
            'script[src*="cloudflareinsights.com/beacon.min.js"]',
            (el) => JSON.parse(el.getAttribute('data-cf-beacon') || '{}').token
        );
        assert.equal(beaconToken, 'test_rum_token_abc123');

        const hiddenBeforeLogin = await page.$eval('#cloud-menu-metrics', (el) => el.hidden);
        assert.equal(hiddenBeforeLogin, true, 'Admin menu item must stay hidden before login');

        await page.evaluate(() => window.MoodMetrics.refreshAdminMenu('tok_regular'));
        await new Promise((r) => setTimeout(r, 250));
        const hiddenNonAdmin = await page.$eval('#cloud-menu-metrics', (el) => el.hidden);
        assert.equal(hiddenNonAdmin, true, 'Non-admin user must not see Analytics Interno menu item');

        await page.evaluate(() => window.MoodMetrics.refreshAdminMenu('tok_admin'));
        await page.waitForFunction(() => {
            const el = document.getElementById('cloud-menu-metrics');
            return Boolean(el && !el.hidden);
        }, { timeout: 5000 });

        await page.evaluate(() => {
            window.MoodMetrics.track('export_png', { boardType: 'moodinfinite' });
            window.MoodMetrics.track('board_view', { boardType: 'moodgantt', projectId: 'e2e_1' });
        });
        await new Promise((r) => setTimeout(r, 250));
        assert.equal(pageErrors.length, 0, `Unexpected page errors on index.html: ${pageErrors.join('; ')}`);
        await page.close();

        // Part B: analytics.html unauthenticated gate -> authenticated silent refresh dashboard
        const dashPage = await browser.newPage();
        const dashErrors = [];
        dashPage.on('pageerror', (err) => dashErrors.push(err.message));
        await dashPage.setRequestInterception(true);
        dashPage.on('request', (req) => {
            if (req.url().includes('accounts.google.com/gsi')) {
                req.abort();
            } else {
                req.continue();
            }
        });

        await dashPage.goto(`${baseUrl}/analytics.html`, { waitUntil: 'domcontentloaded' });
        await dashPage.waitForFunction(() => {
            const gate = document.getElementById('auth-gate');
            const dash = document.getElementById('dashboard-content');
            return gate && !gate.hidden && dash && dash.hidden;
        }, { timeout: 8000 });

        // Exchange code_admin_dash via /api/auth/exchange to create a real localStorage persistent session
        const exchangeData = await dashPage.evaluate(async () => {
            const res = await fetch('/api/auth/exchange', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'code_admin_dash' }),
            });
            const data = await res.json();
            localStorage.setItem('moodinfinite_cloud_session', JSON.stringify({
                sessionToken: data.sessionToken,
                email: data.user.email,
                name: data.user.name,
            }));
            return data;
        });
        assert.ok(exchangeData.sessionToken, 'Mock exchange must return sessionToken');

        await dashPage.reload({ waitUntil: 'domcontentloaded' });
        await dashPage.waitForFunction(() => {
            const dash = document.getElementById('dashboard-content');
            return Boolean(dash && !dash.hidden);
        }, { timeout: 8000 });

        const uiCheck = await dashPage.evaluate(() => {
            const kpis = document.querySelectorAll('#kpi-grid .kpi-card').length;
            const paths = document.querySelectorAll('#daily-trend-chart path').length;
            const countriesText = document.getElementById('countries-table')?.textContent || '';
            const cwvText = document.getElementById('cwv-status-text')?.textContent || '';
            return { kpis, paths, countriesText, cwvText };
        });

        assert.equal(uiCheck.kpis, 7, 'Dashboard should render 7 KPI cards');
        assert.equal(uiCheck.paths, 2, 'Daily trend SVG should render visitors and sessions paths');
        assert.ok(uiCheck.countriesText.includes('(AR)') && uiCheck.countriesText.includes('(ES)'));
        assert.ok(uiCheck.cwvText.startsWith('Activo:'));

        // Switch range to 7d and assert summary re-renders cleanly
        await dashPage.click('.range-btn[data-days="7"]');
        await dashPage.waitForFunction(() => {
            const btn = document.querySelector('.range-btn[data-days="7"]');
            const meta = document.getElementById('summary-meta')?.textContent || '';
            return btn?.getAttribute('aria-pressed') === 'true' && meta.includes('Rango UTC:');
        }, { timeout: 5000 });

        assert.equal(dashErrors.length, 0, `Unexpected page errors on analytics.html: ${dashErrors.join('; ')}`);
        await dashPage.close();
    } finally {
        await browser.close();
    }
}

async function main() {
    await runUnitChecks();

    const port = await findFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const dbPath = path.join(os.tmpdir(), `mood-metrics-e2e-${Date.now()}.sqlite`);

    const serverProc = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            MOOD_SHARE_TEST_MODE: '1',
            MOOD_SHARE_DB_PATH: dbPath,
            METRICS_ENABLED: '1',
            METRICS_ADMIN_SUBS: 'admin_sub_1',
            METRICS_ADMIN_EMAILS: 'admin-alt@example.test',
            CF_WEB_ANALYTICS_TOKEN: 'test_rum_token_abc123',
            SHARE_ALLOWED_ORIGINS: 'https://proxy.example.test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    serverProc.stderr.on('data', (d) => {
        stderr += d.toString();
    });

    try {
        await waitForServer(baseUrl);
        await runApiAndRetentionTests(baseUrl, dbPath);
        await runBrowserE2ETests(baseUrl);
        console.log('\nPASS: All metrics API, privacy, retention, and dashboard E2E tests succeeded.');
    } finally {
        serverProc.kill('SIGTERM');
        await new Promise((resolve) => serverProc.once('exit', resolve));
        fs.rmSync(dbPath, { force: true });
        if (stderr.trim()) {
            console.error('[server stderr]', stderr);
        }
    }
}

main().catch((err) => {
    console.error('\nFAIL:', err);
    process.exit(1);
});
