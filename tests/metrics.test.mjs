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
import { handleMetricsRequest, createMetricsRateLimiter } from '../lib/metrics-api.js';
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

function extractSessionCookie(res) {
    const cookies = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    const match = cookies.find((c) => c.startsWith('mood_oauth_session='));
    if (!match) return '';
    const m = match.match(/^mood_oauth_session=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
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
    console.log('1) Running handleMetricsRequest unit security, rate-limit, DB.batch(), query-count & bot checks...');
    const tmpDb = path.join(os.tmpdir(), `mood-metrics-unit-${Date.now()}-${process.pid}.sqlite`);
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

        // M-24: Missing Origin & foreign Origin rejected with 403 ORIGIN_FORBIDDEN
        const missingOriginRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false, rateLimiter: false }
        );
        assert.equal(missingOriginRes.status, 403, 'Missing Origin must return 403');
        assert.equal((await missingOriginRes.json()).code, 'ORIGIN_FORBIDDEN');

        const foreignOriginRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://evil.example.net',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false, rateLimiter: false }
        );
        assert.equal(foreignOriginRes.status, 403, 'Foreign Origin must return 403');
        assert.equal((await foreignOriginRes.json()).code, 'ORIGIN_FORBIDDEN');

        // Bot User-Agent filtering when allowBotUa is false (with valid Origin)
        const botRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://moodinfinite.pages.dev',
                    'User-Agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false, rateLimiter: false }
        );
        assert.equal(botRes.status, 204);
        const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM metrics_daily_visitors').first();
        assert.equal(Number(countRow.cnt), 0, 'Bot traffic must be ignored');

        // M-24: DB.batch() used for event ingest + Header-based X-Test-Geo-Country ignored when allowTestGeoHeaders is false
        let batchCalls = 0;
        let lastBatchLen = 0;
        let prepareCalls = 0;
        const instrumentedDb = {
            prepare(sql) {
                prepareCalls += 1;
                return db.prepare(sql);
            },
            async batch(stmts) {
                batchCalls += 1;
                lastBatchLen = stmts.length;
                return db.batch(stmts);
            },
        };

        const nonTestGeoRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://moodinfinite.pages.dev',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                    'X-Test-Geo-Country': 'JP',
                },
                body: JSON.stringify({ type: 'session_start' }),
            }),
            { DB: instrumentedDb, METRICS_ENABLED: '1' },
            { allowBotUa: false, allowTestGeoHeaders: false, rateLimiter: false, pruneThrottleMs: 0, awaitCleanup: true }
        );
        assert.equal(nonTestGeoRes.status, 204);
        assert.ok(batchCalls >= 1, 'POST /api/metrics/event must execute writes via DB.batch()');
        assert.ok(lastBatchLen >= 2, 'Expected batched statements for event/prune');
        const visitorRow = await db.prepare('SELECT country FROM metrics_daily_visitors LIMIT 1').first();
        assert.equal(visitorRow.country, 'ZZ', 'Untrusted X-Test-Geo headers must be ignored outside test mode');

        // M-24: POST /api/metrics/event per-IP rate limiting -> 429 RATE_LIMITED + Retry-After
        const limiter = createMetricsRateLimiter({ limit: 3, windowMs: 60_000, maxEntries: 100 });
        for (let i = 0; i < 3; i++) {
            const okRl = await handleMetricsRequest(
                new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: 'https://moodinfinite.pages.dev',
                        'CF-Connecting-IP': '198.51.100.99',
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                    },
                    body: JSON.stringify({ type: 'export_png' }),
                }),
                { DB: db, METRICS_ENABLED: '1' },
                { allowBotUa: false, rateLimiter: limiter }
            );
            assert.equal(okRl.status, 204);
        }
        const limitedRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/event', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: 'https://moodinfinite.pages.dev',
                    'CF-Connecting-IP': '198.51.100.99',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
                },
                body: JSON.stringify({ type: 'export_png' }),
            }),
            { DB: db, METRICS_ENABLED: '1' },
            { allowBotUa: false, rateLimiter: limiter }
        );
        assert.equal(limitedRes.status, 429, 'Rate-limited metrics event must return 429');
        const retryAfter = Number(limitedRes.headers.get('Retry-After'));
        assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, `Expected valid Retry-After header, got ${limitedRes.headers.get('Retry-After')}`);
        assert.equal((await limitedRes.json()).code, 'RATE_LIMITED');

        // M-24: GET /api/metrics/summary must run <= 7 SQL queries
        prepareCalls = 0;
        const unitSummaryRes = await handleMetricsRequest(
            new Request('https://moodinfinite.pages.dev/api/metrics/summary?days=30', {
                headers: { Authorization: 'Bearer some-tok' },
            }),
            { DB: instrumentedDb, METRICS_ENABLED: '1', METRICS_ADMIN_SUBS: 'unit-sub-1' },
            { fetchFn: mockUserFetch }
        );
        assert.equal(unitSummaryRes.status, 200);
        assert.ok(prepareCalls <= 7, `GET /api/metrics/summary must execute <= 7 SQL queries, executed ${prepareCalls}`);
    } finally {
        db.close?.();
        for (const ext of ['', '-wal', '-shm']) {
            fs.rmSync(`${tmpDb}${ext}`, { force: true });
        }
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
            code_admin_legacy: {
                accessToken: 'tok_admin_session_2',
                refreshToken: 'rt_admin_legacy_2',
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

    // Event validation & origin rejection (both foreign and missing Origin -> 403 ORIGIN_FORBIDDEN)
    const forbiddenPost = await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.net' },
        body: JSON.stringify({ type: 'session_start' }),
    });
    assert.equal(forbiddenPost.status, 403);
    assert.equal((await forbiddenPost.json()).code, 'ORIGIN_FORBIDDEN');

    const missingOriginPost = await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'session_start' }),
    });
    assert.equal(missingOriginPost.status, 403, 'POST /api/metrics/event without Origin/Referer must return 403');
    assert.equal((await missingOriginPost.json()).code, 'ORIGIN_FORBIDDEN');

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

    // Trigger event with valid Origin to run rolling prune (pruneThrottleMs: 0 in test mode)
    assert.equal((await fetch(`${baseUrl}/api/metrics/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://proxy.example.test' },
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
    console.log('3) Running Puppeteer E2E tests (beacon, DNT/GPC/opt-out, menu gating, analytics.html cookie & legacy refresh)...');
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

        // M-19 / M3: Clicking UI opt-out toggles removes active CF beacon, syncs controls, & blocks subsequent events
        await page.waitForFunction(() => window.__moodinfiniteBootReady === true && Boolean(window.MoodModals), { timeout: 8000 });
        await page.evaluate(() => {
            window.MoodModals.openModal(document.getElementById('help-modal-overlay'));
            document.querySelector('#help-modal .help-prefs-section')?.scrollIntoView({ block: 'center' });
        });
        await page.click('label.switch:has(#help-metrics-optout-toggle)');
        const afterHelpOptOut = await page.evaluate(() => ({
            optedOut: window.MoodMetrics.isOptedOut(),
            storageVal: localStorage.getItem('moodinfinite_metrics_optout'),
            beaconPresent: Boolean(document.querySelector('script[src*="cloudflareinsights.com/beacon"]')),
            menuChecked: document.getElementById('metrics-optout-toggle').checked,
            helpChecked: document.getElementById('help-metrics-optout-toggle').checked,
        }));
        assert.equal(afterHelpOptOut.optedOut, true);
        assert.equal(afterHelpOptOut.storageVal, '1');
        assert.equal(afterHelpOptOut.beaconPresent, false, '#help-metrics-optout-toggle must remove active Cloudflare beacon');
        assert.equal(afterHelpOptOut.menuChecked, false);
        assert.equal(afterHelpOptOut.helpChecked, false);

        // Toggle back on via help switch, verify API setOptOut(true) also strips beacon cleanly
        await page.click('label.switch:has(#help-metrics-optout-toggle)');
        await page.keyboard.press('Escape');
        const afterSetOptOut = await page.evaluate(() => {
            window.MoodMetrics.setOptOut(true);
            return {
                optedOut: window.MoodMetrics.isOptedOut(),
                storageVal: localStorage.getItem('moodinfinite_metrics_optout'),
                beaconPresent: Boolean(document.querySelector('script[src*="cloudflareinsights.com/beacon"]')),
            };
        });
        assert.equal(afterSetOptOut.optedOut, true);
        assert.equal(afterSetOptOut.storageVal, '1');
        assert.equal(afterSetOptOut.beaconPresent, false, 'setOptOut(true) must remove Cloudflare beacon');

        assert.equal(pageErrors.length, 0, `Unexpected page errors on index.html: ${pageErrors.join('; ')}`);
        await page.close();

        // Part A1b (M3): Verify #cloud-user-menu #metrics-optout-toggle removes active CF beacon, syncs #help-metrics-optout-toggle, & persists across reload
        const menuOptCtx = await browser.createBrowserContext();
        try {
            const menuPage = await menuOptCtx.newPage();
            const menuErrors = [];
            menuPage.on('pageerror', (err) => menuErrors.push(err.message));
            await menuPage.setRequestInterception(true);
            menuPage.on('request', (req) => {
                if (req.url().includes('cloudflareinsights.com') || req.url().includes('accounts.google.com/gsi')) {
                    req.abort();
                } else if (req.url().includes('www.googleapis.com/drive/v3/about')) {
                    req.respond({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ storageQuota: { usage: '1024', limit: '1048576' } }),
                    });
                } else {
                    req.continue();
                }
            });
            await menuPage.evaluateOnNewDocument(() => {
                window.google = {
                    accounts: {
                        oauth2: {
                            initTokenClient() { return { requestAccessToken() {} }; },
                            initCodeClient() { return { requestCode() {} }; },
                            revoke(_t, cb) { if (typeof cb === 'function') cb(); },
                        },
                    },
                };
                try {
                    localStorage.setItem('moodinfinite_cloud_user', JSON.stringify({
                        name: 'Metrics UI User',
                        email: 'metrics-ui@example.test',
                        picture: '',
                    }));
                } catch (_) {}
            });
            await menuPage.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
            await menuPage.waitForFunction(() => window.__moodinfiniteBootReady === true && window.CloudSync?.isLoggedIn === true, { timeout: 8000 });
            await menuPage.waitForSelector('script[src*="cloudflareinsights.com/beacon.min.js"]', { timeout: 8000 });

            await menuPage.click('#cloud-login-btn');
            await menuPage.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
            await menuPage.click('#cloud-user-menu label.switch:has(#metrics-optout-toggle)');

            const menuOptOut = await menuPage.evaluate(() => ({
                menuOpen: document.getElementById('cloud-user-menu').classList.contains('open'),
                ls: localStorage.getItem('moodinfinite_metrics_optout'),
                menuChecked: document.getElementById('metrics-optout-toggle').checked,
                helpChecked: document.getElementById('help-metrics-optout-toggle').checked,
                optedOut: window.MoodMetrics.isOptedOut(),
                beaconPresent: Boolean(document.querySelector('script[src*="cloudflareinsights.com/beacon"]')),
            }));
            assert.equal(menuOptOut.menuOpen, true);
            assert.equal(menuOptOut.ls, '1');
            assert.equal(menuOptOut.menuChecked, false);
            assert.equal(menuOptOut.helpChecked, false);
            assert.equal(menuOptOut.optedOut, true);
            assert.equal(menuOptOut.beaconPresent, false, '#metrics-optout-toggle must remove active Cloudflare beacon');

            await menuPage.reload({ waitUntil: 'domcontentloaded' });
            await menuPage.waitForFunction(() => window.__moodinfiniteBootReady === true && Boolean(window.MoodMetrics), { timeout: 8000 });
            await new Promise((r) => setTimeout(r, 250));
            const persistedOptOut = await menuPage.evaluate(() => ({
                ls: localStorage.getItem('moodinfinite_metrics_optout'),
                optedOut: window.MoodMetrics.isOptedOut(),
                menuChecked: document.getElementById('metrics-optout-toggle').checked,
                helpChecked: document.getElementById('help-metrics-optout-toggle').checked,
                beaconPresent: Boolean(document.querySelector('script[src*="cloudflareinsights.com/beacon"]')),
            }));
            assert.equal(persistedOptOut.ls, '1');
            assert.equal(persistedOptOut.optedOut, true);
            assert.equal(persistedOptOut.menuChecked, false);
            assert.equal(persistedOptOut.helpChecked, false);
            assert.equal(persistedOptOut.beaconPresent, false);
            assert.equal(menuErrors.length, 0, `Unexpected page errors in metrics UI opt-out test: ${menuErrors.join('; ')}`);
        } finally {
            await menuOptCtx.close();
        }

        // Part A2 (M-19 / M3): Verify DNT=1, GPC=true, and localStorage opt-out block both /api/metrics/event & CF beacon and sync UI toggles on boot
        const checkPrivacyOptOut = async (label, setupFn, expectBrowserSignal) => {
            const pCtx = await browser.createBrowserContext();
            const p = await pCtx.newPage();
            const pErrors = [];
            p.on('pageerror', (err) => pErrors.push(err.message));
            const sentMetricEvents = [];
            await p.setRequestInterception(true);
            p.on('request', (req) => {
                if (req.url().includes('/api/metrics/event')) {
                    sentMetricEvents.push(req.url());
                }
                if (req.url().includes('cloudflareinsights.com') || req.url().includes('accounts.google.com/gsi')) {
                    req.abort();
                } else {
                    req.continue();
                }
            });
            await p.evaluateOnNewDocument(setupFn);
            await p.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
            await p.waitForFunction(() => Boolean(window.MoodMetrics) && window.__moodinfiniteBootReady === true, { timeout: 8000 });
            await new Promise((r) => setTimeout(r, 300));
            const res = await p.evaluate(async () => {
                await window.MoodMetrics.track('export_png', { boardType: 'moodinfinite' });
                return {
                    optedOut: window.MoodMetrics.isOptedOut(),
                    hasBeacon: Boolean(document.querySelector('script[src*="cloudflareinsights.com/beacon"]')),
                    menuChecked: document.getElementById('metrics-optout-toggle')?.checked,
                    menuDisabled: document.getElementById('metrics-optout-toggle')?.disabled,
                    menuNoteHidden: document.getElementById('metrics-optout-dnt-note')?.hidden,
                    helpChecked: document.getElementById('help-metrics-optout-toggle')?.checked,
                    helpDisabled: document.getElementById('help-metrics-optout-toggle')?.disabled,
                    helpNoteHidden: document.getElementById('help-metrics-optout-dnt-note')?.hidden,
                };
            });
            await new Promise((r) => setTimeout(r, 150));
            assert.equal(res.optedOut, true, `${label}: MoodMetrics.isOptedOut() must be true`);
            assert.equal(res.hasBeacon, false, `${label}: Cloudflare beacon must NOT be injected`);
            assert.equal(sentMetricEvents.length, 0, `${label}: zero /api/metrics/event requests must be sent`);
            assert.equal(res.menuChecked, false, `${label}: #metrics-optout-toggle must be unchecked`);
            assert.equal(res.helpChecked, false, `${label}: #help-metrics-optout-toggle must be unchecked`);
            if (expectBrowserSignal) {
                assert.equal(res.menuDisabled, true, `${label}: #metrics-optout-toggle must be disabled`);
                assert.equal(res.helpDisabled, true, `${label}: #help-metrics-optout-toggle must be disabled`);
                assert.equal(res.menuNoteHidden, false, `${label}: #metrics-optout-dnt-note must be visible`);
                assert.equal(res.helpNoteHidden, false, `${label}: #help-metrics-optout-dnt-note must be visible`);
            }
            assert.equal(pErrors.length, 0, `${label}: unexpected page errors: ${pErrors.join('; ')}`);
            await pCtx.close();
        };

        await checkPrivacyOptOut('DNT=1', () => {
            Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
        }, true);
        await checkPrivacyOptOut('GPC=true', () => {
            Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
        }, true);
        await checkPrivacyOptOut('moodinfinite_metrics_optout=1', () => {
            try { localStorage.setItem('moodinfinite_metrics_optout', '1'); } catch {}
        }, false);

        // Part B1: analytics.html unauthenticated gate (0 unauthenticated 401 console errors!)
        // -> HttpOnly cookie silent refresh from /api/auth/exchange (M-04, M-09)
        const dashCtx1 = await browser.createBrowserContext();
        const dashPage = await dashCtx1.newPage();
        const dashErrors = [];
        const dashConsoleErrors = [];
        const dash401Urls = [];
        dashPage.on('pageerror', (err) => dashErrors.push(err.message));
        dashPage.on('console', (msg) => {
            if (msg.type() === 'error') {
                const text = msg.text();
                // Ignore blocked GSI script abort message
                if (!text.includes('ERR_FAILED') && !text.includes('accounts.google.com')) {
                    dashConsoleErrors.push(text);
                }
            }
        });
        dashPage.on('response', (res) => {
            if (res.status() === 401) dash401Urls.push(res.url());
        });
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

        assert.deepEqual(dash401Urls, [], `Unauthenticated /analytics.html must trigger 0 HTTP 401s, got: ${dash401Urls.join(', ')}`);
        assert.deepEqual(dashConsoleErrors, [], `Unauthenticated /analytics.html must emit 0 console errors, got: ${dashConsoleErrors.join('; ')}`);

        // Exchange code_admin_dash via /api/auth/exchange with X-Requested-With -> sets HttpOnly cookie (NO localStorage!)
        const exchangeResult = await dashPage.evaluate(async () => {
            const res = await fetch('/api/auth/exchange', {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                },
                body: JSON.stringify({ code: 'code_admin_dash' }),
            });
            const data = await res.json();
            return {
                status: res.status,
                cookieSet: data.cookieSet,
                hasSessionTokenInJson: 'sessionToken' in data,
                legacyLs: localStorage.getItem('moodinfinite_cloud_session'),
            };
        });
        assert.equal(exchangeResult.status, 200);
        assert.equal(exchangeResult.cookieSet, true);
        assert.equal(exchangeResult.hasSessionTokenInJson, false);
        assert.equal(exchangeResult.legacyLs, null);

        // Reload /analytics.html -> authenticates silently via HttpOnly cookie alone!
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
        await dashCtx1.close();

        // Part B2 (M-09): Legacy plain-string localStorage['moodinfinite_cloud_session'] upgrade
        // Obtain a real session token via server-side exchange so the fresh browser context has ZERO cookies
        const legacyExRes = await fetch(`${baseUrl}/api/auth/exchange`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XmlHttpRequest',
            },
            body: JSON.stringify({ code: 'code_admin_legacy' }),
        });
        assert.equal(legacyExRes.status, 200);
        const legacyPlainToken = extractSessionCookie(legacyExRes);
        assert.ok(legacyPlainToken.length >= 24, 'Expected valid session token for legacy plain-string upgrade test');

        const legacyCtx = await browser.createBrowserContext();
        const legacyPage = await legacyCtx.newPage();
        const legacyErrors = [];
        legacyPage.on('pageerror', (err) => legacyErrors.push(err.message));
        await legacyPage.setRequestInterception(true);
        legacyPage.on('request', (req) => {
            if (req.url().includes('accounts.google.com/gsi')) {
                req.abort();
            } else {
                req.continue();
            }
        });
        await legacyPage.evaluateOnNewDocument((plainToken) => {
            // Simulate real legacy cloud.js plain-string storage (NOT JSON!)
            localStorage.setItem('moodinfinite_cloud_session', plainToken);
        }, legacyPlainToken);

        await legacyPage.goto(`${baseUrl}/analytics.html`, { waitUntil: 'domcontentloaded' });
        await legacyPage.waitForFunction(() => {
            const dash = document.getElementById('dashboard-content');
            return Boolean(dash && !dash.hidden);
        }, { timeout: 8000 });

        const legacyAfter = await legacyPage.evaluate(() => ({
            legacyLsCleared: localStorage.getItem('moodinfinite_cloud_session') === null,
            hintSet: localStorage.getItem('moodinfinite_cloud_session_hint') === '1',
            kpiCount: document.querySelectorAll('#kpi-grid .kpi-card').length,
        }));
        assert.equal(legacyAfter.legacyLsCleared, true, 'Legacy plain-string localStorage token must be cleared after HttpOnly cookie upgrade');
        assert.equal(legacyAfter.hintSet, true, 'Session hint must be set after upgrade');
        assert.equal(legacyAfter.kpiCount, 7, 'Dashboard must render after legacy plain-string token upgrade');
        assert.deepEqual(legacyErrors, [], `Unexpected errors in legacy upgrade test: ${legacyErrors.join('; ')}`);
        await legacyCtx.close();
    } finally {
        await browser.close();
    }
}

async function main() {
    await runUnitChecks();

    const port = await findFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const dbPath = path.join(os.tmpdir(), `mood-metrics-e2e-${Date.now()}-${process.pid}.sqlite`);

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
        for (const ext of ['', '-wal', '-shm']) {
            fs.rmSync(`${dbPath}${ext}`, { force: true });
        }
        if (stderr.trim()) {
            console.error('[server stderr]', stderr);
        }
    }
}

main().catch((err) => {
    console.error('\nFAIL:', err);
    process.exit(1);
});
