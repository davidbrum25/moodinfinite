/**
 * Verifies Moodinfinite PWA installability, Web App Manifest, Service Worker
 * precaching + offline launch, progressive install button UI, theme-color sync,
 * and manifest shortcut handling.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PWA_TEST_PORT || '41734';

function startServer() {
    const child = spawn('node', ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    return { child, getLog: () => log };
}

async function waitForServer(port) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            if (res.ok) return;
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start');
}

function isFirstParty(text) {
    return /script\.js|modules\/|cloud\.js|sw\.js/.test(text);
}

function getPngDimensions(buf) {
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'expected valid PNG header');
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function getWebpDimensions(buf) {
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', 'expected RIFF WebP header');
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', 'expected WEBP signature');
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8 ') {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L') {
        const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height };
    }
    if (chunk === 'VP8X') {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width, height };
    }
    throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

const server = startServer();
const pageErrors = [];

try {
    await waitForServer(PORT);
    const baseUrl = `http://127.0.0.1:${PORT}`;

    // 1. HTTP responses, MIME headers, manifest assets, and sw.js precache entries
    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200, 'manifest.webmanifest must return 200');
    assert.ok(
        (manifestRes.headers.get('content-type') || '').includes('application/manifest+json'),
        `manifest Content-Type must be application/manifest+json, got ${manifestRes.headers.get('content-type')}`
    );
    const manifest = await manifestRes.json();

    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200, 'index route must return 200');
    const rootCsp = rootRes.headers.get('content-security-policy') || '';
    const rootScriptSrc = (rootCsp.match(/script-src\s+([^;]+)/) || [])[1] || '';
    assert.ok(rootScriptSrc.includes("'self'"), 'root CSP must include script-src self');
    assert.equal(rootScriptSrc.includes("'unsafe-inline'"), false, "root CSP script-src must NOT allow 'unsafe-inline'");
    assert.equal(rootScriptSrc.includes("'unsafe-eval'"), false, "root CSP script-src must NOT allow 'unsafe-eval'");
    assert.equal(rootRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups', 'COOP header must be set on /');

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200, 'sw.js must return 200');
    assert.ok(
        (swRes.headers.get('content-type') || '').includes('application/javascript'),
        `sw.js Content-Type must be application/javascript, got ${swRes.headers.get('content-type')}`
    );
    assert.equal(
        swRes.headers.get('content-security-policy'),
        rootCsp,
        'sw.js must carry byte-for-byte identical CSP header as /'
    );
    const swText = await swRes.text();
    const versionMatch = swText.match(/CACHE_VERSION = '(v\d+\.\d+\.\d+[^']*)'/);
    assert.ok(versionMatch, 'sw.js CACHE_VERSION must be a valid versioned tag');
    const expectedShellCache = `moodinfinite-shell-${versionMatch[1]}`;
    assert.ok(swText.includes("event.data.type === 'SKIP_WAITING'"), 'sw.js must handle SKIP_WAITING messages');
    assert.equal(swText.includes('cdnjs.cloudflare.com'), false, 'sw.js must not reference cdnjs');
    assert.equal(swText.includes('code.iconify.design'), false, 'sw.js must not reference code.iconify.design');
    // M4A: the per-board 'moodprompt' tab is gone; sw.js may only reference the global Moodprompts sidepanel assets.
    assert.ok(swText.includes("'./modules/hotkeys.js'"), 'sw.js APP_SHELL must precache ./modules/hotkeys.js');
    assert.ok(swText.includes("'./modules/laser.js'"), 'sw.js APP_SHELL must precache ./modules/laser.js');
    assert.ok(swText.includes("'./modules/spatial-index.js'"), 'sw.js APP_SHELL must precache ./modules/spatial-index.js');
    assert.ok(swText.includes("'./modules/media-lod.js'"), 'sw.js APP_SHELL must precache ./modules/media-lod.js');
    assert.ok(swText.includes("'./modules/snap-engine.js'"), 'sw.js APP_SHELL must precache ./modules/snap-engine.js');
    assert.ok(swText.includes("'./modules/freehand.js'"), 'sw.js APP_SHELL must precache ./modules/freehand.js');
    assert.ok(swText.includes("'./modules/canvas-widgets.js'"), 'sw.js APP_SHELL must precache ./modules/canvas-widgets.js');
    assert.ok(swText.includes("'./modules/board-productivity.js'"), 'sw.js APP_SHELL must precache ./modules/board-productivity.js');
    assert.ok(swText.includes("'./modules/moodprompts.js'"), 'sw.js APP_SHELL must precache ./modules/moodprompts.js');
    assert.ok(swText.includes("'./styles/moodprompts.css'"), 'sw.js APP_SHELL must precache ./styles/moodprompts.css');
    const legacyBoardRefs = swText.match(/moodprompt(?!s)/gi) || [];
    assert.deepEqual(legacyBoardRefs, [], `sw.js must not reference the legacy moodprompt board: ${legacyBoardRefs.join(', ')}`);
    const manifestRaw = await (await fetch(`${baseUrl}/manifest.webmanifest`)).text();
    assert.equal(/new=moodprompt\b/.test(manifestRaw), false, 'manifest.webmanifest must not launch ?new=moodprompt');
    assert.ok(manifestRaw.includes('./?panel=moodprompts'), 'manifest.webmanifest must expose the ?panel=moodprompts shortcut');

    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 4, 'manifest must define any & maskable icons');
    for (const icon of manifest.icons) {
        assert.ok(!String(icon.purpose || '').includes('any maskable'), `do not combine any maskable on ${icon.src}`);
        const res = await fetch(`${baseUrl}/${icon.src}`);
        assert.equal(res.status, 200, `manifest icon ${icon.src} must return 200`);
        const buf = Buffer.from(await res.arrayBuffer());
        const dims = getPngDimensions(buf);
        const [ew, eh] = icon.sizes.split('x').map(Number);
        assert.equal(`${dims.width}x${dims.height}`, `${ew}x${eh}`, `icon ${icon.src} dimensions mismatch`);
    }

    assert.ok(Array.isArray(manifest.screenshots) && manifest.screenshots.length >= 2, 'manifest must define screenshots');
    for (const shot of manifest.screenshots) {
        const res = await fetch(`${baseUrl}/${shot.src}`);
        assert.equal(res.status, 200, `manifest screenshot ${shot.src} must return 200`);
        const buf = Buffer.from(await res.arrayBuffer());
        const dims = shot.type === 'image/webp' ? getWebpDimensions(buf) : getPngDimensions(buf);
        assert.equal(`${dims.width}x${dims.height}`, shot.sizes, `screenshot ${shot.src} dimensions mismatch`);
    }

    const precacheBlock = swText.match(/const\s+PRECACHE_PATHS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(precacheBlock, 'PRECACHE_PATHS must exist in sw.js');
    const precachePaths = [...precacheBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(precachePaths.length >= 20, `expected full precache list, got ${precachePaths.length}`);
    for (const requiredVendor of [
        './vendor/jszip.min.js',
        './vendor/jspdf.umd.min.js',
        './vendor/iconify-icon.min.js',
        './vendor/lucide-icons.js',
        './modules/storage-shim.js',
    ]) {
        assert.ok(precachePaths.includes(requiredVendor), `PRECACHE_PATHS must include self-hosted ${requiredVendor}`);
    }
    for (const rel of precachePaths) {
        const target = rel.replace(/^\.\//, '');
        const res = await fetch(`${baseUrl}/${target}`);
        assert.equal(res.status, 200, `precache entry ${rel} must return 200`);
    }

    const browser = await puppeteer.launch({
        executablePath: getChromeExecutable(),
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    try {
        const page = await browser.newPage();
        page.on('pageerror', (err) => pageErrors.push(String((err && err.stack) || err)));

        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForFunction(
            () => window.projects && window.projects.length > 0 && window.__moodinfiniteBootReady === true,
            { timeout: 15000 }
        );

        // 2. Real Chromium CDP manifest + installability checks
        const cdp = await page.createCDPSession();
        const manifestCheck = await cdp.send('Page.getAppManifest');
        assert.deepEqual(manifestCheck.errors, [], `CDP getAppManifest errors: ${JSON.stringify(manifestCheck.errors)}`);
        assert.ok(manifestCheck.manifest, 'CDP parsed manifest must be present');
        assert.equal(manifestCheck.manifest.display, 'kStandalone');
        assert.equal(manifestCheck.manifest.id, `${baseUrl}/`);
        assert.equal(manifestCheck.manifest.startUrl, `${baseUrl}/`);
        assert.equal(manifestCheck.manifest.shortcuts.length, 4);
        assert.ok(Array.isArray(manifestCheck.manifest.screenshots) && manifestCheck.manifest.screenshots.length === 3);
        const parsedData = JSON.parse(manifestCheck.data);
        assert.equal(parsedData.file_handlers.length, 1);
        assert.ok(
            parsedData.shortcuts.some((s) => s && s.url === './?panel=moodprompts'),
            `manifest shortcuts must include ./?panel=moodprompts: ${JSON.stringify(parsedData.shortcuts)}`
        );
        assert.equal(
            parsedData.shortcuts.some((s) => s && s.url === './?new=moodprompt'),
            false,
            'manifest shortcuts must no longer reference ./?new=moodprompt'
        );

        // 3. Service Worker activation + controlling after reload
        const swState = await page.evaluate(async () => {
            const reg = await navigator.serviceWorker.ready;
            return {
                activeState: reg.active && reg.active.state,
                scope: reg.scope,
            };
        });
        assert.equal(swState.activeState, 'activated', 'Service Worker must activate');

        // Reload online so SW controls the page and runtime-caches static CDN libraries
        await page.reload({ waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForFunction(
            () => !!navigator.serviceWorker.controller && window.__moodinfiniteBootReady === true,
            { timeout: 15000 }
        );

        const installability = await cdp.send('Page.getInstallabilityErrors');
        assert.deepEqual(
            installability.installabilityErrors,
            [],
            `CDP installabilityErrors: ${JSON.stringify(installability.installabilityErrors)}`
        );

        const cacheCheck = await page.evaluate(async () => {
            const keys = await caches.keys();
            const shellName = keys.find((k) => k.startsWith('moodinfinite-shell-'));
            const runtimeName = keys.find((k) => k.startsWith('moodinfinite-runtime-'));
            const shell = shellName ? await caches.open(shellName) : null;
            const shellUrls = shell ? (await shell.keys()).map((r) => new URL(r.url).pathname) : [];
            const runtime = runtimeName ? await caches.open(runtimeName) : null;
            const runtimeUrls = runtime ? (await runtime.keys()).map((r) => r.url) : [];
            return { keys, shellName, runtimeName, shellUrls, runtimeUrls };
        });
        assert.equal(cacheCheck.shellName, expectedShellCache, `${expectedShellCache} cache must exist`);
        for (const required of [
            '/index.html',
            '/styles/base.css',
            '/styles/chrome-overrides.css',
            '/styles/moodprompts.css',
            '/styles/modals.css',
            '/styles/print.css',
            '/modules/app-boot.js',
            '/modules/globals-bridge.js',
            '/modules/state.js',
            '/modules/storage.js',
            '/modules/history.js',
            '/modules/moodprompts.js',
            '/modules/ui-modals.js',
            '/modules/i18n.js',
            '/modules/pwa.js',
            '/modules/hotkeys.js',
            '/modules/laser.js',
            '/modules/snap-engine.js',
            '/modules/freehand.js',
            '/modules/canvas-widgets.js',
            '/modules/board-productivity.js',
            '/modules/storage-shim.js',
            '/vendor/jszip.min.js',
            '/vendor/jspdf.umd.min.js',
            '/vendor/iconify-icon.min.js',
            '/vendor/lucide-icons.js',
        ]) {
            assert.ok(cacheCheck.shellUrls.includes(required), `shell cache missing ${required}`);
        }

        // Verify posting SKIP_WAITING message to active SW does not throw
        await page.evaluate(async () => {
            const reg = await navigator.serviceWorker.ready;
            reg.active.postMessage({ type: 'SKIP_WAITING' });
        });

        // 4. True offline launch test
        await page.setOfflineMode(true);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(
            () => window.projects && window.projects.length > 0 && window.__moodinfiniteBootReady === true,
            { timeout: 15000 }
        );
        const offlineState = await page.evaluate(() => ({
            projectsCount: window.projects.length,
            hasLocalforage: typeof window.localforage !== 'undefined',
            hasCanvas: !!document.getElementById('moodboard-canvas'),
        }));
        assert.ok(offlineState.projectsCount > 0, 'offline boot must restore/create a project');
        assert.equal(offlineState.hasLocalforage, true, 'offline boot must have localforage from runtime cache');
        assert.equal(offlineState.hasCanvas, true, 'offline boot must render canvas');
        await page.setOfflineMode(false);

        // 5. Dynamic theme-color sync
        const themeCheck = await page.evaluate(() => {
            const readMeta = () => (document.querySelector('meta[name="theme-color"]')?.getAttribute('content') || '').toLowerCase();
            const initial = readMeta();
            canvasBackgroundColor = '#f8f6f0';
            updateUIColors();
            const afterLight = readMeta();
            canvasBackgroundColor = '#121110';
            updateUIColors();
            const restored = readMeta();
            return { initial, afterLight, restored };
        });
        assert.equal(themeCheck.initial, '#121110');
        assert.equal(themeCheck.afterLight, '#f8f6f0');
        assert.equal(themeCheck.restored, '#121110');

        // 6. Install button progressive enhancement (test beforeinstallprompt fallback on a clean mobile page)
        const mobileCtx = await browser.createBrowserContext();
        try {
            const mobilePage = await mobileCtx.newPage();
            mobilePage.on('pageerror', (err) => pageErrors.push(String((err && err.stack) || err)));
            await mobilePage.evaluateOnNewDocument(() => {
                try {
                    delete Navigator.prototype.install;
                } catch {}
                try {
                    Object.defineProperty(Navigator.prototype, 'install', {
                        value: undefined,
                        configurable: true,
                    });
                } catch {}
                // Suppress any late native Chromium beforeinstallprompt after test dispatches its synthetic event
                window.addEventListener('beforeinstallprompt', (ev) => {
                    if (window.__syntheticPromptDispatched && ev.isTrusted) {
                        ev.stopImmediatePropagation();
                    }
                }, true);
            });
            await mobilePage.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
            await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await mobilePage.waitForFunction(
                () => window.projects && window.projects.length > 0 && window.__moodinfiniteBootReady === true,
                { timeout: 15000 }
            );

            const indexHtml = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
            assert.match(indexHtml, /<button[^>]+id="install-app-btn"[^>]+hidden/, '#install-app-btn must declare hidden in index.html');

            const beforePrompt = await mobilePage.evaluate(() => {
                const btn = document.getElementById('install-app-btn');
                return {
                    exists: !!btn,
                    hidden: btn ? btn.hidden : null,
                    nativeDeferred: !!(window.__moodinfinitePWA && window.__moodinfinitePWA.hasDeferredPrompt()),
                };
            });
            assert.equal(beforePrompt.exists, true, '#install-app-btn must exist');
            assert.equal(
                beforePrompt.hidden,
                !beforePrompt.nativeDeferred,
                `#install-app-btn hidden (${beforePrompt.hidden}) must match !nativeDeferred (${beforePrompt.nativeDeferred})`
            );

            const duringPrompt = await mobilePage.evaluate(() => {
                window.__promptCalls = 0;
                window.__syntheticPromptDispatched = true;
                const ev = new Event('beforeinstallprompt', { cancelable: true });
                ev.prompt = async () => {
                    window.__promptCalls += 1;
                };
                ev.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'android' });
                window.dispatchEvent(ev);

                const btn = document.getElementById('install-app-btn');
                return {
                    defaultPrevented: ev.defaultPrevented,
                    hidden: btn.hidden,
                    inCloudMenu: Boolean(document.getElementById('cloud-user-menu')?.contains(btn)),
                    inTabsBar: Boolean(document.getElementById('tabs-bar')?.contains(btn)),
                };
            });
            assert.equal(duringPrompt.defaultPrevented, true, 'beforeinstallprompt must call preventDefault()');
            assert.equal(duringPrompt.hidden, false, '#install-app-btn must appear after beforeinstallprompt');
            assert.equal(duringPrompt.inCloudMenu, true, '#install-app-btn must live inside #cloud-user-menu');
            assert.equal(duringPrompt.inTabsBar, false, '#install-app-btn must not live inside #tabs-bar');

            await mobilePage.click('#cloud-login-btn');
            await mobilePage.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
            await mobilePage.waitForFunction(() => {
                const menu = document.getElementById('cloud-user-menu');
                const btn = document.getElementById('install-app-btn');
                return Boolean(menu && btn && getComputedStyle(menu).opacity === '1' && btn.getBoundingClientRect().height >= 44);
            }, { timeout: 5000 });

            const menuInstallMetrics = await mobilePage.evaluate(() => {
                const btn = document.getElementById('install-app-btn');
                btn.scrollIntoView({ block: 'nearest' });
                const rect = btn.getBoundingClientRect();
                const cs = getComputedStyle(btn);
                return {
                    radius: cs.borderRadius,
                    shadow: cs.boxShadow,
                    left: rect.left,
                    right: rect.right,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                    scrollW: document.documentElement.scrollWidth,
                    innerW: window.innerWidth,
                };
            });
            assert.equal(menuInstallMetrics.radius, '0px', '#install-app-btn must keep Dark Mineral square corners');
            assert.equal(menuInstallMetrics.shadow, 'none', '#install-app-btn must have no box-shadow');
            assert.ok(menuInstallMetrics.width >= 44 && menuInstallMetrics.height >= 44, '#install-app-btn mobile touch target >= 44px');
            assert.ok(menuInstallMetrics.left >= 0 && menuInstallMetrics.right <= 390, '#install-app-btn must fit within 390px viewport');
            assert.ok(menuInstallMetrics.bottom <= 844, '#install-app-btn must fit within 844px viewport');
            assert.ok(menuInstallMetrics.scrollW <= menuInstallMetrics.innerW + 1, 'install button must not cause horizontal overflow');

            await mobilePage.click('#install-app-btn');
            await mobilePage.waitForFunction(() => document.getElementById('install-app-btn').hidden === true, { timeout: 5000 });
            const afterInstallClick = await mobilePage.evaluate(() => ({
                promptCalls: window.__promptCalls,
                status: document.getElementById('pwa-install-status')?.textContent,
                hidden: document.getElementById('install-app-btn').hidden,
                menuOpen: document.getElementById('cloud-user-menu')?.classList.contains('open') || false,
            }));
            assert.equal(afterInstallClick.promptCalls, 1, 'clicking #install-app-btn must invoke prompt()');
            assert.ok(afterInstallClick.status.includes('installed'), `unexpected status: ${afterInstallClick.status}`);
            assert.equal(afterInstallClick.hidden, true, '#install-app-btn must hide after accepted install');
            assert.equal(afterInstallClick.menuOpen, false, 'clicking #install-app-btn must close #cloud-user-menu');
            await mobilePage.close();
        } finally {
            await mobileCtx.close();
        }

        // 7. Shortcut launch ?new=storyflow
        await page.goto(`${baseUrl}/?new=storyflow`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(
            () => window.projects && window.projects.length > 0 && window.__moodinfiniteBootReady === true,
            { timeout: 15000 }
        );
        const shortcutState = await page.evaluate(() => {
            const active = projects.find((p) => p.id === activeProjectId);
            return {
                activeType: active && active.type,
                search: window.location.search,
            };
        });
        assert.equal(shortcutState.activeType, 'storyflow', '?new=storyflow shortcut must open a storyflow board');
        assert.equal(shortcutState.search, '', '?new=storyflow must be stripped from URL via history.replaceState');

        // 8. M4A shortcut launch ?panel=moodprompts and legacy ?new=moodprompt fallback (no moodprompt board tab created)
        for (const query of ['?panel=moodprompts', '?new=moodprompt']) {
            const mpCtx = await browser.createBrowserContext();
            try {
                const mpPage = await mpCtx.newPage();
                mpPage.on('pageerror', (err) => pageErrors.push(String((err && err.stack) || err)));
                await mpPage.setViewport({ width: 1280, height: 800 });
                await mpPage.goto(`${baseUrl}/${query}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
                await mpPage.waitForFunction(
                    () => window.projects && window.projects.length > 0 && window.__moodinfiniteBootReady === true,
                    { timeout: 15000 }
                );
                const mpShortcut = await mpPage.evaluate(() => {
                    const panel = document.getElementById('moodprompts-panel');
                    const active = window.projects.find((p) => p.id === window.activeProjectId);
                    return {
                        panelHidden: panel ? panel.hidden : null,
                        hasMoodpromptTab: window.projects.some((p) => p && p.type === 'moodprompt'),
                        activeType: active && active.type,
                        search: window.location.search,
                    };
                });
                assert.equal(mpShortcut.panelHidden, false, `${query} must open #moodprompts-panel`);
                assert.equal(mpShortcut.hasMoodpromptTab, false, `${query} must NOT create a legacy moodprompt board tab`);
                assert.equal(mpShortcut.activeType, 'moodinfinite', `${query} must keep active board as moodinfinite`);
                assert.equal(mpShortcut.search, '', `${query} must be stripped from URL via history.replaceState`);
                await mpPage.close();
            } finally {
                await mpCtx.close();
            }
        }

        const firstPartyErrors = pageErrors.filter(isFirstParty);
        assert.deepEqual(firstPartyErrors, [], `first-party page errors:\n${firstPartyErrors.join('\n')}`);
        console.log('All PWA tests passed.');
    } finally {
        await browser.close();
    }
} finally {
    server.child.kill('SIGTERM');
}
