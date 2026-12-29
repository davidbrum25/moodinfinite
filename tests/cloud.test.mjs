/**
 * Tests CloudSync Drive API optimizations, bug fixes, and smart tab-suspension/idle behavior.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.CLOUD_TEST_PORT || '41733';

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

async function runTests() {
    const server = startServer();
    let browser;
    try {
        await waitForServer(PORT);
        browser = await puppeteer.launch({
            executablePath: getChromeExecutable(),
            headless: true,
            args: ['--no-sandbox', '--disable-dev-shm-usage'],
        });

        const pageErrors = [];
        const setupCloudPage = async (targetCtx, errorsOut) => {
            const targetPage = await targetCtx.newPage();
            await targetPage.setRequestInterception(true);
            targetPage.on('request', (req) => {
                if (req.url().startsWith('https://accounts.google.com/gsi/client')) {
                    req.respond({ status: 200, contentType: 'application/javascript', body: '' });
                    return;
                }
                req.continue();
            });
            targetPage.on('pageerror', (err) => errorsOut.push(err.message));

            await targetPage.evaluateOnNewDocument(() => {
            // Deterministic clock & timer harness (activated after page boot)
            let fakeNow = 1_700_000_000_000;
            let nextTimerId = 100000;
            let fakeTimersActive = false;
            const timers = new Map();
            const realDateNow = Date.now.bind(Date);
            const nativeSetTimeout = window.setTimeout.bind(window);
            const nativeClearTimeout = window.clearTimeout.bind(window);
            const nativeSetInterval = window.setInterval.bind(window);
            const nativeClearInterval = window.clearInterval.bind(window);

            Date.now = () => (fakeTimersActive ? fakeNow : realDateNow());

            window.setTimeout = (fn, delay = 0, ...args) => {
                if (!fakeTimersActive) {
                    return nativeSetTimeout(fn, delay, ...args);
                }
                const id = nextTimerId++;
                timers.set(id, {
                    id,
                    fn,
                    args,
                    runAt: fakeNow + Math.max(0, Number(delay) || 0),
                    interval: null,
                });
                return id;
            };

            window.clearTimeout = (id) => {
                if (timers.has(id)) {
                    timers.delete(id);
                } else {
                    nativeClearTimeout(id);
                }
            };

            window.setInterval = (fn, delay = 0, ...args) => {
                if (!fakeTimersActive) {
                    return nativeSetInterval(fn, delay, ...args);
                }
                const ms = Math.max(1, Number(delay) || 1);
                const id = nextTimerId++;
                timers.set(id, {
                    id,
                    fn,
                    args,
                    runAt: fakeNow + ms,
                    interval: ms,
                });
                return id;
            };

            window.clearInterval = (id) => {
                if (timers.has(id)) {
                    timers.delete(id);
                } else {
                    nativeClearInterval(id);
                }
            };

            window.__activateFakeClock = () => {
                fakeTimersActive = true;
            };

            window.__flushMicrotasks = async (rounds = 8) => {
                for (let i = 0; i < rounds; i++) {
                    await Promise.resolve();
                }
                await new Promise((r) => nativeSetTimeout(r, 0));
            };

            window.__advanceTime = async (ms) => {
                const target = fakeNow + ms;
                while (true) {
                    let next = null;
                    for (const entry of timers.values()) {
                        if (entry.runAt <= target && (!next || entry.runAt < next.runAt)) {
                            next = entry;
                        }
                    }
                    if (!next) break;
                    fakeNow = next.runAt;
                    if (next.interval != null) {
                        next.runAt = fakeNow + next.interval;
                    } else {
                        timers.delete(next.id);
                    }
                    if (typeof next.fn === 'function') {
                        next.fn(...next.args);
                    }
                    await window.__flushMicrotasks(4);
                }
                fakeNow = target;
                await window.__flushMicrotasks(6);
            };

            window.__nativeSleep = (ms) => new Promise((r) => nativeSetTimeout(r, ms));
            window.__clearNativeTimeout = nativeClearTimeout;

            // Controllable document.hidden & navigator.onLine
            let hiddenState = false;
            Object.defineProperty(document, 'hidden', {
                configurable: true,
                get: () => hiddenState,
            });
            window.__setHidden = (val) => {
                hiddenState = Boolean(val);
                document.dispatchEvent(new Event('visibilitychange'));
            };

            let onlineState = true;
            Object.defineProperty(navigator, 'onLine', {
                configurable: true,
                get: () => onlineState,
            });
            window.__setOnline = (val) => {
                onlineState = Boolean(val);
                window.dispatchEvent(new Event(onlineState ? 'online' : 'offline'));
            };

            // Mock Google Identity Services
            let tokenCallback = null;
            window.google = {
                accounts: {
                    oauth2: {
                        initTokenClient(cfg) {
                            tokenCallback = cfg.callback;
                            return {
                                requestAccessToken() {
                                    tokenCallback({
                                        access_token: 'mock-access-token',
                                        expires_in: 3600,
                                    });
                                },
                            };
                        },
                        revoke(_token, cb) {
                            if (typeof cb === 'function') cb();
                        },
                    },
                },
            };

            // Mock Drive API + UserInfo fetch calls + spy on /api/auth/* options
            window.__driveRequests = [];
            window.__authRequests = [];
            window.__driveMock = {
                remoteModifiedTime: '2026-11-25T10:00:00.000Z',
                remoteVersion: '1',
                nextPollStatus: 200,
                nextPollRetryAfter: null,
                remoteBlob: null,
                filesList: [
                    {
                        id: 'file-linked-1',
                        name: 'Board_1.mood',
                        modifiedTime: '2026-11-25T10:00:00.000Z',
                        createdTime: '2026-11-25T09:00:00.000Z',
                        size: '1024',
                        appProperties: { boardType: 'moodinfinite' },
                    },
                    {
                        id: 'file-2',
                        name: 'Board_2.mood',
                        modifiedTime: '2026-11-25T09:30:00.000Z',
                        createdTime: '2026-11-25T09:00:00.000Z',
                        size: '2048',
                        appProperties: { boardType: 'moodinfinite' },
                    },
                ],
            };

            const origFetch = window.fetch.bind(window);
            window.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes('/api/auth/')) {
                    window.__authRequests.push({
                        url: u,
                        method: opts.method || 'GET',
                        credentials: opts.credentials || '',
                        headers: opts.headers ? { ...opts.headers } : {},
                    });
                }
                if (u.startsWith('https://www.googleapis.com/')) {
                    window.__driveRequests.push({
                        url: u,
                        method: opts.method || 'GET',
                        time: Date.now(),
                    });

                    if (u.includes('/oauth2/v3/userinfo')) {
                        return new Response(JSON.stringify({
                            name: 'David Test',
                            email: window.__driveMock.userEmail || 'david@example.com',
                            picture: '',
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.includes('/drive/v3/about')) {
                        return new Response(JSON.stringify({
                            storageQuota: { limit: '16106127360', usage: '1048576' },
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.includes('/upload/drive/v3/files/') && (opts.method || 'GET') === 'PATCH') {
                        const id = u.split('/files/')[1].split('?')[0];
                        window.__driveMock.remoteVersion = String(Number(window.__driveMock.remoteVersion) + 1);
                        window.__driveMock.remoteModifiedTime = new Date(Date.now()).toISOString();
                        if (window.__driveMock.trackCreatedMoodprompts) {
                            if (opts.body instanceof Blob) {
                                if (!window.__driveMock.fileBlobs) window.__driveMock.fileBlobs = {};
                                window.__driveMock.fileBlobs[id] = opts.body;
                            }
                            if (window.__driveMock.fileMeta && window.__driveMock.fileMeta[id]) {
                                window.__driveMock.fileMeta[id].modifiedTime = window.__driveMock.remoteModifiedTime;
                                window.__driveMock.fileMeta[id].version = window.__driveMock.remoteVersion;
                            }
                        }
                        return new Response(JSON.stringify({
                            id,
                            modifiedTime: window.__driveMock.remoteModifiedTime,
                            version: window.__driveMock.remoteVersion,
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.includes('/upload/drive/v3/files') && (opts.method || 'GET') === 'POST') {
                        let uploadMeta = null;
                        let uploadFilePart = null;
                        if (opts.body instanceof FormData) {
                            const metaPart = opts.body.get('metadata');
                            if (metaPart && typeof metaPart.text === 'function') {
                                try { uploadMeta = JSON.parse(await metaPart.text()); } catch (_) {}
                            }
                            uploadFilePart = opts.body.get('file');
                        }
                        const createdId = `created-drive-file-${window.__driveRequests.length}`;
                        window.__driveMock.lastUploadedMeta = uploadMeta;
                        window.__driveMock.remoteVersion = String(Number(window.__driveMock.remoteVersion) + 1);
                        window.__driveMock.remoteModifiedTime = new Date(Date.now()).toISOString();
                        if (window.__driveMock.trackCreatedMoodprompts) {
                            if (uploadFilePart) {
                                if (!window.__driveMock.fileBlobs) window.__driveMock.fileBlobs = {};
                                window.__driveMock.fileBlobs[createdId] = uploadFilePart;
                            }
                            if (uploadMeta?.name === 'moodprompts.mood') {
                                const entry = {
                                    id: createdId,
                                    name: 'moodprompts.mood',
                                    modifiedTime: window.__driveMock.remoteModifiedTime,
                                    version: window.__driveMock.remoteVersion,
                                    appProperties: uploadMeta.appProperties || { boardType: 'moodprompts_global' },
                                };
                                if (!window.__driveMock.fileMeta) window.__driveMock.fileMeta = {};
                                window.__driveMock.fileMeta[createdId] = entry;
                                window.__driveMock.moodpromptsFiles = [entry];
                            }
                        }
                        return new Response(JSON.stringify({
                            id: createdId,
                            modifiedTime: window.__driveMock.remoteModifiedTime,
                            version: window.__driveMock.remoteVersion,
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.includes('/drive/v3/files?q=')) {
                        const decodedQ = decodeURIComponent(u);
                        if (decodedQ.includes("mimeType='application/vnd.google-apps.folder'")) {
                            return new Response(JSON.stringify({
                                files: [{ id: 'mock-folder-id', name: 'Moodinfinite' }],
                            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                        }
                        if (decodedQ.includes("name='moodprompts.mood'")) {
                            return new Response(JSON.stringify({
                                files: window.__driveMock.moodpromptsFiles || [],
                            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                        }
                        return new Response(JSON.stringify({
                            files: window.__driveMock.filesList,
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.endsWith('/drive/v3/files') && (opts.method || 'GET') === 'POST') {
                        return new Response(JSON.stringify({
                            id: 'mock-folder-id',
                            name: 'Moodinfinite',
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }

                    if (u.includes('alt=media')) {
                        const id = u.split('/files/')[1].split('?')[0];
                        const mappedBlob = window.__driveMock.fileBlobs && window.__driveMock.fileBlobs[id];
                        const blob = mappedBlob || window.__driveMock.remoteBlob || new Blob(['mock'], { type: 'application/zip' });
                        return new Response(blob, { status: 200 });
                    }

                    if ((opts.method || 'GET') === 'DELETE') {
                        return new Response(null, { status: 204 });
                    }

                    if (u.includes('/drive/v3/files/')) {
                        const status = window.__driveMock.nextPollStatus;
                        if (status !== 200) {
                            const headers = {};
                            if (window.__driveMock.nextPollRetryAfter != null) {
                                headers['Retry-After'] = String(window.__driveMock.nextPollRetryAfter);
                            }
                            window.__driveMock.nextPollStatus = 200;
                            window.__driveMock.nextPollRetryAfter = null;
                            return new Response('Rate limited', { status, headers });
                        }
                        const id = u.split('/files/')[1].split('?')[0];
                        const metaOverride = window.__driveMock.fileMeta && window.__driveMock.fileMeta[id];
                        if (metaOverride) {
                            return new Response(JSON.stringify(metaOverride), { status: 200, headers: { 'Content-Type': 'application/json' } });
                        }
                        return new Response(JSON.stringify({
                            id,
                            modifiedTime: window.__driveMock.remoteModifiedTime,
                            version: window.__driveMock.remoteVersion,
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }
                }
                return origFetch(url, opts);
            };
        });
        return targetPage;
    };

        const page = await setupCloudPage(browser, pageErrors);

        await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => Boolean(window.CloudSync && window.projects && window.projects.length > 0), { timeout: 15000 });

        // 1. Activate fake clock, sign in and prepare a linked board + a local-only board
        const setupInfo = await page.evaluate(async () => {
            window.__activateFakeClock();
            window.dispatchEvent(new Event('pointerdown'));
            await CloudSync.signIn();
            await window.__flushMicrotasks();

            const linked = window.projects[0];
            linked.name = 'Board_1';
            linked.data._cloudFileId = 'file-linked-1';
            linked.data._cloudModifiedTime = window.__driveMock.remoteModifiedTime;
            linked.data._cloudVersion = '1';
            linked.data._cloudSaved = Date.now();
            linked.data._isDirty = false;
            linked.data._needsMergeOrReload = false;

            const localOnly = {
                id: 'local-board-id',
                name: 'LocalOnlyBoard',
                type: 'storyflow',
                data: {
                    frames: [],
                    _localModified: Date.now() + 5000,
                    _isDirty: true,
                },
            };
            window.projects.push(localOnly);
            window.activeProjectId = linked.id;
            CloudSync.updateIndicator();
            window.__driveRequests.length = 0;

            return {
                isLoggedIn: CloudSync.isLoggedIn,
                isSuspended: CloudSync.isSuspended,
            };
        });
        assert.equal(setupInfo.isLoggedIn, true);
        assert.equal(setupInfo.isSuspended, false);

        // 2. Linked save uses 1 single PATCH request & updates metadata
        const saveRes = await page.evaluate(async () => {
            window.__driveRequests.length = 0;
            await CloudSync.saveCurrentProject(false);
            await window.__flushMicrotasks();
            const active = window.projects[0];
            return {
                reqs: [...window.__driveRequests],
                isDirty: active.data._isDirty,
                cloudVersion: active.data._cloudVersion,
                cloudModifiedTime: active.data._cloudModifiedTime,
            };
        });
        assert.equal(saveRes.reqs.length, 1, `Expected 1 Drive request on linked save, got ${saveRes.reqs.length}`);
        assert.equal(saveRes.reqs[0].method, 'PATCH');
        assert.ok(saveRes.reqs[0].url.includes('uploadType=media&fields=id,modifiedTime,version'));
        assert.equal(saveRes.isDirty, false);
        assert.equal(saveRes.cloudVersion, '2');

        // 3. Adaptive polling: 2m -> 3m -> 5m when user remains active, then idle at 3m without activity
        const pollIntervals = await page.evaluate(async () => {
            window.__driveRequests.length = 0;
            // First poll fires at 120s
            await window.__advanceTime(120_000);
            const after120 = window.__driveRequests.length;

            // Keep user active so idle timer doesn't fire before 180s poll
            window.dispatchEvent(new Event('pointerdown'));
            await window.__advanceTime(120_000);
            const before300 = window.__driveRequests.length;

            window.dispatchEvent(new Event('pointerdown'));
            await window.__advanceTime(60_000);
            const after300 = window.__driveRequests.length;

            // Third poll should wait 300s (step 2); keep active at +150s
            window.dispatchEvent(new Event('pointerdown'));
            await window.__advanceTime(150_000);
            const before600 = window.__driveRequests.length;

            window.dispatchEvent(new Event('pointerdown'));
            await window.__advanceTime(150_000);
            const after600 = window.__driveRequests.length;

            // Now stop activity and advance 180s -> should suspend for idle
            await window.__advanceTime(180_000);
            return {
                after120,
                before300,
                after300,
                before600,
                after600,
                isSuspended: CloudSync.isSuspended,
                suspendReason: CloudSync.suspendReason,
            };
        });
        assert.equal(pollIntervals.after120, 1, 'First adaptive poll should run at 120s');
        assert.equal(pollIntervals.before300, 1, 'Second adaptive poll should wait 180s, not 120s');
        assert.equal(pollIntervals.after300, 2, 'Second adaptive poll should run at +180s');
        assert.equal(pollIntervals.before600, 2, 'Third adaptive poll should wait 300s');
        assert.equal(pollIntervals.after600, 3, 'Third adaptive poll should run at +300s');
        assert.equal(pollIntervals.isSuspended, true, 'Should suspend after 3m (180s) of user inactivity');
        assert.equal(pollIntervals.suspendReason, 'idle');

        // 4. While idle-suspended, advancing 10 more minutes makes 0 requests; pointerdown wakes sync
        const idleWake = await page.evaluate(async () => {
            window.__driveRequests.length = 0;
            await window.__advanceTime(600_000);
            const requestsWhileIdle = window.__driveRequests.length;
            const indicatorPaused = document.getElementById('cloud-sync-indicator').classList.contains('paused');

            window.dispatchEvent(new Event('pointerdown'));
            await window.__flushMicrotasks();
            return {
                requestsWhileIdle,
                indicatorPaused,
                isSuspendedAfterWake: CloudSync.isSuspended,
                requestsAfterWake: window.__driveRequests.length,
            };
        });
        assert.equal(idleWake.requestsWhileIdle, 0, 'Must make 0 Drive calls while idle-suspended');
        assert.equal(idleWake.indicatorPaused, true, 'Indicator should show .paused class while suspended');
        assert.equal(idleWake.isSuspendedAfterWake, false, 'pointerdown should wake idle suspension');
        assert.equal(idleWake.requestsAfterWake, 1, 'Wake after >60s cooldown should perform 1 check');

        // 5. Hidden tab suspension after 60s grace period + 60s wake cooldown
        const hiddenTest = await page.evaluate(async () => {
            window.__driveRequests.length = 0;
            window.__setHidden(true);
            await window.__advanceTime(30_000);
            const suspendedAt30s = CloudSync.isSuspended;
            await window.__advanceTime(30_000);
            const suspendedAt60s = CloudSync.isSuspended;
            const reasonAt60s = CloudSync.suspendReason;

            // Stay hidden for 10 minutes -> 0 requests
            await window.__advanceTime(600_000);
            const reqsWhileHidden = window.__driveRequests.length;

            // Wake up -> triggers 1 check because >60s elapsed
            window.__setHidden(false);
            await window.__flushMicrotasks();
            const reqsOnFirstWake = window.__driveRequests.length;

            // Hide for 60s, wake within 60s cooldown? Wait: hiding 60s makes 60s elapse,
            // so test rapid wake after offline/re-hide:
            window.__setOnline(false);
            await window.__flushMicrotasks();
            const offlineReason = CloudSync.suspendReason;
            window.__setOnline(true);
            await window.__flushMicrotasks();
            const reqsOnRapidWake = window.__driveRequests.length;

            return {
                suspendedAt30s,
                suspendedAt60s,
                reasonAt60s,
                reqsWhileHidden,
                reqsOnFirstWake,
                offlineReason,
                reqsOnRapidWake,
            };
        });
        assert.equal(hiddenTest.suspendedAt30s, false, 'Should not suspend before 60s hidden');
        assert.equal(hiddenTest.suspendedAt60s, true, 'Should suspend after 60s hidden');
        assert.equal(hiddenTest.reasonAt60s, 'hidden');
        assert.equal(hiddenTest.reqsWhileHidden, 0, 'Must make 0 Drive calls while hidden');
        assert.equal(hiddenTest.reqsOnFirstWake, 1, 'Waking from hidden should run 1 check');
        assert.equal(hiddenTest.offlineReason, 'offline');
        assert.equal(hiddenTest.reqsOnRapidWake, 1, 'Rapid wake within 60s cooldown should NOT issue duplicate check');

        // 6. runAutoSave: only linked boards, updates metadata, defers when suspended
        const autosaveTest = await page.evaluate(async () => {
            window.dispatchEvent(new Event('pointerdown'));
            await window.__flushMicrotasks();
            window.__driveRequests.length = 0;

            const linked = window.projects[0];
            linked.data._isDirty = true;
            linked.data._localModified = Date.now() + 1000;

            // Test deferral while suspended
            window.__setOnline(false);
            await CloudSync.runAutoSave();
            const reqsWhileOffline = window.__driveRequests.length;

            // Enable autosave toggle so wake flushes pending autosave, OR call runAutoSave online
            window.__setOnline(true);
            await window.__flushMicrotasks();
            await CloudSync.runAutoSave();
            await window.__flushMicrotasks();

            return {
                reqsWhileOffline,
                reqs: [...window.__driveRequests],
                linkedDirty: linked.data._isDirty,
                linkedModifiedTime: linked.data._cloudModifiedTime,
                remoteModifiedTime: window.__driveMock.remoteModifiedTime,
                localOnlyFileId: window.projects[1].data._cloudFileId || null,
            };
        });
        assert.equal(autosaveTest.reqsWhileOffline, 0);
        assert.equal(autosaveTest.reqs.length, 1, 'runAutoSave should upload only the linked dirty board in 1 PATCH');
        assert.equal(autosaveTest.reqs[0].method, 'PATCH');
        assert.equal(autosaveTest.linkedDirty, false);
        assert.equal(autosaveTest.linkedModifiedTime, autosaveTest.remoteModifiedTime);
        assert.equal(autosaveTest.localOnlyFileId, null, 'Local-only board must NOT be uploaded by runAutoSave');

        // 7. _reloadActiveProject handles real .mood ZIP blob cleanly via reloadCurrentProjectFromBlob
        const reloadTest = await page.evaluate(async () => {
            window.dispatchEvent(new Event('pointerdown'));
            await window.__flushMicrotasks();

            const zip = new window.JSZip();
            const folder = zip.folder('board_1');
            folder.file('data.json', JSON.stringify({
                items: [{ id: 999, type: 'text', text: 'Synced from Drive', x: 10, y: 10, width: 100, height: 40 }],
                globalImageCache: {},
                globalVideoCache: {},
            }));
            window.__driveMock.remoteBlob = await zip.generateAsync({ type: 'blob' });
            window.__driveMock.remoteModifiedTime = '2026-11-25T11:30:00.000Z';
            window.__driveMock.remoteVersion = '99';

            let reloadCalls = 0;
            const origReload = window.reloadCurrentProjectFromBlob;
            window.reloadCurrentProjectFromBlob = async (blob, targetId) => {
                reloadCalls++;
                return origReload(blob, targetId);
            };

            window.__driveRequests.length = 0;
            // Advance 120s to trigger next poll
            await window.__advanceTime(120_000);
            const linked = window.projects[0];
            for (let i = 0; i < 40 && linked.data._cloudVersion !== '99'; i++) {
                await window.__flushMicrotasks(4);
                await window.__nativeSleep(10);
            }
            window.reloadCurrentProjectFromBlob = origReload;

            return {
                reloadCalls,
                cloudVersion: linked.data._cloudVersion,
                cloudModifiedTime: linked.data._cloudModifiedTime,
                itemCount: linked.data.items?.length || 0,
            };
        });
        assert.equal(reloadTest.reloadCalls, 1, 'Remote change should invoke reloadCurrentProjectFromBlob without ZIP JSON.parse error');
        assert.equal(reloadTest.cloudVersion, '99');
        assert.equal(reloadTest.itemCount, 1);

        // 8. 429 backoff stops hammering
        const backoffTest = await page.evaluate(async () => {
            window.dispatchEvent(new Event('pointerdown'));
            await window.__flushMicrotasks();
            window.__driveRequests.length = 0;
            window.__driveMock.nextPollStatus = 429;
            window.__driveMock.nextPollRetryAfter = 240;

            await window.__advanceTime(120_000);
            const reqsAfter429 = window.__driveRequests.length;
            // Next check must respect Retry-After (240s), so advancing 120s more should do 0 calls
            await window.__advanceTime(120_000);
            const reqsBefore240 = window.__driveRequests.length;
            return { reqsAfter429, reqsBefore240 };
        });
        assert.equal(backoffTest.reqsAfter429, 1);
        assert.equal(backoffTest.reqsBefore240, 1, '429 Retry-After must delay next poll');

        // 9. Storage meter 5-min cache & picker delete without re-listing
        const cacheAndPickerTest = await page.evaluate(async () => {
            window.dispatchEvent(new Event('pointerdown'));
            await window.__flushMicrotasks();
            window.__driveRequests.length = 0;

            const btn = document.getElementById('cloud-login-btn');
            const storageEl = document.getElementById('cloud-menu-storage');
            btn.click(); // open menu 1
            for (let i = 0; i < 20 && storageEl.textContent.includes('Loading'); i++) {
                await window.__nativeSleep(5);
            }
            const reqsFirstOpen = window.__driveRequests.length;

            btn.click(); // close
            btn.click(); // open menu 2 within 5m
            await window.__nativeSleep(10);
            const reqsSecondOpen = window.__driveRequests.length;
            btn.click(); // close

            // Open picker and delete second item
            window.__driveRequests.length = 0;
            const openPromise = CloudSync.openFromDrive();
            await window.__flushMicrotasks();
            const reqsAfterList = window.__driveRequests.length;

            const delBtns = document.querySelectorAll('.cloud-picker-delete-btn');
            delBtns[1].click();
            await window.__flushMicrotasks();
            document.getElementById('cloud-delete-confirm-btn').click();
            await window.__flushMicrotasks();
            const reqsAfterDelete = window.__driveRequests.length;
            const remainingItems = document.querySelectorAll('.cloud-picker-item').length;

            document.getElementById('cloud-picker-cancel').click();
            await openPromise;

            return {
                reqsFirstOpen,
                reqsSecondOpen,
                reqsAfterList,
                reqsAfterDelete,
                remainingItems,
            };
        });
        assert.equal(cacheAndPickerTest.reqsFirstOpen, 2, 'First menu open fetches about + files');
        assert.equal(cacheAndPickerTest.reqsSecondOpen, 2, 'Second menu open within 5 min uses cache (0 extra requests)');
        assert.equal(cacheAndPickerTest.reqsAfterList, 1, 'openFromDrive lists files without redundant _ensureFolder');
        assert.equal(cacheAndPickerTest.reqsAfterDelete, 2, 'Deleting in picker makes only DELETE request, no re-list');
        assert.equal(cacheAndPickerTest.remainingItems, 1, 'Picker UI updates remaining items in memory');

        // 10. M-30 & M-01: buildProjectBlob serializes all 5 canvas settings and strips _cloud*/_isDirty metadata
        const blobAndModalCheck = await page.evaluate(async () => {
            const linked = window.projects[0];
            linked.data._cloudFileId = 'file-linked-1';
            linked.data._cloudModifiedTime = '2026-11-25T11:30:00.000Z';
            linked.data._cloudVersion = '99';
            linked.data._isDirty = true;

            // Update live canvas settings on active moodinfinite board so syncActiveMoodboard() + buildProjectBlob() capture them
            const prevSettings = { showGrid, snapToGrid, showDropShadow, gridSize, gridOpacity };
            showGrid = false;
            snapToGrid = false;
            showDropShadow = false;
            gridSize = 80;
            gridOpacity = 0.25;

            const blob = await CloudSync.buildProjectBlob(linked);
            const zip = await window.JSZip.loadAsync(blob);
            const dataKey = Object.keys(zip.files).find((k) => k.endsWith('data.json'));
            const exportedData = JSON.parse(await zip.file(dataKey).async('string'));
            const leakedKeys = Object.keys(exportedData).filter((k) => k.startsWith('_cloud') || k === '_isDirty' || k === '_needsMergeOrReload');

            // Restore canvas settings
            showGrid = prevSettings.showGrid;
            snapToGrid = prevSettings.snapToGrid;
            showDropShadow = prevSettings.showDropShadow;
            gridSize = prevSettings.gridSize;
            gridOpacity = prevSettings.gridOpacity;

            // M-15: Escape settles active CloudSync picker modal cleanly without hanging Promise
            const pickerPromise = CloudSync.openFromDrive();
            await window.__flushMicrotasks(6);
            const pickerEl = document.getElementById('cloud-picker-overlay');
            const overlayVisible = Boolean(pickerEl && pickerEl.open);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            const pickerSettled = await Promise.race([
                pickerPromise.then(() => true),
                window.__nativeSleep(500).then(() => false),
            ]);

            // 11. M4A Path C: Global Moodprompts Drive Sync, runAutoSave gating, and openFromDrive legacy moodprompt & moodprompts_global
            const syncBtnExists = Boolean(document.getElementById('cloud-menu-sync-moodprompts'));
            const mpStore = window.MoodpromptsManager.getStore();
            const mpGifId = 'mp_cloud_gif_1';
            window.globalImageCache[mpGifId] = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
            window.MoodpromptsManager.addCustomProvider('Drive Custom Model');
            const addedPrompt = window.MoodpromptsManager.addPrompt({
                title: 'Cloud Global Prompt',
                platform: 'midjourney',
                text: 'Hero in {{cloud_loc}}',
                image1Id: mpGifId,
                tags: ['cloud'],
            });
            mpStore.variables.cloud_loc = 'Atacama';
            mpStore.updatedAt = Date.now();

            const mpBlob = await CloudSync.buildMoodpromptsBlob();
            const mpZip = await window.JSZip.loadAsync(mpBlob);
            const mpDataEntry = Object.keys(mpZip.files).find((k) => k.endsWith('data.json'));
            const mpExported = JSON.parse(await mpZip.files[mpDataEntry].async('string'));
            const mpHasGifFile = Object.keys(mpZip.files).some((k) => k.endsWith(`images/${mpGifId}.gif`));

            window.__driveRequests.length = 0;
            const syncUploadRes = await CloudSync.syncMoodpromptsToDrive(false);
            await window.__flushMicrotasks();
            const syncReqs = [...window.__driveRequests];
            const uploadedMpMeta = window.__driveMock.lastUploadedMeta;
            const savedMpMetaInIdb = await window.MoodStorage.getMeta('moodprompts');

            // Clean runAutoSave skips moodprompts.mood
            window.projects[0].data._isDirty = false;
            window.projects[0].data._localModified = 0;
            window.__driveRequests.length = 0;
            await CloudSync.runAutoSave();
            await window.__flushMicrotasks();
            const cleanAutoSaveReqs = [...window.__driveRequests];

            // Dirty Moodprompts store triggers PATCH in runAutoSave
            mpStore.updatedAt = Date.now() + 5000;
            window.__driveRequests.length = 0;
            await CloudSync.runAutoSave();
            await window.__flushMicrotasks();
            const dirtyAutoSaveReqs = [...window.__driveRequests];

            // Path C openFromDrive on legacy moodprompt .mood file -> imports into global Moodprompts without adding tab or overwriting active board _cloudFileId
            const legacyMpZip = new window.JSZip();
            legacyMpZip.folder('legacy_mp').file('data.json', JSON.stringify({
                prompts: [
                    { id: 'drive_leg_1', title: 'Drive Legacy Prompt', platform: 'sora', mediaType: 'video', text: 'cinematic desert {{cloud_loc}}', tags: ['drive-leg'] },
                ],
                variables: { cloud_loc: 'Patagonia', drive_only_var: 'granite' },
            }));
            const legacyMpBlob = await legacyMpZip.generateAsync({ type: 'blob' });
            window.__driveMock.fileBlobs = {
                'file-legacy-mp': legacyMpBlob,
            };
            window.__driveMock.fileMeta = {
                'file-legacy-mp': {
                    id: 'file-legacy-mp',
                    name: 'LegacyPrompts.mood',
                    modifiedTime: '2026-12-01T10:00:00.000Z',
                    version: '1',
                    appProperties: { boardType: 'moodprompt' },
                },
            };
            window.__driveMock.filesList.push({
                id: 'file-legacy-mp',
                name: 'LegacyPrompts.mood',
                modifiedTime: '2026-12-01T10:00:00.000Z',
                createdTime: '2026-12-01T09:00:00.000Z',
                size: '512',
                appProperties: { boardType: 'moodprompt' },
            });

            const activeBeforeDriveImport = window.projects.find((p) => p.id === window.activeProjectId);
            const activeCloudIdBefore = activeBeforeDriveImport?.data?._cloudFileId || null;
            const tabsCountBefore = window.projects.length;

            const openLegacyPromise = CloudSync.openFromDrive();
            let legacyPickerItem = null;
            for (let i = 0; i < 60; i++) {
                const items = Array.from(document.querySelectorAll('#cloud-picker-list .cloud-picker-item'));
                legacyPickerItem = items.find((el) => el.textContent.includes('LegacyPrompts.mood')) || null;
                if (legacyPickerItem) break;
                await window.__flushMicrotasks(4);
                await window.__nativeSleep(10);
            }
            const legacyPickerHasLabel = Boolean(legacyPickerItem && legacyPickerItem.textContent.includes('Moodprompt (Legacy)'));
            if (legacyPickerItem) legacyPickerItem.click();
            const openLegacyRes = await openLegacyPromise;
            await window.__flushMicrotasks(6);

            const tabsCountAfter = window.projects.length;
            const hasMoodpromptTabAfter = window.projects.some((p) => p && p.type === 'moodprompt');
            const activeCloudIdAfter = activeBeforeDriveImport?.data?._cloudFileId || null;
            const mpAfterDriveImport = window.MoodpromptsManager.getStore();

            // M-04/M-38: Trigger persistent-session signOut so CloudSync calls POST /api/auth/logout with credentials: 'include' & X-Requested-With
            window.__authRequests.length = 0;
            localStorage.setItem('moodinfinite_cloud_session_hint', '1');
            CloudSync.signOut();
            await window.__flushMicrotasks(8);
            await window.__nativeSleep(40);
            const authReqs = [...window.__authRequests];

            return {
                showGrid: exportedData.showGrid,
                snapToGrid: exportedData.snapToGrid,
                showDropShadow: exportedData.showDropShadow,
                gridSize: exportedData.gridSize,
                gridOpacity: exportedData.gridOpacity,
                leakedKeys,
                overlayVisible,
                pickerSettled,
                authReqs,
                m4aCloud: {
                    syncBtnExists,
                    mpFormat: mpExported.format,
                    mpSchema: mpExported.schemaVersion,
                    mpHasGifFile,
                    addedPromptId: addedPrompt?.id || null,
                    syncUploadId: syncUploadRes?.id || null,
                    syncReqMethods: syncReqs.map((r) => r.method),
                    uploadedBoardType: uploadedMpMeta?.appProperties?.boardType || null,
                    savedStoreCloudId: savedMpMetaInIdb?._cloudFileId || null,
                    cleanAutoSaveCount: cleanAutoSaveReqs.length,
                    dirtyAutoSaveCount: dirtyAutoSaveReqs.length,
                    dirtyAutoSaveMethod: dirtyAutoSaveReqs[0]?.method || null,
                    dirtyAutoSaveUrl: dirtyAutoSaveReqs[0]?.url || '',
                    legacyPickerHasLabel,
                    importedToMoodprompts: Boolean(openLegacyRes?.importedToMoodprompts),
                    tabsCountBefore,
                    tabsCountAfter,
                    hasMoodpromptTabAfter,
                    activeCloudIdBefore,
                    activeCloudIdAfter,
                    importedLegacyTitlePresent: mpAfterDriveImport.prompts.some((p) => p.title === 'Drive Legacy Prompt'),
                    driveVarPresent: mpAfterDriveImport.variables.drive_only_var === 'granite',
                    conflictNamespacedVar: mpAfterDriveImport.variables.cloud_loc_legacyprompts === 'Patagonia',
                },
            };
        });
        assert.equal(blobAndModalCheck.showGrid, false, 'M-30: buildProjectBlob must preserve showGrid');
        assert.equal(blobAndModalCheck.snapToGrid, false, 'M-30: buildProjectBlob must preserve snapToGrid');
        assert.equal(blobAndModalCheck.showDropShadow, false, 'M-30: buildProjectBlob must preserve showDropShadow');
        assert.equal(blobAndModalCheck.gridSize, 80, 'M-30: buildProjectBlob must preserve gridSize');
        assert.equal(blobAndModalCheck.gridOpacity, 0.25, 'M-30: buildProjectBlob must preserve gridOpacity');
        assert.deepEqual(blobAndModalCheck.leakedKeys, [], `M-01/M-30: buildProjectBlob must strip _cloud*/_isDirty keys, leaked: ${blobAndModalCheck.leakedKeys.join(', ')}`);
        assert.equal(blobAndModalCheck.overlayVisible, true, 'Cloud picker overlay should open');
        assert.equal(blobAndModalCheck.pickerSettled, true, 'M-15: Escape must settle CloudSync modal Promise');
        assert.ok(
            blobAndModalCheck.authReqs.some((r) => r.url.includes('/api/auth/logout') && r.method === 'POST'),
            `Expected POST /api/auth/logout request, got: ${JSON.stringify(blobAndModalCheck.authReqs)}`
        );
        for (const req of blobAndModalCheck.authReqs) {
            assert.equal(req.credentials, 'include', `M-04: ${req.url} must use credentials: "include"`);
            if (req.method === 'POST') {
                assert.ok(req.headers['X-Requested-With'], `M-38: POST ${req.url} must include X-Requested-With`);
            }
        }

        const m4aC = blobAndModalCheck.m4aCloud;
        assert.equal(m4aC.syncBtnExists, true, '#cloud-menu-sync-moodprompts must exist in #cloud-user-menu');
        assert.equal(m4aC.mpFormat, 'moodprompts_global');
        assert.equal(m4aC.mpSchema, 2);
        assert.equal(m4aC.mpHasGifFile, true, 'buildMoodpromptsBlob must preserve lossless .gif in ZIP');
        assert.ok(m4aC.syncUploadId, 'syncMoodpromptsToDrive must return uploaded file id');
        assert.equal(m4aC.uploadedBoardType, 'moodprompts_global');
        assert.equal(m4aC.savedStoreCloudId, m4aC.syncUploadId, 'Moodprompts store must persist _cloudFileId in IDB');
        assert.equal(m4aC.cleanAutoSaveCount, 0, 'runAutoSave must skip clean moodprompts store');
        assert.equal(m4aC.dirtyAutoSaveCount, 1, 'runAutoSave must PATCH dirty moodprompts store');
        assert.equal(m4aC.dirtyAutoSaveMethod, 'PATCH');
        assert.ok(m4aC.dirtyAutoSaveUrl.includes(m4aC.syncUploadId));
        assert.equal(m4aC.legacyPickerHasLabel, true, 'Drive picker must label legacy moodprompt files as Moodprompt (Legacy)');
        assert.equal(m4aC.importedToMoodprompts, true, 'Path C openFromDrive must import legacy moodprompt file into global Moodprompts');
        assert.equal(m4aC.tabsCountAfter, m4aC.tabsCountBefore, 'Path C openFromDrive must NOT create a new board tab');
        assert.equal(m4aC.hasMoodpromptTabAfter, false, 'Path C must NOT introduce a moodprompt tab');
        assert.equal(m4aC.activeCloudIdAfter, m4aC.activeCloudIdBefore, 'M-01: openFromDrive legacy import must NOT overwrite active board _cloudFileId');
        assert.equal(m4aC.importedLegacyTitlePresent, true);
        assert.equal(m4aC.driveVarPresent, true);
        assert.equal(m4aC.conflictNamespacedVar, true, 'Conflicting Drive variable must namespace cleanly without overwriting Atacama');

        // 12. Automatic Bidirectional Moodprompts Drive Sync (auto-pull, debounced auto-push, UI-only no-op, smart merge, offline resume, account isolation)
        const ctx2 = await browser.createBrowserContext();
        try {
            const page2 = await setupCloudPage(ctx2, pageErrors);
            await page2.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await page2.waitForFunction(
                () => Boolean(window.CloudSync && window.__moodinfiniteBootReady === true && window.MoodpromptsManager && window.MoodStorage),
                { timeout: 15000 }
            );

            const autoSyncResult = await page2.evaluate(async () => {
                const waitForSyncIdle = async () => {
                    for (let i = 0; i < 80; i++) {
                        await window.__flushMicrotasks(4);
                        if (CloudSync.moodpromptsSyncState === 'synced' || CloudSync.moodpromptsSyncState === 'error') {
                            break;
                        }
                        await window.__nativeSleep(10);
                    }
                    await window.__flushMicrotasks(6);
                };

                const buildRemoteMpZip = async (payloadObj, extraGifId = null) => {
                    const zip = new window.JSZip();
                    const root = zip.folder('moodprompts');
                    if (extraGifId) {
                        const gifB64 = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
                        root.folder('images').file(`${extraGifId}.gif`, gifB64, { base64: true });
                        payloadObj.globalImageCache = { [extraGifId]: `images/${extraGifId}.gif` };
                    } else {
                        payloadObj.globalImageCache = {};
                    }
                    root.file('data.json', JSON.stringify(payloadObj));
                    return zip.generateAsync({ type: 'blob' });
                };

                window.__activateFakeClock();
                window.dispatchEvent(new Event('pointerdown'));

                // 12A. Seed remote Drive moodprompts.mood BEFORE sign-in -> auto-pull on sign-in without clicking sync
                const baseTs = Date.now() - 10_000;
                const seedBlob = await buildRemoteMpZip({
                    format: 'moodprompts_global',
                    schemaVersion: 2,
                    updatedAt: baseTs,
                    prompts: [
                        {
                            id: 'remote_p_1',
                            title: 'Remote Sunrise',
                            platform: 'custom_aurora_1',
                            platformLabel: 'AuroraGen',
                            mediaType: 'image',
                            text: 'sunrise over {{scene}}',
                            image1Id: 'mp_img_remote1',
                            updatedAt: baseTs,
                        },
                        {
                            id: 'remote_p_2',
                            title: 'Remote To Delete',
                            platform: 'midjourney',
                            mediaType: 'image',
                            text: 'delete me remotely',
                            updatedAt: baseTs,
                        },
                    ],
                    variables: { scene: 'Patagonia' },
                    variableMeta: { scene: { updatedAt: baseTs } },
                    customProviders: [
                        { id: 'custom_aurora_1', name: 'AuroraGen', category: 'custom', createdAt: baseTs - 5000 },
                    ],
                    deletedPrompts: {},
                    deletedCustomProviders: {},
                }, 'mp_img_remote1');

                const syncBtnEl = document.getElementById('mp-drive-sync-btn');
                const stateBeforeLogin = syncBtnEl?.dataset?.syncState || null;

                window.__driveMock.userEmail = 'david@example.com';
                window.__driveMock.trackCreatedMoodprompts = true;
                window.__driveMock.fileBlobs = { 'mp-remote-1': seedBlob };
                window.__driveMock.fileMeta = {
                    'mp-remote-1': {
                        id: 'mp-remote-1',
                        name: 'moodprompts.mood',
                        modifiedTime: '2026-12-10T10:00:00.000Z',
                        version: '1',
                        appProperties: { boardType: 'moodprompts_global' },
                    },
                };
                window.__driveMock.moodpromptsFiles = [window.__driveMock.fileMeta['mp-remote-1']];

                await CloudSync.signIn();
                await waitForSyncIdle();

                const store = window.MoodpromptsManager.getStore();
                const idbAfterPull = await window.MoodStorage.getMeta('moodprompts');
                const autoPullCheck = {
                    stateBeforeLogin,
                    stateAfterLogin: syncBtnEl?.dataset?.syncState || null,
                    promptIds: store.prompts.map((p) => p.id),
                    sceneVar: store.variables.scene,
                    hasCustomProvider: store.customProviders.some((cp) => cp.id === 'custom_aurora_1' && cp.name === 'AuroraGen'),
                    hasRemoteGifInCache: Boolean(window.globalImageCache['mp_img_remote1']),
                    idbCloudFileId: idbAfterPull?._cloudFileId || null,
                    idbAccountEmail: idbAfterPull?._cloudAccountEmail || null,
                    idbDirty: Boolean(idbAfterPull?._cloudDirty),
                };

                // 12B. UI-only actions trigger 0 uploads; content edit triggers debounced auto-push WITHOUT Autosave toggle enabled
                const autosaveToggleChecked = Boolean(document.getElementById('cloud-autosave-toggle')?.checked);
                window.__driveRequests.length = 0;
                window.MoodpromptsManager.open({ focus: false });
                document.getElementById('mp-collapse-all-btn')?.click();
                window.MoodpromptsManager.close({ restoreFocus: false });
                await window.__advanceTime(10_000);
                const uiOnlyDriveReqCount = window.__driveRequests.length;

                window.__driveRequests.length = 0;
                window.MoodpromptsManager.addPrompt({
                    id: 'local_p_3',
                    title: 'Local Unsynced',
                    text: 'neon alley',
                });
                const stateWhilePending = syncBtnEl?.dataset?.syncState || null;
                const dirtyWhilePending = Boolean(store._cloudDirty);

                await window.__advanceTime(4500);
                await waitForSyncIdle();

                const autoPushPatchReqs = window.__driveRequests.filter((r) => r.method === 'PATCH' && r.url.includes('mp-remote-1'));
                const idbAfterPush = await window.MoodStorage.getMeta('moodprompts');
                const pushedUnpacked = await window.unpackMoodpromptsBlob(window.__driveMock.fileBlobs['mp-remote-1']);
                const pushedIds = (pushedUnpacked?.data?.prompts || []).map((p) => p.id);

                // 12C. Background poll updates existing prompt in-place (no duplicate!), deletes tombstoned prompt, adds new remote prompt
                await window.__advanceTime(5000);
                const pollRemoteTs = Date.now() + 20_000;
                const pollRemoteBlob = await buildRemoteMpZip({
                    format: 'moodprompts_global',
                    schemaVersion: 2,
                    updatedAt: pollRemoteTs,
                    prompts: [
                        {
                            id: 'remote_p_1',
                            title: 'Remote Sunrise',
                            platform: 'custom_aurora_1',
                            platformLabel: 'AuroraGen',
                            mediaType: 'image',
                            text: 'sunrise over Andes',
                            image1Id: 'mp_img_remote1',
                            updatedAt: pollRemoteTs,
                        },
                        {
                            id: 'local_p_3',
                            title: 'Local Unsynced',
                            platform: 'midjourney',
                            mediaType: 'image',
                            text: 'neon alley',
                            updatedAt: baseTs,
                        },
                        {
                            id: 'remote_p_4',
                            title: 'Remote Poll Prompt',
                            platform: 'sora',
                            mediaType: 'video',
                            text: 'from another device',
                            updatedAt: pollRemoteTs,
                        },
                    ],
                    variables: { scene: 'Andes' },
                    variableMeta: { scene: { updatedAt: pollRemoteTs } },
                    customProviders: [
                        { id: 'custom_aurora_1', name: 'AuroraGen', category: 'custom', createdAt: baseTs - 5000 },
                    ],
                    deletedPrompts: { remote_p_2: pollRemoteTs },
                    deletedCustomProviders: {},
                }, 'mp_img_remote1');
                window.__driveMock.fileBlobs['mp-remote-1'] = pollRemoteBlob;
                window.__driveMock.fileMeta['mp-remote-1'].modifiedTime = '2026-12-10T12:00:00.000Z';
                window.__driveMock.fileMeta['mp-remote-1'].version = '9';

                // Advance 120s poll interval (keep user active first so idle doesn't trigger before 120s)
                window.dispatchEvent(new Event('pointerdown'));
                await window.__advanceTime(120_000);
                await waitForSyncIdle();

                const pollCheck = {
                    promptIds: store.prompts.map((p) => p.id),
                    remoteP1Count: store.prompts.filter((p) => p.id === 'remote_p_1').length,
                    remoteP1Text: store.prompts.find((p) => p.id === 'remote_p_1')?.text || '',
                    hasDeletedP2: store.prompts.some((p) => p.id === 'remote_p_2'),
                    hasRemoteP4: store.prompts.some((p) => p.id === 'remote_p_4'),
                    sceneVar: store.variables.scene,
                };

                // 12D. Offline queue + concurrent edit version preservation + online resume flush
                await window.__advanceTime(5000);
                window.__setOnline(false);
                await window.__flushMicrotasks();

                window.__driveRequests.length = 0;
                const localConflictTs = Date.now() + 5000;
                const p4Local = store.prompts.find((p) => p.id === 'remote_p_4');
                p4Local.text = 'local offline edit on p4';
                p4Local.updatedAt = localConflictTs;
                await window.MoodStorage.saveMoodpromptsStore(false);
                window.MoodpromptsManager.addPrompt({
                    id: 'offline_p_5',
                    title: 'Offline Created Prompt',
                    text: 'created without internet',
                });
                const stateWhileOffline = syncBtnEl?.dataset?.syncState || null;
                const reqsWhileOffline = window.__driveRequests.length;

                // Meanwhile remote edited remote_p_4 with a newer timestamp
                const conflictRemoteTs = localConflictTs + 15_000;
                const conflictRemoteBlob = await buildRemoteMpZip({
                    format: 'moodprompts_global',
                    schemaVersion: 2,
                    updatedAt: conflictRemoteTs,
                    prompts: [
                        {
                            id: 'remote_p_1',
                            title: 'Remote Sunrise',
                            platform: 'custom_aurora_1',
                            platformLabel: 'AuroraGen',
                            mediaType: 'image',
                            text: 'sunrise over Andes',
                            image1Id: 'mp_img_remote1',
                            updatedAt: pollRemoteTs,
                        },
                        {
                            id: 'local_p_3',
                            title: 'Local Unsynced',
                            platform: 'midjourney',
                            mediaType: 'image',
                            text: 'neon alley',
                            updatedAt: baseTs,
                        },
                        {
                            id: 'remote_p_4',
                            title: 'Remote Poll Prompt',
                            platform: 'sora',
                            mediaType: 'video',
                            text: 'remote winning edit on p4',
                            updatedAt: conflictRemoteTs,
                        },
                    ],
                    variables: { scene: 'Andes' },
                    variableMeta: { scene: { updatedAt: pollRemoteTs } },
                    customProviders: [
                        { id: 'custom_aurora_1', name: 'AuroraGen', category: 'custom', createdAt: baseTs - 5000 },
                    ],
                    deletedPrompts: { remote_p_2: pollRemoteTs },
                    deletedCustomProviders: {},
                }, 'mp_img_remote1');
                window.__driveMock.fileBlobs['mp-remote-1'] = conflictRemoteBlob;
                window.__driveMock.fileMeta['mp-remote-1'].modifiedTime = '2026-12-10T13:00:00.000Z';
                window.__driveMock.fileMeta['mp-remote-1'].version = '10';

                // Come back online -> resume flushes offline queue & preserves concurrent losing text in versions
                window.__setOnline(true);
                await waitForSyncIdle();

                const p4Merged = store.prompts.find((p) => p.id === 'remote_p_4');
                const resumedUploaded = await window.unpackMoodpromptsBlob(window.__driveMock.fileBlobs['mp-remote-1']);
                const resumeCheck = {
                    stateWhileOffline,
                    reqsWhileOffline,
                    stateAfterOnline: syncBtnEl?.dataset?.syncState || null,
                    p4WinningText: p4Merged?.text || '',
                    p4ConflictVersionPreserved: Boolean(p4Merged?.versions?.some((v) => v.text === 'local offline edit on p4')),
                    offlineP5Local: store.prompts.some((p) => p.id === 'offline_p_5'),
                    offlineP5PushedToDrive: Boolean(resumedUploaded?.data?.prompts?.some((p) => p.id === 'offline_p_5')),
                    dirtyAfterResume: Boolean(store._cloudDirty),
                };

                // 12E. Account switch isolation: switching to second@example.com clears stale mp-remote-1 and creates/syncs cleanly
                CloudSync.signOut();
                await window.__flushMicrotasks();
                window.__driveMock.userEmail = 'second@example.com';
                window.__driveMock.moodpromptsFiles = [];
                window.__driveRequests.length = 0;

                await CloudSync.signIn();
                await waitForSyncIdle();

                const idbSecondAccount = await window.MoodStorage.getMeta('moodprompts');
                const accountIsolationCheck = {
                    newEmail: idbSecondAccount?._cloudAccountEmail || null,
                    newFileId: idbSecondAccount?._cloudFileId || null,
                    notOldFileId: Boolean(idbSecondAccount?._cloudFileId && idbSecondAccount._cloudFileId !== 'mp-remote-1'),
                    promptCountPreserved: store.prompts.length,
                };

                return {
                    autoPullCheck,
                    autosaveToggleChecked,
                    uiOnlyDriveReqCount,
                    stateWhilePending,
                    dirtyWhilePending,
                    autoPushPatchCount: autoPushPatchReqs.length,
                    pushedIds,
                    idbDirtyAfterPush: Boolean(idbAfterPush?._cloudDirty),
                    idbSavedAtAfterPush: Number(idbAfterPush?._cloudSavedAt) || 0,
                    pollCheck,
                    resumeCheck,
                    accountIsolationCheck,
                };
            });

            assert.equal(autoSyncResult.autoPullCheck.stateBeforeLogin, 'signed-out');
            assert.equal(autoSyncResult.autoPullCheck.stateAfterLogin, 'synced');
            assert.deepEqual(autoSyncResult.autoPullCheck.promptIds, ['remote_p_1', 'remote_p_2']);
            assert.equal(autoSyncResult.autoPullCheck.sceneVar, 'Patagonia');
            assert.equal(autoSyncResult.autoPullCheck.hasCustomProvider, true);
            assert.equal(autoSyncResult.autoPullCheck.hasRemoteGifInCache, true);
            assert.equal(autoSyncResult.autoPullCheck.idbCloudFileId, 'mp-remote-1');
            assert.equal(autoSyncResult.autoPullCheck.idbAccountEmail, 'david@example.com');
            assert.equal(autoSyncResult.autoPullCheck.idbDirty, false);

            assert.equal(autoSyncResult.autosaveToggleChecked, false, 'Global board autosave toggle starts disabled');
            assert.equal(autoSyncResult.uiOnlyDriveReqCount, 0, 'UI-only actions must trigger 0 Drive requests');
            assert.equal(autoSyncResult.stateWhilePending, 'pending');
            assert.equal(autoSyncResult.dirtyWhilePending, true);
            assert.equal(autoSyncResult.autoPushPatchCount, 1, 'Content edit must auto-push in 1 PATCH after debounce');
            assert.deepEqual(autoSyncResult.pushedIds, ['remote_p_1', 'remote_p_2', 'local_p_3']);
            assert.equal(autoSyncResult.idbDirtyAfterPush, false);
            assert.ok(autoSyncResult.idbSavedAtAfterPush > 0);

            assert.equal(autoSyncResult.pollCheck.remoteP1Count, 1, 'Existing prompt must update in-place without duplication');
            assert.equal(autoSyncResult.pollCheck.remoteP1Text, 'sunrise over Andes');
            assert.equal(autoSyncResult.pollCheck.hasDeletedP2, false, 'Remote tombstone must propagate deletion locally');
            assert.equal(autoSyncResult.pollCheck.hasRemoteP4, true);
            assert.equal(autoSyncResult.pollCheck.sceneVar, 'Andes');

            assert.equal(autoSyncResult.resumeCheck.stateWhileOffline, 'offline');
            assert.equal(autoSyncResult.resumeCheck.reqsWhileOffline, 0);
            assert.equal(autoSyncResult.resumeCheck.stateAfterOnline, 'synced');
            assert.equal(autoSyncResult.resumeCheck.p4WinningText, 'remote winning edit on p4');
            assert.equal(autoSyncResult.resumeCheck.p4ConflictVersionPreserved, true, 'Concurrent offline edit must be preserved in prompt.versions');
            assert.equal(autoSyncResult.resumeCheck.offlineP5Local, true);
            assert.equal(autoSyncResult.resumeCheck.offlineP5PushedToDrive, true);
            assert.equal(autoSyncResult.resumeCheck.dirtyAfterResume, false);

            assert.equal(autoSyncResult.accountIsolationCheck.newEmail, 'second@example.com');
            assert.equal(autoSyncResult.accountIsolationCheck.notOldFileId, true, 'Switching accounts must isolate Drive file ID per account');
            assert.ok(autoSyncResult.accountIsolationCheck.promptCountPreserved >= 4);
        } finally {
            await ctx2.close();
        }

        // 13. Project Bundle (.moodbundle) Drive listing, saving, indicator, autosave, rename, reload & genMeta option
        const ctx3 = await browser.createBrowserContext();
        try {
            const page3 = await setupCloudPage(ctx3, pageErrors);
            await page3.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await page3.waitForFunction(
                () => Boolean(
                    window.CloudSync
                    && window.__moodinfiniteBootReady === true
                    && window.createProjectGroup
                    && window.addBoardToProjectGroup
                    && window.switchTab
                    && window.MoodStorage
                    && window.reloadProjectGroupFromBlob
                ),
                { timeout: 15000 }
            );

            const bundleTestResult = await page3.evaluate(async () => {
                const waitForCondition = async (fn, maxRounds = 120) => {
                    for (let i = 0; i < maxRounds; i++) {
                        await window.__flushMicrotasks(4);
                        if (fn()) return true;
                        await window.__nativeSleep(10);
                    }
                    return false;
                };

                // Wrap window.fetch to inspect bundle uploads, renames, and list queries without affecting earlier suites
                const baseFetch = window.fetch.bind(window);
                const captured = {
                    listUrls: [],
                    uploads: [],
                    patches: [],
                    renames: [],
                    metadataUpdates: [],
                };
                window.fetch = async (url, opts = {}) => {
                    const u = String(url);
                    const method = opts.method || 'GET';
                    if (u.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
                        captured.listUrls.push(decodeURIComponent(u));
                    }
                    if (u.includes('/upload/drive/v3/files') && method === 'POST' && opts.body instanceof FormData) {
                        const metaPart = opts.body.get('metadata');
                        const filePart = opts.body.get('file');
                        let meta = null;
                        if (metaPart && typeof metaPart.text === 'function') {
                            try { meta = JSON.parse(await metaPart.text()); } catch (_) {}
                        }
                        const res = await baseFetch(url, opts);
                        const cloneJson = await res.clone().json().catch(() => ({}));
                        if (filePart && cloneJson?.id) {
                            if (!window.__driveMock.fileBlobs) window.__driveMock.fileBlobs = {};
                            window.__driveMock.fileBlobs[cloneJson.id] = filePart;
                        }
                        captured.uploads.push({ id: cloneJson?.id || null, meta, file: filePart });
                        return res;
                    }
                    if (u.includes('/upload/drive/v3/files/') && method === 'PATCH') {
                        const fileId = u.split('/files/')[1].split('?')[0];
                        if (opts.body instanceof Blob) {
                            if (!window.__driveMock.fileBlobs) window.__driveMock.fileBlobs = {};
                            window.__driveMock.fileBlobs[fileId] = opts.body;
                        }
                        captured.patches.push({ fileId, url: u, file: opts.body });
                    }
                    if (u.includes('/drive/v3/files/') && !u.includes('/upload/') && method === 'PATCH') {
                        const fileId = decodeURIComponent(u.split('/files/')[1].split('?')[0]);
                        let payload = null;
                        if (typeof opts.body === 'string') {
                            try { payload = JSON.parse(opts.body); } catch (_) {}
                        }
                        if (payload && typeof payload.name === 'string') {
                            captured.renames.push({ fileId, name: payload.name });
                        }
                        if (payload && payload.appProperties) {
                            captured.metadataUpdates.push({ fileId, appProperties: payload.appProperties });
                        }
                        return new Response(JSON.stringify({ id: fileId, ...payload }), {
                            status: 200,
                            headers: { 'Content-Type': 'application/json' },
                        });
                    }
                    return baseFetch(url, opts);
                };

                window.__activateFakeClock();
                window.dispatchEvent(new Event('pointerdown'));
                await CloudSync.signIn();
                await window.__flushMicrotasks();

                // 13A. listFiles query includes .moodbundle and pageSize=1000; picker infers Project label when appProperties is null
                const sampleBundleBlob = await (async () => {
                    const z = new window.JSZip();
                    z.file('bundle.json', JSON.stringify({
                        format: 'moodbundle',
                        schemaVersion: 1,
                        projectGroup: { id: 'pg_remote_src', name: 'ANIMO - DADDL', color: 'amber' },
                        boards: [
                            { id: 'rm_b1', type: 'moodinfinite', name: 'Ref Board', path: 'boards/rm_b1/data.json', order: 0, pinned: false },
                            { id: 'rm_b2', type: 'storyflow', name: 'Storyboard', path: 'boards/rm_b2/data.json', order: 1, pinned: false },
                        ],
                        media: { images: {}, videos: {}, files: {} },
                    }));
                    z.file('boards/rm_b1/data.json', JSON.stringify({ items: [] }));
                    z.file('boards/rm_b2/data.json', JSON.stringify({ frames: [] }));
                    return z.generateAsync({ type: 'blob' });
                })();

                window.__driveMock.filesList = [
                    {
                        id: 'bundle-drive-nullprops',
                        name: 'ANIMO - DADDL.moodbundle',
                        modifiedTime: '2026-12-29T15:44:51.641Z',
                        createdTime: '2026-12-29T15:42:34.146Z',
                        size: '10966193',
                        appProperties: null,
                    },
                ];
                window.__driveMock.fileBlobs = { 'bundle-drive-nullprops': sampleBundleBlob };
                window.__driveMock.fileMeta = {
                    'bundle-drive-nullprops': {
                        id: 'bundle-drive-nullprops',
                        name: 'ANIMO - DADDL.moodbundle',
                        modifiedTime: '2026-12-29T15:44:51.641Z',
                        version: '1',
                        appProperties: null,
                    },
                };

                captured.listUrls.length = 0;
                const openCheckPromise = CloudSync.openFromDrive();
                await window.__flushMicrotasks(8);
                const firstListUrl = captured.listUrls[0] || '';
                const pickerItemMetaText = document.querySelector('.cloud-picker-item .cloud-picker-meta')?.textContent || '';
                const pickerItemIcon = document.querySelector('.cloud-picker-item .cloud-picker-icon')?.getAttribute('icon') || '';
                // Select the .moodbundle item to test 13D (openFromDrive imports bundle, links _cloudBundleFileId, sets .synced)
                document.querySelector('.cloud-picker-item')?.click();
                const openResult = await openCheckPromise;
                await window.__flushMicrotasks(8);

                const importedGroup = openResult?.group || null;
                const importedIndicatorSynced = document.getElementById('cloud-sync-indicator')?.classList.contains('synced') || false;
                const importedBoardTypePatch = captured.metadataUpdates.find((m) => m.fileId === 'bundle-drive-nullprops')?.appProperties?.boardType || null;

                // Clear mock Drive listing so subsequent new uploads don't falsely collide with ANIMO - DADDL.moodbundle
                window.__driveMock.filesList = [];

                // 13B. Create ungrouped tab + 2-board project group, verify menu labels, save project vs save single board
                const ungroupedBoard = window.createNewProject('moodinfinite', { name: 'Loose Board', activate: true });
                await window.__flushMicrotasks(4);

                document.getElementById('cloud-login-btn')?.click();
                await window.__flushMicrotasks(4);
                const ungroupedMenuSaveText = document.getElementById('cloud-menu-save')?.textContent?.trim() || '';
                const ungroupedBoardBtnHidden = Boolean(document.getElementById('cloud-menu-save-board')?.hidden);
                document.getElementById('cloud-login-btn')?.click();

                const grp = window.createProjectGroup({ name: 'Campaign Alpha', color: 'cobalt', wrapCurrent: false });
                const grpBoard1 = window.getBoardsInGroup(grp.id)[0];
                grpBoard1.name = 'Alpha Moodboard';
                grpBoard1.data.items = [
                    {
                        id: 'img_meta_1',
                        type: 'text',
                        text: 'Hero',
                        x: 0,
                        y: 0,
                        width: 120,
                        height: 60,
                        genMeta: { prompt: 'secret ai prompt', seed: 42 },
                    },
                ];
                const grpBoard2 = window.addBoardToProjectGroup(grp.id, 'storyflow');
                grpBoard2.name = 'Alpha Storyboard';

                window.switchTab(grpBoard1.id, { force: true });
                await window.__flushMicrotasks(6);

                document.getElementById('cloud-login-btn')?.click();
                await window.__flushMicrotasks(4);
                const groupedMenuSaveText = document.getElementById('cloud-menu-save')?.textContent?.trim() || '';
                const groupedBoardBtnHidden = Boolean(document.getElementById('cloud-menu-save-board')?.hidden);
                const groupedBoardBtnText = document.getElementById('cloud-menu-save-board')?.textContent?.trim() || '';

                // Click #cloud-menu-save -> saves .moodbundle
                captured.uploads.length = 0;
                document.getElementById('cloud-menu-save')?.click();
                await waitForCondition(() => Boolean(grp._cloudBundleFileId && captured.uploads.length >= 1));
                await window.__flushMicrotasks(6);

                const bundleUpload = captured.uploads[0];
                const savedGroupIdb = (await window.MoodStorage.getMeta('project_groups'))?.find((g) => g.id === grp.id) || null;
                const syncDotExists = Boolean(document.querySelector(`.tab-group[data-group-id="${CSS.escape(grp.id)}"] .tab-group-sync-dot`));
                const indicatorAfterTab1Save = document.getElementById('cloud-sync-indicator')?.classList.contains('synced') || false;

                // Switch to second tab inside the same group -> indicator stays .synced
                window.switchTab(grpBoard2.id, { force: true });
                await window.__flushMicrotasks(4);
                const indicatorOnTab2 = document.getElementById('cloud-sync-indicator')?.classList.contains('synced') || false;

                // Click #cloud-menu-save-board -> saves ONLY single .mood board
                captured.uploads.length = 0;
                document.getElementById('cloud-login-btn')?.click();
                await window.__flushMicrotasks(2);
                document.getElementById('cloud-menu-save-board')?.click();
                await waitForCondition(() => captured.uploads.length >= 1);
                await window.__flushMicrotasks(4);
                const singleBoardUploadName = captured.uploads[0]?.meta?.name || '';
                const singleBoardUploadType = captured.uploads[0]?.meta?.appProperties?.boardType || '';

                // Switch back to ungrouped board -> menu reverts
                window.switchTab(ungroupedBoard.id, { force: true });
                await window.__flushMicrotasks(4);
                const revertedMenuSaveText = document.getElementById('cloud-menu-save')?.textContent?.trim() || '';
                const revertedBoardBtnHidden = Boolean(document.getElementById('cloud-menu-save-board')?.hidden);

                // 13C. runAutoSave: 0 uploads when clean, 1 PATCH + rename when board edited & group renamed
                window.switchTab(grpBoard1.id, { force: true });
                await window.__flushMicrotasks(4);
                captured.patches.length = 0;
                captured.renames.length = 0;
                await CloudSync.runAutoSave();
                const cleanAutosavePatches = captured.patches.length;

                // Rename group & mark dirty via official API
                window.renameProjectGroup(grp.id, 'Campaign Beta');
                await window.__advanceTime(100);
                await CloudSync.runAutoSave();
                await window.__flushMicrotasks(6);
                const dirtyAutosavePatches = captured.patches.filter((p) => p.fileId === grp._cloudBundleFileId).length;
                const renamedDriveName = captured.renames.find((r) => r.fileId === grp._cloudBundleFileId)?.name || '';

                // 13E. Remote-change poll calls reloadProjectGroupFromBlob in-place when clean, or sets remote-change when dirty
                window.__driveMock.fileMeta[grp._cloudBundleFileId] = {
                    id: grp._cloudBundleFileId,
                    name: 'Campaign Beta.moodbundle',
                    modifiedTime: '2026-12-29T18:00:00.000Z',
                    version: '55',
                };
                const remoteBundleBlob = await (async () => {
                    const z = new window.JSZip();
                    z.file('bundle.json', JSON.stringify({
                        format: 'moodbundle',
                        schemaVersion: 1,
                        projectGroup: { id: grp.id, name: 'Campaign Beta', color: 'emerald' },
                        boards: [
                            { id: 'remote_b1', type: 'moodinfinite', name: 'Remote Reloaded', path: 'boards/remote_b1/data.json', order: 0, pinned: false },
                        ],
                        media: { images: {}, videos: {}, files: {} },
                    }));
                    z.file('boards/remote_b1/data.json', JSON.stringify({ items: [{ id: 'n1', type: 'text', text: 'From Remote', x: 5, y: 5, width: 80, height: 40 }] }));
                    return z.generateAsync({ type: 'blob' });
                })();
                window.__driveMock.fileBlobs[grp._cloudBundleFileId] = remoteBundleBlob;

                let reloadBundleCalls = 0;
                const origReloadBundle = window.reloadProjectGroupFromBlob;
                window.reloadProjectGroupFromBlob = async (blob, gid) => {
                    reloadBundleCalls++;
                    return origReloadBundle(blob, gid);
                };
                window.dispatchEvent(new Event('pointerdown'));
                await window.__advanceTime(120_000);
                await waitForCondition(() => reloadBundleCalls >= 1 && grp._cloudBundleVersion === '55');
                window.reloadProjectGroupFromBlob = origReloadBundle;
                const reloadedBoardNames = window.getBoardsInGroup(grp.id).map((b) => b.name);

                // Now mark dirty and simulate another remote change -> remote-change status without auto-reload
                grp._bundleDirty = true;
                window.__driveMock.fileMeta[grp._cloudBundleFileId].modifiedTime = '2026-12-29T19:00:00.000Z';
                window.__driveMock.fileMeta[grp._cloudBundleFileId].version = '56';
                window.dispatchEvent(new Event('pointerdown'));
                await window.__advanceTime(180_000);
                await waitForCondition(() => Boolean(grp._needsMergeOrReload));
                const dirtyRemoteIndicator = document.getElementById('cloud-sync-indicator')?.classList.contains('remote-change') || false;

                // 13F. Group context menu "Sync Project Bundle to Drive" respects #group-menu-bundle-genmeta unchecked
                grp._needsMergeOrReload = false;
                const freshGenBoard = window.getBoardsInGroup(grp.id)[0];
                freshGenBoard.data.items = [
                    {
                        id: 'img_meta_2',
                        type: 'text',
                        text: 'With Meta',
                        x: 0,
                        y: 0,
                        width: 120,
                        height: 60,
                        genMeta: { prompt: 'must be stripped', seed: 99 },
                    },
                ];
                window.switchTab(freshGenBoard.id, { force: true });
                await window.__flushMicrotasks(4);

                captured.patches.length = 0;
                const menuBtn = document.querySelector(`.tab-group[data-group-id="${CSS.escape(grp.id)}"] .tab-group-menu-btn`);
                menuBtn?.click();
                await window.__flushMicrotasks(4);
                const genMetaCheckbox = document.getElementById('group-menu-bundle-genmeta');
                if (genMetaCheckbox) genMetaCheckbox.checked = false;
                document.querySelector('#project-group-context-menu [data-group-action="sync-drive"]')?.click();
                await waitForCondition(() => captured.patches.length >= 1);
                await window.__flushMicrotasks(6);

                let strippedGenMeta = false;
                const lastGenPatch = captured.patches[captured.patches.length - 1];
                if (lastGenPatch?.file) {
                    const patchZip = await window.JSZip.loadAsync(lastGenPatch.file);
                    const bKey = Object.keys(patchZip.files).find((k) => k.startsWith('boards/') && k.endsWith('/data.json'));
                    if (bKey) {
                        const bJson = JSON.parse(await patchZip.file(bKey).async('string'));
                        const item = (bJson.items || []).find((it) => it.id === 'img_meta_2');
                        strippedGenMeta = Boolean(item && !item.genMeta);
                    }
                }

                return {
                    firstListUrl,
                    pickerItemMetaText,
                    pickerItemIcon,
                    importedGroupName: importedGroup?.name || '',
                    importedGroupCloudId: importedGroup?._cloudBundleFileId || null,
                    importedIndicatorSynced,
                    importedBoardTypePatch,
                    ungroupedMenuSaveText,
                    ungroupedBoardBtnHidden,
                    groupedMenuSaveText,
                    groupedBoardBtnHidden,
                    groupedBoardBtnText,
                    bundleUploadName: bundleUpload?.meta?.name || '',
                    bundleUploadType: bundleUpload?.meta?.appProperties?.boardType || '',
                    savedGroupCloudId: savedGroupIdb?._cloudBundleFileId || null,
                    syncDotExists,
                    indicatorAfterTab1Save,
                    indicatorOnTab2,
                    singleBoardUploadName,
                    singleBoardUploadType,
                    revertedMenuSaveText,
                    revertedBoardBtnHidden,
                    cleanAutosavePatches,
                    dirtyAutosavePatches,
                    renamedDriveName,
                    reloadBundleCalls,
                    reloadedBoardNames,
                    dirtyRemoteIndicator,
                    strippedGenMeta,
                };
            });

            assert.ok(bundleTestResult.firstListUrl.includes("name contains '.moodbundle'"), `listFiles must query .moodbundle, got: ${bundleTestResult.firstListUrl}`);
            assert.ok(bundleTestResult.firstListUrl.includes('pageSize=1000'), `listFiles must include pageSize=1000, got: ${bundleTestResult.firstListUrl}`);
            assert.ok(bundleTestResult.pickerItemMetaText.includes('Project'), `Picker must label .moodbundle as Project even with null appProperties, got: ${bundleTestResult.pickerItemMetaText}`);
            assert.equal(bundleTestResult.pickerItemIcon, 'lucide:folder-kanban');
            assert.equal(bundleTestResult.importedGroupName, 'ANIMO - DADDL');
            assert.equal(bundleTestResult.importedGroupCloudId, 'bundle-drive-nullprops');
            assert.equal(bundleTestResult.importedIndicatorSynced, true);
            assert.equal(bundleTestResult.importedBoardTypePatch, 'moodbundle');

            assert.equal(bundleTestResult.ungroupedMenuSaveText, 'Save to Drive');
            assert.equal(bundleTestResult.ungroupedBoardBtnHidden, true);
            assert.equal(bundleTestResult.groupedMenuSaveText, 'Save Project to Drive');
            assert.equal(bundleTestResult.groupedBoardBtnHidden, false);
            assert.equal(bundleTestResult.groupedBoardBtnText, 'Save Current Board Only');

            assert.equal(bundleTestResult.bundleUploadName, 'Campaign Alpha.moodbundle');
            assert.equal(bundleTestResult.bundleUploadType, 'moodbundle');
            assert.ok(bundleTestResult.savedGroupCloudId, 'project_groups IDB record must persist _cloudBundleFileId');
            assert.equal(bundleTestResult.syncDotExists, true);
            assert.equal(bundleTestResult.indicatorAfterTab1Save, true);
            assert.equal(bundleTestResult.indicatorOnTab2, true, 'Switching to second tab inside synced group must keep indicator synced');

            assert.equal(bundleTestResult.singleBoardUploadName, 'Alpha Storyboard.mood');
            assert.equal(bundleTestResult.singleBoardUploadType, 'storyflow');
            assert.equal(bundleTestResult.revertedMenuSaveText, 'Save to Drive');
            assert.equal(bundleTestResult.revertedBoardBtnHidden, true);

            assert.equal(bundleTestResult.cleanAutosavePatches, 0, 'Clean synced bundle must not trigger autosave PATCH');
            assert.equal(bundleTestResult.dirtyAutosavePatches, 1, 'Renamed/dirty synced bundle must PATCH once in runAutoSave');
            assert.equal(bundleTestResult.renamedDriveName, 'Campaign Beta.moodbundle');

            assert.equal(bundleTestResult.reloadBundleCalls, 1, 'Remote change on clean bundle must call reloadProjectGroupFromBlob');
            assert.deepEqual(bundleTestResult.reloadedBoardNames, ['Remote Reloaded']);
            assert.equal(bundleTestResult.dirtyRemoteIndicator, true, 'Remote change on dirty bundle must show remote-change state');
            assert.equal(bundleTestResult.strippedGenMeta, true, 'Unchecked #group-menu-bundle-genmeta must strip genMeta on Drive bundle sync');
        } finally {
            await ctx3.close();
        }

        assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
        console.log('All CloudSync optimization & smart suspension tests passed.');
    } finally {
        if (browser) await browser.close();
        server.child.kill('SIGTERM');
    }
}

runTests().catch((err) => {
    console.error(err);
    process.exit(1);
});
