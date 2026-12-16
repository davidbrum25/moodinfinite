/**
 * Realistic Stress Performance Benchmark for MoodInfinite.
 *
 * Usage:
 *   node tests/perf-stress.mjs                 # Run and compare against baseline if present
 *   node tests/perf-stress.mjs --save-baseline # Save measured results to tests/fixtures/perf-stress-baseline.json
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';
import { measureHotPath } from './hotpath.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = path.join(ROOT, 'tests', 'fixtures', 'perf-stress-baseline.json');
const SAVE_BASELINE = process.argv.includes('--save-baseline');

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

function startServer(port) {
    const child = spawn('node', ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    return { child, getLog: () => log };
}

async function waitForServer(port) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            if (res.ok) return;
        } catch {
            // retry
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Server did not start on port ${port}`);
}

function summarizeDurations(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const n = sorted.length || 1;
    const sum = sorted.reduce((a, b) => a + b, 0);
    const avgMs = sum / n;
    const p50Ms = sorted[Math.min(n - 1, Math.floor(n * 0.5))];
    const p95Ms = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
    const maxMs = sorted[n - 1] || 0;
    const estFps = avgMs > 0 ? Math.min(240, 1000 / avgMs) : 0;
    const r2 = (v) => Math.round(v * 100) / 100;
    return {
        samples: sorted.length,
        avgMs: r2(avgMs),
        p50Ms: r2(p50Ms),
        p95Ms: r2(p95Ms),
        maxMs: r2(maxMs),
        estFps: r2(estFps),
    };
}

async function runBenchmark() {
    const port = await findFreePort();
    const { child, getLog } = startServer(port);

    const mp4Buf = readFileSync(path.join(ROOT, '_media', 'app_showcase_0.6.5.mp4'));
    const mediaServer = http.createServer((_req, res) => {
        res.writeHead(200, {
            'Content-Type': 'video/mp4',
            'Content-Length': mp4Buf.length,
            'Access-Control-Allow-Origin': '*',
        });
        res.end(mp4Buf);
    });
    await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
    const mediaPort = mediaServer.address().port;
    const videoUrl = `http://127.0.0.1:${mediaPort}/stress.mp4`;

    let browser;
    try {
        await waitForServer(port);
        browser = await puppeteer.launch({
            executablePath: getChromeExecutable(),
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-dev-shm-usage',
                '--enable-precise-memory-info',
                '--autoplay-policy=no-user-gesture-required',
            ],
        });

        const page = await browser.newPage();
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));

        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(
            () => window.projects && window.projects.length > 0 && typeof window.draw === 'function' && window.MoodtoneNodeManager && window.ComfyGenNodeManager,
            { timeout: 15000 }
        );

        const setupStats = await page.evaluate(async (vidUrl) => {
            const tStart = performance.now();
            window.createNewProject('moodinfinite');
            const canvas = document.getElementById('moodboard-canvas');
            window.resizeCanvas();
            window.cameraZoom = 0.6;
            window.cameraOffset = { x: 200, y: 150 };
            window.showGrid = true;
            window.showDropShadow = true;
            window.items.length = 0;

            // 1. Generate 40 distinct 2048x1536 images via real processFiles() pipeline
            const off = document.createElement('canvas');
            off.width = 2048;
            off.height = 1536;
            const octx = off.getContext('2d');
            const imgFiles = [];
            for (let i = 0; i < 40; i++) {
                octx.fillStyle = `hsl(${(i * 37) % 360}, 45%, 22%)`;
                octx.fillRect(0, 0, 2048, 1536);
                octx.fillStyle = `hsl(${(i * 37 + 120) % 360}, 65%, 58%)`;
                octx.fillRect(120 + (i % 5) * 200, 120 + Math.floor(i / 8) * 150, 620, 420);
                octx.fillStyle = '#F4F1EA';
                octx.font = 'bold 72px sans-serif';
                octx.fillText(`IMG-${i + 1}`, 160, 240);
                const blob = await new Promise((res) => off.toBlob(res, 'image/jpeg', 0.85));
                imgFiles.push(new File([blob], `stress-${i}.jpg`, { type: 'image/jpeg' }));
            }

            await window.processFiles(imgFiles, { x: -400, y: -300 });
            const placedImgs = window.items.filter((it) => it && it.type === 'image');
            placedImgs.forEach((it, idx) => {
                const col = idx % 8;
                const row = Math.floor(idx / 8);
                it.x = -500 + col * 240;
                it.y = -320 + row * 190;
                it.width = 220;
                it.height = 165;
                it._isDirty = true;
                delete it._cachedBox;
            });
            await Promise.all(placedImgs.map((it) => {
                if (!it.img) return Promise.resolve();
                if (it.img.complete && it.img.naturalWidth > 0) return it.img.decode?.().catch(() => {}) || Promise.resolve();
                return new Promise((res) => {
                    it.img.addEventListener('load', res, { once: true });
                    it.img.addEventListener('error', res, { once: true });
                });
            }));

            // 2. Fetch and attach 3 active videos in viewport
            const vResp = await fetch(vidUrl);
            const vBlob = await vResp.blob();
            for (let v = 0; v < 3; v++) {
                const videoId = `stress_vid_${v}`;
                window.globalVideoCache[videoId] = vBlob;
                const videoEl = document.createElement('video');
                const vItem = {
                    id: `stress-video-${v}`,
                    type: 'video',
                    videoId,
                    videoSrc: '',
                    video: videoEl,
                    x: -420 + v * 360,
                    y: 660,
                    width: 320,
                    height: 180,
                    originalWidth: 320,
                    originalHeight: 180,
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                    isPlaying: true,
                    isMuted: true,
                };
                window.configureVideoElement(videoEl, vItem);
                window.ensureVideoSrc(vItem);
                window.items.push(vItem);
                await new Promise((res) => {
                    const timer = setTimeout(res, 5000);
                    const done = () => {
                        if (videoEl.readyState >= 2) {
                            clearTimeout(timer);
                            res();
                        }
                    };
                    videoEl.addEventListener('loadeddata', done, { once: true });
                    videoEl.addEventListener('canplay', done, { once: true });
                    done();
                });
                try { await videoEl.play(); } catch (_) {}
            }

            // 3. Add 40 Markdown text notes
            for (let n = 0; n < 40; n++) {
                const col = n % 8;
                const row = Math.floor(n / 8);
                window.items.push({
                    id: `stress-note-${n}`,
                    type: 'text',
                    title: `Scene Note #${n + 1}`,
                    text: `# Beat ${n + 1}\n**Camera:** Wide dolly push\n- Lighting: warm tungsten\n- Prop: ` + '`mirror_01`',
                    x: -480 + col * 240,
                    y: 880 + row * 170,
                    width: 210,
                    height: 140,
                    fontSize: 13,
                    fontFamily: 'Nunito',
                    color: '#D4A359',
                    bgColor: '#24201B',
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                });
            }

            // 4. Add 200 boxes (100 visible, 100 far offscreen) + 40 connectors
            const boxIds = [];
            for (let b = 0; b < 200; b++) {
                const isOffscreen = b >= 100;
                const id = `stress-box-${b}`;
                boxIds.push(id);
                window.items.push({
                    id,
                    type: 'box',
                    shape: b % 2 === 0 ? 'rounded' : 'rect',
                    style: b % 3 === 0 ? 'outline' : 'fill',
                    color: b % 2 === 0 ? '#D4A359' : '#2589BD',
                    x: isOffscreen ? 18000 + (b % 10) * 180 : -460 + (b % 10) * 190,
                    y: isOffscreen ? 18000 + Math.floor((b - 100) / 10) * 120 : -520 + Math.floor(b / 10) * 90,
                    width: 140,
                    height: 64,
                    text: `Node ${b}`,
                    fontSize: 13,
                    fontFamily: 'Nunito',
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                });
            }
            for (let c = 0; c < 40; c++) {
                window.items.push({
                    id: `stress-conn-${c}`,
                    type: 'connector',
                    sourceId: boxIds[c * 2],
                    sourcePort: 'right',
                    targetId: boxIds[c * 2 + 1],
                    targetPort: 'left',
                    color: '#D4A359',
                    arrow: 'end',
                });
            }

            // 5. Add 2 Moodtone nodes + 2 ComfyUI GenNodes
            for (let m = 0; m < 2; m++) {
                window.items.push(window.MoodtoneNodeManager.createItem({
                    id: `stress-mt-${m}`,
                    x: 1500 + m * 700,
                    y: -200,
                    width: 660,
                    height: 360,
                    mode: 'shades',
                    baseColor: '#D4A359',
                }));
            }
            for (let g = 0; g < 2; g++) {
                window.items.push({
                    id: `stress-gen-${g}`,
                    type: 'genNode',
                    x: 1500 + g * 400,
                    y: 220,
                    width: 340,
                    height: 400,
                    workflowId: 'moss-image-t2i',
                    seedMode: 'random',
                    seed: 12345 + g,
                    outputs: [],
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                });
            }

            window.draw();
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            window.saveStateForUndo();

            const dragTarget = window.items.find((it) => it && it.id === 'stress-box-0');
            if (dragTarget) {
                window.selectedItems = [dragTarget];
            }

            return {
                setupMs: Math.round(performance.now() - tStart),
                totalItems: window.items.length,
                imageCount: placedImgs.length,
                canvasSize: { w: canvas.width, h: canvas.height },
            };
        }, videoUrl);

        // Wait a short settle for async image/LOD warmup if any
        await new Promise((r) => setTimeout(r, 400));

        // Phase A: Pan & Zoom Stress (45 pan moves + 15 zooms)
        const panZoomSamples = await page.evaluate(async () => {
            const canvas = document.getElementById('moodboard-canvas');
            const rect = canvas.getBoundingClientRect();
            const samples = [];
            const nextRaf = () => new Promise((res) => requestAnimationFrame(() => res()));

            canvas.dispatchEvent(new MouseEvent('mousedown', {
                bubbles: true, cancelable: true, button: 1, buttons: 4,
                clientX: rect.left + 400, clientY: rect.top + 300,
            }));

            for (let i = 0; i < 45; i++) {
                const t0 = performance.now();
                const cx = rect.left + 400 + Math.sin(i * 0.25) * 180;
                const cy = rect.top + 300 + Math.cos(i * 0.25) * 120;
                canvas.dispatchEvent(new MouseEvent('mousemove', {
                    bubbles: true, cancelable: true, button: 1, buttons: 4,
                    clientX: cx, clientY: cy,
                }));
                await nextRaf();
                samples.push(performance.now() - t0);
            }

            canvas.dispatchEvent(new MouseEvent('mouseup', {
                bubbles: true, cancelable: true, button: 1, buttons: 0,
                clientX: rect.left + 400, clientY: rect.top + 300,
            }));
            await nextRaf();

            for (let z = 0; z < 15; z++) {
                const t0 = performance.now();
                canvas.dispatchEvent(new WheelEvent('wheel', {
                    bubbles: true, cancelable: true,
                    deltaY: z % 2 === 0 ? -120 : 120,
                    clientX: rect.left + rect.width / 2,
                    clientY: rect.top + rect.height / 2,
                }));
                await nextRaf();
                samples.push(performance.now() - t0);
            }
            return samples;
        });

        // Phase B: Hover Move Stress (60 mousemove events over dense board)
        const hoverSamples = await page.evaluate(async () => {
            const canvas = document.getElementById('moodboard-canvas');
            const rect = canvas.getBoundingClientRect();
            const samples = [];
            const nextRaf = () => new Promise((res) => requestAnimationFrame(() => res()));
            for (let i = 0; i < 60; i++) {
                const t0 = performance.now();
                canvas.dispatchEvent(new MouseEvent('mousemove', {
                    bubbles: true, cancelable: true, buttons: 0,
                    clientX: rect.left + 200 + (i * 15) % 800,
                    clientY: rect.top + 150 + (i * 19) % 550,
                }));
                await nextRaf();
                samples.push(performance.now() - t0);
            }
            return samples;
        });

        // Phase C: Single-Item Drag Stress (45 drag steps over 40 large images + 40 notes)
        const dragSamples = await page.evaluate(async () => {
            const canvas = document.getElementById('moodboard-canvas');
            const rect = canvas.getBoundingClientRect();
            const box = window.items.find((it) => it && it.id === 'stress-box-0');
            const startScreen = window.worldToScreen({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
            const sx = rect.left + startScreen.x;
            const sy = rect.top + startScreen.y;
            const samples = [];
            const nextRaf = () => new Promise((res) => requestAnimationFrame(() => res()));

            canvas.dispatchEvent(new MouseEvent('mousedown', {
                bubbles: true, cancelable: true, button: 0, buttons: 1,
                clientX: sx, clientY: sy,
            }));

            for (let i = 1; i <= 45; i++) {
                const t0 = performance.now();
                canvas.dispatchEvent(new MouseEvent('mousemove', {
                    bubbles: true, cancelable: true, button: 0, buttons: 1,
                    clientX: sx + i * 6, clientY: sy + Math.sin(i * 0.2) * 35,
                }));
                await nextRaf();
                samples.push(performance.now() - t0);
            }

            canvas.dispatchEvent(new MouseEvent('mouseup', {
                bubbles: true, cancelable: true, button: 0, buttons: 0,
                clientX: sx + 45 * 6, clientY: sy,
            }));
            await nextRaf();
            return samples;
        });

        // Phase D: Undo/Redo + Memory + Hotpath compatibility
        const undoAndHeap = await page.evaluate(async () => {
            const firstImg = window.items.find((it) => it && it.type === 'image');
            const imgRefBefore = firstImg ? firstImg.img : null;

            const t0 = performance.now();
            window.undoLastAction();
            await new Promise((res) => requestAnimationFrame(res));
            const undoMs = performance.now() - t0;

            const imgAfterUndo = window.items.find((it) => it && it.type === 'image');
            const imgRecreatedOnUndo = Boolean(imgRefBefore && imgAfterUndo && imgAfterUndo.img !== imgRefBefore);

            const t1 = performance.now();
            window.redoLastAction();
            await new Promise((res) => requestAnimationFrame(res));
            const redoMs = performance.now() - t1;

            const jsHeapMB = performance.memory
                ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 100) / 100
                : null;

            // Measure dataUrl string footprint in globalImageCache
            let imgCacheChars = 0;
            for (const v of Object.values(window.globalImageCache || {})) {
                if (typeof v === 'string') imgCacheChars += v.length;
            }

            return {
                undoMs: Math.round(undoMs * 100) / 100,
                redoMs: Math.round(redoMs * 100) / 100,
                imgRecreatedOnUndo,
                jsHeapMB,
                imgCacheStringMB: Math.round((imgCacheChars * 2 / (1024 * 1024)) * 100) / 100,
            };
        });

        const hotpath = await measureHotPath(page);

        const report = {
            timestamp: new Date().toISOString(),
            setup: setupStats,
            panZoom: summarizeDurations(panZoomSamples),
            hoverMove: summarizeDurations(hoverSamples),
            dragSingleItem: summarizeDurations(dragSamples),
            undoRedo: undoAndHeap,
            hotpath: {
                itemCount: hotpath.itemCount,
                bboxCalls: hotpath.bboxCalls,
                visibleCount: hotpath.visibleIds.length,
            },
            pageErrorsCount: pageErrors.length,
        };

        if (SAVE_BASELINE) {
            mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
            writeFileSync(BASELINE_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
            console.log(`Saved stress baseline to ${BASELINE_PATH}`);
        } else if (existsSync(BASELINE_PATH)) {
            const base = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
            console.log('\n=== STRESS BENCHMARK COMPARISON (BEFORE -> AFTER) ===');
            console.log(`panZoom   p95: ${base.panZoom.p95Ms}ms -> ${report.panZoom.p95Ms}ms | avg: ${base.panZoom.avgMs}ms -> ${report.panZoom.avgMs}ms`);
            console.log(`hoverMove p95: ${base.hoverMove.p95Ms}ms -> ${report.hoverMove.p95Ms}ms | avg: ${base.hoverMove.avgMs}ms -> ${report.hoverMove.avgMs}ms`);
            console.log(`dragItem  p95: ${base.dragSingleItem.p95Ms}ms -> ${report.dragSingleItem.p95Ms}ms | avg: ${base.dragSingleItem.avgMs}ms -> ${report.dragSingleItem.avgMs}ms`);
            console.log(`undo/redo    : ${base.undoRedo.undoMs}/${base.undoRedo.redoMs}ms -> ${report.undoRedo.undoMs}/${report.undoRedo.redoMs}ms (imgRecreated: ${base.undoRedo.imgRecreatedOnUndo} -> ${report.undoRedo.imgRecreatedOnUndo})`);
            console.log(`JS Heap / Str: ${base.undoRedo.jsHeapMB}MB / ${base.undoRedo.imgCacheStringMB}MB -> ${report.undoRedo.jsHeapMB}MB / ${report.undoRedo.imgCacheStringMB}MB`);
            console.log(`Hotpath bbox : ${base.hotpath.bboxCalls} -> ${report.hotpath.bboxCalls}`);
        }

        console.log('\n=== FULL REPORT ===');
        console.log(JSON.stringify(report, null, 2));

        if (pageErrors.length > 0) {
            console.error('Page errors detected:', pageErrors);
            process.exitCode = 1;
        }
    } catch (err) {
        console.error('Stress benchmark failed:', err);
        console.error('Server log:\n', getLog());
        process.exitCode = 1;
    } finally {
        if (browser) await browser.close().catch(() => {});
        mediaServer.close();
        child.kill('SIGTERM');
    }
}

runBenchmark();
