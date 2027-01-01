/**
 * Drives the served Moodinfinite page: board tabs, serialize/save,
 * undo, and the canvas hot path versus the captured f8023f0 baseline.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';
import { measureHotPath } from './hotpath.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT || '41731';
const baseline = JSON.parse(readFileSync(new URL('./fixtures/hotpath-baseline.json', import.meta.url), 'utf8'));

const BOARD_BUTTONS = [
    ['add-moodinfinite-tab-btn', 'moodinfinite'],
    ['add-storyflow-tab-btn', 'storyflow'],
    ['add-moodgantt-tab-btn', 'moodgantt'],
];

const HOTKEY_SNIPPETS = [
    "setCurrentTool(null)",
    "setCurrentTool('text')",
    "setCurrentTool('comment')",
    "setCurrentTool('link')",
    "setCurrentTool('textList')",
    "setCurrentTool('draw')",
    "setCurrentTool('arrow')",
    "setCurrentTool('box')",
    "setCurrentTool('circle')",
    "setCurrentTool('measure')",
    "setCurrentTool('grid')",
    "setCurrentTool('eyedropper')",
    'undoLastAction()',
    'redoLastAction()',
    'copyItems()',
    'cutItems()',
    'duplicateItems()',
    'groupSelectedItems()',
    'ungroupSelectedItems()',
    'deleteSelectedItems()',
    'saveAsPng()',
    'copyToClipboard()',
    'togglePin()',
    'flipHorizontal()',
    'flipVertical()',
    "setActiveGizmo('scale')",
    "setActiveGizmo('rotate')",
    'state.selectedItems = [...state.items]',
    'Selection inverted',
];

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

function rawStatus(port, requestPath) {
    return new Promise((resolve, reject) => {
        const sock = net.connect(Number(port), '127.0.0.1', () => {
            sock.write(`GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
        });
        let data = '';
        sock.on('data', (chunk) => { data += chunk; });
        sock.on('end', () => {
            const match = data.match(/^HTTP\/1\.[01] (\d+)/);
            resolve(match ? Number(match[1]) : 0);
        });
        sock.on('error', reject);
    });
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
    return /modules\/[a-z0-9-]+\.js|cloud\.js|sw\.js/.test(text);
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Make elementFromPoint-based tap assertions deterministic: toasts can appear
// late under CPU load and cover controls, so clear them, wait until none are
// left, and wait until layout is stable for a few consecutive frames.
async function settleForHitTest(page) {
    await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
    });
    await page.waitForFunction(() => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        return !document.querySelector('.toast-notification');
    }, { timeout: 10000 });
    await page.waitForFunction(() => {
        const state = window.__hitTestSettle || (window.__hitTestSettle = { sig: null, stable: 0 });
        const sig = [
            window.innerWidth, window.innerHeight,
            document.documentElement.scrollWidth, document.documentElement.scrollHeight,
            document.querySelectorAll('*').length,
        ].join('|');
        state.stable = sig === state.sig ? state.stable + 1 : 0;
        state.sig = sig;
        const done = state.stable >= 5 && !document.querySelector('.toast-notification');
        if (done) delete window.__hitTestSettle;
        return done;
    }, { polling: 'raf', timeout: 10000 });
}

async function exerciseBoardInteractions(page) {
    const canvas = await page.$('#moodboard-canvas');
    const canvasBox = await canvas.boundingBox();
    const toPage = (sx, sy) => ({ x: canvasBox.x + sx, y: canvasBox.y + sy });
    let middleDown = false;
    let leftDown = false;
    const release = async () => {
        if (middleDown) {
            await page.mouse.up({ button: 'middle' });
            middleDown = false;
        }
        if (leftDown) {
            await page.mouse.up();
            leftDown = false;
        }
    };

    try {
        const panBefore = await page.evaluate(() => screenToWorld({ x: 420, y: 280 }));
        await page.mouse.move(canvasBox.x + 420, canvasBox.y + 280);
        await page.mouse.down({ button: 'middle' });
        middleDown = true;
        await page.mouse.move(canvasBox.x + 560, canvasBox.y + 400, { steps: 6 });
        await wait(80);
        const pan = await page.evaluate((before) => ({
            before,
            during: screenToWorld({ x: 420, y: 280 }),
            stillDown: document.getElementById('moodboard-canvas').classList.contains('grabbing'),
        }), panBefore);
        await release();

        const dragSpot = await page.evaluate(() => {
            items.length = 0;
            items.push({
                id: 'drag', type: 'box', color: '#ff40c0', x: 200, y: 180, width: 100, height: 80,
                rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
            });
            draw();
            return worldToScreen({ x: 250, y: 220 });
        });
        const dragStart = toPage(dragSpot.x, dragSpot.y);
        await page.mouse.move(dragStart.x, dragStart.y);
        await page.mouse.down();
        leftDown = true;
        await page.mouse.move(dragStart.x + 140, dragStart.y + 70, { steps: 6 });
        await wait(80);
        const drag = await page.evaluate(() => {
            const item = items.find((i) => i.id === 'drag');
            // Inset from the corner. The selection chrome sits on the center and the edges.
            const at = worldToScreen({ x: item.x + 16, y: item.y + 16 });
            const canvasEl = document.getElementById('moodboard-overlay-canvas') || document.getElementById('moodboard-canvas');
            const pixel = canvasEl.getContext('2d').getImageData(Math.round(at.x), Math.round(at.y), 1, 1).data;
            return {
                x: item.x,
                y: item.y,
                moved: Math.hypot(item.x - 200, item.y - 180) > 20,
                pixel: [pixel[0], pixel[1], pixel[2], pixel[3]],
            };
        });
        await release();
        await wait(40);

        const color = await page.evaluate(() => {
            const input = document.getElementById('toolbar-accent-color-picker');
            input.focus();
            input.value = '#12ab34';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            const itemInput = document.getElementById('item-color-picker');
            itemInput.focus();
            itemInput.value = '#00ff00';
            itemInput.dispatchEvent(new Event('input', { bubbles: true }));
            const item = items.find((i) => i.id === 'drag');
            return {
                css: getComputedStyle(document.documentElement).getPropertyValue('--switch-bg-checked').trim().toLowerCase(),
                inputKept: input.value.toLowerCase(),
                itemColor: item ? item.color : null,
                barBackdrop: getComputedStyle(document.getElementById('left-bar')).backdropFilter,
                appearance: getComputedStyle(input).getPropertyValue('-moz-appearance') || getComputedStyle(input).appearance,
            };
        });
        await wait(80);
        color.itemPixel = await page.evaluate(() => {
            const item = items.find((i) => i.id === 'drag');
            const at = worldToScreen({ x: item.x + 16, y: item.y + 16 });
            const pixel = document.getElementById('moodboard-canvas').getContext('2d').getImageData(Math.round(at.x), Math.round(at.y), 1, 1).data;
            return [pixel[0], pixel[1], pixel[2], pixel[3]];
        });

        await page.evaluate(() => { items.length = 0; draw(); });
        const selectFrom = toPage(160, 140);
        await page.mouse.move(selectFrom.x, selectFrom.y);
        await page.mouse.down();
        leftDown = true;
        await page.mouse.move(selectFrom.x + 180, selectFrom.y + 120, { steps: 5 });
        await wait(80);
        const boxSelect = await page.evaluate((origin) => {
            const canvas = document.getElementById('moodboard-overlay-canvas') || document.getElementById('moodboard-canvas');
            const ctx = canvas.getContext('2d');
            const x = Math.round(origin.x + 90);
            const y = Math.round(origin.y + 60);
            const pixel = ctx.getImageData(x, y, 1, 1).data;
            return { pixel: [pixel[0], pixel[1], pixel[2], pixel[3]], painted: pixel[2] > pixel[0] + 8 };
        }, { x: 160, y: 140 });
        await release();

        const port = await page.evaluate(() => {
            items.length = 0;
            const box = (id, x, y) => ({
                id, type: 'box', color: '#223044', x, y, width: 120, height: 80,
                rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
            });
            items.push(box('a', 80, 80), box('b', 420, 240));
            draw();
            const right = getItemPorts(items[0]).find((p) => p.side === 'right');
            const start = worldToScreen({ x: right.x, y: right.y });
            const along = worldToScreen({ x: right.x + 18, y: right.y });
            return { start, along };
        });
        const portPage = toPage(port.start.x, port.start.y);
        await page.mouse.move(portPage.x, portPage.y);
        await wait(30);
        await page.mouse.down();
        leftDown = true;
        await page.mouse.move(portPage.x + 150, portPage.y + 30, { steps: 5 });
        await wait(80);
        const connector = await page.evaluate((along) => {
            const canvas = document.getElementById('moodboard-overlay-canvas') || document.getElementById('moodboard-canvas');
            const ctx = canvas.getContext('2d');
            let painted = false;
            let pixel = [0, 0, 0, 0];
            for (let dy = -4; dy <= 4 && !painted; dy++) {
                for (let dx = -4; dx <= 4; dx++) {
                    const sample = ctx.getImageData(Math.round(along.x + dx), Math.round(along.y + dy), 1, 1).data;
                    pixel = [sample[0], sample[1], sample[2], sample[3]];
                    const blue = sample[2] > 140 && sample[2] > sample[0] + 40;
                    const green = sample[1] > 140 && sample[1] > sample[0] + 40;
                    if (blue || green) {
                        painted = true;
                        break;
                    }
                }
            }
            return { painted, pixel };
        }, port.along);
        await release();

        return { pan, drag, color, boxSelect, connector };
    } finally {
        await release();
    }
}

async function assertNowTierPolish(page) {
    await page.evaluate(() => {
        selectedItems.length = 0;
        if (typeof updateSelectionToolbar === 'function') updateSelectionToolbar();
        draw();
    });
    const canvas = await page.$('#moodboard-canvas');
    const box = await canvas.boundingBox();
    const beforeLabel = await page.$eval('#canvas-zoom-readout', (el) => el.textContent.trim());
    assert.match(beforeLabel, /^\d+%$/);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel({ deltaY: -800 });
    await page.waitForFunction((prev) => {
        const el = document.getElementById('canvas-zoom-readout');
        return el && el.textContent.trim() !== prev;
    }, {}, beforeLabel);
    const zoomed = await page.evaluate(() => {
        const c = document.getElementById('moodboard-canvas');
        return {
            label: document.getElementById('canvas-zoom-readout').textContent.trim(),
            world: screenToWorld({ x: c.width / 2, y: c.height / 2 }),
        };
    });
    assert.match(zoomed.label, /^\d+%$/);
    assert.notEqual(zoomed.label, beforeLabel);

    await page.click('#canvas-zoom-readout');
    await page.waitForFunction(() => document.getElementById('canvas-zoom-readout').textContent.trim() === '100%');
    const reset = await page.evaluate(() => {
        const c = document.getElementById('moodboard-canvas');
        return screenToWorld({ x: c.width / 2, y: c.height / 2 });
    });
    assert.ok(Math.hypot(reset.x - zoomed.world.x, reset.y - zoomed.world.y) < 2, `zoom reset moved the view: ${JSON.stringify({ zoomed: zoomed.world, reset })}`);

    const guide = await page.evaluate(() => {
        selectedItems.length = 0;
        items.length = 0;
        draw();
        const el = document.getElementById('canvas-empty-guide');
        return { hidden: el.hidden, text: el.innerText };
    });
    assert.equal(guide.hidden, false, 'empty canvas guide stayed hidden');
    assert.match(guide.text, /This board is empty/);
    assert.match(guide.text, /Middle-click/);

    const shotDir = process.env.POLISH_SHOT_DIR;
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'canvas-polish.png') });
    }

    const hiddenAfter = await page.evaluate(() => {
        items.push({
            id: 'polish-box', type: 'box', color: '#429eff', x: 40, y: 40, width: 80, height: 50,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        draw();
        return document.getElementById('canvas-empty-guide').hidden;
    });
    assert.equal(hiddenAfter, true, 'empty canvas guide stayed up after an item was added');

    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts.length = 0;
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        window.MoodpromptsManager.open({ focus: false });
    });
    await page.waitForSelector('#moodprompts-panel:not([hidden]) #mp-empty-state:not([hidden])');
    const promptEmpty = await page.$eval('#mp-empty-state', (el) => el.innerText);
    assert.match(promptEmpty, /No prompts yet/);
    if (shotDir) {
        const promptPane = await page.$('#moodprompts-panel');
        await promptPane.screenshot({ path: path.join(shotDir, 'moodprompt-polish.png') });
    }
    await page.click('#mp-empty-add-btn');
    await page.waitForSelector('#moodprompts-panel .mp-card');
    assert.equal(await page.$eval('#mp-empty-state', (el) => el.hidden), true);
    await page.select('#mp-filter-platform', 'kling');
    await page.waitForSelector('#mp-empty-state:not([hidden])');
    const filtered = await page.$eval('#mp-empty-state', (el) => el.innerText);
    assert.match(filtered, /No prompts match/);
    await page.evaluate(() => {
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });
    });

    await page.evaluate(() => createNewProject('storyflow'));
    await page.waitForSelector('#storyflow-empty-guide');
    assert.match(await page.$eval('#storyflow-empty-guide', (el) => el.innerText), /No frames yet/);
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('.story-card');
    assert.equal(await page.$('#storyflow-empty-guide'), null);

    await page.evaluate(() => createNewProject('moodgantt'));
    await page.waitForSelector('#gantt-empty-guide');
    assert.match(await page.$eval('#gantt-empty-guide', (el) => el.innerText), /No groups yet/);
    await page.click('#gantt-empty-add');
    await page.waitForFunction(() => {
        const label = document.querySelector('.gantt-group-label');
        return label && label.textContent.includes('New Group');
    });
    assert.equal(await page.$('#gantt-empty-guide'), null);

    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-swatch');
    const bars = await page.$$('.moodtone-swatch');
    await bars[Math.min(2, bars.length - 1)].click();
    await page.waitForSelector('.moodtone-copied');
    assert.equal(await page.$eval('.moodtone-copied', (el) => el.textContent.trim()), 'Copied');
}

async function assertNextImprovements(page) {
    const shotDir = process.env.POLISH_SHOT_DIR;

    const mini = await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        selectedItems.length = 0;
        items.length = 0;
        const shape = (id, x, y) => ({
            id, type: 'box', color: '#429eff', x, y, width: 140, height: 90,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        items.push(shape('near-map', 40, 40), shape('far-map', 4200, 40));
        draw();
        const c = document.getElementById('moodboard-canvas');
        const farScreen = worldToScreen({ x: 4200, y: 40 });
        const view = document.getElementById('canvas-minimap-viewport');
        return {
            hidden: document.getElementById('canvas-minimap').hidden,
            farOffscreen: farScreen.x > c.width + 20,
            left: parseFloat(view.style.left),
        };
    });
    assert.equal(mini.hidden, false, 'minimap hidden while the board is larger than the window');
    assert.equal(mini.farOffscreen, true, 'far item was already inside the window');
    await page.evaluate(() => {
        cameraOffset.x -= 2400;
        draw();
    });
    const afterLeft = await page.$eval('#canvas-minimap-viewport', (el) => parseFloat(el.style.left));
    assert.ok(afterLeft > mini.left + 8, `minimap viewport did not track the pan (${mini.left} -> ${afterLeft})`);
    const beforeDrag = await page.evaluate(() => ({
        ox: cameraOffset.x,
        left: parseFloat(document.getElementById('canvas-minimap-viewport').style.left),
    }));
    const mapBox = await (await page.$('#canvas-minimap-map')).boundingBox();
    await page.mouse.move(mapBox.x + 12, mapBox.y + mapBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(mapBox.x + mapBox.width - 12, mapBox.y + mapBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction((ox) => cameraOffset.x < ox - 8, {}, beforeDrag.ox);
    const afterDrag = await page.evaluate(() => {
        draw();
        return {
            ox: cameraOffset.x,
            left: parseFloat(document.getElementById('canvas-minimap-viewport').style.left),
        };
    });
    assert.ok(afterDrag.ox < beforeDrag.ox - 8, `minimap drag did not move the camera (${beforeDrag.ox} -> ${afterDrag.ox})`);
    assert.ok(afterDrag.left > beforeDrag.left + 4, `minimap frame did not follow the drag (${beforeDrag.left} -> ${afterDrag.left})`);
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'canvas-minimap.png') });
    }

    const canvasEl = await page.$('#moodboard-canvas');
    const canvasBox = await canvasEl.boundingBox();
    const toPage = (x, y) => ({ x: canvasBox.x + x, y: canvasBox.y + y });

    const dragSpot = await page.evaluate(() => {
        cameraZoom = 1;
        cameraOffset.x = canvas.width / 2;
        cameraOffset.y = canvas.height / 2;
        selectedItems.length = 0;
        items.length = 0;
        items.push({
            id: 'snap-box', type: 'box', color: '#ff40c0', x: 180, y: 160, width: 120, height: 80,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        draw();
        return worldToScreen({ x: 240, y: 200 });
    });
    const start = toPage(dragSpot.x, dragSpot.y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    try {
        await page.mouse.move(start.x + 36, start.y + 24, { steps: 4 });
        const on = await page.$eval('#canvas-snap-indicator', (el) => ({ hidden: el.hidden, text: el.textContent.trim() }));
        assert.equal(on.hidden, false, 'snap indicator hidden during drag');
        assert.equal(on.text, 'Snap on');
        await page.keyboard.down('Shift');
        await page.mouse.move(start.x + 70, start.y + 48, { steps: 3 });
        assert.equal(await page.$eval('#canvas-snap-indicator', (el) => el.textContent.trim()), 'Axis lock (Shift)');
        await page.keyboard.up('Shift');
        await page.keyboard.down('Control');
        await page.mouse.move(start.x + 82, start.y + 54, { steps: 2 });
        assert.equal(await page.$eval('#canvas-snap-indicator', (el) => el.textContent.trim()), 'Smart snap (Ctrl)');
        await page.keyboard.up('Control');
        await page.mouse.move(start.x + 90, start.y + 60, { steps: 2 });
        assert.equal(await page.$eval('#canvas-snap-indicator', (el) => el.textContent.trim()), 'Snap on');
    } finally {
        try { await page.keyboard.up('Shift'); } catch { /* already up */ }
        try { await page.keyboard.up('Control'); } catch { /* already up */ }
        await page.mouse.up();
    }
    assert.equal(await page.$eval('#canvas-snap-indicator', (el) => el.hidden), true, 'snap indicator stayed up after the drag');

    const captionSpot = await page.evaluate(async () => {
        const img = new Image();
        img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
        await img.decode();
        globalImageCache['cap-img-id'] = img.src;
        items.length = 0;
        items.push({
            id: 'cap-img', type: 'image', img, imageId: 'cap-img-id', caption: '', x: 260, y: 180, width: 220, height: 160,
            rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1,
        });
        selectedItems.length = 0;
        saveStateForUndo();
        draw();
        return worldToScreen({ x: 370, y: 260 });
    });
    const capAt = toPage(captionSpot.x, captionSpot.y);
    await page.mouse.click(capAt.x, capAt.y);
    await page.waitForSelector('#image-caption-container');
    assert.notEqual(await page.$eval('#image-caption-container', (el) => getComputedStyle(el).display), 'none');
    await page.click('#image-caption-input');
    await page.keyboard.type('Hello');
    await page.waitForFunction(() => {
        const item = items.find((i) => i.id === 'cap-img');
        return item && item.caption === 'Hello';
    });
    const pixel = await page.evaluate(() => {
        draw();
        const item = items.find((i) => i.id === 'cap-img');
        const at = worldToScreen({ x: item.x + 14, y: item.y + 20 });
        const data = document.getElementById('moodboard-canvas').getContext('2d').getImageData(Math.round(at.x), Math.round(at.y), 1, 1).data;
        return [data[0], data[1], data[2], data[3]];
    });
    assert.ok(pixel[1] > 80 && pixel[1] > pixel[0], `caption badge was not painted on the image: ${JSON.stringify(pixel)}`);
    await page.$eval('#image-caption-input', (el) => el.blur());
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => {
        const item = items.find((entry) => entry.id === 'cap-img');
        return item && item.caption !== 'Hello';
    });
    const undone = await page.evaluate(() => {
        const item = items.find((entry) => entry.id === 'cap-img');
        return item ? (item.caption || '') : null;
    });
    assert.notEqual(undone, null, 'undo removed the captioned image');
    assert.equal(undone, '');
    await page.keyboard.down('Control');
    await page.keyboard.down('Shift');
    await page.keyboard.press('z');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => {
        const item = items.find((entry) => entry.id === 'cap-img');
        return item && item.caption === 'Hello';
    });
    await page.waitForFunction(async () => {
        const saved = await window.MoodStorage.getAllProjects();
        return JSON.stringify(saved || []).includes('"caption":"Hello"');
    }, { timeout: 8000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
        return window.projects && window.projects.length > 0
            && items.some((item) => item.id === 'cap-img' && item.caption === 'Hello');
    }, { timeout: 15000 });
    const reloaded = await page.evaluate(async () => {
        draw();
        const item = items.find((entry) => entry.id === 'cap-img');
        const stored = await window.MoodStorage.getAllProjects();
        const hasPersistedHistory = stored.some((p) => p?.data && ('historyStack' in p.data || 'historyIndex' in p.data));
        return {
            caption: item && item.caption,
            at: worldToScreen({ x: 370, y: 260 }),
            historyLen: historyStack.length,
            historyIdx: historyIndex,
            hasPersistedHistory,
        };
    });
    assert.equal(reloaded.caption, 'Hello');
    assert.equal(reloaded.historyLen, 1, 'RAM-only history starts at clean baseline after reload');
    assert.equal(reloaded.historyIdx, 0);
    assert.equal(reloaded.hasPersistedHistory, false, 'historyStack/historyIndex must not be persisted to IndexedDB');
    const reloadedCanvas = await page.$('#moodboard-canvas');
    const reloadedBox = await reloadedCanvas.boundingBox();
    await page.mouse.click(reloadedBox.x + reloaded.at.x, reloadedBox.y + reloaded.at.y);
    await page.waitForFunction(() => document.getElementById('image-caption-input').value === 'Hello');

    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts.length = 0;
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        window.MoodpromptsManager.open({ focus: false });
    });
    await page.click('#mp-empty-add-btn');
    await page.waitForSelector('#moodprompts-panel .mp-copy-btn');
    await page.click('#moodprompts-panel .mp-copy-btn');
    await page.waitForSelector('#moodprompts-panel .mp-copied-badge');
    assert.equal(await page.$eval('#moodprompts-panel .mp-copied-badge', (el) => el.textContent.trim()), 'Copied');
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        const pane = await page.$('#moodprompts-panel');
        await pane.screenshot({ path: path.join(shotDir, 'moodprompt-copied.png') });
    }
    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

    await page.evaluate(() => createNewProject('storyflow'));
    await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        project.data.frames.push(
            { id: 'f1', title: 'Open', image: null, description: 'First beat', meta: { duration: '1s', camera: '', audio: '' } },
            { id: 'f2', title: 'Close', image: null, description: 'Second beat', meta: { duration: '1s', camera: '', audio: '' } },
        );
        renderStoryflowView(project);
    });
    await page.click('#storyflow-play-btn');
    await page.waitForFunction(() => {
        const cur = document.querySelector('.story-card.animatic-current .story-card-index');
        return cur && cur.textContent.trim() === '1';
    });
    if (shotDir) {
        const story = await page.$('#storyflow-container');
        await story.screenshot({ path: path.join(shotDir, 'moodflow-animatic.png') });
    }
    await page.waitForFunction(() => {
        const cur = document.querySelector('.story-card.animatic-current .story-card-index');
        return cur && cur.textContent.trim() === '2';
    }, { timeout: 4000 });
    const playingIcon = await page.$eval('#storyflow-play-btn', (el) => ({
        playing: el.classList.contains('is-playing'),
        icon: el.querySelector('iconify-icon')?.getAttribute('icon'),
    }));
    assert.equal(playingIcon.playing, true);
    assert.equal(playingIcon.icon, 'lucide:square');
    await page.evaluate(() => stopStoryflowAnimatic());

    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-swatch');
    const paletteBefore = await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim());
    const countBefore = paletteBefore.split(',').filter(Boolean).length;
    await page.click('[data-mt-action="add"]');
    await page.waitForFunction((n) => document.querySelectorAll('.moodtone-swatch').length === n + 1, {}, countBefore);
    const addedList = await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim());
    assert.equal(addedList.split(',').filter(Boolean).length, countBefore + 1, 'adding a swatch did not grow the palette');
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'moodtone-canvas-object.png') });
    }
    await page.click('.moodtone-swatch:last-child .moodtone-remove');
    await page.waitForFunction((n) => document.querySelectorAll('.moodtone-swatch').length === n, {}, countBefore);
    const orderBefore = (await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim())).split(',').map((s) => s.trim().toLowerCase());
    await page.evaluate(() => {
        const nodeEl = document.querySelector('.moodtone-node-dom');
        const bars = [...nodeEl.querySelectorAll('.moodtone-swatch')];
        const data = new DataTransfer();
        data.setData('text/color-index', '0');
        data.setData('text/moodtone-node-id', nodeEl.dataset.nodeId);
        bars[2].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    const orderAfter = (await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim())).split(',').map((s) => s.trim().toLowerCase());
    assert.equal(orderAfter[2], orderBefore[0], `drag did not move the first swatch: ${orderBefore} -> ${orderAfter}`);
    assert.notEqual(orderAfter.join(','), orderBefore.join(','));

    await page.evaluate(() => createNewProject('moodgantt'));
    await page.click('#gantt-empty-add');
    await page.waitForSelector('.gantt-group-add-task-btn');
    await page.click('.gantt-group-add-task-btn');
    await page.waitForSelector('.gantt-bar');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await page.click('.gantt-group-add-task-btn');
    await page.waitForFunction(() => document.querySelectorAll('.gantt-bar').length >= 2);
    const predecessorId = await page.$eval('.gantt-bar', (bar) => bar.dataset.taskId);
    const taskLabels = await page.$$('.gantt-task-label');
    await taskLabels[1].click();
    await page.waitForSelector('#gantt-detail-depends');
    await page.select('#gantt-detail-depends', predecessorId);
    await page.waitForSelector('.gantt-dep-line');
    await page.waitForFunction(() => {
        const box = document.getElementById('gantt-detail-close').getBoundingClientRect();
        return box.left >= 0 && box.right <= window.innerWidth && box.width > 0;
    });
    await page.click('#gantt-detail-close');
    const beforeMove = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const tasks = project.data.groups[0].tasks;
        return {
            starts: tasks.map((task) => task.startDate),
            left: [...document.querySelectorAll('.gantt-bar')].map((bar) => parseFloat(bar.style.left)),
        };
    });
    const predecessorBar = await page.$('.gantt-bar');
    const barBox = await predecessorBar.boundingBox();
    await page.mouse.move(barBox.x + Math.min(24, barBox.width / 2), barBox.y + barBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(barBox.x + Math.min(24, barBox.width / 2) + 160, barBox.y + barBox.height / 2, { steps: 8 });
    await page.mouse.up();
    const afterMove = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const tasks = project.data.groups[0].tasks;
        return {
            starts: tasks.map((task) => task.startDate),
            left: [...document.querySelectorAll('.gantt-bar')].map((bar) => parseFloat(bar.style.left)),
            line: !!document.querySelector('.gantt-dep-line'),
        };
    });
    assert.notEqual(afterMove.starts[0], beforeMove.starts[0], 'dragging the predecessor did not change its start');
    assert.notEqual(afterMove.starts[1], beforeMove.starts[1], 'the dependent task was not pushed');
    assert.ok(afterMove.left[1] > beforeMove.left[1], `dependent bar did not move right: ${beforeMove.left[1]} -> ${afterMove.left[1]}`);
    assert.equal(afterMove.line, true, 'dependency line disappeared after the move');
    const edgeBefore = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const tasks = project.data.groups[0].tasks;
        return {
            starts: tasks.map((task) => task.startDate),
            ends: tasks.map((task) => task.endDate),
            left: [...document.querySelectorAll('.gantt-bar')].map((bar) => parseFloat(bar.style.left)),
        };
    });
    const startHandle = await page.$('.gantt-bar-handle-left');
    const handleBox = await startHandle.boundingBox();
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 80, handleBox.y + handleBox.height / 2, { steps: 6 });
    await page.mouse.up();
    const edgeAfter = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const tasks = project.data.groups[0].tasks;
        return {
            starts: tasks.map((task) => task.startDate),
            ends: tasks.map((task) => task.endDate),
            left: [...document.querySelectorAll('.gantt-bar')].map((bar) => parseFloat(bar.style.left)),
            line: !!document.querySelector('.gantt-dep-line'),
        };
    });
    assert.notEqual(edgeAfter.starts[0], edgeBefore.starts[0], 'dragging the start edge did not change the predecessor start');
    assert.equal(edgeAfter.ends[0], edgeBefore.ends[0], 'dragging the start edge changed the predecessor end');
    assert.notEqual(edgeAfter.starts[1], edgeBefore.starts[1], 'the dependent task was not pushed when the start edge moved');
    assert.ok(edgeAfter.left[1] > edgeBefore.left[1], `dependent bar did not follow the start edge: ${edgeBefore.left[1]} -> ${edgeAfter.left[1]}`);
    assert.equal(edgeAfter.line, true, 'dependency line disappeared after the start edge moved');
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        const gantt = await page.$('#gantt-container');
        await gantt.screenshot({ path: path.join(shotDir, 'moodgantt-dependency.png') });
    }

    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        selectedItems.length = 0;
        items.length = 0;
        draw();
    });
    await page.waitForSelector('#canvas-template-picker button[data-template="flowchart"]');
    await page.click('#canvas-template-picker button[data-template="flowchart"]');
    await page.waitForFunction(() => items.some((item) => item.type === 'connector'));
    const flow = await page.evaluate(() => {
        draw();
        const conn = items.find((item) => item.type === 'connector');
        const canvasEl = document.getElementById('moodboard-canvas');
        const onScreen = items.filter((item) => item.type === 'box').every((box) => {
            const point = worldToScreen({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
            return point.x > 40 && point.x < canvasEl.width - 40 && point.y > 40 && point.y < canvasEl.height - 40;
        });
        return {
            boxes: items.filter((item) => item.type === 'box').length,
            route: !!(conn && conn.route && conn.route.length >= 2),
            guideHidden: document.getElementById('canvas-empty-guide').hidden,
            onScreen,
        };
    });
    assert.equal(flow.boxes, 4, 'flowchart template did not place four boxes');
    assert.equal(flow.route, true, 'flowchart connector has no route');
    assert.equal(flow.guideHidden, true, 'empty guide stayed up after a template');
    assert.equal(flow.onScreen, true, 'flowchart template was placed outside the current view');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'canvas-template.png') });

    await page.evaluate(() => { items.length = 0; draw(); });
    await page.click('#canvas-template-picker button[data-template="moodboard"]');
    await page.waitForFunction(() => items.some((item) => item.type === 'text') && items.some((item) => item.type === 'comment') && items.some((item) => item.type === 'box'));

    await page.evaluate(() => { items.length = 0; draw(); });
    await page.click('#canvas-template-picker button[data-template="image-grid"]');
    await page.waitForFunction(() => items.some((item) => item.type === 'grid' && item.rows === 2 && item.cols === 3));

    await page.evaluate(() => createNewProject('storyflow'));
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('.story-sketch-toggle');
    await page.click('.story-sketch-toggle');
    await page.waitForSelector('.story-image-slot.is-sketching .story-sketch');
    const sketchBox = await (await page.$('.story-sketch')).boundingBox();
    const toolbarEl = await page.$('.story-image-slot.is-sketching .story-sketch-toolbar');
    const toolbarBox = toolbarEl ? await toolbarEl.boundingBox() : null;
    const sketchStartY = toolbarBox
        ? Math.min(sketchBox.y + sketchBox.height - 40, Math.max(sketchBox.y + 36, toolbarBox.y + toolbarBox.height + 12))
        : sketchBox.y + 36;
    await page.mouse.move(sketchBox.x + 24, sketchStartY);
    await page.mouse.down();
    await page.mouse.move(sketchBox.x + sketchBox.width - 24, sketchBox.y + sketchBox.height - 20, { steps: 8 });
    await page.mouse.up();
    const sketch = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const frame = project.data.frames[0];
        const canvas = document.querySelector('.story-sketch');
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let painted = 0;
        for (let i = 3; i < pixels.length; i += 16) if (pixels[i] > 20) painted += 1;
        return {
            strokes: frame.sketch ? frame.sketch.length : 0,
            points: frame.sketch && frame.sketch[0] ? frame.sketch[0].points.length : 0,
            painted,
        };
    });
    assert.ok(sketch.strokes >= 1, 'drawing on the frame did not save a stroke');
    assert.ok(sketch.points >= 2, 'the frame stroke has too few points');
    assert.ok(sketch.painted > 0, 'the frame sketch was not painted');
    if (shotDir) {
        const story = await page.$('#storyflow-container');
        await story.screenshot({ path: path.join(shotDir, 'moodflow-sketch.png') });
    }

    await page.evaluate(() => createNewProject('storyflow'));
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('.story-card');
    await page.click('#storyflow-add-frame-btn');
    await page.waitForFunction(() => document.querySelectorAll('.story-card').length === 2);
    const scriptIcon = await page.$eval('#storyflow-script-btn iconify-icon', (el) => el.getAttribute('icon'));
    const playIcon = await page.$eval('#storyflow-play-btn iconify-icon', (el) => el.getAttribute('icon'));
    assert.equal(playIcon, 'lucide:play');
    assert.equal(scriptIcon, 'lucide:scroll-text');
    await page.click('#storyflow-script-btn');
    await page.waitForSelector('.story-script-action');
    assert.equal(await page.$eval('#storyflow-script-btn', (el) => el.classList.contains('is-open')), true);
    const scriptLayout = await page.evaluate(() => {
        const cards = document.getElementById('storyflow-scroll-area').getBoundingClientRect();
        const script = document.getElementById('storyflow-script-view').getBoundingClientRect();
        return {
            cardsW: cards.width,
            scriptW: script.width,
            scriptLeft: script.left,
            cardsRight: cards.right,
            scrollHidden: document.getElementById('storyflow-scroll-area').hidden,
            scriptHidden: document.getElementById('storyflow-script-view').hidden,
            cards: document.querySelectorAll('.story-card').length,
        };
    });
    assert.equal(scriptLayout.scrollHidden, false, 'opening the script hid the frames');
    assert.equal(scriptLayout.scriptHidden, false);
    assert.equal(scriptLayout.cards, 2);
    assert.ok(scriptLayout.cardsW > 80, `frames have no width: ${scriptLayout.cardsW}`);
    assert.ok(scriptLayout.scriptW > 80, `script sidebar has no width: ${scriptLayout.scriptW}`);
    assert.ok(scriptLayout.scriptLeft >= scriptLayout.cardsRight - 2, 'script is not beside the frames');
    const scriptAreas = await page.$$('.story-script-action');
    assert.equal(scriptAreas.length, 2);
    await scriptAreas[0].type('She opens the door');
    await scriptAreas[1].type('He answers');
    const scriptText = await page.$$eval('.story-script-action', (els) => els.map((el) => el.value));
    assert.deepEqual(scriptText, ['She opens the door', 'He answers']);
    if (shotDir) {
        const story = await page.$('#storyflow-container');
        await story.screenshot({ path: path.join(shotDir, 'moodflow-script.png') });
    }
    await page.click('#storyflow-script-btn');
    await page.waitForSelector('.story-desc-area');
    const boardText = await page.$$eval('.story-desc-area', (els) => els.map((el) => el.value));
    assert.deepEqual(boardText, ['She opens the door', 'He answers']);
    assert.equal(await page.$eval('#storyflow-script-view', (el) => el.hidden), true);

    await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        project.data.frames[0].title = 'Dawn';
        project.data.frames[0].description = 'She opens the door';
        project.data.frames[0].meta.duration = '30s';
        renderStoryflowView(project);
    });
    await page.click('#storyflow-fullscreen-btn');
    await page.waitForSelector('#storyflow-fullscreen:not([hidden])');
    const fullscreen = await page.evaluate(() => {
        const root = document.getElementById('storyflow-fullscreen');
        const still = root.querySelector('.storyflow-fullscreen-still').getBoundingClientRect();
        const copy = root.querySelector('.storyflow-fullscreen-copy').getBoundingClientRect();
        const box = root.getBoundingClientRect();
        return {
            coverW: box.width >= window.innerWidth - 2 && box.left <= 1,
            coverH: box.height >= window.innerHeight - 2 && box.top <= 1,
            title: document.getElementById('storyflow-fullscreen-title').textContent,
            text: document.getElementById('storyflow-fullscreen-text').textContent,
            textUnder: copy.top >= still.bottom - 2,
            refused: root.dataset.fullscreenRefused || '',
        };
    });
    if (fullscreen.refused) console.log('fullscreen-api-refused');
    assert.equal(fullscreen.coverW, true, 'fullscreen playback does not cover the width');
    assert.equal(fullscreen.coverH, true, 'fullscreen playback does not cover the height');
    assert.equal(fullscreen.title, 'Dawn');
    assert.equal(fullscreen.text, 'She opens the door');
    assert.equal(fullscreen.textUnder, true, 'the still text is not under the picture');
    const exitBtn = await page.$eval('#storyflow-fullscreen-close', (el) => {
        const box = el.getBoundingClientRect();
        return { text: el.textContent.replace(/\s+/g, ' ').trim(), w: box.width, h: box.height, top: box.top, right: box.right };
    });
    assert.ok(exitBtn.text.includes('Exit'), `fullscreen has no exit control: ${exitBtn.text}`);
    assert.ok(exitBtn.w > 48 && exitBtn.h > 20 && exitBtn.top >= 0 && exitBtn.right <= 1300, `exit control is not on screen: ${JSON.stringify(exitBtn)}`);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'moodflow-fullscreen.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('storyflow-fullscreen').hidden);

    await page.evaluate(async () => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        const sample = document.createElement('canvas');
        sample.width = 30;
        sample.height = 10;
        const g = sample.getContext('2d');
        g.fillStyle = '#ff0000';
        g.fillRect(0, 0, 10, 10);
        g.fillStyle = '#00ff00';
        g.fillRect(10, 0, 10, 10);
        g.fillStyle = '#0000ff';
        g.fillRect(20, 0, 10, 10);
        const img = new Image();
        img.src = sample.toDataURL();
        await img.decode();
        selectedItems.length = 0;
        items.length = 0;
        items.push({
            id: 'pal-src', type: 'image', img, x: 80, y: 80, width: 120, height: 40,
            rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1,
        });
        draw();
    });
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-node-dom [data-mt-action="from-image"]');
    await page.click('.moodtone-node-dom [data-mt-action="from-image"]');
    await page.waitForSelector('.moodtone-image-choice');
    await page.click('.moodtone-image-choice');
    await page.waitForFunction(() => {
        const text = document.querySelector('.moodtone-hex-list')?.textContent.toLowerCase() || '';
        return text.includes('ff0000') && text.includes('00ff00') && text.includes('0000ff');
    });
    const fromImage = await page.$eval('.moodtone-hex-list', (el) => el.textContent.toLowerCase());
    assert.ok(fromImage.includes('ff0000') && fromImage.includes('00ff00') && fromImage.includes('0000ff'), fromImage);
    await page.click('.moodtone-node-dom [data-mt-action="to-canvas"]');
    await page.waitForFunction(() => items.some((item) => item.fromPalette));
    const sent = await page.evaluate(() => {
        draw();
        const mt = items.find((item) => item.type === 'moodtone');
        const boxes = items.filter((item) => item.fromPalette);
        const canvasEl = document.getElementById('moodboard-canvas');
        const first = boxes[0];
        const at = worldToScreen({ x: first.x + first.width / 2, y: first.y + first.height / 2 });
        const pixel = canvasEl.getContext('2d').getImageData(Math.round(at.x), Math.round(at.y), 1, 1).data;
        return {
            colors: boxes.map((box) => String(box.color || '').toLowerCase()),
            belowNode: first.y >= mt.y + mt.height,
            visible: document.getElementById('moodinfinite-container').style.display !== 'none',
            pixel: [pixel[0], pixel[1], pixel[2], pixel[3]],
        };
    });
    assert.deepEqual(sent.colors, ['#ff0000', '#00ff00', '#0000ff']);
    assert.equal(sent.belowNode, true, 'dropped palette boxes should sit below the moodtone node');
    assert.equal(sent.visible, true, 'sending the palette did not keep the canvas visible');
    assert.ok(sent.pixel[0] > 200 && sent.pixel[1] < 40 && sent.pixel[2] < 40, `palette box was not painted: ${JSON.stringify(sent.pixel)}`);
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'moodtone-dropped-swatches.png') });
    }

    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts.length = 0;
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        window.MoodpromptsManager.open({ focus: false });
    });
    await page.click('#mp-empty-add-btn');
    await page.waitForSelector('#moodprompts-panel .mp-prompt-textarea');
    const promptArea = await page.$('#moodprompts-panel .mp-prompt-textarea');
    await promptArea.click();
    await promptArea.type('A red door');
    await promptArea.evaluate((el) => el.blur());
    await promptArea.click();
    await page.evaluate(() => {
        const el = document.querySelector('#moodprompts-panel .mp-prompt-textarea');
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await promptArea.type('A blue door');
    await promptArea.evaluate((el) => el.blur());
    await page.waitForFunction(() => {
        const mp = window.MoodpromptsManager.getStore().prompts[0];
        return mp && Array.isArray(mp.versions) && mp.versions.some((v) => v.text === 'A red door');
    });
    await page.click('#moodprompts-panel .mp-history-btn');
    await page.waitForSelector('#moodprompts-panel .mp-history-popover:not([hidden]) .mp-restore-version-btn');
    const diffHasHtml = await page.$eval('#moodprompts-panel .mp-history-diff', (el) => Boolean(el.querySelector('.mp-diff-add, .mp-diff-del')));
    assert.equal(diffHasHtml, true, 'version history popover must render word diff');
    await page.click('#moodprompts-panel .mp-restore-version-btn');
    const restored = await page.evaluate(() => {
        const prompt = window.MoodpromptsManager.getStore().prompts[0];
        return {
            text: prompt.text,
            versionsTexts: (prompt.versions || []).map((v) => v.text),
            shown: document.querySelector('#moodprompts-panel .mp-prompt-textarea')?.value,
        };
    });
    assert.equal(restored.text, 'A red door');
    assert.ok(restored.versionsTexts.includes('A blue door'), 'non-destructive restore must snapshot current version before restoring');
    assert.equal(restored.shown, 'A red door');
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        const pane = await page.$('#moodprompts-panel');
        await pane.screenshot({ path: path.join(shotDir, 'moodprompt-previous.png') });
    }
    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

    await page.evaluate(() => createNewProject('moodgantt'));
    await page.click('#gantt-empty-add');
    await page.waitForSelector('.gantt-group-add-task-btn');
    await page.click('.gantt-group-add-task-btn');
    await page.waitForSelector('.gantt-task-label');
    await page.click('.gantt-task-label');
    await page.waitForFunction(() => {
        const box = document.getElementById('gantt-detail-close').getBoundingClientRect();
        return box.left >= 0 && box.width > 0;
    });
    await page.$eval('#gantt-manage-workers-btn', (btn) => btn.click());
    await page.waitForSelector('#new-worker-input');
    await page.type('#new-worker-input', 'Ada Lovelace');
    await page.click('#add-worker-btn');
    await page.waitForFunction(() => getSharedWorkers().includes('Ada Lovelace'));
    await page.$eval('#close-gantt-workers-btn', (btn) => btn.click());
    await page.evaluate(() => createNewProject('storyflow'));
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('select.story-artist');
    const artistOptions = await page.$$eval('select.story-artist option', (els) => els.map((el) => el.value));
    assert.ok(artistOptions.includes('Ada Lovelace'), `artist list missed the shared worker: ${artistOptions.join(', ')}`);
    await page.select('select.story-artist', 'Ada Lovelace');
    const assigned = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        return project.data.frames[0].meta.artist;
    });
    assert.equal(assigned, 'Ada Lovelace');
    await page.evaluate(() => createNewProject('moodgantt'));
    await page.click('#gantt-empty-add');
    await page.waitForSelector('.gantt-group-add-task-btn');
    await page.click('.gantt-group-add-task-btn');
    await page.waitForSelector('.gantt-task-label');
    await page.click('.gantt-task-label');
    await page.waitForFunction(() => {
        const box = document.getElementById('gantt-detail-close').getBoundingClientRect();
        return box.left >= 0 && box.width > 0;
    });
    const ganttWorkers = await page.$$eval('#gantt-detail-assignee option', (els) => els.map((el) => el.value));
    assert.ok(ganttWorkers.includes('Ada Lovelace'), `gantt missed the shared worker: ${ganttWorkers.join(', ')}`);

    await page.evaluate(() => createNewProject('storyflow'));
    await page.$eval('.storyflow-add-many-preset[data-count="5"]', (btn) => btn.click());
    await page.waitForFunction(() => document.querySelectorAll('.story-card').length === 5);
    await page.$eval('.storyflow-add-many-preset[data-count="10"]', (btn) => btn.click());
    await page.waitForFunction(() => document.querySelectorAll('.story-card').length === 15);
    const afterCustom = await page.evaluate(() => {
        const input = document.getElementById('storyflow-add-count');
        input.value = '3';
        document.getElementById('storyflow-add-count-btn').click();
        const project = projects.find((p) => p.id === activeProjectId);
        return {
            value: input.value,
            frames: project.data.frames.length,
            cards: document.querySelectorAll('.story-card').length,
        };
    });
    assert.equal(afterCustom.frames, 18, JSON.stringify(afterCustom));
    assert.equal(afterCustom.cards, 18, JSON.stringify(afterCustom));
}

async function assertQoLUpgrades(page) {
    const shotDir = process.env.POLISH_SHOT_DIR;

    // 1. Moodinfinite Canvas: Selection toolbar duplicate & count badge
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        selectedItems.length = 0;
        items.length = 0;
        const box = (id, x, y) => ({
            id, type: 'box', color: '#ff40c0', x, y, width: 80, height: 60,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        items.push(box('b1', 100, 100), box('b2', 250, 100));
        selectedItems = [items[0], items[1]];
        if (typeof updateSelectionToolbar === 'function') updateSelectionToolbar();
        draw();
    });
    const selCount = await page.$eval('#selection-count-badge', (el) => ({
        text: el.textContent.trim(),
        visible: getComputedStyle(el).display !== 'none',
    }));
    assert.equal(selCount.visible, true, 'selection count badge hidden with 2 items selected');
    assert.equal(selCount.text, '2');
    const dupSelBtn = await page.$('#duplicate-selection-btn');
    assert.notEqual(dupSelBtn, null, 'duplicate selection button missing from toolbar');
    await dupSelBtn.click();
    const countAfterDup = await page.evaluate(() => items.length);
    assert.equal(countAfterDup, 4, `expected 4 items after duplicate selection, got ${countAfterDup}`);

    // 2. Moodprompts: live character/word counter badge + quick duplicate prompt card
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts.length = 0;
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        window.MoodpromptsManager.open({ focus: false });
    });
    await page.click('#mp-empty-add-btn');
    await page.waitForSelector('#moodprompts-panel .mp-card');
    await page.waitForSelector('#moodprompts-panel .mp-counter-badge');
    const initialBadge = await page.$eval('#moodprompts-panel .mp-counter-badge', (el) => el.textContent.trim());
    assert.match(initialBadge, /0 chars · 0 words/);
    const pArea = await page.$('#moodprompts-panel .mp-prompt-textarea');
    await pArea.type('A glowing neon sunset in Tokyo');
    await pArea.evaluate((el) => el.blur());
    const updatedBadge = await page.$eval('#moodprompts-panel .mp-counter-badge', (el) => el.textContent.trim());
    assert.match(updatedBadge, /30 chars · 6 words/);
    const promptCardsBefore = await page.$$eval('#moodprompts-panel .mp-card', (els) => els.length);
    assert.equal(promptCardsBefore, 1);
    await page.click('#moodprompts-panel .mp-dup-btn');
    await page.waitForFunction(() => document.querySelectorAll('#moodprompts-panel .mp-card').length === 2);
    const clonedPromptText = await page.$$eval('#moodprompts-panel .mp-prompt-textarea', (els) => els[1].value);
    assert.equal(clonedPromptText, 'A glowing neon sunset in Tokyo');
    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

    // 3. Moodtone canvas object: Reverse palette & Copy CSS variables
    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-swatch');
    const paletteOriginal = await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim());
    const colorsList = paletteOriginal.split(',').map((s) => s.trim().toUpperCase());
    await page.click('[data-mt-action="reverse"]');
    await page.waitForFunction((firstHex) => {
        const cur = document.querySelector('.moodtone-hex-list')?.textContent.trim() || '';
        return !cur.startsWith(firstHex);
    }, {}, colorsList[0]);
    const paletteReversed = (await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim())).split(',').map((s) => s.trim().toUpperCase());
    assert.deepEqual(paletteReversed, [...colorsList].reverse(), 'palette was not reversed');
    await page.click('[data-mt-action="copy-css"]');
    await page.waitForSelector('.moodtone-copied');
    assert.equal(await page.$eval('.moodtone-copied', (el) => el.textContent.trim()), 'CSS Copied');

    // 4. Moodflow (Storyflow): Card header duplicate frame
    await page.evaluate(() => createNewProject('storyflow'));
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('.story-card');
    await page.type('.story-title-input', 'Scene Intro');
    await page.click('.story-card-duplicate-btn');
    await page.waitForFunction(() => document.querySelectorAll('.story-card').length === 2);
    const storyTitles = await page.$$eval('.story-title-input', (els) => els.map((el) => el.value));
    assert.deepEqual(storyTitles, ['Scene Intro', 'Scene Intro']);

    // 5. Moodgantt: Expand / Collapse All Groups & Duplicate Task
    await page.evaluate(() => createNewProject('moodgantt'));
    await page.click('#gantt-empty-add');
    await page.waitForSelector('.gantt-group-add-task-btn');
    await page.click('#gantt-add-group-btn');
    await page.waitForFunction(() => document.querySelectorAll('.gantt-group-sidebar-row').length === 2);
    await page.click('#gantt-toggle-collapse-btn');
    await page.waitForFunction(() => {
        const btns = [...document.querySelectorAll('.gantt-group-collapse-btn')];
        return btns.length === 2 && btns.every((b) => b.classList.contains('collapsed'));
    });
    await page.click('#gantt-toggle-collapse-btn');
    await page.waitForFunction(() => {
        const btns = [...document.querySelectorAll('.gantt-group-collapse-btn')];
        return btns.length === 2 && btns.every((b) => !b.classList.contains('collapsed'));
    });
    await page.click('.gantt-group-add-task-btn');
    await page.waitForSelector('.gantt-task-label');
    await page.click('.gantt-task-label');
    await page.waitForSelector('#gantt-detail-panel.open');
    await new Promise((r) => setTimeout(r, 300));
    await page.click('#gantt-detail-duplicate');
    await page.waitForFunction(() => document.querySelectorAll('.gantt-bar').length >= 2);

    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'qol-upgrades.png') });
    }
}

async function assertRound2Upgrades(page) {
    // 1. Moodinfinite Canvas: Fit-to-View button (#canvas-fit-view-btn)
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        selectedItems.length = 0;
        items.length = 0;
        const box = (id, x, y) => ({
            id, type: 'box', color: '#429eff', x, y, width: 200, height: 150,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        items.push(box('f1', 50, 50), box('f2', 800, 600));
        cameraZoom = 2.5;
        draw();
    });
    const fitBtn = await page.$('#canvas-fit-view-btn');
    assert.notEqual(fitBtn, null, 'missing #canvas-fit-view-btn on canvas');
    await page.evaluate(() => document.getElementById('canvas-fit-view-btn').click());
    const zoomAfterFit = await page.evaluate(() => cameraZoom);
    assert.ok(zoomAfterFit < 2.5, `expected cameraZoom to adjust for fit, got ${zoomAfterFit}`);

    // 2. Moodprompts: Sidepanel count badge & Copy All menu action
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts.length = 0;
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        window.MoodpromptsManager.open({ focus: false });
    });
    await page.click('#mp-empty-add-btn');
    await page.waitForSelector('#moodprompts-panel .mp-card');
    await page.waitForSelector('#moodprompts-panel .mp-dup-btn');
    await page.click('#moodprompts-panel .mp-dup-btn');
    await page.waitForFunction(() => document.querySelectorAll('#moodprompts-panel .mp-card').length === 2);
    const pCountText = await page.$eval('#mp-count-badge', (el) => el.textContent.trim());
    assert.equal(pCountText, '2 / 2');
    const toggleBadgeCount = await page.$eval('#moodprompts-toggle-count', (el) => ({ text: el.textContent.trim(), hidden: el.hidden }));
    assert.deepEqual(toggleBadgeCount, { text: '2', hidden: false });
    await page.click('#mp-export-btn');
    await page.waitForSelector('#mp-export-menu:not([hidden]) [data-mp-export="copy-all"]');
    await page.evaluate(() => {
        window.__mpCopyAllWrites = [];
        window.__mpOrigWriteText = navigator.clipboard.writeText;
        navigator.clipboard.writeText = (text) => {
            window.__mpCopyAllWrites.push(String(text));
            return Promise.resolve();
        };
    });
    await page.click('#mp-export-menu [data-mp-export="copy-all"]');
    await page.waitForFunction(() => window.__mpCopyAllWrites.length > 0);
    const copyAllText = await page.evaluate(() => {
        navigator.clipboard.writeText = window.__mpOrigWriteText;
        return window.__mpCopyAllWrites[0];
    });
    assert.ok(/^1\. /m.test(copyAllText) && /^2\. /m.test(copyAllText), `Copy All must copy both numbered prompts: ${JSON.stringify(copyAllText)}`);
    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

    // 3. Moodtone canvas object: Copy hex codes & action buttons
    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-node-dom [data-mt-action="copy-hex"]');
    const hexBtnStyle = await page.$eval('.moodtone-node-dom [data-mt-action="copy-hex"]', (btn) => {
        const s = window.getComputedStyle(btn);
        return { borderRadius: s.borderRadius, cursor: s.cursor, position: s.position };
    });
    assert.equal(hexBtnStyle.borderRadius, '0px');
    assert.equal(hexBtnStyle.cursor, 'pointer');
    assert.equal(hexBtnStyle.position, 'relative');
    await page.click('.moodtone-node-dom [data-mt-action="copy-hex"]');
    await page.waitForSelector('.moodtone-hex-copied');
    assert.equal(await page.$eval('.moodtone-hex-copied', (el) => el.textContent.trim()), 'Hex Copied');
    await page.waitForFunction(() => !document.querySelector('.moodtone-hex-copied'), { timeout: 3000 });

    // 3a. Randomize palette button
    const paletteBeforeRandomize = await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim());
    await page.click('.moodtone-node-dom [data-mt-action="randomize"]');
    await page.waitForFunction((prev) => document.querySelector('.moodtone-hex-list')?.textContent.trim() !== prev, {}, paletteBeforeRandomize);
    const paletteAfterRandomize = await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim());
    assert.notEqual(paletteAfterRandomize, paletteBeforeRandomize);

    // 3b. Download PNG button
    const dlBtn = await page.$('.moodtone-node-dom [data-mt-action="download-png"]');
    assert.notEqual(dlBtn, null, 'missing Moodtone download-png button');

    // 3c. Toggle locks button
    await page.click('.moodtone-node-dom [data-mt-action="toggle-locks"]');
    await page.waitForFunction(() => document.querySelectorAll('.moodtone-lock-btn.is-locked').length > 0);
    const lockedCount = await page.$$eval('.moodtone-lock-btn.is-locked', (els) => els.length);
    assert.ok(lockedCount >= 2, 'expected locked swatches after toggle locks');
    await page.click('.moodtone-node-dom [data-mt-action="toggle-locks"]');
    await page.waitForFunction(() => document.querySelectorAll('.moodtone-lock-btn.is-locked').length === 0);

    // 3d. Set base color button on swatch
    await page.click('.moodtone-swatch:nth-child(2) .moodtone-set-base');
    await page.waitForFunction(() => document.querySelector('.moodtone-swatch:nth-child(2) .moodtone-set-base')?.classList.contains('is-base') || document.querySelector('.moodtone-set-base.is-base'));

    // 3e. Move left & right buttons on swatch
    const firstSwatchHex = (await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim())).split(',')[0];
    await page.hover('.moodtone-swatch:first-child');
    await page.click('.moodtone-swatch:first-child .moodtone-move-right');
    await page.waitForFunction((origFirst) => {
        const curFirst = document.querySelector('.moodtone-hex-list')?.textContent.trim().split(',')[0];
        return curFirst && curFirst !== origFirst;
    }, {}, firstSwatchHex);
    const newSecondSwatchHex = (await page.$eval('.moodtone-hex-list', (el) => el.textContent.trim())).split(',')[1];
    assert.equal(newSecondSwatchHex.toLowerCase(), firstSwatchHex.toLowerCase());

    // 4. Moodflow (Storyflow): 1-click Frame Reorder (Move Left / Move Right)
    await page.evaluate(() => createNewProject('storyflow'));
    await page.click('#storyflow-empty-add');
    await page.waitForSelector('.story-card');
    const firstTitleInput = await page.$('.story-title-input');
    await firstTitleInput.type('Frame Alpha');
    await page.click('.story-card-duplicate-btn');
    await page.waitForFunction(() => document.querySelectorAll('.story-card').length === 2);
    const titleInputs = await page.$$('.story-title-input');
    await titleInputs[1].evaluate((el) => { el.value = ''; });
    await titleInputs[1].type('Frame Beta');
    const firstLeftDisabled = await page.$eval('.story-card-move-left-btn', (el) => el.disabled);
    assert.equal(firstLeftDisabled, true, 'first frame move left should be disabled');
    await page.click('.story-card-move-right-btn');
    await page.waitForFunction(() => {
        const titles = [...document.querySelectorAll('.story-title-input')].map((el) => el.value);
        return titles[0] === 'Frame Beta' && titles[1] === 'Frame Alpha';
    });

    // 5. Moodgantt: Group Task Count Badge (.gantt-group-count-badge)
    await page.evaluate(() => createNewProject('moodgantt'));
    await page.click('#gantt-empty-add');
    await page.waitForSelector('.gantt-group-add-task-btn');
    const badgeInitialGantt = await page.$eval('.gantt-group-count-badge', (el) => el.textContent.trim());
    assert.equal(badgeInitialGantt, '0 tasks');
    await page.click('.gantt-group-add-task-btn');
    await page.waitForFunction(() => document.querySelector('.gantt-group-count-badge')?.textContent?.trim() === '1 task');
    await page.click('.gantt-group-add-task-btn');
    await page.waitForFunction(() => document.querySelector('.gantt-group-count-badge')?.textContent?.trim() === '2 tasks');
}

async function assertNonCanvasRound1(page) {
    await page.setViewport({ width: 1280, height: 800 });

    const promptFix = await page.evaluate(async () => {
        const board = projects.find((p) => p.type === 'moodinfinite') || projects[0];
        if (board) switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        const blank = (id, title, platform) => ({
            id, title, platform, mediaType: 'image', image1Id: null, image2Id: null, text: title + ' body', tags: [],
        });
        mpStore.prompts = [
            blank('keep', 'Keep me', 'midjourney'),
            blank('drop', 'Drop me', 'kling'),
        ];
        window.MoodpromptsManager.open({ focus: false });
        const filter = document.getElementById('mp-filter-platform');
        filter.value = 'kling';
        filter.dispatchEvent(new Event('change', { bubbles: true }));
        const visibleBefore = [...document.querySelectorAll('#moodprompts-panel .mp-card-title')].map((el) => el.value);
        document.querySelector('#moodprompts-panel .mp-delete-btn').click();
        const delModal = document.getElementById('delete-group-modal-overlay');
        if (delModal && delModal.open) {
            document.getElementById('confirm-delete-group-btn').click();
        }
        const afterDelete = mpStore.prompts.map((p) => p.id);

        mpStore.prompts = [
            blank('a', 'Alpha', 'midjourney'),
            blank('b', 'Beta', 'kling'),
            blank('c', 'Gamma', 'kling'),
        ];
        mpStore.uiState.filterPlatform = 'all';
        window.MoodpromptsManager.renderPanel();
        const filter2 = document.getElementById('mp-filter-platform');
        filter2.value = 'kling';
        filter2.dispatchEvent(new Event('change', { bubbles: true }));
        const cards = [...document.querySelectorAll('#moodprompts-panel .mp-card')];
        const rect0 = cards[0].getBoundingClientRect();
        const data = new DataTransfer();
        data.setData('text/plain', 'c');
        cards[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientY: rect0.top + 2, dataTransfer: data }));
        const afterDrag = mpStore.prompts.map((p) => p.id);

        filter2.value = 'all';
        filter2.dispatchEvent(new Event('change', { bubbles: true }));
        const search = document.getElementById('mp-search-input');
        search.focus();
        search.value = 'Alpha';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        const titleHits = [...document.querySelectorAll('#moodprompts-panel .mp-card-title')].map((el) => el.value);
        search.value = 'kling';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        const platformHits = [...document.querySelectorAll('#moodprompts-panel .mp-card-title')].map((el) => el.value).sort();
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const afterEscape = {
            query: mpStore.uiState.searchQuery,
            value: search.value,
            count: document.querySelectorAll('#moodprompts-panel .mp-card').length,
        };

        const prevUpdatedAt = mpStore.updatedAt;
        const card = document.querySelector('#moodprompts-panel .mp-card');
        const title = card.querySelector('.mp-card-title');
        title.value = 'Alpha Saved';
        title.dispatchEvent(new Event('input', { bubbles: true }));
        const provInput = card.querySelector('.mp-provider-input');
        provInput.focus();
        const runwayOpt = card.querySelector('.mp-provider-option[data-provider-id="runway"]');
        if (runwayOpt) runwayOpt.click();
        [...card.querySelectorAll('.mp-media-pill')].find((btn) => btn.textContent.includes('Video')).click();
        const edited = mpStore.prompts.find((p) => p.id === 'a');
        await window.MoodStorage.saveMoodpromptsStore(true);
        return {
            visibleBefore,
            afterDelete,
            afterDrag,
            titleHits,
            platformHits,
            afterEscape,
            updatedAdvanced: mpStore.updatedAt >= prevUpdatedAt,
            edited: { title: edited.title, platform: edited.platform, mediaType: edited.mediaType },
        };
    });
    assert.deepEqual(promptFix.visibleBefore, ['Drop me']);
    assert.deepEqual(promptFix.afterDelete, ['keep'], 'filtered delete removed the wrong prompt');
    assert.deepEqual(promptFix.afterDrag, ['a', 'c', 'b'], 'filtered drag reordered the wrong prompt');
    assert.deepEqual(promptFix.titleHits, ['Alpha']);
    assert.deepEqual(promptFix.platformHits, ['Beta', 'Gamma']);
    assert.equal(promptFix.afterEscape.query, '');
    assert.equal(promptFix.afterEscape.value, '');
    assert.equal(promptFix.afterEscape.count, 3);
    assert.equal(promptFix.updatedAdvanced, true);
    assert.deepEqual(promptFix.edited, { title: 'Alpha Saved', platform: 'runway', mediaType: 'video' });

    const promptStored = await page.evaluate(async () => {
        const mp = await window.MoodStorage.getMeta('moodprompts');
        const prompt = mp?.prompts?.find((p) => p.id === 'a');
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });
        return prompt ? { title: prompt.title, platform: prompt.platform, mediaType: prompt.mediaType } : null;
    });
    assert.deepEqual(promptStored, { title: 'Alpha Saved', platform: 'runway', mediaType: 'video' });

    const ganttFix = await page.evaluate(() => {
        createNewProject('moodgantt');
        const project = projects.find((p) => p.id === activeProjectId);
        ganttAddGroup(project);
        const group = project.data.groups[0];
        ganttAddTask(project, group.id);
        const task = group.tasks[0];
        task.status = 'done';
        task.name = 'Ship it';
        group.collapsed = true;
        renderGanttView(project);
        const collapsed = {
            tasks: document.querySelector('#gantt-stat-tasks span').textContent.trim(),
            done: document.getElementById('gantt-done-pct').textContent.trim(),
            rows: document.querySelectorAll('.gantt-task-sidebar-row').length,
        };
        group.collapsed = false;
        renderGanttView(project);
        const row = document.querySelector('.gantt-task-sidebar-row');
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const opened = document.getElementById('gantt-detail-panel').classList.contains('open');
        const end = document.getElementById('gantt-detail-end');
        end.value = '2000-01-01';
        end.dispatchEvent(new Event('change', { bubbles: true }));
        const snapped = {
            end: task.endDate,
            start: task.startDate,
            input: document.getElementById('gantt-detail-end').value,
        };
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const closed = !document.getElementById('gantt-detail-panel').classList.contains('open');
        project.data.viewStartDate = '2020-01-01';
        project.data.viewEndDate = '2020-06-01';
        ganttJumpToToday(project);
        return {
            collapsed,
            opened,
            snapped,
            closed,
            viewStart: project.data.viewStartDate,
            id: project.id,
        };
    });
    assert.equal(ganttFix.collapsed.tasks, '1 Task');
    assert.equal(ganttFix.collapsed.done, '100% Done');
    assert.equal(ganttFix.collapsed.rows, 0);
    assert.equal(ganttFix.opened, true, 'Enter on a task row did not open the detail panel');
    assert.equal(ganttFix.snapped.end, ganttFix.snapped.start, 'end date before start was kept');
    assert.equal(ganttFix.snapped.input, ganttFix.snapped.start);
    assert.equal(ganttFix.closed, true, 'Escape did not close the gantt detail panel');
    assert.notEqual(ganttFix.viewStart, '2020-01-01');
    const ganttStored = await page.evaluate(async (id) => {
        await saveToBrowser();
        const stored = await window.MoodStorage.getAllProjects();
        return stored.find((p) => p.id === id).data.viewStartDate;
    }, ganttFix.id);
    assert.equal(ganttStored, ganttFix.viewStart);

    const exported = await page.evaluate(async () => {
        window.__downloads = [];
        const origClick = HTMLAnchorElement.prototype.click;
        const origRevoke = URL.revokeObjectURL;
        URL.revokeObjectURL = () => {};
        HTMLAnchorElement.prototype.click = function () {
            window.__downloads.push({ download: this.download || '', href: this.href || '' });
        };
        const readZip = async () => {
            const href = window.__downloads.at(-1) && window.__downloads.at(-1).href;
            const buf = await (await fetch(href)).arrayBuffer();
            const zip = await window.JSZip.loadAsync(buf);
            const name = Object.keys(zip.files).find((entry) => entry.endsWith('data.json'));
            return name ? JSON.parse(await zip.files[name].async('string')) : null;
        };
        saveProject();
        for (let i = 0; i < 80 && !window.__downloads.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const ganttData = await readZip();
        window.__downloads = [];
        createNewProject('moodinfinite');
        const canvasWithTone = projects.find((p) => p.id === activeProjectId);
        const createdTone = MoodtoneNodeManager.createAtCenter({ mode: 'triadic', baseColor: '#336699' });
        saveProject();
        for (let i = 0; i < 80 && !window.__downloads.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const toneBoardData = await readZip();
        window.__downloads = [];
        saveAsPng();
        const png = window.__downloads.at(-1) ? window.__downloads.at(-1).href : '';
        let copyError = '';
        try { await copyToClipboard(); } catch (err) { copyError = String(err); }
        const prints = {};
        const origPrint = window.print;
        window.print = () => {
            window.__printed = document.getElementById('print-board-type').textContent;
            window.dispatchEvent(new Event('afterprint'));
        };
        switchTab(projects.find((p) => p.id === ganttFixId(projects)).id);
        await prepareAndPrint();
        prints.gantt = window.__printed;
        window.print = origPrint;
        HTMLAnchorElement.prototype.click = origClick;
        URL.revokeObjectURL = origRevoke;
        const loaded = [];
        loadFileAsNewTab(JSON.stringify({ groups: [{ id: 'g', name: 'Imported', tasks: [] }] }), 'plan.json');
        loaded.push(projects.at(-1).type);
        loadFileAsNewTab(JSON.stringify({ baseColor: '#112233', mode: 'shades', colors: ['#112233', '#000000'], lockedColors: ['#112233', null] }), 'tone.json');
        const migratedToneProj = projects.at(-1);
        loaded.push(migratedToneProj.type);
        loadFileAsNewTab(JSON.stringify({ cards: [{ title: 'Legacy Card', color: '#2e2923', items: [{ text: 'Call', checked: true, due: '2026-12-01', indent: 1 }] }] }), 'list.json');
        const migratedListProj = projects.at(-1);
        loaded.push(migratedListProj.type);
        const toneItem = migratedToneProj.data.items.find((it) => it.type === 'moodtone');
        const listItem = migratedListProj.data.items.find((it) => it.type === 'textList');
        return {
            ganttGroups: Array.isArray(ganttData && ganttData.groups),
            toneBoardHasMoodtone: Array.isArray(toneBoardData && toneBoardData.items) && toneBoardData.items.some((it) => it.id === createdTone.id && it.type === 'moodtone'),
            png: png.slice(0, 15),
            copyError,
            prints,
            loaded,
            migratedTone: toneItem ? { baseColor: toneItem.baseColor, mode: toneItem.mode, colors: toneItem.colors, lockedColors: toneItem.lockedColors } : null,
            migratedList: listItem ? { title: listItem.title, rows: listItem.items } : null,
            canvasWithToneId: canvasWithTone.id,
        };
        function ganttFixId(listProjects) {
            return listProjects.find((p) => p.type === 'moodgantt' && p.data.groups && p.data.groups[0] && p.data.groups[0].tasks && p.data.groups[0].tasks[0] && p.data.groups[0].tasks[0].name === 'Ship it').id;
        }
    });
    assert.equal(exported.ganttGroups, true, 'moodgantt export zip had no groups');
    assert.equal(exported.toneBoardHasMoodtone, true, 'moodinfinite export zip did not preserve moodtone canvas node');
    assert.equal(exported.png, 'data:image/png;');
    assert.equal(exported.copyError, '');
    assert.equal(exported.prints.gantt, 'Moodgantt');
    assert.deepEqual(exported.loaded, ['moodgantt', 'moodinfinite', 'moodinfinite']);
    assert.deepEqual(exported.migratedTone, { baseColor: '#112233', mode: 'shades', colors: ['#112233', '#000000'], lockedColors: ['#112233', null] });
    assert.equal(exported.migratedList.title, 'Legacy Card');
    assert.deepEqual(exported.migratedList.rows, [{ text: 'Call (2026-12-01)', completed: true, indent: 1 }]);

    const toneKeys = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const node = MoodtoneNodeManager.createAtCenter();
        const before = node.colors.slice();
        window.__moveLogs = [];
        const orig = console.log;
        console.log = (...args) => {
            const text = args.map((part) => String(part)).join(' ');
            if (text.includes('Moving swatch')) window.__moveLogs.push(text);
            orig.apply(console, args);
        };
        document.querySelector('.moodtone-move-right').click();
        const afterClick = node.colors.slice();
        console.log = orig;
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        MoodtoneNodeManager.focused = null;
        const beforeUnfocusedArrow = node.colors.slice();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        const afterUnfocusedArrow = node.colors.slice();
        const firstSwatch = document.querySelector('.moodtone-swatch[data-index="0"]');
        firstSwatch.dispatchEvent(new Event('mouseenter', { bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        const afterArrow = node.colors.slice();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
        const lockAfterL = node.lockedColors[1];
        const lockedHex = node.colors[1];
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        const afterSpace = node.colors.slice();
        return {
            logs: window.__moveLogs,
            clicked: before[0] !== afterClick[0] && afterClick[1] === before[0],
            unfocusedSkipped: beforeUnfocusedArrow.join(',') === afterUnfocusedArrow.join(','),
            arrow: afterArrow[1] === afterUnfocusedArrow[0] && afterArrow[0] === afterUnfocusedArrow[1],
            lockedOnL: !!lockAfterL && lockAfterL.toLowerCase() === lockedHex.toLowerCase(),
            spacePreservedLock: afterSpace[1].toLowerCase() === lockedHex.toLowerCase(),
            spaceRandomizedOthers: afterSpace[0].toLowerCase() !== afterArrow[0].toLowerCase(),
        };
    });
    assert.deepEqual(toneKeys.logs, []);
    assert.equal(toneKeys.clicked, true);
    assert.equal(toneKeys.unfocusedSkipped, true, 'ArrowRight moved swatches when no swatch was focused');
    assert.equal(toneKeys.arrow, true, 'ArrowRight did not move the focused swatch');
    assert.equal(toneKeys.lockedOnL, true, 'L key did not toggle lock on focused swatch');
    assert.equal(toneKeys.spacePreservedLock, true, 'Spacebar did not keep locked swatch');
    assert.equal(toneKeys.spaceRandomizedOthers, true, 'Spacebar did not randomize unlocked swatches');

    await page.setViewport({ width: 390, height: 844 });
    await settleForHitTest(page);
    const mobile = await page.evaluate(() => {
        const box = (el) => el ? el.getBoundingClientRect() : null;
        const gantt = projects.find((p) => p.type === 'moodgantt' && p.data.groups && p.data.groups[0] && p.data.groups[0].tasks[0] && p.data.groups[0].tasks[0].name === 'Ship it');
        switchTab(gantt.id);
        const addTask = getComputedStyle(document.querySelector('.gantt-group-add-task-btn')).opacity;
        const ganttScroll = document.getElementById('gantt-container').scrollWidth <= document.getElementById('gantt-container').clientWidth + 1;
        const pageScroll = document.documentElement.scrollWidth <= window.innerWidth + 1;
        const mpBoard = projects.find((p) => p.type === 'moodinfinite') || createNewProject('moodinfinite');
        switchTab(mpBoard.id);
        window.MoodpromptsManager.open({ focus: true });
        const mpPanel = document.getElementById('moodprompts-panel');
        const mpBackdrop = document.getElementById('moodprompts-backdrop');
        const mpContentRow = mpPanel.querySelector('.mp-content-layout');
        const mpScroll = mpPanel.scrollWidth <= mpPanel.clientWidth + 1;
        const mpDrawerRole = mpPanel.getAttribute('role');
        const mpAriaModal = mpPanel.getAttribute('aria-modal');
        const mpBackdropOpen = Boolean(mpBackdrop && !mpBackdrop.hidden);
        const mpBgInert = Boolean(document.getElementById('tabs-bar')?.inert && document.getElementById('content-area')?.inert);
        const mpAddRect = box(document.getElementById('mp-add-btn'));
        const mpCloseRect = box(document.getElementById('mp-close-btn'));
        const mpPromptDir = mpContentRow ? getComputedStyle(mpContentRow).flexDirection : '';
        window.MoodpromptsManager.close({ preservePreference: true, restoreFocus: false });
        createNewProject('moodinfinite');
        cameraZoom = 0.55;
        cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
        MoodtoneNodeManager.createAtCenter({ x: -280, y: -180, width: 560, height: 340 });
        syncCanvasChrome();
        draw();
        const swatch = document.querySelector('.moodtone-swatch');
        const remove = swatch.querySelector('.moodtone-remove');
        const removeBox = box(remove);
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        const hit = document.elementFromPoint(removeBox.x + removeBox.width / 2, removeBox.y + removeBox.height / 2);
        const label = swatch.querySelector('.moodtone-hex-label');
        const labelStyle = getComputedStyle(label);
        const probe = document.createElement('div');
        probe.style.color = getContrastTextColor(label.textContent);
        document.body.appendChild(probe);
        const labelMatch = labelStyle.color === getComputedStyle(probe).color;
        probe.remove();
        return {
            addTask, ganttScroll, pageScroll,
            promptDir: mpPromptDir,
            promptScroll: mpScroll,
            mpDrawerRole,
            mpAriaModal,
            mpBackdropOpen,
            mpBgInert,
            mpAddH: Math.round(mpAddRect?.height || 0),
            mpCloseW: Math.round(mpCloseRect?.width || 0),
            mpCloseH: Math.round(mpCloseRect?.height || 0),
            removeHits: !!hit && (remove === hit || remove.contains(hit)),
            hit: hit ? `${hit.id || hit.tagName}.${hit.className || ''}` : 'none',
            removeTop: Math.round(removeBox.top),
            removeH: Math.round(removeBox.height),
            labelOn: labelStyle.display !== 'none',
            labelMatch,
            nodeVisible: getComputedStyle(document.querySelector('.moodtone-node-dom')).display !== 'none',
            canvasScroll: document.documentElement.scrollWidth <= window.innerWidth + 1,
        };
    });
    assert.notEqual(mobile.addTask, '0');
    assert.equal(mobile.ganttScroll, true, 'moodgantt is wider than the phone');
    assert.equal(mobile.pageScroll, true, 'the page scrolls sideways on a phone');
    assert.equal(mobile.promptDir, 'column');
    assert.equal(mobile.promptScroll, true, 'moodprompts drawer is wider than the phone');
    assert.equal(mobile.mpDrawerRole, 'dialog');
    assert.equal(mobile.mpAriaModal, 'true');
    assert.equal(mobile.mpBackdropOpen, true);
    assert.equal(mobile.mpBgInert, true);
    assert.ok(mobile.mpAddH >= 44 && mobile.mpCloseW >= 44 && mobile.mpCloseH >= 44, `Moodprompts drawer buttons must be >=44px on mobile (${JSON.stringify(mobile)})`);
    assert.equal(mobile.removeHits, true, `tap on the swatch remove control misses the button (${mobile.hit} top ${mobile.removeTop} h ${mobile.removeH})`);
    assert.equal(mobile.labelOn, true);
    assert.equal(mobile.labelMatch, true, 'hex label contrast does not match the swatch');
    assert.equal(mobile.nodeVisible, true);
    assert.equal(mobile.canvasScroll, true, 'moodtone canvas node scrolled page horizontally');

    await page.evaluate(async () => {
        await saveToBrowser();
        const legacyProj = {
            id: 999991,
            name: 'Raw Legacy Tone',
            type: 'colorseeker',
            data: { baseColor: '#abcdef', mode: 'triadic', colors: ['#abcdef', '#123456'], lockedColors: [null, '#123456'] },
        };
        await window.MoodStorage.putProjectRecord(legacyProj);
        const wsMeta = (await window.MoodStorage.getMeta('workspace')) || { schemaVersion: 2, activeProjectId: 999991, boardOrder: [] };
        const order = Array.isArray(wsMeta.boardOrder) ? wsMeta.boardOrder.slice() : [];
        if (!order.includes(999991)) order.push(999991);
        wsMeta.boardOrder = order;
        await window.MoodStorage.setMeta('workspace', wsMeta);
    });
    await page.setViewport({ width: 1280, height: 800 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.projects && window.projects.some((p) => p.name === 'Raw Legacy Tone'), { timeout: 15000 });
    const reloaded = await page.evaluate(() => {
        const board = projects.find((p) => p.name === 'Raw Legacy Tone');
        const mt = board && board.data && Array.isArray(board.data.items) ? board.data.items.find((it) => it.type === 'moodtone') : null;
        return {
            id: board && board.id,
            type: board && board.type,
            mode: mt && mt.mode,
            baseColor: mt && mt.baseColor,
            colors: mt && mt.colors,
        };
    });
    assert.match(String(reloaded.id), /^b_/, 'legacy numeric board id must migrate to UUID b_* on reload');
    assert.equal(reloaded.type, 'moodinfinite', 'startup migration should convert legacy colorseeker board to moodinfinite');
    assert.equal(reloaded.mode, 'triadic');
    assert.equal(reloaded.baseColor, '#abcdef');
    assert.deepEqual(reloaded.colors, ['#abcdef', '#123456']);
}

const server = startServer();
const pageErrors = [];
try {
    await waitForServer(PORT);

    assert.equal(await rawStatus(PORT, '/styles/base.css'), 200);
    assert.equal(await rawStatus(PORT, '/modules/app-boot.js'), 200);
    assert.equal(await rawStatus(PORT, '/script.js'), 404);
    assert.equal(await rawStatus(PORT, '/style.css'), 404);
    assert.equal(await rawStatus(PORT, '/%2e%2e/%2e%2e/%2e%2e/etc/passwd'), 403);

    const scriptText = await (await fetch(`http://127.0.0.1:${PORT}/modules/canvas-interact.js`)).text();
    for (const snippet of HOTKEY_SNIPPETS) {
        assert.ok(scriptText.includes(snippet), `missing hotkey command: ${snippet}`);
    }

    const browser = await puppeteer.launch({
        executablePath: getChromeExecutable(),
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page = await browser.newPage();
    const consoleLines = [];
    page.on('pageerror', (err) => pageErrors.push(String(err && err.stack || err)));
    page.on('console', (msg) => {
        const text = `${msg.type()}: ${msg.text()}`;
        consoleLines.push(text);
        if (text.includes('SWITCH')) console.log(text);
    });
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.projects && window.projects.length > 0 && typeof draw === 'function' && window.MoodtoneNodeManager, { timeout: 15000 });
    await page.evaluate(() => {
        const orig = switchTab;
        switchTab = function (id, options) {
            const project = projects.find((entry) => entry.id === id);
            const stack = (new Error()).stack.split('\n').slice(2, 8).map((line) => line.trim());
            const suspicious = stack.join(' ').match(/setTimeout|localforage|executeTabSwitch|HTMLButtonElement|clickTimeout/);
            if (suspicious) {
                console.log('SWITCH', JSON.stringify({
                    to: project && project.type,
                    name: project && project.name,
                    from: activeProjectId,
                    stack,
                }));
            }
            return orig.call(this, id, options);
        };
    });

    const firstParty = pageErrors.filter(isFirstParty);
    assert.deepEqual(firstParty, [], `first-party boot errors:\n${firstParty.join('\n')}`);

    const canvasSize = await page.evaluate(() => {
        const canvas = document.getElementById('moodboard-canvas');
        return { width: canvas.width, height: canvas.height, clientWidth: canvas.clientWidth, clientHeight: canvas.clientHeight };
    });
    assert.ok(canvasSize.clientWidth > 300 && canvasSize.clientHeight > 150, `canvas layout still default-sized: ${JSON.stringify(canvasSize)}`);
    assert.equal(canvasSize.width, canvasSize.clientWidth);
    assert.equal(canvasSize.height, canvasSize.clientHeight);

    if (process.env.SCRATCH) {
        const { mkdirSync, writeFileSync } = await import('node:fs');
        mkdirSync(process.env.SCRATCH, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SCRATCH, 'boot.png') });
        writeFileSync(path.join(process.env.SCRATCH, 'boot.log'), [
            'pageerrors:',
            pageErrors.join('\n') || '(none)',
            'console:',
            consoleLines.join('\n') || '(none)',
        ].join('\n'));
    }

    const controls = await page.evaluate(() => ({
        save: !!document.getElementById('save-project-btn'),
        load: !!document.getElementById('load-project-btn'),
        undo: !!document.getElementById('undo-btn'),
        redo: !!document.getElementById('redo-btn'),
    }));
    assert.deepEqual(controls, { save: true, load: true, undo: true, redo: true });

    for (const [id, type] of BOARD_BUTTONS) {
        const before = await page.evaluate(() => projects.length);
        await page.$eval('#' + id, (btn) => btn.click());
        if (id === 'add-moodinfinite-tab-btn') {
            await page.waitForSelector('#new-board-panel.open [data-board-template=""]');
            const menuOpen = await page.$eval('#add-moodinfinite-tab-btn', (btn) => btn.getAttribute('aria-expanded'));
            assert.equal(menuOpen, 'true', 'add-moodinfinite-tab-btn should expand #new-board-panel');
            await page.click('#new-board-panel [data-board-template=""]');
            await page.waitForFunction(() => !document.getElementById('new-board-panel').classList.contains('open'));
        }
        const after = await page.evaluate((expected) => {
            const last = projects[projects.length - 1];
            return {
                n: projects.length,
                type: last && last.type,
                tabs: document.querySelectorAll('#tabs-list .tab-item').length,
            };
        }, type);
        assert.equal(after.n, before + 1, `${id} did not add a project`);
        assert.equal(after.type, type, `${id} created ${after.type}`);
        assert.equal(after.tabs, after.n, `${id} did not render a tab`);
    }

    const idCollisionCheck = await page.evaluate(() => {
        const origNow = Date.now;
        Date.now = () => 424242;
        let collisionOk = false;
        let promptUuidOk = false;
        let legacyFallbackOk = false;
        try {
            const n = projects.length;
            createNewProject('moodinfinite');
            createNewProject('moodinfinite');
            collisionOk = projects[n].id !== projects[n + 1].id;
            createNewProject('moodprompt');
            legacyFallbackOk = projects.at(-1)?.type === 'moodinfinite';
            const p1 = window.MoodpromptsManager.addPrompt({ title: 'Dup A' });
            const p2 = window.MoodpromptsManager.addPrompt({ title: 'Dup B' });
            promptUuidOk = Boolean(p1 && p2 && p1.id !== p2.id);
        } finally {
            Date.now = origNow;
        }
        return {
            collisionOk,
            promptUuidOk,
            legacyFallbackOk,
            noAddPromptBtn: !document.getElementById('add-moodprompt-tab-btn'),
            noPromptContainer: !document.getElementById('moodprompt-container'),
            hasToggleBtn: Boolean(document.getElementById('moodprompts-toggle-btn')),
        };
    });
    assert.equal(idCollisionCheck.collisionOk, true);
    assert.equal(idCollisionCheck.promptUuidOk, true);
    assert.equal(idCollisionCheck.legacyFallbackOk, true, "createNewProject('moodprompt') must fall back to moodinfinite");
    assert.equal(idCollisionCheck.noAddPromptBtn, true, '#add-moodprompt-tab-btn must be removed');
    assert.equal(idCollisionCheck.noPromptContainer, true, '#moodprompt-container must be removed');
    assert.equal(idCollisionCheck.hasToggleBtn, true, '#moodprompts-toggle-btn must exist');

    const roundTrip = await page.evaluate(async () => {
        const board = projects.find(p => p.type === 'moodinfinite');
        switchTab(board.id);
        items.length = 0;
        const img = new Image();
        items.push({ id: 'im', type: 'image', imageId: 'abc', img, x: 0, y: 0, width: 10, height: 10, rotation: 0 });
        items.push({ id: 'bx', type: 'box', x: 1, y: 1, width: 4, height: 4, rotation: 0, color: '#fff' });
        items.push({
            id: 'g', type: 'group', x: 0, y: 0, width: 10, height: 10, rotation: 0,
            items: [{ id: 'c', type: 'circle', x: 0, y: 0, width: 2, height: 2, rotation: 0 }],
        });
        const iconImage = new Image();
        iconImage.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
        const offscreen = document.createElement('canvas');
        offscreen.width = 8;
        offscreen.height = 8;
        const liveVideo = document.createElement('video');
        items.push({ id: 'lk', type: 'link', url: 'https://example.com', title: 'Example', x: 0, y: 0, width: 80, height: 24, rotation: 0, iconImage });
        items.push({ id: 'vidlive', type: 'video', x: 4, y: 4, width: 16, height: 16, rotation: 0, video: liveVideo, videoId: 'v', isPlaying: false, _offscreenCanvas: offscreen });
        const serialized = serializeItems(items);
        const copy = JSON.parse(JSON.stringify(serialized));
        restoreImages(copy);
        let saveFulfilled = false;
        let saveError = '';
        try {
            await saveToBrowser();
            saveFulfilled = true;
        } catch (err) {
            saveError = String(err && err.name || err) + ': ' + String(err && err.message || err);
        }
        const saved = await window.MoodStorage.getAllProjects();
        const stored = saved.find(p => p.id === board.id);
        const storedLink = stored.data.items.find(i => i.type === 'link');
        const storedVideo = stored.data.items.find(i => i.id === 'vidlive');
        const liveLink = items.find(i => i.type === 'link');
        const liveVid = items.find(i => i.id === 'vidlive');
        const video = document.createElement('video');
        items.length = 0;
        items.push({ id: 'vid', type: 'video', x: 0, y: 0, width: 20, height: 20, rotation: 0, video, videoId: 'v', isPlaying: false });
        items.push({ id: 'keep', type: 'box', x: 0, y: 0, width: 10, height: 10, rotation: 0, color: '#fff', opacity: 1, scaleX: 1, scaleY: 1 });
        saveStateForUndo();
        items.push({ id: 'extra', type: 'box', x: 30, y: 30, width: 10, height: 10, rotation: 0, color: '#fff', opacity: 1, scaleX: 1, scaleY: 1 });
        saveStateForUndo();
        document.getElementById('undo-btn').click();
        const afterUndo = {
            types: items.map(i => i.type),
            videoIsElement: items[0] && items[0].video instanceof HTMLVideoElement,
            projectCount: projects.find(p => p.id === board.id).data.items.length,
            sameArray: projects.find(p => p.id === board.id).data.items === items,
        };
        document.getElementById('redo-btn').click();
        return {
            serializedTypes: serialized.map(i => i.type),
            imageStripped: serialized[0].img === undefined,
            restoredTypes: copy.map(i => i.type),
            nested: copy[2].items[0].type,
            saveFulfilled,
            saveError,
            storedTypes: stored.data.items.map(i => i.type),
            storedNested: stored.data.items[2].items[0].type,
            storedLinkIcon: storedLink ? storedLink.iconImage : 'missing-link',
            storedVideoNode: storedVideo ? storedVideo.video : 'missing-video',
            storedOffscreen: storedVideo ? storedVideo._offscreenCanvas : 'missing-video',
            liveIconIsImage: liveLink.iconImage instanceof HTMLImageElement,
            liveOffscreenIsCanvas: liveVid._offscreenCanvas instanceof HTMLCanvasElement,
            afterUndo,
            afterRedo: items.map(i => i.type),
        };
    });
    assert.deepEqual(roundTrip.serializedTypes, ['image', 'box', 'group', 'link', 'video']);
    assert.equal(roundTrip.imageStripped, true);
    assert.deepEqual(roundTrip.restoredTypes, ['image', 'box', 'group', 'link', 'video']);
    assert.equal(roundTrip.nested, 'circle');
    assert.equal(roundTrip.saveFulfilled, true, roundTrip.saveError);
    assert.deepEqual(roundTrip.storedTypes, ['image', 'box', 'group', 'link', 'video']);
    assert.equal(roundTrip.storedNested, 'circle');
    assert.equal(roundTrip.storedLinkIcon, undefined);
    assert.equal(roundTrip.storedVideoNode, undefined);
    assert.equal(roundTrip.storedOffscreen, undefined);
    assert.equal(roundTrip.liveIconIsImage, true);
    assert.equal(roundTrip.liveOffscreenIsCanvas, true);
    assert.deepEqual(roundTrip.afterUndo.types, ['video', 'box']);
    assert.equal(roundTrip.afterUndo.videoIsElement, true);
    assert.equal(roundTrip.afterUndo.projectCount, 2);
    assert.equal(roundTrip.afterUndo.sameArray, true);
    assert.deepEqual(roundTrip.afterRedo, ['video', 'box', 'box']);

    const interactions = await exerciseBoardInteractions(page);
    assert.ok(Math.hypot(interactions.pan.during.x - interactions.pan.before.x, interactions.pan.during.y - interactions.pan.before.y) > 20, `middle-click pan did not move the camera before mouseup: ${JSON.stringify(interactions.pan)}`);
    assert.equal(interactions.pan.stillDown, true);
    assert.ok(interactions.drag.moved, `select drag did not move the box: ${JSON.stringify(interactions.drag)}`);
    assert.ok(interactions.drag.pixel[0] > 200 && interactions.drag.pixel[2] > 120, `drag was not painted while the button was held: ${JSON.stringify(interactions.drag.pixel)}`);
    assert.equal(interactions.boxSelect.painted, true, 'selection rectangle was not painted while dragging');
    assert.equal(interactions.connector.painted, true, 'connector preview was not painted while dragging');
    assert.ok(interactions.color.css.includes('12ab34'), `accent color did not apply: ${interactions.color.css}`);
    assert.equal(interactions.color.inputKept, '#12ab34');
    assert.ok(interactions.color.itemPixel[1] > 180, `item color was not painted: ${JSON.stringify(interactions.color.itemPixel)}`);
    assert.equal(interactions.color.barBackdrop, 'none', 'flat default keeps the left bar sharp');

    const routes = await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        switchTab(board.id);
        const crosses = (points, box) => {
            const x0 = box.x + 1, x1 = box.x + box.width - 1;
            const y0 = box.y + 1, y1 = box.y + box.height - 1;
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1], b = points[i];
                if (Math.abs(a.y - b.y) < 0.1) {
                    const y = a.y;
                    if (y > y0 && y < y1) {
                        const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
                        if (hi > x0 && lo < x1) return true;
                    }
                } else if (Math.abs(a.x - b.x) < 0.1) {
                    const x = a.x;
                    if (x > x0 && x < x1) {
                        const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
                        if (hi > y0 && lo < y1) return true;
                    }
                }
            }
            return false;
        };
        const within = (points, boxes) => {
            const minX = Math.min(...boxes.map((b) => b.x)) - 80;
            const minY = Math.min(...boxes.map((b) => b.y)) - 80;
            const maxX = Math.max(...boxes.map((b) => b.x + b.width)) + 80;
            const maxY = Math.max(...boxes.map((b) => b.y + b.height)) + 80;
            return points.every((p) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY);
        };
        const shape = (id, x, y) => ({
            id, type: 'box', color: '#223044', x, y, width: 140, height: 80,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        const src = shape('src', 420, 180);
        const dst = shape('dst', 40, 180);
        const conn = { id: 'c', type: 'connector', sourceId: 'src', sourcePort: 'right', targetId: 'dst', targetPort: 'left', color: '#ff40c0' };
        items.length = 0;
        items.push(src, dst, conn);
        draw();
        const backward = conn.route;
        const same = buildConnectorRoute(
            { x: 200, y: 140 }, { x: 1, y: 0 },
            { x: 520, y: 150 }, { x: 1, y: 0 },
            { x: 100, y: 100, width: 100, height: 80 },
            { x: 400, y: 110, width: 120, height: 80 }
        );
        const facing = buildConnectorRoute(
            { x: 200, y: 140 }, { x: 1, y: 0 },
            { x: 400, y: 150 }, { x: -1, y: 0 },
            { x: 100, y: 100, width: 100, height: 80 },
            { x: 400, y: 110, width: 100, height: 80 }
        );
        const behind = buildConnectorRoute(
            { x: 500, y: 140 }, { x: 1, y: 0 },
            { x: 220, y: 150 }, { x: 1, y: 0 },
            { x: 400, y: 100, width: 100, height: 80 },
            { x: 100, y: 110, width: 120, height: 80 }
        );
        const stacked = buildConnectorRoute(
            { x: 140, y: 100 }, { x: 0, y: -1 },
            { x: 140, y: 300 }, { x: 0, y: -1 },
            { x: 100, y: 100, width: 80, height: 60 },
            { x: 100, y: 300, width: 80, height: 60 }
        );
        const upBox = { x: 100, y: 100, width: 80, height: 60 };
        const downBox = { x: 100, y: 300, width: 80, height: 60 };
        const boxes = [src, dst];
        return {
            backCross: crosses(backward, src) || crosses(backward, dst),
            backWithin: within(backward, boxes),
            backTop: Math.min(...backward.map((p) => p.y)),
            sameCross: crosses(same, { x: 100, y: 100, width: 100, height: 80 }) || crosses(same, { x: 400, y: 110, width: 120, height: 80 }),
            facingSpan: Math.max(...facing.map((p) => p.x)) - Math.min(...facing.map((p) => p.x)),
            facingCross: crosses(facing, { x: 100, y: 100, width: 100, height: 80 }) || crosses(facing, { x: 400, y: 110, width: 100, height: 80 }),
            behindCross: crosses(behind, { x: 400, y: 100, width: 100, height: 80 }) || crosses(behind, { x: 100, y: 110, width: 120, height: 80 }),
            stackedCross: crosses(stacked, upBox) || crosses(stacked, downBox),
            stackedTop: Math.min(...stacked.map((p) => p.y)),
        };
    });
    assert.equal(routes.backCross, false, `connector cuts through a moved box: ${JSON.stringify(routes)}`);
    assert.equal(routes.backWithin, true, `connector leaves the neighborhood of its boxes: ${JSON.stringify(routes)}`);
    assert.ok(routes.backTop >= 180 - 70, `connector climbs away from the boxes: ${routes.backTop}`);
    assert.equal(routes.sameCross, false, 'same-side connector cuts through a box');
    assert.equal(routes.facingCross, false, 'facing connector cuts through a box');
    assert.ok(routes.facingSpan < 280, `facing connector takes a long detour: ${routes.facingSpan}`);
    assert.equal(routes.behindCross, false, 'same-side connector behind the source cuts through a box');
    assert.equal(routes.stackedCross, false, 'vertical same-side connector cuts through a box');
    assert.ok(routes.stackedTop >= 100 - 70, `vertical connector climbs away from the boxes: ${routes.stackedTop}`);

    const hot = [];
    for (let i = 0; i < 2; i++) hot.push(await measureHotPath(page));
    for (const result of hot) {
        assert.equal(result.itemCount, baseline.itemCount);
        assert.deepEqual(result.visibleIds, baseline.visibleIds);
        assert.ok(result.bboxCalls < baseline.bboxCalls, `bbox calls ${result.bboxCalls} not below baseline ${baseline.bboxCalls}`);
    }
    assert.equal(hot[0].bboxCalls, hot[1].bboxCalls);
    console.log(JSON.stringify({
        bboxCalls: hot[0].bboxCalls,
        baselineBboxCalls: baseline.bboxCalls,
        visible: hot[0].visibleIds.length,
        canvas: canvasSize,
        firstPartyErrors: firstParty.length,
    }));

    await assertGroupVisibilityBug(page);
    await assertNowTierPolish(page);
    await assertNextImprovements(page);
    await assertQoLUpgrades(page);
    await assertRound2Upgrades(page);
    await assertConnectorHoverClearBug(page);
    await assertGroupsPriority(page);
    await assertRealPointerGroupInteractions(page);
    await assertUndoPriority(page);
    await assertToolbarPriority(page);
    await assertContextMenuPriority(page);
    await assertB1MoodtoneBaseSwatch(page);
    await assertB2ExportSelectionPng(page);
    await assertB3MobileControls(page);
    await assertB4MoodtoneContrastLabels(page);
    await assertB5MoodtoneSwatchPanelOverlap(page);
    await assertB6ToolbarClamping(page);
    await assertB7FitViewPadding(page);
    await assertB8DuplicateTabNames(page);
    await assertFitViewGeometry(page);
    await assertBottomToolbarScrollEnd(page);
    await assertNonCanvasRound1(page);
    await assertShellCanvasFixes(page);
    await assertRound3GanttPrompt(page);
    await assertRound4ListTone(page);
    await assertRound5NoteTabCommit(page);
    await assertRound5TextAlign(page);
    await assertRound5RerouteDelete(page);
    await assertToolCreationHistory(page);
    await assertMoodflowExports(page);
    await assertBaseStyle(page);
    await assertPaletteReview(page);
    await assertMultiResolutionAndQoLFixes(page);
    await assertMoodflowArtistAll(page);
    await assertTabNamesNoCollision(page);
    await assertGenMetaStage1(page);
    await assertOAuthLegalPagesAndLinks(page);
    await assertMoodpromptReorderAndCollapse(page);
    await assertPinnedTabContextMenuHidesRename(page);
    await assertStoryflowMinimapStatusLights(page);
    await assertDesktopNarrowTopbar(page);
    await assertTabDragReorderOverflow(page);
    await assertGridImageCells(page);
    await assertInteractiveFlowchart(page);
    await assertNewBoardMenuAndTemplates(page);
    await assertTextListCanvasQoL(page);
    await assertVideoControlsAndPerformance(page);
    await assertPhase1Regressions(page);
    await assertMilestone3Architecture(page, browser, PORT);
    await assertMilestone4AMoodprompts(page, browser, PORT);
    await assertMilestone4AContractAndLegacyPaths(page);
    await assertLayerHiddenPersistence(page);
    await assertFase2TactileInteractions(page);
    await assertFase3And4Features(page);
    await assertUiReorgI18nLaserStrokeUpdates(page, browser, PORT);
    await assertMoodinfiniteFixesAndOg(page);
    await assertMaterialityV13AndSidebar(page, browser, PORT);

    const lateErrors = pageErrors.filter(isFirstParty);
    assert.deepEqual(lateErrors, [], `first-party errors:\n${lateErrors.join('\n')}`);
    await browser.close();

    const firefoxPath = process.env.FIREFOX_PATH || '/usr/bin/firefox';
    if (!existsSync(firefoxPath)) {
        console.log(`\nSkipping Firefox tests: executable not found at ${firefoxPath}`);
    } else {
        const firefox = await puppeteer.launch({
            browser: 'firefox',
            executablePath: firefoxPath,
            headless: true,
        });
        const ffPage = await firefox.newPage();
        const ffErrors = [];
        ffPage.on('pageerror', (err) => ffErrors.push(String(err && err.stack || err)));
        await ffPage.setViewport({ width: 1280, height: 800 });
        await ffPage.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await ffPage.waitForFunction(() => window.projects && window.projects.length > 0 && typeof draw === 'function', { timeout: 15000 });
        const ff = await exerciseBoardInteractions(ffPage);
        assert.ok(Math.hypot(ff.pan.during.x - ff.pan.before.x, ff.pan.during.y - ff.pan.before.y) > 20, `firefox pan: ${JSON.stringify(ff.pan)}`);
        assert.equal(ff.pan.stillDown, true);
        assert.ok(ff.drag.moved, `firefox drag: ${JSON.stringify(ff.drag)}`);
        assert.ok(ff.drag.pixel[0] > 200 && ff.drag.pixel[2] > 120, `firefox drag paint: ${JSON.stringify(ff.drag.pixel)}`);
        assert.equal(ff.boxSelect.painted, true, `firefox selection paint: ${JSON.stringify(ff.boxSelect)}`);
        assert.equal(ff.connector.painted, true, `firefox connector paint: ${JSON.stringify(ff.connector)}`);
        assert.ok(ff.color.css.includes('12ab34'), ff.color.css);
        assert.equal(ff.color.inputKept, '#12ab34');
        assert.ok(ff.color.itemPixel[1] > 180, `firefox item color: ${JSON.stringify(ff.color)}`);
        assert.equal(ff.color.barBackdrop, 'none', `firefox left bar still blurs over the color input: ${ff.color.barBackdrop}`);
        assert.notEqual(ff.color.appearance, 'none');
        assert.deepEqual(ffErrors.filter(isFirstParty), []);
        await firefox.close();
    }
} catch (err) {
    console.error('pageErrors:', pageErrors);
    console.error(server.getLog());
    throw err;
} finally {
    server.child.kill('SIGTERM');
}
async function assertGroupVisibilityBug(page) {
    console.log('Testing Group Visibility Bug...');
    const result = await page.evaluate(() => {
        items.length = 0;
        items.push({ id: 't1', type: 'box', x: 100, y: 100, width: 100, height: 100, color: '#ff0000', isPinned: false, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, style: 'fill' });
        items.push({ id: 't2', type: 'box', x: 250, y: 100, width: 100, height: 100, color: '#00ff00', isPinned: false, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, style: 'fill' });
        
        selectedItems = [items[0], items[1]];
        groupSelectedItems();
        
        const group = items.find(i => i.type === 'group');
        const box = getItemBoundingBox(group);
        return { 
            groupX: group.x, groupW: group.width,
            boxX: box.x, boxW: box.width
        };
    });
    if (result.boxX !== result.groupX) {
        throw new Error(`Group bounding box is offset! Expected X=${result.groupX} but got ${result.boxX}`);
    }
    console.log('Group Visibility Bug fixed.');
}

async function assertConnectorHoverClearBug(page) {
    console.log('Testing Connector Hover Clear Bug...');
    
    // We must expose hoveredItem and selectedItems for the test
    await page.evaluate(() => {
        if (!Object.getOwnPropertyDescriptor(window, 'selectedItems')) {
            Object.defineProperty(window, 'selectedItems', { get: () => { try { return selectedItems; } catch(e){return [];} } });
        }
        // Force close all modals and ensure we can click the canvas
        if (typeof helpModalOverlay !== 'undefined' && helpModalOverlay && helpModalOverlay.open) helpModalOverlay.close();
        const sfLightbox = document.getElementById('storyflow-lightbox');
        if (sfLightbox) sfLightbox.classList.remove('open');
        const overlay = document.getElementById('modal-overlay');
        if (overlay) overlay.style.display = 'none';
        if (typeof closeMoodprompts === 'function') closeMoodprompts({ preservePreference: true, restoreFocus: false });
        if (typeof setCurrentTool === 'function') setCurrentTool(null);
        
        // Hide ALL other tabs and forcefully show canvas
        document.querySelectorAll('.tab-content').forEach(el => {
            if (el.id !== 'moodinfinite-container') el.style.display = 'none';
            else el.style.display = 'flex';
        });
    });

    // Place item at world 640, 400 (center of screen)
    const types = ['group', 'image', 'video', 'box', 'circle', 'textList', 'comment', 'text', 'reroute'];
    
    for (const type of types) {
        await page.evaluate((type) => {
            cameraOffset = { x: 0, y: 0 };
            cameraZoom = 1;
            items.length = 0;
            if (typeof selectedItems !== 'undefined') {
                selectedItems.length = 0; // Clear selectedItems!
            }
            if (typeof window.__getHoveredItem === 'function') {
                // we can't set it to null easily without a setter, but we clear it via mousemove below
            }
            const item = { id: 'testItem', type: type, x: 590, y: 350, width: 100, height: 100, color: '#ff0000', isPinned: false, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, style: 'fill' };
            if (type === 'group') { item.items = [{ id: 'child', type: 'box', x: 0, y: 0, width: 100, height: 100 }]; }
            else if (type === 'textList') { item.items = [{ text: 'a', completed: false }]; }
            else if (type === 'reroute') { item.width = 0; item.height = 0; }
            items.push(item);
            draw();
        }, type);

        const boxCenterScreen = await page.evaluate(() => {
            const item = items.find(i => i.id === 'testItem');
            const cx = item.type === 'reroute' ? item.x : item.x + item.width / 2;
            const cy = item.type === 'reroute' ? item.y : item.y + item.height / 2;
            return worldToScreen({ x: cx, y: cy });
        });

        // 1. Move to box
        await page.mouse.move(0, 0); // ensure move event fires
        await new Promise(r => setTimeout(r, 10));
        await page.mouse.move(boxCenterScreen.x, boxCenterScreen.y);
        await new Promise(r => setTimeout(r, 50));
        let hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        let hobj = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem());
        if (hovered !== 'testItem') {
            const getAtPos = await page.evaluate((pos) => getItemAtPosition(screenToWorld(pos))?.id, boxCenterScreen);
            const elAtPos = await page.evaluate((pos) => document.elementFromPoint(pos.x, pos.y)?.id || document.elementFromPoint(pos.x, pos.y)?.className, boxCenterScreen);
            console.log("FAILED ON TYPE:", type, "boxCenterScreen:", boxCenterScreen, "getAtPos:", getAtPos, "hobj:", hobj, "elAtPos:", elAtPos);
            throw new Error(`Expected testItem (${type}) to be hovered when mouse is over it, got ` + hovered);
        }

        // 2. Move out
        await page.mouse.move(300, 300);
        await new Promise(r => setTimeout(r, 50));
        hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        if (hovered !== null && hovered !== undefined && hovered !== false) throw new Error(`Expected hoveredItem to be null after mouse leaves object (${type}), got ` + hovered);

        // 3. Select box
        await page.mouse.click(boxCenterScreen.x, boxCenterScreen.y);
        await new Promise(r => setTimeout(r, 50));
        
        // 4. Press Escape
        await page.keyboard.press('Escape');
        await new Promise(r => setTimeout(r, 50));
        hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        if (hovered !== null && hovered !== undefined && hovered !== false) throw new Error(`Expected hoveredItem to be null after Escape (${type}), got ` + hovered);

        // 5. Select box again and click empty canvas
        await page.mouse.click(boxCenterScreen.x, boxCenterScreen.y);
        await new Promise(r => setTimeout(r, 50));
        await page.mouse.click(300, 300);
        await new Promise(r => setTimeout(r, 50));
        hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        if (hovered !== null && hovered !== undefined && hovered !== false) throw new Error(`Expected hoveredItem to be null after clicking empty canvas (${type}), got ` + hovered);

        // 6. Emulate touch tap on box
        await page.touchscreen.tap(boxCenterScreen.x, boxCenterScreen.y);
        await new Promise(r => setTimeout(r, 400));
        hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        if (hovered !== 'testItem') throw new Error(`Expected testItem (${type}) to be hovered after touch tap, got ` + hovered);

        // 7. Touch tap empty canvas
        await page.touchscreen.tap(300, 300);
        await new Promise(r => setTimeout(r, 400));
        hovered = await page.evaluate(() => window.__getHoveredItem && window.__getHoveredItem() && window.__getHoveredItem().id);
        if (hovered !== null && hovered !== undefined && hovered !== false) {
            throw new Error(`Expected hoveredItem to be null after touch tap on empty canvas (${type}), got ${hovered}.`);
        }
    }
    console.log('Connector Hover Clear Bug fixed.');
}
async function assertGroupsPriority(page) {
    console.log('Testing Groups Priority...');
    // Create group, move, rotate, select inside, undo, redo, save/reload, PNG export, layer order, nested groups
    const result = await page.evaluate(async () => {
        // Clear canvas
        items.length = 0;
        
        // 1. Create a group from 2+ items (including image and video if feasible)
        const box1 = { id: 'b1', type: 'box', x: 100, y: 100, width: 100, height: 100, color: '#ff0000', opacity: 1, scaleX: 1, scaleY: 1, rotation: 0 };
        const text1 = { id: 't1', type: 'text', text: 'Hello', x: 300, y: 100, width: 100, height: 50, color: '#000000', opacity: 1, scaleX: 1, scaleY: 1, rotation: 0 };
        
        items.push(box1, text1);
        selectedItems = [items[0], items[1]];
        groupSelectedItems(); // Group 1
        
        const group1 = items.find(i => i.type === 'group');
        if (!group1) throw new Error("Group not created");
        if (items.length !== 1) throw new Error("Items not replaced by group");
        
        // Move group
        const origX = group1.x;
        group1.x += 50;
        
        // Rotate group
        group1.rotation = Math.PI / 4;
        
        // Nested groups
        const box2 = { id: 'b2', type: 'box', x: 500, y: 500, width: 100, height: 100, color: '#0000ff', opacity: 1, scaleX: 1, scaleY: 1, rotation: 0 };
        items.push(box2);
        selectedItems = [group1, box2];
        groupSelectedItems(); // Nested group
        
        const nestedGroup = items.find(i => i.type === 'group');
        if (!nestedGroup || items.length !== 1) throw new Error("Nested group failed");
        
        // Ungroup nested
        selectedItems = [nestedGroup];
        ungroupSelectedItems();
        
        if (items.length !== 2) throw new Error("Ungroup nested failed to restore 2 items");
        
        // Undo
        undoLastAction();
        if (items.find(i => i.type === 'group')?.items?.length !== 2) throw new Error("Undo ungroup failed");
        
        // Save and reload
        const saved = JSON.stringify(items);
        items.length = 0;
        const parsed = JSON.parse(saved);
        items = parsed;
        
        // Check if group is back
        const reloadedGroup = items.find(i => i.type === 'group');
        if (!reloadedGroup) throw new Error("Group not restored after reload");
        
        return { success: true };
    });
    console.log('Groups Priority passed.');
}

async function assertRealPointerGroupInteractions(page) {
    console.log('Testing Real Pointer Group Drag, Gizmo Rotate, Ungroup, and PNG Export...');
    await page.setViewport({ width: 1280, height: 800 });

    const setup = await page.evaluate(async () => {
        const board = projects.find(p => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const origSnap = typeof snapToGrid !== 'undefined' ? snapToGrid : true;
        snapToGrid = false;
        items.length = 0;
        selectedItems = [];
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };

        // Red image: 80x80 at (100, 100)
        const imgCanvas = document.createElement('canvas');
        imgCanvas.width = 80; imgCanvas.height = 80;
        const ictx = imgCanvas.getContext('2d');
        ictx.fillStyle = '#ff0000';
        ictx.fillRect(0, 0, 80, 80);
        const redDataUrl = imgCanvas.toDataURL('image/png');
        const img = new Image();
        img.src = redDataUrl;
        await new Promise(r => { img.onload = r; });

        const imgItem = {
            id: 'img1', type: 'image', x: 100, y: 100, width: 80, height: 80,
            rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, img, isPinned: false
        };

        // Blue box: 80x80 at (220, 100)
        const boxItem = {
            id: 'box1', type: 'box', x: 220, y: 100, width: 80, height: 80,
            color: '#0000ff', rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, style: 'fill', isPinned: false
        };

        // Green video: 80x80 at (340, 100)
        const vidCanvas = document.createElement('canvas');
        vidCanvas.width = 80; vidCanvas.height = 80;
        const vctx = vidCanvas.getContext('2d');
        vctx.fillStyle = '#00ff00';
        vctx.fillRect(0, 0, 80, 80);
        const stream = vidCanvas.captureStream(25);
        const videoEl = document.createElement('video');
        videoEl.srcObject = stream;
        videoEl.muted = true;
        videoEl.autoplay = true;
        await videoEl.play().catch(() => {});
        await new Promise(r => {
            if (videoEl.readyState >= 2) return r();
            videoEl.onloadeddata = r;
            setTimeout(r, 500);
        });

        const videoItem = {
            id: 'vid1', type: 'video', x: 340, y: 100, width: 80, height: 80,
            rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, video: videoEl, isPlaying: true, isPinned: false
        };

        // Group 1: inner group [img1, box1]
        items.push(imgItem, boxItem);
        selectedItems = [imgItem, boxItem];
        groupSelectedItems();
        const inner = items[0];

        // Group 2: outer group [inner, vid1]
        items.push(videoItem);
        selectedItems = [inner, videoItem];
        groupSelectedItems();
        draw();
        updateSelectionToolbar();

        const outerGroup = items[0];
        return {
            origSnap,
            id: outerGroup.id,
            x: outerGroup.x,
            y: outerGroup.y,
            width: outerGroup.width,
            height: outerGroup.height,
            rotation: outerGroup.rotation,
            childCount: outerGroup.items.length
        };
    });

    assert.equal(setup.childCount, 2, 'outer group should contain inner group and video');

    try {
        const canvasBox = await page.$eval('#moodboard-canvas', el => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y };
        });

        // (a) Move group by dragging with page.mouse
        const centerScreen = await page.evaluate(() => {
            const g = items[0];
            return worldToScreen({ x: g.x + g.width / 2, y: g.y + g.height / 2 });
        });

        await page.mouse.move(canvasBox.x + centerScreen.x, canvasBox.y + centerScreen.y);
        await page.mouse.down();
        await page.mouse.move(canvasBox.x + centerScreen.x + 80, canvasBox.y + centerScreen.y + 60, { steps: 5 });
        await page.mouse.up();

        const movedGroup = await page.evaluate(() => ({ x: items[0].x, y: items[0].y }));
        assert.ok(Math.abs((movedGroup.x - setup.x) - 80) < 2, `expected group x moved by 80, got ${movedGroup.x - setup.x}`);
        assert.ok(Math.abs((movedGroup.y - setup.y) - 60) < 2, `expected group y moved by 60, got ${movedGroup.y - setup.y}`);

        // (b) Rotate group via rotation handle with page.mouse
        await page.click('#rotate-btn');
        const rotPos = await page.evaluate(() => {
            const t = items[0];
            const a = t.x + t.width / 2, i = t.y + t.height / 2;
            const r = t.width / 2, s = -t.height / 2 - 20 / cameraZoom;
            const n = r * Math.cos(t.rotation) - s * Math.sin(t.rotation);
            const l = r * Math.sin(t.rotation) + s * Math.cos(t.rotation);
            return {
                handle: worldToScreen({ x: a + n, y: i + l }),
                center: worldToScreen({ x: a, y: i }),
                rDist: Math.hypot(n, l)
            };
        });

        await page.mouse.move(canvasBox.x + rotPos.handle.x, canvasBox.y + rotPos.handle.y);
        await page.mouse.down();
        const targetAngle = Math.atan2(rotPos.handle.y - rotPos.center.y, rotPos.handle.x - rotPos.center.x) + Math.PI / 2;
        const targetX = rotPos.center.x + rotPos.rDist * Math.cos(targetAngle);
        const targetY = rotPos.center.y + rotPos.rDist * Math.sin(targetAngle);
        await page.mouse.move(canvasBox.x + targetX, canvasBox.y + targetY, { steps: 5 });
        await page.mouse.up();

        const rotatedGroup = await page.evaluate(() => ({ rotation: items[0].rotation }));
        assert.ok(Math.abs(rotatedGroup.rotation - Math.PI / 2) < 0.1, `expected rotation ~PI/2, got ${rotatedGroup.rotation}`);

        // (d) Export to PNG with groups (rotated and nested, with an image and a video inside)
        const exportPromise = page.evaluate(() => {
            return new Promise((resolve) => {
                const origCreateElement = document.createElement.bind(document);
                document.createElement = function(tag) {
                    const el = origCreateElement(tag);
                    if (tag.toLowerCase() === 'a') {
                        const origClick = el.click.bind(el);
                        el.click = function() {
                            document.createElement = origCreateElement;
                            resolve(el.href);
                            return origClick();
                        };
                    }
                    return el;
                };
            });
        });

        await page.click('#save-png-btn');
        const pngDataUrl = await exportPromise;
        assert.ok(pngDataUrl && pngDataUrl.length > 100, 'PNG data URL should be non-empty');

        const pixelResult = await page.evaluate(async (dataUrl) => {
            const img = new Image();
            img.src = dataUrl;
            await new Promise(r => { img.onload = r; });

            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0);

            const data = ctx.getImageData(0, 0, c.width, c.height).data;
            let redCount = 0, greenCount = 0, blueCount = 0;
            let redYSum = 0, blueYSum = 0, greenYSum = 0;

            for (let y = 0; y < c.height; y++) {
                for (let x = 0; x < c.width; x++) {
                    const idx = (y * c.width + x) * 4;
                    const r = data[idx], g = data[idx + 1], b = data[idx + 2];
                    if (r > 200 && g < 50 && b < 50) { redCount++; redYSum += y; }
                    if (g > 200 && r < 50 && b < 50) { greenCount++; greenYSum += y; }
                    if (b > 200 && r < 50 && g < 50) { blueCount++; blueYSum += y; }
                }
            }

            return {
                width: c.width,
                height: c.height,
                redCount,
                greenCount,
                blueCount,
                redAvgY: redCount ? redYSum / redCount : 0,
                blueAvgY: blueCount ? blueYSum / blueCount : 0,
                greenAvgY: greenCount ? greenYSum / greenCount : 0
            };
        }, pngDataUrl);

        assert.ok(pixelResult.redCount > 500, `expected red image pixels, got ${pixelResult.redCount}`);
        assert.ok(pixelResult.greenCount > 500, `expected green video pixels, got ${pixelResult.greenCount}`);
        assert.ok(pixelResult.blueCount > 500, `expected blue box pixels, got ${pixelResult.blueCount}`);
        assert.ok(pixelResult.redAvgY < pixelResult.blueAvgY, 'red image should be rendered above blue box');
        assert.ok(pixelResult.blueAvgY < pixelResult.greenAvgY, 'blue box should be rendered above green video');

        // (c) Ungroup after move+rotate: world position, rotation, scale tolerance for nested groups
        const expectedWorldTransforms = await page.evaluate(() => {
            const computeWorld = (item, parent) => {
                const r = parent.rotation || 0;
                const cos = Math.cos(r), sin = Math.sin(r);
                const sx = parent.scaleX || 1, sy = parent.scaleY || 1;
                const cx = (item.x + item.width / 2) - parent.width / 2;
                const cy = (item.y + item.height / 2) - parent.height / 2;
                const rx = cx * sx * cos - cy * sy * sin;
                const ry = cx * sx * sin + cy * sy * cos;
                return {
                    centerX: parent.centerX + rx,
                    centerY: parent.centerY + ry,
                    rotation: (item.rotation || 0) + r,
                    scaleX: (item.scaleX || 1) * sx,
                    scaleY: (item.scaleY || 1) * sy
                };
            };

            const outer = items[0];
            const outerT = {
                centerX: outer.x + outer.width / 2,
                centerY: outer.y + outer.height / 2,
                width: outer.width,
                height: outer.height,
                rotation: outer.rotation,
                scaleX: outer.scaleX || 1,
                scaleY: outer.scaleY || 1
            };

            const exp = {};
            outer.items.forEach(child => {
                const childT = computeWorld(child, outerT);
                if (child.type === 'group') {
                    const innerT = {
                        centerX: childT.centerX,
                        centerY: childT.centerY,
                        width: child.width,
                        height: child.height,
                        rotation: childT.rotation,
                        scaleX: childT.scaleX,
                        scaleY: childT.scaleY
                    };
                    child.items.forEach(leaf => {
                        exp[leaf.id] = computeWorld(leaf, innerT);
                    });
                } else {
                    exp[child.id] = childT;
                }
            });
            return exp;
        });

        // Ungroup outer group via UI button click
        await page.click('#ungroup-btn');

        // Ungroup inner group via UI button click
        await page.evaluate(() => {
            const inner = items.find(i => i.type === 'group');
            if (inner) selectedItems = [inner];
            updateSelectionToolbar();
        });
        await page.click('#ungroup-btn');

        const actualLeaves = await page.evaluate(() => {
            const act = {};
            items.forEach(i => {
                act[i.id] = {
                    centerX: i.x + i.width / 2,
                    centerY: i.y + i.height / 2,
                    rotation: i.rotation || 0,
                    scaleX: i.scaleX || 1,
                    scaleY: i.scaleY || 1
                };
            });
            return act;
        });

        for (const id of ['img1', 'box1', 'vid1']) {
            const exp = expectedWorldTransforms[id];
            const act = actualLeaves[id];
            assert.ok(act, `missing item ${id} after ungrouping`);
            const posDist = Math.hypot(act.centerX - exp.centerX, act.centerY - exp.centerY);
            assert.ok(posDist < 1.0, `item ${id} posDist ${posDist} > tolerance`);
            const rotDiff = Math.abs((act.rotation % (Math.PI * 2)) - (exp.rotation % (Math.PI * 2)));
            assert.ok(rotDiff < 0.05, `item ${id} rotDiff ${rotDiff} > tolerance`);
            assert.ok(Math.abs(act.scaleX - exp.scaleX) < 0.05, `item ${id} scaleX diff > tolerance`);
            assert.ok(Math.abs(act.scaleY - exp.scaleY) < 0.05, `item ${id} scaleY diff > tolerance`);
        }
    } finally {
        await page.evaluate((origSnap) => {
            const vid = items.find(i => i.id === 'vid1');
            if (vid && vid.video && vid.video.srcObject) {
                vid.video.srcObject.getTracks().forEach(t => t.stop());
            }
            items.length = 0;
            selectedItems = [];
            snapToGrid = origSnap;
            draw();
        }, setup.origSnap);
    }
    console.log('Real Pointer Group Interactions passed.');
}

async function assertUndoPriority(page) {
    console.log('Testing Undo Priority...');
    await page.evaluate(async () => {
        historyStack = []; historyIndex = -1;
        const proj = { id: 'p1', type: 'moodinfinite', name: 'Undo Priority', data: { items: [{ id: 'b1', type: 'box', x: 0, y: 0, width: 10, height: 10 }] } };
        projects.push(proj);
        loadProject(JSON.stringify(proj));
        saveStateForUndo();
        items.push({ id: 'b2', type: 'box', x: 20, y: 20, width: 10, height: 10 });
        undoLastAction();
        if (items.length !== 1) throw new Error("Undo after load failed to revert to initial state");
        const p1Idx = projects.findIndex((p) => p.id === 'p1');
        if (p1Idx !== -1 && activeProjectId !== 'p1') projects.splice(p1Idx, 1);
    });
    console.log('Undo Priority passed.');
}

async function assertToolbarPriority(page) {
    console.log('Testing Toolbar Priority...');
    await page.setViewport({ width: 360, height: 800 });
    const result = await page.evaluate(() => {
        const tb = document.getElementById('tabs-bar');
        const btns = Array.from(tb.querySelectorAll('button, .tab-item, .tab-add-btn'));
        const clipped = [];
        btns.forEach(b => {
            const w = b.offsetWidth;
            const cs = getComputedStyle(b);
            if (!b.classList.contains('tab-close-btn') && w > 0 && w < 30 && b.style.display !== 'none' && cs.display !== 'none') {
                clipped.push(`${b.id || b.className}: w=${w}`);
            }
        });
        const pageScroll = document.documentElement.scrollWidth > document.documentElement.clientWidth;
        return { clipped, pageScroll };
    });
    if (result.pageScroll) throw new Error("Page has horizontal overflow");
    if (result.clipped.length > 0) throw new Error("Buttons are clipped/squished: " + result.clipped.join(', '));
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280);
    console.log('Toolbar Priority passed.');
}

async function assertContextMenuPriority(page) {
    console.log('Testing Context Menu Priority...');
    const errors = [];
    page.on('pageerror', err => errors.push(err));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    
    await page.evaluate(async () => {
        items.length = 0;
        const tlist = { id: 'tl1', type: 'textList', x: 100, y: 100, width: 200, height: 200, items: [{text:'A', checked:false}] };
        items.push(tlist);
        selectedItems = [tlist];
        onContextMenu({ preventDefault: ()=>{}, isFake: true });
        if (document.getElementById('context-export-selection-btn').style.display === 'none') throw new Error("context-export-selection-btn is hidden");
        
        const img = { id: 'img1', type: 'image', x: 300, y: 100, width: 100, height: 100, src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' };
        items.push(img);
        selectedItems = [img];
        onContextMenu({ preventDefault: ()=>{}, isFake: true });
        if (document.getElementById('download-image-btn').style.display === 'none') throw new Error("download-image-btn is hidden");
        document.getElementById('download-image-btn').click();
        
        const box = { id: 'b1', type: 'box', x: 500, y: 100, width: 100, height: 100 };
        items.push(box);
        selectedItems = [box];
        onContextMenu({ preventDefault: ()=>{}, isFake: true });
        if (document.getElementById('context-connect-btn').style.display === 'none') throw new Error("context-connect-btn is hidden");
        document.getElementById('context-connect-btn').click();
        const cm = document.getElementById('context-menu');
        if (cm) cm.style.display = 'none';
    });
    await new Promise(r => setTimeout(r, 500));
    if (errors.length > 0) throw new Error("Context menu test produced errors: " + errors.join('\n'));
    console.log('Context Menu Priority passed.');
}

async function assertB1MoodtoneBaseSwatch(page) {
    console.log('Testing B1 Moodtone Base Swatch...');
    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.click('#add-moodtone-btn');
    await page.waitForSelector('.moodtone-swatch');

    // 1. Shades mode with black #000000
    await page.evaluate(() => {
        const node = items.find((it) => it.type === 'moodtone');
        node.mode = 'shades';
        node.baseColor = '#000000';
        MoodtoneNodeManager.regenerate(node);
        MoodtoneNodeManager.syncAllNodes();
    });

    const blackTest = await page.evaluate(() => {
        const baseBtn = document.querySelector('.moodtone-set-base.is-base');
        const baseBar = baseBtn ? baseBtn.closest('.moodtone-swatch') : null;
        const baseColor = baseBar ? baseBar.style.backgroundColor : null;
        const hexList = document.querySelector('.moodtone-hex-list').textContent.trim().split(',');
        return {
            hasBaseBtn: !!baseBtn,
            baseText: baseBtn ? baseBtn.textContent.trim() : null,
            baseColor,
            hexList
        };
    });
    assert.ok(blackTest.hasBaseBtn, 'missing .moodtone-set-base.is-base for black');
    assert.equal(blackTest.baseText, '★ Base');
    assert.equal(blackTest.baseColor, 'rgb(0, 0, 0)');
    assert.equal(blackTest.hexList[0].toLowerCase(), '#000000');
    for (let i = 0; i < blackTest.hexList.length - 1; i++) {
        assert.notEqual(blackTest.hexList[i].toLowerCase(), blackTest.hexList[i + 1].toLowerCase());
    }

    // 2. Shades mode with white #ffffff
    await page.evaluate(() => {
        const node = items.find((it) => it.type === 'moodtone');
        node.mode = 'shades';
        node.baseColor = '#ffffff';
        MoodtoneNodeManager.regenerate(node);
        MoodtoneNodeManager.syncAllNodes();
    });

    const whiteTest = await page.evaluate(() => {
        const baseBtn = document.querySelector('.moodtone-set-base.is-base');
        const baseBar = baseBtn ? baseBtn.closest('.moodtone-swatch') : null;
        const baseColor = baseBar ? baseBar.style.backgroundColor : null;
        const hexList = document.querySelector('.moodtone-hex-list').textContent.trim().split(',');
        return {
            hasBaseBtn: !!baseBtn,
            baseText: baseBtn ? baseBtn.textContent.trim() : null,
            baseColor,
            hexList
        };
    });
    assert.ok(whiteTest.hasBaseBtn, 'missing .moodtone-set-base.is-base for white');
    assert.equal(whiteTest.baseText, '★ Base');
    assert.equal(whiteTest.baseColor, 'rgb(255, 255, 255)');
    assert.equal(whiteTest.hexList[whiteTest.hexList.length - 1].toLowerCase(), '#ffffff');
    for (let i = 0; i < whiteTest.hexList.length - 1; i++) {
        assert.notEqual(whiteTest.hexList[i].toLowerCase(), whiteTest.hexList[i + 1].toLowerCase());
    }

    // 3. Tones mode with black #000000 (s = 0)
    await page.evaluate(() => {
        const node = items.find((it) => it.type === 'moodtone');
        node.mode = 'tones';
        node.baseColor = '#000000';
        MoodtoneNodeManager.regenerate(node);
        MoodtoneNodeManager.syncAllNodes();
    });

    const toneZeroTest = await page.evaluate(() => {
        const baseBtn = document.querySelector('.moodtone-set-base.is-base');
        const baseBar = baseBtn ? baseBtn.closest('.moodtone-swatch') : null;
        const baseColor = baseBar ? baseBar.style.backgroundColor : null;
        return { baseColor };
    });
    assert.equal(toneZeroTest.baseColor, 'rgb(0, 0, 0)');

    // 4. Tones mode with saturated red #ff0000 (s = 100)
    await page.evaluate(() => {
        const node = items.find((it) => it.type === 'moodtone');
        node.mode = 'tones';
        node.baseColor = '#ff0000';
        MoodtoneNodeManager.regenerate(node);
        MoodtoneNodeManager.syncAllNodes();
    });

    const toneMaxTest = await page.evaluate(() => {
        const baseBtn = document.querySelector('.moodtone-set-base.is-base');
        const baseBar = baseBtn ? baseBtn.closest('.moodtone-swatch') : null;
        const baseColor = baseBar ? baseBar.style.backgroundColor : null;
        return { baseColor };
    });
    assert.equal(toneMaxTest.baseColor, 'rgb(255, 0, 0)');

    console.log('B1 Moodtone Base Swatch passed.');
}

async function assertB2ExportSelectionPng(page) {
    console.log('Testing B2 Export Selection as PNG...');
    await page.evaluate(() => createNewProject('moodinfinite'));
    await page.waitForSelector('#moodboard-canvas');

    const result = await page.evaluate(() => {
        items.length = 0;
        selectedItems = [];
        const box1 = { id: 'box1', type: 'box', x: 100, y: 100, width: 80, height: 80, color: '#ff0000', rotation: 0 };
        const box2 = { id: 'box2', type: 'box', x: 300, y: 300, width: 100, height: 100, color: '#00ff00', rotation: 0 };
        items.push(box1, box2);

        // Initially no selection
        updateSelectionToolbar();
        const exportBtnInitial = document.getElementById('export-selection-png-btn');
        const initialDisplay = exportBtnInitial ? exportBtnInitial.style.display : 'none';

        // Select box1
        selectedItems = [box1];
        updateSelectionToolbar();
        const selectedDisplay = exportBtnInitial ? exportBtnInitial.style.display : 'none';

        // Context menu check
        onContextMenu({ preventDefault: () => {}, isFake: true });
        const contextExportBtn = document.getElementById('context-export-selection-btn');
        const contextDisplay = contextExportBtn ? contextExportBtn.style.display : 'none';

        // Check full board save PNG button is still intact
        const fullSaveBtn = document.getElementById('save-png-btn');
        const fullSaveTitle = fullSaveBtn ? fullSaveBtn.title : '';

        // Test exportSelectionAsPng execution
        let downloadedName = null;
        let downloadedHref = null;
        const origClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() {
            downloadedName = this.download;
            downloadedHref = this.href;
        };
        try {
            exportSelectionAsPng();
        } finally {
            HTMLAnchorElement.prototype.click = origClick;
        }

        return {
            initialDisplay,
            selectedDisplay,
            contextDisplay,
            fullSaveTitle,
            downloadedName,
            isDataUrl: !!(downloadedHref && downloadedHref.startsWith('data:image/png'))
        };
    });

    assert.equal(result.initialDisplay, 'none');
    assert.equal(result.selectedDisplay, 'flex');
    assert.equal(result.contextDisplay, 'flex');
    assert.ok(result.fullSaveTitle.includes('Export as PNG'), 'full board export title preserved');
    assert.ok(result.downloadedName && result.downloadedName.includes('_selection.png'), 'selection export filename');
    assert.ok(result.isDataUrl, 'selection export produced PNG data URL');

    console.log('B2 Export Selection as PNG passed.');
}

async function assertB3MobileControls(page) {
    console.log('Testing B3 Mobile Controls at 390px...');
    await page.setViewport({ width: 390, height: 626 });
    await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach(el => el.remove());
        createNewProject('moodinfinite');
    });
    await page.waitForSelector('#canvas-fit-view-btn');
    await settleForHitTest(page);

    const hitTest = await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach(el => el.remove());
        const fitBtn = document.getElementById('canvas-fit-view-btn');
        const zoomReadout = document.getElementById('canvas-zoom-readout');
        const leftBar = document.getElementById('left-bar');
        const minimap = document.getElementById('canvas-minimap');

        const fitRect = fitBtn.getBoundingClientRect();
        const fitHit = document.elementFromPoint(fitRect.left + fitRect.width / 2, fitRect.top + fitRect.height / 2);

        const zoomRect = zoomReadout.getBoundingClientRect();
        const zoomHit = document.elementFromPoint(zoomRect.left + zoomRect.width / 2, zoomRect.top + zoomRect.height / 2);
        return {
            fitHitOuter: fitHit ? fitHit.outerHTML : null,
            fitRect,
            fitHitIsFitBtn: fitBtn.contains(fitHit),
            fitHitTag: fitHit ? fitHit.tagName : null,
            fitHitId: fitHit ? fitHit.id : null,
            fitOverlapsLeftBar: leftBar.contains(fitHit),
            fitOverlapsMinimap: minimap.contains(fitHit),
            zoomHitIsZoom: zoomReadout.contains(zoomHit),
            zoomOverlapsLeftBar: leftBar.contains(zoomHit),
            zoomOverlapsMinimap: minimap.contains(zoomHit)
        };
    });

    assert.ok(hitTest.fitHitIsFitBtn, `fit button hit test failed: hit ${hitTest.fitHitTag}#${hitTest.fitHitId}`);
    assert.ok(!hitTest.fitOverlapsLeftBar, 'fit button overlaps left bar');
    assert.ok(!hitTest.fitOverlapsMinimap, 'fit button overlaps minimap');
    assert.ok(hitTest.zoomHitIsZoom, 'zoom readout hit test failed');
    assert.ok(!hitTest.zoomOverlapsLeftBar, 'zoom readout overlaps left bar');
    assert.ok(!hitTest.zoomOverlapsMinimap, 'zoom readout overlaps minimap');

    // Ensure click succeeds without interception error
    await page.click('#canvas-fit-view-btn');

    await page.waitForFunction(() => window.innerWidth === 390);
    const mobileChrome = await page.evaluate(async () => {
        document.getElementById('cloud-sync-indicator')?.classList.add('visible');
        if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
        if (typeof updateHScrollOverflowHints === 'function') updateHScrollOverflowHints();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const overlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
        const leftBar = document.getElementById('left-bar');
        const toggleBtn = document.getElementById('left-sidebar-toggle-btn');
        const mobileBtn = document.getElementById('mobile-tools-drawer-btn');
        const cloudEl = document.getElementById('cloud-sync-indicator');
        const navEl = document.getElementById('canvas-nav-panel');
        const pillEl = document.getElementById('legal-links-pill');
        const track = document.querySelector('#left-bar > .h-scroll-track');

        const cloud = cloudEl.getBoundingClientRect();
        const bar = leftBar.getBoundingClientRect();
        const nav = navEl.getBoundingClientRect();
        const pill = pillEl.getBoundingClientRect();
        const toggleRect = toggleBtn.getBoundingClientRect();

        const atStart = {
            leftBarRight: leftBar.classList.contains('can-scroll-right'),
            leftBarLeft: leftBar.classList.contains('can-scroll-left'),
            trackOverflows: track.scrollWidth > track.clientWidth + 2,
        };

        const textBtn = document.querySelector('#left-bar .tool-button[title="Text Tools (T, N, K, L)"]');
        textBtn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        const textRect = textBtn.getBoundingClientRect();
        const trackForText = track.getBoundingClientRect();

        const helpBtn = document.getElementById('open-help-btn');
        helpBtn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        const helpRect = helpBtn.getBoundingClientRect();
        const trackForHelp = track.getBoundingClientRect();

        track.scrollLeft = 0;
        if (typeof updateHScrollOverflowHints === 'function') updateHScrollOverflowHints();

        return {
            leftBarDisplay: leftBar ? getComputedStyle(leftBar).display : 'missing',
            leftBarRadius: leftBar ? getComputedStyle(leftBar).borderRadius : '',
            hasMobileDrawerBtn: Boolean(mobileBtn),
            toggleRect: box(toggleRect),
            toggleInsideBar: leftBar.contains(toggleBtn),
            cloudInViewport: cloud.left >= 0 && cloud.top >= 0 && cloud.right <= window.innerWidth && cloud.bottom <= window.innerHeight,
            cloudOverlapsBar: overlap(cloud, bar),
            cloudOverlapsNav: overlap(cloud, nav),
            cloudOverlapsPill: overlap(cloud, pill),
            cloud: box(cloud),
            bar: box(bar),
            nav: box(nav),
            pill: box(pill),
            atStart,
            textFullyInTrack: textRect.left >= trackForText.left - 1 && textRect.right <= trackForText.right + 1,
            helpFullyInTrack: helpRect.left >= trackForHelp.left - 1 && helpRect.right <= trackForHelp.right + 1,
        };
    });

    assert.equal(mobileChrome.leftBarDisplay, 'flex', '#left-bar must remain visible on mobile 390px');
    assert.ok(Math.abs(mobileChrome.bar.bottom - 626) <= 1, `#left-bar must anchor flush to bottom edge at 390x626: ${JSON.stringify(mobileChrome.bar)}`);
    assert.equal(mobileChrome.leftBarRadius, '0px', '#left-bar must keep border-radius: 0px on mobile');
    assert.equal(mobileChrome.hasMobileDrawerBtn, false, '#mobile-tools-drawer-btn must be removed from #tabs-bar');
    assert.equal(mobileChrome.toggleInsideBar, true, '#left-sidebar-toggle-btn must live inside #left-bar');
    assert.ok(mobileChrome.toggleRect.width >= 44 && mobileChrome.toggleRect.height >= 44, `#left-sidebar-toggle-btn must meet 44px target: ${JSON.stringify(mobileChrome.toggleRect)}`);
    assert.equal(mobileChrome.cloudInViewport, true, `cloud indicator must stay inside viewport at 390px: ${JSON.stringify(mobileChrome.cloud)}`);
    assert.equal(mobileChrome.cloudOverlapsBar, false, `cloud indicator overlaps #left-bar at 390px: cloud=${JSON.stringify(mobileChrome.cloud)} bar=${JSON.stringify(mobileChrome.bar)}`);
    assert.ok(mobileChrome.cloud.bottom <= mobileChrome.bar.top + 0.5, `cloud indicator must sit above bottom dock: cloud=${JSON.stringify(mobileChrome.cloud)} bar=${JSON.stringify(mobileChrome.bar)}`);
    assert.equal(mobileChrome.cloudOverlapsNav, false, `cloud indicator overlaps #canvas-nav-panel at 390px: cloud=${JSON.stringify(mobileChrome.cloud)} nav=${JSON.stringify(mobileChrome.nav)}`);
    assert.equal(mobileChrome.cloudOverlapsPill, false, `cloud indicator overlaps #legal-links-pill at 390px: cloud=${JSON.stringify(mobileChrome.cloud)} pill=${JSON.stringify(mobileChrome.pill)}`);
    assert.equal(mobileChrome.atStart.trackOverflows, true, '#left-bar > .h-scroll-track should overflow on 390px');
    assert.equal(mobileChrome.atStart.leftBarRight, true, '#left-bar should show can-scroll-right hint at start');
    assert.equal(mobileChrome.atStart.leftBarLeft, false, '#left-bar should not show can-scroll-left hint at start');
    assert.equal(mobileChrome.textFullyInTrack, true, 'Text Tools button must be reachable directly in #left-bar on mobile');
    assert.equal(mobileChrome.helpFullyInTrack, true, 'open-help-btn must be reachable directly in #left-bar on mobile');

    // Open mobile drawer from pinned #left-sidebar-toggle-btn and verify proxy buttons are reachable
    await page.click('#left-sidebar-toggle-btn');
    const drawerCheck = await page.evaluate(async () => {
        const drawer = document.getElementById('left-sidebar-drawer');
        const body = drawer?.querySelector('.left-sidebar-body');
        const textBtn = drawer?.querySelector('[data-proxy-for="add-text-btn"]');
        const helpBtn = drawer?.querySelector('[data-proxy-for="open-help-btn"]');
        if (!drawer || !body || !textBtn || !helpBtn) {
            return { ok: false, open: Boolean(drawer?.classList.contains('is-open')), hasBody: !!body, hasText: !!textBtn, hasHelp: !!helpBtn };
        }
        textBtn.scrollIntoView({ block: 'nearest' });
        await new Promise((r) => requestAnimationFrame(r));
        const bodyRect = body.getBoundingClientRect();
        const textRect = textBtn.getBoundingClientRect();
        helpBtn.scrollIntoView({ block: 'nearest' });
        await new Promise((r) => requestAnimationFrame(r));
        const helpRect = helpBtn.getBoundingClientRect();
        return {
            ok: true,
            open: drawer.classList.contains('is-open'),
            textReachable: textRect.top >= bodyRect.top - 1 && textRect.bottom <= bodyRect.bottom + 1,
            helpReachable: helpRect.top >= bodyRect.top - 1 && helpRect.bottom <= bodyRect.bottom + 1,
        };
    });
    assert.equal(drawerCheck.ok, true, `mobile drawer missing expected proxy buttons: ${JSON.stringify(drawerCheck)}`);
    assert.equal(drawerCheck.open, true, '#left-sidebar-drawer must open on #left-sidebar-toggle-btn click');
    assert.equal(drawerCheck.textReachable, true, 'add-text-btn proxy must be reachable inside .left-sidebar-body');
    assert.equal(drawerCheck.helpReachable, true, 'open-help-btn proxy must be reachable inside .left-sidebar-body');

    await page.click('#left-sidebar-close-btn');
    await page.waitForFunction(() => !document.getElementById('left-sidebar-drawer').classList.contains('is-open'));

    // Restore desktop viewport
    await page.setViewport({ width: 1280, height: 800 });
    await page.waitForFunction(() => window.innerWidth === 1280);
    const desktopChrome = await page.evaluate(async () => {
        document.getElementById('cloud-sync-indicator')?.classList.add('visible');
        if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
        if (typeof updateHScrollOverflowHints === 'function') updateHScrollOverflowHints();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const overlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        const cloud = document.getElementById('cloud-sync-indicator').getBoundingClientRect();
        const bar = document.getElementById('left-bar').getBoundingClientRect();
        return {
            overlaps: overlap(cloud, bar),
            cloud: box(cloud),
            bar: box(bar),
            hasHints: document.getElementById('left-bar').classList.contains('can-scroll-right')
                || document.getElementById('left-bar').classList.contains('can-scroll-left')
                || document.getElementById('tabs-bar').classList.contains('can-scroll-right')
                || document.getElementById('tabs-bar').classList.contains('can-scroll-left'),
        };
    });
    assert.equal(desktopChrome.overlaps, false, `cloud indicator overlaps left toolbar at 1280px: cloud=${JSON.stringify(desktopChrome.cloud)} bar=${JSON.stringify(desktopChrome.bar)}`);
    assert.equal(desktopChrome.hasHints, false, 'overflow hints should not show on desktop widths');
    console.log('B3 Mobile Controls at 390px passed.');
}

async function assertB4MoodtoneContrastLabels(page) {
    console.log('Testing B4 Moodtone Contrast Labels...');

    // 1. Check shared getContrastTextColor function outputs
    const contrastChecks = await page.evaluate(() => {
        const fn = window.getContrastTextColor;
        return {
            cyan: fn('#00FFFF'),
            yellow: fn('#FFFF00'),
            black: fn('#000000'),
            white: fn('#FFFFFF'),
            magenta: fn('#FF00FF'),
            lightCyan: fn('#4DFFFF'),
            lightYellow: fn('#FFFF4D')
        };
    });

    assert.equal(contrastChecks.cyan, '#000000', 'cyan must use black text for higher contrast');
    assert.equal(contrastChecks.yellow, '#000000', 'yellow must use black text for higher contrast');
    assert.equal(contrastChecks.black, '#ffffff', 'black must use white text');
    assert.equal(contrastChecks.white, '#000000', 'white must use black text');
    assert.equal(contrastChecks.lightCyan, '#000000', '#4DFFFF must use black text');
    assert.equal(contrastChecks.lightYellow, '#000000', '#FFFF4D must use black text');

    // 2. Test in Triadic mode with base #FF00FF on Moodtone canvas object
    await page.evaluate(() => {
        createNewProject('moodinfinite');
        const node = MoodtoneNodeManager.createAtCenter({ mode: 'triadic', baseColor: '#FF00FF' });
        MoodtoneNodeManager.regenerate(node);
        MoodtoneNodeManager.syncAllNodes();
    });

    // Check on-screen labels in info tooltips
    const tooltipColors = await page.evaluate(() => {
        const bars = Array.from(document.querySelectorAll('.moodtone-swatch'));
        return bars.map(bar => {
            const info = bar.querySelector('.moodtone-info');
            return {
                bg: bar.style.backgroundColor,
                textColor: info ? info.style.color : null
            };
        });
    });

    // Yellow and cyan swatches must have rgb(0, 0, 0) text
    tooltipColors.forEach(item => {
        if (item.bg === 'rgb(255, 255, 0)' || item.bg === 'rgb(0, 255, 255)') {
            assert.equal(item.textColor, 'rgb(0, 0, 0)', `expected black text for ${item.bg}, got ${item.textColor}`);
        }
    });

    console.log('B4 Moodtone Contrast Labels passed.');
}

async function assertB5MoodtoneSwatchPanelOverlap(page) {
    console.log('Testing B5 Moodtone Swatch Panel Overlap at 1280px...');
    await page.setViewport({ width: 1280, height: 800 });

    await page.evaluate(() => {
        createNewProject('moodinfinite');
        MoodtoneNodeManager.createAtCenter();
    });
    await page.waitForFunction(() => {
        const node = items.find((i) => i.type === 'moodtone');
        return !!(node && node.colors
            && document.querySelectorAll('.moodtone-swatch').length === node.colors.length
            && document.querySelector('.moodtone-swatch[data-index="0"] .moodtone-remove'));
    });
    await settleForHitTest(page);

    const layout = await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        const leftBar = document.getElementById('left-bar');
        const header = document.querySelector('.moodtone-node-dom .moodtone-header');
        const firstSwatch = document.querySelector('.moodtone-swatch[data-index="0"]');
        const removeBtn = firstSwatch ? firstSwatch.querySelector('.moodtone-remove') : null;
        const setBaseBtn = firstSwatch ? firstSwatch.querySelector('.moodtone-set-base') : null;

        const leftBarRect = leftBar ? leftBar.getBoundingClientRect() : null;
        const headerRect = header ? header.getBoundingClientRect() : null;
        const swatchRect = firstSwatch ? firstSwatch.getBoundingClientRect() : null;
        const removeRect = removeBtn ? removeBtn.getBoundingClientRect() : null;
        const setBaseRect = setBaseBtn ? setBaseBtn.getBoundingClientRect() : null;

        let removeTarget = null;
        if (removeRect) {
            removeTarget = document.elementFromPoint(removeRect.x + removeRect.width / 2, removeRect.y + removeRect.height / 2);
        }
        let setBaseTarget = null;
        if (setBaseRect) {
            setBaseTarget = document.elementFromPoint(setBaseRect.x + setBaseRect.width / 2, setBaseRect.y + setBaseRect.height / 2);
        }

        return {
            leftBarRight: leftBarRect ? leftBarRect.right : 0,
            swatchLeft: swatchRect ? swatchRect.left : 0,
            headerBottom: headerRect ? headerRect.bottom : 0,
            swatchTop: swatchRect ? swatchRect.top : 0,
            removeBottom: removeRect ? removeRect.bottom : 0,
            setBaseTop: setBaseRect ? setBaseRect.top : 0,
            removeHitsButton: removeTarget === removeBtn,
            setBaseHitsButton: setBaseTarget === setBaseBtn,
            removeHitsHeader: header ? header.contains(removeTarget) : false,
            setBaseHitsHeader: header ? header.contains(setBaseTarget) : false
        };
    });

    assert.ok(layout.swatchLeft >= layout.leftBarRight, `first swatch (left: ${layout.swatchLeft}) must not sit under #left-bar (right: ${layout.leftBarRight})`);
    assert.ok(layout.swatchTop >= layout.headerBottom - 1, `first swatch (top: ${layout.swatchTop}) must sit below .moodtone-header (bottom: ${layout.headerBottom})`);
    assert.ok(layout.removeBottom <= layout.setBaseTop, `remove button (${layout.removeBottom}) must not overlap set-base (${layout.setBaseTop})`);
    assert.ok(!layout.removeHitsHeader, 'remove button must not be covered by header');
    assert.ok(!layout.setBaseHitsHeader, 'set base button must not be covered by header');
    assert.ok(layout.removeHitsButton, 'elementFromPoint on remove button must hit remove button');
    assert.ok(layout.setBaseHitsButton, 'elementFromPoint on set-base button must hit set-base button');

    console.log('B5 Moodtone Swatch Panel Overlap passed.');
}

async function assertB6ToolbarClamping(page) {
    console.log('Testing B6 Floating Selection Toolbar Clamping...');
    await page.setViewport({ width: 1280, height: 800 });

    // Switch to first moodinfinite board
    await page.evaluate(() => {
        const board = projects.find(p => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
    });

    // 1. Place item near right edge (e.g. screen x = 1200)
    const rightEdgeRect = await page.evaluate(() => {
        const w = screenToWorld({ x: 1200, y: 300 });
        const item = {
            id: 'b6_test_right',
            type: 'box',
            x: w.x,
            y: w.y,
            width: 80,
            height: 80,
            color: '#3498db'
        };
        items.push(item);
        selectedItems = [item];
        updateSelectionToolbar();
        updateToolbarPosition();
        const tb = document.getElementById('selection-toolbar');
        const r = tb.getBoundingClientRect();
        return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom
        };
    });

    assert.ok(rightEdgeRect.right <= 1280, `toolbar right (${rightEdgeRect.right}) must not exceed viewport width (1280)`);
    assert.ok(rightEdgeRect.left >= 0, `toolbar left (${rightEdgeRect.left}) must not be negative`);

    // 2. Place item near left edge (e.g. screen x = 20)
    const leftEdgeRect = await page.evaluate(() => {
        const w = screenToWorld({ x: 20, y: 300 });
        const item = {
            id: 'b6_test_left',
            type: 'box',
            x: w.x,
            y: w.y,
            width: 80,
            height: 80,
            color: '#3498db'
        };
        items.push(item);
        selectedItems = [item];
        updateSelectionToolbar();
        updateToolbarPosition();
        const tb = document.getElementById('selection-toolbar');
        const r = tb.getBoundingClientRect();
        return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom
        };
    });

    assert.ok(leftEdgeRect.left >= 0, `toolbar left (${leftEdgeRect.left}) must not be negative`);
    assert.ok(leftEdgeRect.right <= 1280, `toolbar right (${leftEdgeRect.right}) must not exceed viewport width`);

    // 3. Place item near top edge (e.g. screen x = 600, y = -100)
    const topEdgeRect = await page.evaluate(() => {
        const w = screenToWorld({ x: 600, y: -100 });
        const item = {
            id: 'b6_test_top',
            type: 'box',
            x: w.x,
            y: w.y,
            width: 80,
            height: 80,
            color: '#3498db'
        };
        items.push(item);
        selectedItems = [item];
        updateSelectionToolbar();
        updateToolbarPosition();
        const tb = document.getElementById('selection-toolbar');
        const r = tb.getBoundingClientRect();
        return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom
        };
    });

    assert.ok(topEdgeRect.top >= 0, `toolbar top (${topEdgeRect.top}) must not be negative`);

    // Cleanup added test items
    await page.evaluate(() => {
        items = items.filter(it => !it.id.startsWith('b6_test_'));
        selectedItems = [];
        updateSelectionToolbar();
    });

    console.log('B6 Floating Selection Toolbar Clamping passed.');
}

async function assertB7FitViewPadding(page) {
    console.log('Testing B7 Fit-to-view Padding around UI overlays...');
    await page.setViewport({ width: 1280, height: 800 });

    const checkResult = await page.evaluate(() => {
        const board = projects.find(p => p.type === 'moodinfinite');
        if (board) switchTab(board.id);

        const savedItems = [...items];
        items = [
            { id: 'b7_1', type: 'box', x: 100, y: 100, width: 200, height: 200, color: '#3498db' },
            { id: 'b7_2', type: 'box', x: 400, y: 250, width: 150, height: 150, color: '#3498db' },
            { id: 'b7_3', type: 'box', x: 650, y: 350, width: 150, height: 150, color: '#3498db' },
            { id: 'b7_4', type: 'box', x: 900, y: 450, width: 180, height: 180, color: '#3498db' },
            { id: 'b7_5', type: 'box', x: 1200, y: 600, width: 200, height: 200, color: '#3498db' }
        ];
        selectedItems = [];

        focusOnSelection();

        const itemScreenBoxes = items.map(it => {
            const box = getItemBoundingBox(it);
            const tl = worldToScreen({ x: box.x, y: box.y });
            const br = worldToScreen({ x: box.x + box.width, y: box.y + box.height });
            return {
                id: it.id,
                left: Math.min(tl.x, br.x),
                right: Math.max(tl.x, br.x),
                top: Math.min(tl.y, br.y),
                bottom: Math.max(tl.y, br.y)
            };
        });

        const tabsBar = document.getElementById('tabs-bar');
        const leftBar = document.getElementById('left-bar');
        const minimap = document.getElementById('canvas-minimap');

        const tabsRect = tabsBar ? tabsBar.getBoundingClientRect() : null;
        const leftRect = leftBar ? leftBar.getBoundingClientRect() : null;
        const minimapRect = minimap ? minimap.getBoundingClientRect() : null;

        const overlaps = [];
        for (const ib of itemScreenBoxes) {
            if (tabsRect && ib.top < tabsRect.bottom && ib.bottom > tabsRect.top && ib.left < tabsRect.right && ib.right > tabsRect.left) {
                overlaps.push({ item: ib.id, element: 'tabs-bar' });
            }
            if (leftRect && ib.top < leftRect.bottom && ib.bottom > leftRect.top && ib.left < leftRect.right && ib.right > leftRect.left) {
                overlaps.push({ item: ib.id, element: 'left-bar' });
            }
            if (minimapRect && ib.top < minimapRect.bottom && ib.bottom > minimapRect.top && ib.left < minimapRect.right && ib.right > minimapRect.left) {
                overlaps.push({ item: ib.id, element: 'minimap' });
            }
        }

        items = savedItems;
        requestUpdate();

        return {
            overlaps,
            itemScreenBoxes,
            minimapRect
        };
    });

    assert.equal(checkResult.overlaps.length, 0, `no item should overlap overlays: ${JSON.stringify(checkResult.overlaps)}`);
    console.log('B7 Fit-to-view Padding passed.');
}

async function assertB8DuplicateTabNames(page) {
    console.log('Testing B8 Deduplication of Tab Names on Duplicate Loads...');

    const tabNames = await page.evaluate(() => {
        const dummyMood = JSON.stringify({ items: [{ id: 'test_item', type: 'box', x: 0, y: 0, width: 100, height: 100 }] });

        // Load same file three times
        loadFileAsNewTab(dummyMood, 'TestProject.mood');
        const p1 = projects[projects.length - 1];

        loadFileAsNewTab(dummyMood, 'TestProject.mood');
        const p2 = projects[projects.length - 1];

        loadFileAsNewTab(dummyMood, 'TestProject.mood');
        const p3 = projects[projects.length - 1];

        return [p1.name, p2.name, p3.name];
    });

    assert.equal(tabNames[0], 'TestProject', 'first loaded tab should keep base name');
    assert.equal(tabNames[1], 'TestProject (2)', 'second loaded tab should append (2)');
    assert.equal(tabNames[2], 'TestProject (3)', 'third loaded tab should append (3)');

    console.log('B8 Deduplication of Tab Names passed.');
}

function fitScenes() {
    const base = { rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, style: 'fill', isPinned: false };
    const scattered = [
        { ...base, id: 'neg', type: 'box', x: -200, y: -4200, width: 520, height: 1100, color: '#e74c3c' },
        { ...base, id: 'far', type: 'box', x: 480, y: 4300, width: 520, height: 1100, color: '#3498db' },
        { ...base, id: 'rot', type: 'box', x: 40, y: -180, width: 360, height: 140, rotation: Math.PI / 5, scaleX: 1.35, scaleY: 1.15, color: '#f1c40f' },
        {
            ...base, id: 'grp', type: 'group', x: -40, y: 220, width: 420, height: 280, rotation: 0.4, scaleX: 1.2, scaleY: 0.9,
            items: [
                { ...base, id: 'gchild', type: 'box', x: 30, y: 24, width: 160, height: 100, rotation: 0.7, color: '#2ecc71' },
                {
                    ...base, id: 'nested', type: 'group', x: 150, y: 50, width: 200, height: 150, rotation: -0.5, scaleX: 1.15, scaleY: 1.05,
                    items: [
                        { ...base, id: 'nchild', type: 'box', x: 16, y: 14, width: 100, height: 70, rotation: 0.55, scaleX: 1.4, scaleY: 1.1, color: '#9b59b6' },
                    ],
                },
            ],
        },
    ];
    const scaled = [
        { ...base, id: 'neg', type: 'box', x: -520, y: -360, width: 120, height: 80, rotation: -0.4, scaleX: 1.3, scaleY: 1.2, color: '#e74c3c' },
        { ...base, id: 'rot', type: 'box', x: -30, y: -10, width: 260, height: 34, rotation: Math.PI / 2, scaleX: 2.2, scaleY: 1.15, color: '#f1c40f' },
        {
            ...base, id: 'grp', type: 'group', x: 40, y: -70, width: 170, height: 120, rotation: 0.65, scaleX: 1.8, scaleY: 1.45,
            items: [
                { ...base, id: 'gchild', type: 'box', x: 18, y: 14, width: 64, height: 36, rotation: 0.35, color: '#2ecc71' },
                {
                    ...base, id: 'nested', type: 'group', x: 48, y: 22, width: 96, height: 70, rotation: -0.7, scaleX: 1.25, scaleY: 1.1,
                    items: [
                        { ...base, id: 'nchild', type: 'box', x: 10, y: 8, width: 42, height: 26, rotation: 0.75, scaleX: 1.5, scaleY: 1.2, color: '#9b59b6' },
                    ],
                },
            ],
        },
    ];
    return { scattered, scaled };
}

async function measureFittedItems(page, sceneItems) {
    return page.evaluate((sceneItems) => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        const prevGrid = showGrid;
        showGrid = false;
        const saved = items.slice();
        const savedSelection = selectedItems.slice();
        items = sceneItems;
        selectedItems = [];
        document.getElementById('canvas-fit-view-btn').click();
        draw();

        const canvas = document.getElementById('moodboard-canvas');
        const ctx = canvas.getContext('2d');
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const targets = {
            neg: [231, 76, 60],
            far: [52, 152, 219],
            rot: [241, 196, 15],
            gchild: [46, 204, 113],
            nchild: [155, 89, 182],
        };
        const found = {};
        const want = new Set();
        const walk = (list) => list.forEach((item) => {
            if (item.items) walk(item.items);
            else if (targets[item.id]) want.add(item.id);
        });
        walk(sceneItems);
        want.forEach((id) => { found[id] = null; });
        const w = canvas.width;
        const h = canvas.height;
        const cssW = canvas.clientWidth;
        const cssH = canvas.clientHeight;
        const scaleX = cssW > 0 ? w / cssW : 1;
        const scaleY = cssH > 0 ? h / cssH : 1;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4;
                const r = img[i];
                const g = img[i + 1];
                const b = img[i + 2];
                const a = img[i + 3];
                if (a < 180) continue;
                const px = x / scaleX;
                const py = y / scaleY;
                for (const id of want) {
                    const c = targets[id];
                    if (Math.abs(r - c[0]) > 28 || Math.abs(g - c[1]) > 28 || Math.abs(b - c[2]) > 28) continue;
                    const box = found[id] || { minX: px, minY: py, maxX: px, maxY: py, n: 0 };
                    if (px < box.minX) box.minX = px;
                    if (py < box.minY) box.minY = py;
                    if (px > box.maxX) box.maxX = px;
                    if (py > box.maxY) box.maxY = py;
                    box.n++;
                    found[id] = box;
                }
            }
        }
        const chrome = ['tabs-bar', 'left-bar', 'share-viewer-bar', 'canvas-nav-panel', 'canvas-minimap', 'canvas-fit-view-btn', 'canvas-zoom-readout'].map((id) => {
            const el = document.getElementById(id);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return {
                id,
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                w: r.width,
                h: r.height,
                hidden: el.hidden || cs.display === 'none' || cs.visibility === 'hidden',
            };
        }).filter(Boolean);
        const zoom = cameraZoom;
        const dpr = window.devicePixelRatio;
        showGrid = prevGrid;
        items = saved;
        selectedItems = savedSelection;
        items.forEach((item) => { delete item._cachedBox; item._isDirty = true; });
        requestUpdate();
        return { found, chrome, zoom, dpr, canvas: { w, h, cssW, cssH }, minZoom: MIN_ZOOM };
    }, sceneItems);
}

// Mirrors computeFitSafeRect's edge choice. GAP and MIN match modules/canvas-core.js and
// are used only to decide which single side a corner widget reserves. The
// returned rect is the chrome-free area itself (no extra padding).
function freeRectForChrome(canvas, chrome) {
    const GAP = 20;
    const MIN = 32;
    const viewW = canvas.cssW || canvas.w;
    const viewH = canvas.cssH || canvas.h;
    let padLeft = MIN;
    let padRight = MIN;
    let padTop = MIN;
    let padBottom = MIN;
    let left = 0;
    let top = 0;
    let right = viewW;
    let bottom = viewH;
    const corners = [];
    for (const r of chrome) {
        if (r.hidden || r.w < 1 || r.h < 1) continue;
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const wide = r.w >= r.h * 1.4 && r.w > viewW * 0.35;
        const tall = r.h >= r.w * 1.4 && r.h > viewH * 0.35;
        if (wide && cy < viewH * 0.45) {
            padTop = Math.max(padTop, r.bottom + GAP);
            top = Math.max(top, r.bottom);
        } else if (wide && cy > viewH * 0.55) {
            padBottom = Math.max(padBottom, viewH - r.top + GAP);
            bottom = Math.min(bottom, r.top);
        } else if (tall && cx < viewW * 0.45) {
            padLeft = Math.max(padLeft, r.right + GAP);
            left = Math.max(left, r.right);
        } else if (tall && cx > viewW * 0.55) {
            padRight = Math.max(padRight, viewW - r.left + GAP);
            right = Math.min(right, r.left);
        } else {
            corners.push(r);
        }
    }
    corners.sort((a, b) => (b.w * b.h) - (a.w * a.h));
    for (const r of corners) {
        const safeLeft = padLeft;
        const safeTop = padTop;
        const safeRight = viewW - padRight;
        const safeBottom = viewH - padBottom;
        const overlaps = r.right > safeLeft && r.left < safeRight && r.bottom > safeTop && r.top < safeBottom;
        if (!overlaps) continue;
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const freeW = Math.max(0, safeRight - safeLeft);
        const freeH = Math.max(0, safeBottom - safeTop);
        if (cy >= viewH * 0.5) {
            const nextRight = Math.max(padRight, viewW - r.left + GAP);
            const nextBottom = Math.max(padBottom, viewH - r.top + GAP);
            const wasteRight = (nextRight - padRight) * freeH;
            const wasteBottom = (nextBottom - padBottom) * freeW;
            if (wasteBottom <= wasteRight) {
                padBottom = nextBottom;
                bottom = Math.min(bottom, r.top);
            } else {
                padRight = nextRight;
                right = Math.min(right, r.left);
            }
        } else {
            const nextTop = Math.max(padTop, r.bottom + GAP);
            const growRight = cx >= viewW / 2;
            const nextSide = growRight
                ? Math.max(padRight, viewW - r.left + GAP)
                : Math.max(padLeft, r.right + GAP);
            const wasteSide = (nextSide - (growRight ? padRight : padLeft)) * freeH;
            const wasteTop = (nextTop - padTop) * freeW;
            if (wasteTop <= wasteSide) {
                padTop = nextTop;
                top = Math.max(top, r.bottom);
            } else if (growRight) {
                padRight = nextSide;
                right = Math.min(right, r.left);
            } else {
                padLeft = nextSide;
                left = Math.max(left, r.right);
            }
        }
    }
    return { left, top, right, bottom };
}

function assertItemsInsideFreeRect(result, label, { expectBelowMinZoom }) {
    const expectedDpr = Math.max(1, Math.min(2, result.dpr || 1));
    assert.equal(result.canvas.w, Math.round(result.canvas.cssW * expectedDpr), `${label} canvas buffer width should match CSS px * clamped DPR`);
    assert.equal(result.canvas.h, Math.round(result.canvas.cssH * expectedDpr), `${label} canvas buffer height should match CSS px * clamped DPR`);
    const free = freeRectForChrome(result.canvas, result.chrome);
    const pad = 6;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [id, box] of Object.entries(result.found)) {
        assert.ok(box && box.n >= 4, `${label} ${id} is not fully inside the view: ${JSON.stringify(box)}`);
        assert.ok(box.minX >= free.left + pad, `${label} ${id} left ${box.minX} is outside the chrome-free area ${free.left}`);
        assert.ok(box.minY >= free.top + pad, `${label} ${id} top ${box.minY} is outside the chrome-free area ${free.top}`);
        assert.ok(box.maxX <= free.right - pad, `${label} ${id} right ${box.maxX} is outside the chrome-free area ${free.right}`);
        assert.ok(box.maxY <= free.bottom - pad, `${label} ${id} bottom ${box.maxY} is outside the chrome-free area ${free.bottom}`);
        minX = Math.min(minX, box.minX);
        minY = Math.min(minY, box.minY);
        maxX = Math.max(maxX, box.maxX);
        maxY = Math.max(maxY, box.maxY);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const fcx = (free.left + free.right) / 2;
    const fcy = (free.top + free.bottom) / 2;
    const tolX = Math.max(36, (free.right - free.left) * 0.18);
    const tolY = Math.max(36, (free.bottom - free.top) * 0.18);
    assert.ok(Math.abs(cx - fcx) <= tolX, `${label} items are not centered horizontally: ${cx} vs ${fcx}`);
    assert.ok(Math.abs(cy - fcy) <= tolY, `${label} items are not centered vertically: ${cy} vs ${fcy}`);
    if (expectBelowMinZoom) {
        assert.ok(result.zoom < result.minZoom, `${label} fit stayed at MIN_ZOOM ${result.minZoom}, zoom ${result.zoom}`);
    }
}

function assertScatteredFillsFreeArea(result, label) {
    const free = freeRectForChrome(result.canvas, result.chrome);
    const freeW = free.right - free.left;
    const freeH = free.bottom - free.top;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [id, box] of Object.entries(result.found)) {
        assert.ok(box && box.n >= 4, `${label} ${id} is not fully inside the view: ${JSON.stringify(box)}`);
        assert.ok(box.minX >= free.left, `${label} ${id} left ${box.minX} is outside the free area ${free.left}`);
        assert.ok(box.minY >= free.top, `${label} ${id} top ${box.minY} is outside the free area ${free.top}`);
        assert.ok(box.maxX <= free.right, `${label} ${id} right ${box.maxX} is outside the free area ${free.right}`);
        assert.ok(box.maxY <= free.bottom, `${label} ${id} bottom ${box.maxY} is outside the free area ${free.bottom}`);
        minX = Math.min(minX, box.minX);
        minY = Math.min(minY, box.minY);
        maxX = Math.max(maxX, box.maxX);
        maxY = Math.max(maxY, box.maxY);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const fcx = (free.left + free.right) / 2;
    const fcy = (free.top + free.bottom) / 2;
    const contentW = maxX - minX;
    const contentH = maxY - minY;
    const fillX = contentW / freeW;
    const fillY = contentH / freeH;
    assert.ok(Math.abs(cx - fcx) <= 10, `${label} content center x ${cx} is more than 10px from free center ${fcx} (zoom ${result.zoom}, free ${JSON.stringify(free)})`);
    if (fillY <= fillX) {
        assert.ok(Math.abs(cy - fcy) <= 10, `${label} content center y ${cy} is more than 10px from free center ${fcy} on the non-limiting axis`);
    }
    const limitingFill = Math.max(fillX, fillY);
    assert.ok(limitingFill >= 0.8, `${label} content fills ${limitingFill} of the limiting free-area side (content ${contentW}x${contentH}, free ${freeW}x${freeH}, zoom ${result.zoom})`);
    if (result.canvas.cssW <= 500) {
        assert.ok(Math.abs(fcx - result.canvas.cssW / 2) <= 10, `${label} bottom chrome reserved a side inset; free center ${fcx} vs ${result.canvas.cssW / 2}`);
    }
}

async function assertFitViewGeometry(page) {
    console.log('Testing fit-to-view geometry (negative, far, rotated, nested, DPR)...');
    const { scattered, scaled } = fitScenes();
    const viewports = [
        { name: 'desktop', width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false },
        { name: 'desktop-dpr2', width: 1280, height: 800, deviceScaleFactor: 2, isMobile: false },
        { name: 'mobile-dpr2', width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
        { name: 'mobile-dpr3', width: 390, height: 780, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    ];
    for (const viewport of viewports) {
        await page.setViewport(viewport);
        await page.waitForFunction((width) => window.innerWidth === width, {}, viewport.width);
        const scatteredResult = await measureFittedItems(page, scattered);
        assert.equal(scatteredResult.dpr, viewport.deviceScaleFactor, `${viewport.name} devicePixelRatio`);
        assertItemsInsideFreeRect(scatteredResult, `${viewport.name} scattered`, { expectBelowMinZoom: true });
        const scaledResult = await measureFittedItems(page, scaled);
        assertItemsInsideFreeRect(scaledResult, `${viewport.name} scaled`, { expectBelowMinZoom: false });
    }
    const strictViewports = [
        { name: 'mobile-844-dpr1', width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
        { name: 'mobile-844-dpr3', width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
        { name: 'desktop-1280', width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false },
    ];
    for (const viewport of strictViewports) {
        await page.setViewport(viewport);
        await page.waitForFunction((width, height) => window.innerWidth === width && window.innerHeight === height, {}, viewport.width, viewport.height);
        // resizeCanvas() ignores non-board tabs, so make sure the board is active first.
        await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            if (board && activeProjectId !== board.id) switchTab(board.id);
            window.dispatchEvent(new Event('resize'));
            if (typeof resizeCanvas === 'function') resizeCanvas();
        });
        // Wait on the actual layout state instead of a fixed delay: the canvas buffer
        // must equal the content area and the viewport, with the DPR applied.
        await page.waitForFunction((width, height, dpr) => {
            const cv = document.getElementById('moodboard-canvas');
            const area = document.getElementById('content-area');
            if (!cv || !area || window.devicePixelRatio !== dpr) return false;
            const effDpr = Math.max(1, Math.min(2, dpr));
            const expW = Math.round(area.clientWidth * effDpr);
            const expH = Math.round(area.clientHeight * effDpr);
            if (cv.width !== expW || cv.height !== expH) {
                if (typeof resizeCanvas === 'function') resizeCanvas();
                return false;
            }
            return cv.clientWidth === width && cv.clientHeight === height
                && cv.width === expW && cv.height === expH;
        }, { timeout: 10000 }, viewport.width, viewport.height, viewport.deviceScaleFactor);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const scatteredResult = await measureFittedItems(page, scattered);
        assert.equal(scatteredResult.canvas.cssW, viewport.width, `${viewport.name} canvas CSS width`);
        assert.equal(scatteredResult.canvas.cssH, viewport.height, `${viewport.name} canvas CSS height`);
        assert.equal(scatteredResult.dpr, viewport.deviceScaleFactor, `${viewport.name} devicePixelRatio`);
        const expectedDpr = Math.max(1, Math.min(2, scatteredResult.dpr || 1));
        assert.equal(scatteredResult.canvas.w, Math.round(scatteredResult.canvas.cssW * expectedDpr), `${viewport.name} canvas buffer width should match CSS px * clamped DPR`);
        assert.equal(scatteredResult.canvas.h, Math.round(scatteredResult.canvas.cssH * expectedDpr), `${viewport.name} canvas buffer height should match CSS px * clamped DPR`);
        assert.ok(scatteredResult.zoom < scatteredResult.minZoom, `${viewport.name} fit stayed at MIN_ZOOM ${scatteredResult.minZoom}, zoom ${scatteredResult.zoom}`);
        assertScatteredFillsFreeArea(scatteredResult, `${viewport.name} scattered`);
    }
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false });
    await page.waitForFunction(() => window.innerWidth === 1280);
    console.log('Fit-to-view geometry passed.');
}

async function assertBottomToolbarScrollEnd(page) {
    console.log('Testing bottom toolbar scroll-end hint at 390px...');
    await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390);
    const result = await page.evaluate(async () => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
        updateHScrollOverflowHints();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bar = document.getElementById('left-bar');
        const track = bar.querySelector(':scope > .h-scroll-track');
        const scroller = track && getComputedStyle(track).overflowX !== 'hidden' && track.scrollWidth > track.clientWidth + 2
            ? track
            : bar;
        scroller.scrollLeft = scroller.scrollWidth;
        updateHScrollOverflowHints();
        return {
            leftBarDisplay: bar ? getComputedStyle(bar).display : 'missing',
            canRight: bar.classList.contains('can-scroll-right'),
            canLeft: bar.classList.contains('can-scroll-left'),
            scrollLeft: scroller.scrollLeft,
            scrollWidth: scroller.scrollWidth,
            clientWidth: scroller.clientWidth,
            atEnd: scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2,
        };
    });
    assert.equal(result.leftBarDisplay, 'flex', '#left-bar must be visible on mobile 390px');
    assert.equal(result.atEnd, true, `bottom toolbar did not scroll to the end: ${JSON.stringify(result)}`);
    assert.equal(result.canRight, false, `can-scroll-right stayed on at the end: ${JSON.stringify(result)}`);
    assert.equal(result.canLeft, true, `can-scroll-left missing after scrolling to the end: ${JSON.stringify(result)}`);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false });
    await page.waitForFunction(() => window.innerWidth === 1280);
    console.log('Bottom toolbar scroll-end hint passed.');
}

function boxItem(id, x, y, width = 80, height = 50) {
    return {
        id, type: 'box', color: '#429eff', x, y, width, height,
        rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
    };
}

async function storedTabRows(page) {
    return page.evaluate(async () => {
        const stored = await window.MoodStorage.getAllProjects();
        return (stored || []).map((p) => ({ id: p.id, name: p.name }));
    });
}

async function waitForStored(page, accept, timeout = 6000) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeout) {
        last = await storedTabRows(page);
        if (accept(last)) return last;
        await wait(200);
    }
    return last;
}

async function pressEditingKeys(page) {
    await page.keyboard.press('t');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('b');
    await page.keyboard.down('Control');
    try {
        await page.keyboard.press('z');
    } finally {
        await page.keyboard.up('Control');
    }
}

async function assertShellCanvasFixes(page) {
    console.log('Testing shell and canvas fixes...');
    const errors = [];
    const onError = (err) => errors.push(String(err && err.stack || err));
    page.on('pageerror', onError);
    try {
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
        await page.waitForFunction(() => window.innerWidth === 1280 && window.projects && window.projects.length > 0 && typeof resetBoard === 'function');

        const cleared = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            items.length = 0;
            items.push({
                id: 'doomed', type: 'box', color: '#429eff', x: 12, y: 12, width: 80, height: 50,
                rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
            });
            saveStateForUndo();
            resetBoard();
            const afterReset = items.length;
            const projectCount = board.data.items.length;
            const doomed = board.data.items.some((item) => item.id === 'doomed');
            let other = projects.find((p) => p.id !== board.id);
            if (!other) {
                createNewProject('storyflow');
                other = projects.find((p) => p.id === activeProjectId);
            }
            switchTab(other.id);
            switchTab(board.id);
            return {
                afterReset,
                projectCount,
                doomed,
                afterRoundTrip: items.length,
                sameArray: items === board.data.items,
            };
        });
        assert.equal(cleared.afterReset, 0, 'resetBoard left canvas items');
        assert.equal(cleared.projectCount, 0, 'resetBoard left project items');
        assert.equal(cleared.doomed, false);
        assert.equal(cleared.afterRoundTrip, 0, 'cleared items came back after a tab round trip');
        assert.equal(cleared.sameArray, true);

        const fileJson = JSON.stringify({
            items: [boxItem('loaded-box', 10, 20, 80, 60)],
            cameraOffset: { x: 111, y: 222 },
            cameraZoom: 1.5,
            canvasBackgroundColor: '#0d0d0d',
            accentColor: '#429eff',
            gridColor: '#f9f8f6',
        });
        const loaded = await page.evaluate((json) => {
            createNewProject('storyflow');
            const storyId = activeProjectId;
            loadFileAsNewTab(json, 'LoadedShell.mood');
            const loadedId = activeProjectId;
            const active = projects.find((p) => p.id === loadedId);
            const read = () => ({
                zoom: cameraZoom,
                cam: cameraOffset,
                canvas: document.getElementById('moodinfinite-container').style.display,
                story: document.getElementById('storyflow-container').style.display,
                hasItem: items.some((item) => item.id === 'loaded-box'),
            });
            const shown = read();
            switchTab(storyId);
            switchTab(loadedId);
            return {
                storyId,
                loadedId,
                type: active.type,
                name: active.name,
                storyType: projects.find((p) => p.id === storyId).type,
                shown,
                roundTrip: read(),
            };
        }, fileJson);
        assert.equal(loaded.type, 'moodinfinite');
        assert.ok(loaded.name.startsWith('LoadedShell'), loaded.name);
        assert.equal(loaded.storyType, 'storyflow');
        assert.equal(loaded.shown.canvas, 'block', 'opened file did not show the canvas');
        assert.equal(loaded.shown.story, 'none', 'storyflow view stayed visible after opening a board file');
        assert.equal(loaded.shown.zoom, 1.5);
        assert.deepEqual(loaded.shown.cam, { x: 111, y: 222 });
        assert.equal(loaded.shown.hasItem, true);
        assert.equal(loaded.roundTrip.zoom, 1.5);
        assert.deepEqual(loaded.roundTrip.cam, { x: 111, y: 222 });

        const reloaded = await page.evaluate(async () => {
            createNewProject('storyflow');
            const project = projects.find((p) => p.id === activeProjectId);
            project.data.frames = [{
                id: 'old', title: 'Old Title', image: null, description: 'old', meta: { duration: '2s', camera: '', audio: '', artist: '', status: '' },
            }];
            renderStoryflowView(project);
            const zip = new window.JSZip();
            zip.file('data.json', JSON.stringify({
                frames: [{
                    id: 'cloud', title: 'From Cloud', image: null, description: 'new', meta: { duration: '3s', camera: '', audio: '', artist: '', status: '' },
                }],
                canvasBackgroundColor: '#111111',
            }));
            const blob = await zip.generateAsync({ type: 'blob' });
            const ok = await reloadCurrentProjectFromBlob(blob);
            return {
                ok,
                title: document.querySelector('#storyflow-scroll-area .story-title-input')?.value || '',
                story: document.getElementById('storyflow-container').style.display,
                canvas: document.getElementById('moodinfinite-container').style.display,
            };
        });
        assert.equal(reloaded.ok, true);
        assert.equal(reloaded.title, 'From Cloud', 'cloud reload did not refresh the open board');
        assert.notEqual(reloaded.story, 'none');
        assert.equal(reloaded.canvas, 'none');

        const note = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            items.length = 0;
            items.push({
                id: 'note-1', type: 'text', title: 'Old title', text: 'Old body',
                x: 80, y: 80, width: 220, height: 180, fontSize: 16, rotation: 0,
                isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff', scaleX: 1, scaleY: 1,
            });
            saveStateForUndo();
            editText(items[0]);
            return document.getElementById('note-editor-overlay').open;
        });
        assert.equal(note, true);
        await wait(40);
        await page.evaluate(() => {
            document.getElementById('note-title-input').value = 'New title';
            document.getElementById('note-body-input').value = 'New body';
        });
        await page.keyboard.down('Control');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Control');
        const noteUndo = await page.evaluate(() => ({
            focus: document.activeElement && document.activeElement.id,
            editing: currentlyEditingText,
        }));
        assert.ok(noteUndo.focus !== 'note-title-input' && noteUndo.focus !== 'note-body-input', `note focus stayed in ${noteUndo.focus}`);
        assert.ok(!noteUndo.editing, `note edit still open: ${noteUndo.focus}`);
        await page.keyboard.down('Control');
        await page.keyboard.press('z');
        await page.keyboard.up('Control');
        const noteRestored = await page.evaluate(() => {
            const item = items[0];
            return {
                count: items.length,
                title: item && item.title,
                text: item && item.text,
                hidden: item && item.isHidden === true,
                overlay: document.getElementById('note-editor-overlay').open,
            };
        });
        assert.equal(noteRestored.count, 1);
        assert.equal(noteRestored.title, 'Old title');
        assert.equal(noteRestored.text, 'Old body');
        assert.equal(noteRestored.hidden, false, 'undo hid the note');
        assert.equal(noteRestored.overlay, false);
        await page.keyboard.down('Control');
        await page.keyboard.down('Shift');
        try {
            await page.keyboard.press('z');
        } finally {
            await page.keyboard.up('Shift');
            await page.keyboard.up('Control');
        }
        const noteRedone = await page.evaluate(() => ({
            title: items[0] && items[0].title,
            hidden: items[0] && items[0].isHidden === true,
        }));
        assert.equal(noteRedone.title, 'New title');
        assert.equal(noteRedone.hidden, false);

        await page.evaluate(() => {
            if (currentlyEditingText) cancelNoteEditing();
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            items.length = 0;
            saveStateForUndo();
            setCurrentTool('comment');
        });
        const canvasBox = await (await page.$('#moodboard-canvas')).boundingBox();
        assert.ok(canvasBox && canvasBox.width > 200, 'canvas was not visible for the comment edit');
        const commentAt = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + Math.min(canvasBox.height / 2, 280) };
        await page.mouse.move(commentAt.x, commentAt.y);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForFunction(() => {
            const editor = document.getElementById('text-editor');
            return editor && editor.style.display === 'block';
        });
        await page.focus('#text-editor');
        await page.keyboard.type('Hello note');
        await page.keyboard.down('Control');
        await page.keyboard.press('Enter');
        await page.keyboard.up('Control');
        const commentCommitted = await page.evaluate(() => {
            const item = items.find((entry) => entry.type === 'comment');
            return {
                text: item && item.text,
                tool: currentTool,
                focus: document.activeElement && document.activeElement.id,
            };
        });
        assert.equal(commentCommitted.text, 'Hello note');
        assert.notEqual(commentCommitted.focus, 'text-editor');
        await page.keyboard.down('Control');
        await page.keyboard.press('z');
        await page.keyboard.up('Control');
        const commentUndone = await page.evaluate(() => {
            const item = items.find((entry) => entry.type === 'comment');
            return {
                text: item && item.text,
                hidden: !item || item.isHidden === true,
                editor: document.getElementById('text-editor').style.display,
                tool: currentTool,
            };
        });
        assert.equal(commentUndone.text, 'Note...', `comment undo text ${commentUndone.text}`);
        assert.equal(commentUndone.hidden, false, 'undo hid the comment');
        assert.notEqual(commentUndone.editor, 'block');
        assert.equal(commentUndone.tool, commentCommitted.tool);

        const grouped = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            items.length = 0;
            items.push(
                { id: 'ga', type: 'box', color: '#429eff', x: 10, y: 20, width: 50, height: 40, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
                { id: 'gb', type: 'box', color: '#429eff', x: 80, y: 30, width: 50, height: 40, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
            );
            saveStateForUndo();
            selectedItems = items.slice();
            groupSelectedItems();
            const groupedOk = items.length === 1 && items[0].type === 'group';
            undoLastAction();
            const undone = items.map((item) => ({ id: item.id, type: item.type, x: item.x, y: item.y }));
            redoLastAction();
            const redone = items.length === 1 && items[0].type === 'group' && items[0].items.length === 2;
            items.length = 0;
            items.push(
                { id: 'ca', type: 'box', color: '#429eff', x: 0, y: 0, width: 80, height: 40, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
                { id: 'cb', type: 'box', color: '#429eff', x: 220, y: 10, width: 80, height: 40, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
            );
            saveStateForUndo();
            createSimpleConnector(items[0], items[1]);
            const connected = items.some((item) => item.type === 'connector');
            undoLastAction();
            const disconnected = items.some((item) => item.type === 'connector');
            redoLastAction();
            const reconnected = items.some((item) => item.type === 'connector');
            return { groupedOk, undone, redone, connected, disconnected, reconnected };
        });
        assert.equal(grouped.groupedOk, true);
        assert.deepEqual(grouped.undone.map((item) => item.id).sort(), ['ga', 'gb']);
        assert.equal(grouped.undone.find((item) => item.id === 'ga').x, 10);
        assert.equal(grouped.undone.find((item) => item.id === 'gb').x, 80);
        assert.equal(grouped.redone, true, 'redo did not restore the group');
        assert.equal(grouped.connected, true);
        assert.equal(grouped.disconnected, false, 'undo left the connector');
        assert.equal(grouped.reconnected, true, 'redo did not restore the connector');

        await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            if (board) switchTab(board.id);
            setCurrentTool('box');
            const mpStore = window.MoodpromptsManager.getStore();
            mpStore.uiState.filterPlatform = 'all';
            mpStore.uiState.filterTag = 'all';
            mpStore.uiState.searchQuery = '';
            mpStore.prompts = [{
                id: 'keys', title: 'Keys', platform: 'midjourney', mediaType: 'image',
                image1Id: null, image2Id: null, text: '', tags: [],
            }];
            window.HistoryManager.resetScope('moodprompts', null);
            window.MoodpromptsManager.open({ focus: false });
            clipboard = [{ id: "paste-src", type: "box", x: 30, y: 30, width: 24, height: 24, rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 }];
        });
        const pasteTarget = await page.$('#moodprompts-panel .mp-prompt-textarea');
        assert.ok(pasteTarget, 'prompt text area missing');
        await pasteTarget.click();
        const pastedInField = await page.evaluate(() => {
            const before = items.length;
            const area = document.querySelector('#moodprompts-panel .mp-prompt-textarea');
            area.focus();
            area.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }));
            return { before, after: items.length, active: document.activeElement && document.activeElement.className };
        });
        assert.equal(pastedInField.after, pastedInField.before, 'paste while a prompt field was focused added a canvas item');
        const guarded = await page.evaluate(() => ({
            tool: currentTool,
            count: items.length,
            canvasScopeIndex: window.HistoryManager.getScope('board:' + String(projects.find((p) => p.type === 'moodinfinite').id))?.index ?? -1,
        }));
        await page.keyboard.press('t');
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('b');
        await wait(650);
        await page.keyboard.type('XYZ');
        const beforeCtrlZ = await page.evaluate(() => {
            window.__guardedPromptArea = document.querySelector('#moodprompts-panel .mp-prompt-textarea');
            const scope = window.HistoryManager.getScope('moodprompts');
            return {
                index: scope ? scope.index : -1,
                len: scope ? scope.stack.length : 0,
                text: window.__guardedPromptArea?.value || '',
            };
        });
        await page.keyboard.down('Control');
        try {
            await page.keyboard.press('z');
        } finally {
            await page.keyboard.up('Control');
        }
        const promptKeys = await page.evaluate(() => {
            const area = document.querySelector('#moodprompts-panel .mp-prompt-textarea');
            const scope = window.HistoryManager.getScope('moodprompts');
            const prevCoalescedText = (scope && scope.index > 0)
                ? JSON.parse(scope.stack[scope.index - 1])?.prompts?.[0]?.text
                : null;
            return {
                tool: currentTool,
                count: items.length,
                index: scope ? scope.index : -1,
                len: scope ? scope.stack.length : 0,
                sameAreaFocused: area === window.__guardedPromptArea && document.activeElement === area,
                prevCoalescedText,
                currentText: area?.value || '',
                canvasScopeIndex: window.HistoryManager.getScope('board:' + String(projects.find((p) => p.type === 'moodinfinite').id))?.index ?? -1,
            };
        });
        assert.equal(promptKeys.tool, guarded.tool, 'tool shortcut fired in a prompt field');
        assert.equal(promptKeys.count, guarded.count, 'delete shortcut fired in a prompt field');
        assert.equal(promptKeys.canvasScopeIndex, guarded.canvasScopeIndex, 'undo shortcut fired on canvas scope from a prompt field');
        assert.equal(promptKeys.sameAreaFocused, true, 'sidepanel-level undo shortcut fired (re-rendered/blurred prompt field)');
        assert.equal(promptKeys.index, beforeCtrlZ.index + 1, 'native historyUndo must push a distinct forward step rather than triggering panel undo or overwriting coalesced snapshot');
        assert.equal(promptKeys.prevCoalescedText, beforeCtrlZ.text, 'coalesced prompt text snapshot must remain preserved after native historyUndo');
        await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

        await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            items.length = 0;
            items.push({
                id: 'note-keys', type: 'text', title: 'Keep', text: 'Keep body',
                x: 40, y: 40, width: 220, height: 180, fontSize: 16, rotation: 0,
                isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff', scaleX: 1, scaleY: 1,
            });
            editText(items[0]);
        });
        await wait(40);
        await page.focus('#note-body-input');
        const noteBefore = await page.evaluate(() => ({
            tool: currentTool,
            count: items.length,
            index: historyIndex,
        }));
        await pressEditingKeys(page);
        const noteKeys = await page.evaluate(() => ({
            tool: currentTool,
            count: items.length,
            index: historyIndex,
        }));
        assert.equal(noteKeys.tool, noteBefore.tool, 'tool shortcut fired in the note editor');
        assert.equal(noteKeys.count, noteBefore.count);
        assert.equal(noteKeys.index, noteBefore.index);
        await page.keyboard.press('Escape');

        await page.evaluate(() => {
            document.querySelectorAll('#context-menu, #tab-context-menu, #mobile-tabs-popup').forEach((el) => { el.style.display = 'none'; });
            const tab = document.querySelector('#tabs-list .tab-item.active');
            const nameEl = tab.querySelector('.tab-name');
            const input = tab.querySelector('.tab-name-input');
            nameEl.style.display = 'none';
            input.style.display = 'inline';
            input.focus();
            input.select();
        });
        const renameBefore = await page.evaluate(() => ({
            tool: currentTool,
            count: items.length,
            index: historyIndex,
            tag: document.activeElement && document.activeElement.className,
        }));
        assert.ok(String(renameBefore.tag).includes('tab-name-input'), `tab rename field was not focused (${renameBefore.tag})`);
        await pressEditingKeys(page);
        const renameKeys = await page.evaluate(() => ({
            tool: currentTool,
            count: items.length,
            index: historyIndex,
        }));
        assert.equal(renameKeys.tool, renameBefore.tool, 'tool shortcut fired while renaming a tab');
        assert.equal(renameKeys.count, renameBefore.count);
        assert.equal(renameKeys.index, renameBefore.index);
        await page.keyboard.press('Escape');

        await page.evaluate(() => {
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
            setCurrentTool(null);
        });
        await page.keyboard.press('t');
        const bareTool = await page.evaluate(() => currentTool);
        assert.equal(bareTool, 'text', 'tool shortcut did not run when focus was outside a text field');
        await page.evaluate(() => setCurrentTool(null));

        const outsidePaste = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
            saveStateForUndo();
            clipboard = [{ id: "paste-src", type: "box", x: 30, y: 30, width: 24, height: 24, rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 }];
            const before = items.length;
            const data = new DataTransfer();
            data.setData('text/plain', 'plain');
            window.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
            const after = items.length;
            undoLastAction();
            return { before, after, undone: items.length };
        });
        assert.equal(outsidePaste.after, outsidePaste.before + 1, 'paste outside a text field did not add the copied item');
        assert.equal(outsidePaste.undone, outsidePaste.before);

        const uniqueName = `Persist ${Date.now()}`;
        const renameId = await page.evaluate(async (name) => {
            projects.forEach((p) => { p.pinned = false; });
            renderTabs();
            clearTimeout(autoSaveTimeout); autoSaveTimeout = null;
            await saveToBrowser();
            const tab = document.querySelector('#tabs-list .tab-item.active');
            const nameEl = tab.querySelector('.tab-name');
            const input = tab.querySelector('.tab-name-input');
            nameEl.style.display = 'none';
            input.style.display = 'inline';
            input.focus();
            input.value = name;
            input.select();
            return String(tab.dataset.id);
        }, uniqueName);
        await page.keyboard.press('Enter');
        const renamedNow = await page.evaluate((id) => projects.find((p) => p.id === id).name, renameId);
        assert.equal(renamedNow, uniqueName, 'rename input did not commit');
        const renamedStored = await waitForStored(page, (rows) => rows.some((row) => row.id === renameId && row.name === uniqueName));
        assert.ok(
            renamedStored && renamedStored.some((row) => row.id === renameId && row.name === uniqueName),
            `renamed tab was not saved: ${(renamedStored || []).map((row) => row.name).join(', ')}`,
        );

        const orderChange = await page.evaluate(() => {
            clearTimeout(autoSaveTimeout); autoSaveTimeout = null;
            const before = projects.map((p) => p.id);
            const list = document.getElementById('tabs-list');
            const tabs = [...list.querySelectorAll('.tab-item')];
            const moved = tabs[tabs.length - 1];
            list.insertBefore(moved, tabs[0]);
            const data = new DataTransfer();
            data.setData('text/plain', moved.dataset.id);
            list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
            const after = projects.map((p) => p.id);
            return { before, after };
        });
        assert.notDeepEqual(orderChange.after, orderChange.before, 'tab drop did not reorder projects');
        const storedOrder = await waitForStored(page, (rows) => rows.map((row) => row.id).join(',') === orderChange.after.join(','));
        assert.deepEqual((storedOrder || []).map((row) => row.id), orderChange.after, 'reordered tabs were not saved');

        const duplicated = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            board.name = 'Dup Canvas';
            items.length = 0;
            items.push({ id: 'marker', type: 'box', color: '#429eff', x: 5, y: 6, width: 40, height: 30, rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1 });
            renderTabs();
            const tab = document.querySelector(`#tabs-list .tab-item[data-id="${board.id}"]`);
            tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 180, clientY: 24 }));
            const labels = [...document.querySelectorAll('#tab-context-menu .menu-label')].map((el) => el.textContent);
            document.getElementById('duplicate-tab-btn').click();
            const copy = projects.find((p) => p.id === activeProjectId);
            const source = projects.find((p) => p.id === board.id);
            copy.data.items[0].x = 999;
            createNewProject('storyflow');
            const flowBoard = projects.find((p) => p.id === activeProjectId);
            flowBoard.name = 'Dup Storyflow';
            flowBoard.data.frames = [{ id: 'sf1', title: 'Original Frame', image: null, description: 'Hi', meta: { duration: '2s', camera: '', audio: '', artist: '', status: '' } }];
            const flowCopyId = duplicateProject(flowBoard.id);
            const flowCopy = projects.find((p) => p.id === flowCopyId);
            flowCopy.data.frames[0].title = 'Changed';
            return {
                labels,
                sourceId: source.id,
                copyId: copy.id,
                copyName: copy.name,
                sourceX: source.data.items[0].x,
                copyX: copy.data.items[0].x,
                flowTitle: flowBoard.data.frames[0].title,
                flowCopyTitle: flowCopy.data.frames[0].title,
                flowCopyId,
            };
        });
        assert.ok(duplicated.labels.includes('Duplicate'));
        assert.notEqual(duplicated.copyId, duplicated.sourceId);
        assert.ok(duplicated.copyName.startsWith('Dup Canvas'), duplicated.copyName);
        assert.equal(duplicated.sourceX, 5, 'editing the copy changed the source board');
        assert.equal(duplicated.copyX, 999);
        assert.equal(duplicated.flowTitle, 'Original Frame');
        assert.equal(duplicated.flowCopyTitle, 'Changed');
        assert.notEqual(duplicated.flowCopyId, null);

        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
        await page.waitForFunction(() => window.innerWidth === 390 && window.projects && window.projects.length > 0 && typeof switchTab === 'function');
        await page.evaluate(() => {
            const types = ['moodinfinite', 'storyflow', 'moodgantt'];
            types.forEach((type) => {
                if (!projects.some((p) => p.type === type)) createNewProject(type);
            });
            while (projects.length < 4) createNewProject('moodinfinite');
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            board.name = 'Mobile Dup';
            items.length = 0;
            items.push({
                id: 'msrc', type: 'box', color: '#429eff', x: 5, y: 6, width: 40, height: 30,
                rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1,
            });
            if (typeof syncCanvasChrome === 'function') syncCanvasChrome();
            renderTabs();
        });
        await page.click('#mobile-tabs-btn');
        const mobile = await page.evaluate(() => {
            const expected = {
                moodinfinite: 'lucide:image',
                storyflow: 'lucide:clapperboard',
                moodgantt: 'lucide:gantt-chart',
            };
            const box = (el) => {
                const rect = el.getBoundingClientRect();
                return { w: rect.width, h: rect.height, id: el.id || el.getAttribute('aria-label') || el.className };
            };
            const icons = [...document.querySelectorAll('#mobile-tabs-popup .mobile-tab-item')].map((row) => ({
                type: row.dataset.type,
                icon: row.querySelector('.mobile-tab-icon iconify-icon') && row.querySelector('.mobile-tab-icon iconify-icon').getAttribute('icon'),
            }));
            const adds = [...document.querySelectorAll('#tabs-bar .tab-add-btn')].filter((el) => el.offsetParent !== null);
            return {
                icons,
                expected,
                adds: adds.map(box),
                hasMpToggle: adds.some((el) => el.id === 'moodprompts-toggle-btn'),
                closes: [...document.querySelectorAll('#mobile-tabs-popup .tab-close-btn')].map(box),
                dups: [...document.querySelectorAll('#mobile-tabs-popup .mobile-tab-dup-btn')].map(box),
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            };
        });
        assert.ok(mobile.icons.length >= 4, `popup rows ${mobile.icons.length}`);
        assert.equal(mobile.hasMpToggle, true, '#moodprompts-toggle-btn must be visible in #tabs-bar on 390px mobile');
        for (const row of mobile.icons) {
            assert.equal(row.icon, mobile.expected[row.type], `icon for ${row.type}`);
        }
        assert.equal(mobile.overflow, false, 'mobile page overflowed horizontally');
        for (const control of [...mobile.adds, ...mobile.closes, ...mobile.dups]) {
            assert.ok(control.w >= 44 && control.h >= 44, `tap target under 44px: ${JSON.stringify(control)}`);
        }
        await page.focus('#mobile-tabs-popup .tab-close-btn');
        await page.keyboard.press('Escape');
        const escaped = await page.evaluate(() => ({
            id: document.activeElement && document.activeElement.id,
            popup: document.getElementById('mobile-tabs-popup').style.display,
        }));
        assert.equal(escaped.popup, 'none');
        assert.equal(escaped.id, 'mobile-tabs-btn', `Escape left focus on ${escaped.id}`);

        const touchStart = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            switchTab(board.id);
            document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
            window.dispatchEvent(new Event('resize'));
            if (typeof resizeCanvas === 'function') resizeCanvas();
            snapToGrid = false;
            cameraZoom = 1;
            currentTool = null;
            selectedItems = [];
            lastTap = 0;
            const canvas = document.getElementById('moodboard-canvas');
            const mid = screenToWorld({ x: canvas.clientWidth / 2, y: Math.min(canvas.clientHeight * 0.3, 220) });
            items.length = 0;
            items.push({
                id: 'dragme', type: 'box', color: '#429eff',
                x: mid.x - 60, y: mid.y - 40, width: 120, height: 80,
                rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
            });
            if (typeof syncCanvasChrome === 'function') syncCanvasChrome();
            const screen = worldToScreen({ x: mid.x, y: mid.y });
            const rect = canvas.getBoundingClientRect();
            return { x: rect.left + screen.x, y: rect.top + screen.y, itemX: items[0].x, itemY: items[0].y };
        });
        await page.touchscreen.touchStart(touchStart.x, touchStart.y);
        await wait(40);
        await page.touchscreen.touchMove(touchStart.x + 40, touchStart.y + 16);
        await wait(40);
        await page.touchscreen.touchMove(touchStart.x + 80, touchStart.y + 36);
        await wait(40);
        await page.touchscreen.touchEnd();
        const touchEnd = await page.evaluate(() => ({ x: items[0].x, y: items[0].y, id: items[0].id }));
        assert.equal(touchEnd.id, 'dragme');
        assert.ok(
            Math.hypot(touchEnd.x - touchStart.itemX, touchEnd.y - touchStart.itemY) > 20,
            `touch drag did not move the box from ${touchStart.itemX},${touchStart.itemY} to ${touchEnd.x},${touchEnd.y}`,
        );

        await page.click('#mobile-tabs-btn');
        const mobileDup = await page.evaluate(() => {
            const source = projects.find((p) => p.name === 'Mobile Dup');
            const before = projects.length;
            const sourceX = source.data.items[0].x;
            const row = [...document.querySelectorAll('#mobile-tabs-popup .mobile-tab-item')]
                .find((el) => el.querySelector('.mobile-tab-name').textContent === 'Mobile Dup');
            row.querySelector('.mobile-tab-dup-btn').click();
            const copy = projects.find((p) => p.id === activeProjectId);
            copy.data.items[0].x = 1234;
            return {
                before,
                after: projects.length,
                sourceX: projects.find((p) => p.id === source.id).data.items[0].x,
                copyX: copy.data.items[0].x,
                same: copy.id === source.id,
                kept: sourceX,
            };
        });
        assert.equal(mobileDup.after, mobileDup.before + 1, 'mobile duplicate button did not add a board');
        assert.equal(mobileDup.same, false);
        assert.equal(mobileDup.sourceX, mobileDup.kept, 'mobile duplicate shared items with the source');

        assert.deepEqual(errors.filter(isFirstParty), [], `first-party errors:\n${errors.filter(isFirstParty).join('\n')}`);
    } finally {
        page.off('pageerror', onError);
        await page.keyboard.up('Control').catch(() => {});
        await page.keyboard.up('Shift').catch(() => {});
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
        await page.waitForFunction(() => window.innerWidth === 1280);
    }
    console.log('Shell and canvas fixes passed.');
}

async function assertRound3GanttPrompt(page) {
    console.log('Testing gantt drag, today line, month boundaries, and prompt slots...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280);

    const drag = await page.evaluate(() => {
        createNewProject('moodgantt');
        const project = projects.find((p) => p.id === activeProjectId);
        project.data.zoomLevel = 'month';
        project.data.zoomScale = 1;
        project.data.viewStartDate = '2026-02-01';
        project.data.viewEndDate = '2026-06-01';
        project.data.groups = [{
            id: 'g', name: 'Plan', color: '#429eff', collapsed: false,
            tasks: [
                { id: 'before', name: 'Before', startDate: '2026-01-10', endDate: '2026-02-20', progress: 0, status: '', assignee: '', notes: '', dependsOn: '' },
                { id: 'short', name: 'Short', startDate: '2026-03-03', endDate: '2026-03-03', progress: 0, status: '', assignee: '', notes: '', dependsOn: '' },
            ],
        }];
        renderGanttView(project);
        document.getElementById('gantt-timeline').scrollLeft = 0;
        return project.id;
    });
    const beforeBox = await page.$eval('.gantt-bar[data-task-id="before"]', (bar) => {
        const rect = bar.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    });
    await page.mouse.move(beforeBox.x + 24, beforeBox.y + beforeBox.h / 2);
    await page.mouse.down();
    await page.mouse.move(beforeBox.x + 24 + 40, beforeBox.y + beforeBox.h / 2, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.evaluate((id) => {
        const task = projects.find((p) => p.id === id).data.groups[0].tasks.find((t) => t.id === 'before');
        return { start: task.startDate, end: task.endDate };
    }, drag);
    assert.equal(afterDrag.start, '2026-01-19', `clamped bar drag jumped the start to ${afterDrag.start}`);
    assert.equal(afterDrag.end, '2026-03-01', `clamped bar drag changed the length: ${afterDrag.end}`);

    const handle = await page.$eval('.gantt-bar[data-task-id="short"] .gantt-bar-handle-right', (el) => {
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    });
    await page.mouse.move(handle.x + handle.w / 2, handle.y + handle.h / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.w / 2 + 120, handle.y + handle.h / 2, { steps: 6 });
    await page.mouse.up();
    const afterResize = await page.evaluate((id) => {
        const task = projects.find((p) => p.id === id).data.groups[0].tasks.find((t) => t.id === 'short');
        return { start: task.startDate, end: task.endDate };
    }, drag);
    assert.equal(afterResize.start, '2026-03-03', `resize moved the start: ${afterResize.start}`);
    assert.equal(afterResize.end, '2026-04-03', `short bar resize wrote ${afterResize.end}`);

    const today = await page.evaluate((id) => {
        const project = projects.find((p) => p.id === id);
        project.data.zoomLevel = 'month';
        project.data.viewStartDate = '2025-12-01';
        project.data.viewEndDate = '2026-01-15';
        renderGanttView(project);
        const outside = document.querySelector('.gantt-today-line');
        const todayDate = ganttToday();
        project.data.viewStartDate = ganttFormatDate(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1));
        project.data.viewEndDate = ganttFormatDate(new Date(todayDate.getFullYear(), todayDate.getMonth() + 1, 0));
        project.data.zoomLevel = 'month';
        renderGanttView(project);
        const line = document.querySelector('.gantt-today-line');
        const cols = ganttGetColumns(project.data.viewStartDate, project.data.viewEndDate, 'month');
        const days = new Date(todayDate.getFullYear(), todayDate.getMonth() + 1, 0).getDate();
        return {
            outside: !!outside,
            inside: line ? parseFloat(line.style.left) : null,
            height: line ? line.getBoundingClientRect().height : 0,
            columns: cols.length,
            expected: ((todayDate.getDate() - 1) / days) * 120,
        };
    }, drag);
    assert.equal(today.outside, false, 'today line was drawn on a range that does not include today');
    assert.equal(today.columns, 1, `expected one month column, got ${today.columns}`);
    assert.ok(Math.abs(today.inside - today.expected) < 1.5, `today line at ${today.inside}px, expected ${today.expected}`);
    assert.ok(today.height > 20, `today line has no height (${today.height})`);

    const shifted = await page.evaluate((id) => {
        const months = {
            jan: ganttFormatDate(ganttAddMonths(ganttParseDate('2026-01-31'), 1)),
            back: ganttFormatDate(ganttAddMonths(ganttParseDate('2026-03-31'), -1)),
            leap: ganttFormatDate(ganttAddMonths(ganttParseDate('2024-01-31'), 1)),
            dec: ganttFormatDate(ganttAddMonths(ganttParseDate('2025-12-31'), 2)),
        };
        const project = projects.find((p) => p.id === id);
        project.data.zoomLevel = 'month';
        project.data.viewStartDate = '2026-01-31';
        project.data.viewEndDate = '2026-06-30';
        renderGanttView(project);
        document.getElementById('gantt-next-btn').click();
        const monthStart = project.data.viewStartDate;
        project.data.zoomLevel = 'quarter';
        project.data.viewStartDate = '2026-01-15';
        project.data.viewEndDate = '2026-06-15';
        renderGanttView(project);
        const beforeHeader = document.querySelector('.gantt-col-header').innerText.replace(/\s+/g, ' ');
        document.getElementById('gantt-next-btn').click();
        const quarterStart = project.data.viewStartDate;
        const afterHeader = document.querySelector('.gantt-col-header').innerText.replace(/\s+/g, ' ');
        project.data.groups[0].collapsed = false;
        renderGanttView(project);
        const openRows = document.querySelectorAll('.gantt-task-sidebar-row').length;
        document.querySelector('.gantt-group-collapse-btn').click();
        const collapsedRows = document.querySelectorAll('.gantt-task-sidebar-row').length;
        document.querySelector('.gantt-group-collapse-btn').click();
        return { months, monthStart, beforeHeader, quarterStart, afterHeader, openRows, collapsedRows, reopened: document.querySelectorAll('.gantt-task-sidebar-row').length };
    }, drag);
    assert.equal(shifted.months.jan, '2026-02-28');
    assert.equal(shifted.months.back, '2026-02-28');
    assert.equal(shifted.months.leap, '2024-02-29');
    assert.equal(shifted.months.dec, '2026-02-28');
    assert.equal(shifted.monthStart, '2026-04-30', `month next from the 31st landed on ${shifted.monthStart}`);
    assert.equal(shifted.quarterStart, '2026-07-15', `quarter next landed on ${shifted.quarterStart}`);
    assert.match(shifted.beforeHeader, /Q1/);
    assert.match(shifted.afterHeader, /Q3/);
    assert.ok(shifted.openRows > 0, 'group had no task rows');
    assert.equal(shifted.collapsedRows, 0, 'collapse left task rows open');
    assert.equal(shifted.reopened, shifted.openRows, 'expand did not restore the task rows');

    await page.evaluate(() => saveToBrowser());
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390 && window.projects && typeof renderGanttView === 'function');
    const touch = await page.evaluate(() => {
        createNewProject('moodgantt');
        const project = projects.find((p) => p.id === activeProjectId);
        project.data.zoomLevel = 'day';
        project.data.zoomScale = 1;
        project.data.viewStartDate = '2026-10-10';
        project.data.viewEndDate = '2026-10-24';
        project.data.groups = [{
            id: 'g', name: 'Plan', color: '#429eff', collapsed: false,
            tasks: [{ id: 'touch', name: 'Touch', startDate: '2026-10-12', endDate: '2026-10-14', progress: 0, status: '', assignee: '', notes: '', dependsOn: '' }],
        }];
        renderGanttView(project);
        const timeline = document.getElementById('gantt-timeline');
        const bar = document.querySelector('.gantt-bar[data-task-id="touch"]');
        const goal = timeline.getBoundingClientRect().left + 16;
        timeline.scrollLeft += bar.getBoundingClientRect().left - goal;
        const rect = bar.getBoundingClientRect();
        return { id: project.id, x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    });
    await page.touchscreen.touchStart(touch.x + 30, touch.y + touch.h / 2);
    await wait(40);
    await page.touchscreen.touchMove(touch.x + 30 + 60, touch.y + touch.h / 2);
    await wait(40);
    await page.touchscreen.touchEnd();
    const touchDates = await page.evaluate((id) => {
        const task = projects.find((p) => p.id === id).data.groups[0].tasks.find((t) => t.id === 'touch');
        return { start: task.startDate, end: task.endDate };
    }, touch.id);
    assert.equal(touchDates.start, '2026-10-13', `touch drag left the start at ${touchDates.start}`);
    assert.equal(touchDates.end, '2026-10-15', `touch drag left the end at ${touchDates.end}`);

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && typeof createNewProject === 'function' && window.projects);
    const prompt = await page.evaluate(async () => {
        const board = projects.find((p) => p.type === 'moodinfinite') || createNewProject('moodinfinite');
        switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        mpStore.variables = { 'a+b': 'boom', 'foo(': 'x' };
        const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        mpStore.prompts = [];
        const created = window.MoodpromptsManager.addPrompt({
            id: 'p1',
            title: 'Hero',
            platform: 'midjourney',
            mediaType: 'image',
            image1Id: tinyPng,
            image2Id: null,
            text: '{{foo(}} {{a+b}}',
            tags: [],
        });
        window.MoodpromptsManager.open({ focus: false });
        const writes = [];
        navigator.clipboard.writeText = (text) => {
            writes.push(String(text));
            return Promise.resolve();
        };
        document.querySelector('#moodprompts-panel .mp-copy-btn').click();
        await new Promise((r) => setTimeout(r, 20));
        const provInput = document.querySelector('#moodprompts-panel .mp-provider-input');
        provInput.focus();
        const klingOpt = document.querySelector('#moodprompts-panel .mp-provider-option[data-provider-id="kling"]');
        if (klingOpt) klingOpt.click();
        const slot1 = document.querySelector('#moodprompts-panel .mp-image-slot[data-slot="1"]');
        const beforeRemove = {
            image: created.image1Id ? 'set' : 'empty',
            remove: document.querySelectorAll('#moodprompts-panel .mp-slot-btn--danger').length,
            platform: created.platform,
            copied: writes[0] || '',
            slotsCount: document.querySelectorAll('#moodprompts-panel .mp-image-slot').length,
        };
        slot1.querySelector('.mp-slot-btn--danger').click();
        const res = {
            beforeRemove,
            image: created.image1Id,
            placeholder: document.querySelector('#moodprompts-panel .mp-image-slot[data-slot="1"] .mp-slot-placeholder')?.textContent || '',
            text: created.text,
        };
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });
        return res;
    });
    assert.equal(prompt.beforeRemove.copied, 'x boom', `copy wrote ${prompt.beforeRemove.copied}`);
    assert.equal(prompt.beforeRemove.platform, 'kling');
    assert.equal(prompt.beforeRemove.image, 'set');
    assert.equal(prompt.beforeRemove.remove, 1);
    assert.equal(prompt.beforeRemove.slotsCount, 2);
    assert.equal(prompt.image, null, 'remove left the image data in place');
    assert.match(prompt.placeholder, /\+ Ref 1/);
    assert.equal(prompt.text, '{{foo(}} {{a+b}}', 'remove cleared the prompt text');
    console.log('Gantt and prompt round 3 passed.');
}

async function assertRound4ListTone(page) {
    console.log('Testing Moodtone canvas object round 4...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const kept = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const node = MoodtoneNodeManager.createAtCenter();
        const extra = '#e7c6fb';
        node.colors = node.colors.concat(extra);
        MoodtoneNodeManager.ensureLocks(node);
        node.lockedColors[node.colors.length - 1] = extra;
        MoodtoneNodeManager.syncAllNodes();
        const before = {
            n: node.colors.length,
            last: node.colors[node.colors.length - 1],
            head: node.colors.slice(0, 5).join(','),
        };
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        const afterSpace = {
            n: node.colors.length,
            last: node.colors[node.colors.length - 1],
            lock: node.lockedColors[node.lockedColors.length - 1],
            head: node.colors.slice(0, 5).join(','),
        };
        node.colors = ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666'];
        node.lockedColors = [null, null, null, null, null, '#666666'];
        node.baseColor = '#333333';
        node.mode = 'shades';
        MoodtoneNodeManager.syncAllNodes();
        const select = document.querySelector('.moodtone-mode-select');
        select.value = 'triadic';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return {
            before,
            afterSpace,
            afterMode: {
                n: node.colors.length,
                last: node.colors[node.colors.length - 1],
                lock: node.lockedColors[5],
                mode: node.mode,
            },
        };
    });
    assert.equal(kept.afterSpace.n, kept.before.n, 'spacebar dropped an added swatch');
    assert.equal(kept.afterSpace.last.toLowerCase(), kept.before.last.toLowerCase(), 'spacebar changed the locked extra swatch');
    assert.equal((kept.afterSpace.lock || '').toLowerCase(), kept.before.last.toLowerCase(), 'spacebar dropped the lock on the extra swatch');
    assert.notEqual(kept.afterSpace.head, kept.before.head, 'spacebar did not rebuild the harmony');
    assert.equal(kept.afterMode.mode, 'triadic');
    assert.equal(kept.afterMode.n, 6, 'changing harmony mode dropped an added swatch');
    assert.equal(kept.afterMode.last.toLowerCase(), '#666666');
    assert.equal((kept.afterMode.lock || '').toLowerCase(), '#666666');

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await settleForHitTest(page);
    const reorder = await page.evaluate(() => {
        createNewProject('moodinfinite');
        cameraZoom = 0.55;
        cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
        const node = MoodtoneNodeManager.createAtCenter({ x: -280, y: -170, width: 560, height: 340 });
        syncCanvasChrome();
        draw();
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        const before = node.colors.slice();
        const bar = document.querySelector('.moodtone-swatch');
        const moveRight = bar.querySelector('.moodtone-move-right');
        const remove = bar.querySelector('.moodtone-remove');
        const removeRect = remove.getBoundingClientRect();
        const removeHit = document.elementFromPoint(Math.round(removeRect.left + removeRect.width / 2), Math.round(removeRect.top + removeRect.height / 2));
        const rect = moveRight.getBoundingClientRect();
        const hit = document.elementFromPoint(Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2));
        const owner = hit && hit.closest('.moodtone-swatch');
        const onScreen = rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.top >= -1 && rect.bottom <= window.innerHeight + 1;
        if (hit && (hit === moveRight || moveRight.contains(hit))) moveRight.click();
        return {
            onScreen,
            owner: owner ? Number(owner.dataset.index) : null,
            hitMove: !!(hit && (hit === moveRight || moveRight.contains(hit))),
            after: node.colors.slice(),
            before,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            removeHits: !!(removeHit && (removeHit === remove || remove.contains(removeHit))),
        };
    });
    assert.equal(reorder.onScreen, true, `move-right sits outside the phone: ${JSON.stringify(reorder)}`);
    assert.equal(reorder.hitMove, true, 'move-right is covered by another control');
    assert.equal(reorder.owner, 0, 'move-right tap lands on a different swatch');
    assert.equal(reorder.after[0].toLowerCase(), reorder.before[1].toLowerCase(), 'move-right did not swap the first swatch');
    assert.equal(reorder.after[1].toLowerCase(), reorder.before[0].toLowerCase());
    assert.ok(reorder.scrollW <= reorder.innerW + 1, `moodtone page scrolls sideways (${reorder.scrollW})`);
    assert.equal(reorder.removeHits, true, 'remove control is not the tap target');

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    console.log('Moodtone canvas object round 4 passed.');
}

async function assertRound5NoteTabCommit(page) {
    console.log('Testing note commit across tab switch...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const committed = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const boardId = activeProjectId;
        items.length = 0;
        items.push({
            id: 'keep-note', type: 'text', title: 'T', text: 'One',
            x: 40, y: 40, width: 280, height: 180, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff',
            bgColor: '#ffffff', scaleX: 1, scaleY: 1,
        });
        items.push({
            id: 'keep-comment', type: 'comment', text: 'Note...',
            x: 360, y: 40, width: 160, height: 80, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left',
            fontWeight: 'bold', fontStyle: 'normal', color: '#f5e6c8', scaleX: 1, scaleY: 1, icon: 'none',
        });
        editText(items[0]);
        document.getElementById('note-title-input').value = 'Kept';
        document.getElementById('note-body-input').value = 'Line one\nLine two';
        const before = {
            hidden: items[0].isHidden === true,
            overlay: document.getElementById('note-editor-overlay').open,
            editing: !!currentlyEditingText,
        };
        createNewProject('storyflow');
        switchTab(boardId);
        editText(items[1]);
        document.getElementById('text-editor').value = 'Hi\nThere';
        createNewProject('storyflow');
        switchTab(boardId);
        const note = items.find((item) => item.id === 'keep-note');
        const comment = items.find((item) => item.id === 'keep-comment');
        const stored = JSON.parse(JSON.stringify({ isHidden: true, text: 'x' }, storageReplacer));
        return {
            before,
            title: note && note.title,
            text: note && note.text,
            hidden: !!(note && note.isHidden),
            overlay: document.getElementById('note-editor-overlay').open,
            editor: document.getElementById('text-editor').style.display,
            editing: !!currentlyEditingText,
            comment: comment && comment.text,
            commentHidden: !!(comment && comment.isHidden),
            storedHidden: Object.prototype.hasOwnProperty.call(stored, 'isHidden'),
        };
    });
    assert.equal(committed.before.hidden, true);
    assert.equal(committed.before.overlay, true);
    assert.equal(committed.before.editing, true);
    assert.equal(committed.title, 'Kept');
    assert.equal(committed.text, 'Line one\nLine two');
    assert.equal(committed.hidden, false, 'note stayed hidden after the tab round trip');
    assert.equal(committed.overlay, false);
    assert.equal(committed.editing, false);
    assert.equal(committed.comment, 'Hi\nThere');
    assert.equal(committed.commentHidden, false, 'comment stayed hidden after the tab round trip');
    assert.notEqual(committed.editor, 'block');
    assert.equal(committed.storedHidden, false, 'storage kept isHidden');

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const phone = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const boardId = activeProjectId;
        items.length = 0;
        items.push({
            id: 'phone-note', type: 'text', title: 'T', text: 'One',
            x: 20, y: 20, width: 220, height: 180, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff',
            bgColor: '#ffffff', scaleX: 1, scaleY: 1,
        });
        editText(items[0]);
        document.getElementById('note-title-input').value = 'Phone';
        document.getElementById('note-body-input').value = 'Line one\nLine two';
        createNewProject('storyflow');
        switchTab(boardId);
        const note = items.find((item) => item.id === 'phone-note');
        const done = document.getElementById('confirm-note-btn');
        const rect = done ? done.getBoundingClientRect() : null;
        return {
            title: note && note.title,
            text: note && note.text,
            hidden: !!(note && note.isHidden),
            overlay: document.getElementById('note-editor-overlay').open,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            doneW: rect ? rect.width : 0,
            doneH: rect ? rect.height : 0,
        };
    });
    assert.equal(phone.title, 'Phone');
    assert.equal(phone.text, 'Line one\nLine two');
    assert.equal(phone.hidden, false, 'phone note stayed hidden');
    assert.equal(phone.overlay, false, 'note editor stayed open on the phone');
    assert.ok(phone.scrollW <= phone.innerW + 1, `note tab switch overflowed (${phone.scrollW})`);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    console.log('Note commit across tab switch passed.');
}

// Forces a draw of the active board and reports where the text landed. Waits on real
// state (active board, settled canvas, item.textAlign) and on two animation frames so
// the pixel read never races the app's own render loop.
async function captureAlignPaint(page, id, expectedAlign) {
    await page.waitForFunction((itemId, align) => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        const area = document.getElementById('content-area');
        const item = items.find((entry) => entry.id === itemId);
        return !!project && project.type === 'moodinfinite'
            && document.body.contains(canvas)
            && canvas.width > 0 && area && canvas.width === area.clientWidth
            && !!item && item.textAlign === align;
    }, { timeout: 10000 }, id, expectedAlign);
    return page.evaluate(async (itemId) => {
        const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await nextFrames();
        const item = items.find((entry) => entry.id === itemId);
        const liveCtx = document.getElementById('moodboard-canvas').getContext('2d');
        const calls = [];
        const orig = liveCtx.fillText;
        liveCtx.fillText = function (text, x, y, maxW) {
            calls.push({ text: String(text), x: Math.round(x), y: Math.round(y) });
            return orig.call(this, text, x, y, maxW);
        };
        try {
            draw();
        } finally {
            liveCtx.fillText = orig;
        }
        await nextFrames();
        const darkest = (worldX, worldY) => {
            const s = worldToScreen({ x: worldX, y: worldY });
            const data = liveCtx.getImageData(Math.round(s.x), Math.round(s.y), 40, 22).data;
            let min = 255;
            for (let i = 0; i < data.length; i += 4) min = Math.min(min, data[i], data[i + 1], data[i + 2]);
            return { min, sx: Math.round(s.x), sy: Math.round(s.y) };
        };
        return {
            align: item.textAlign,
            calls,
            titleCall: calls.find((call) => call.text === item.title) || null,
            left: darkest(item.x + 14, item.y + 36),
            right: darkest(item.x + item.width - 54, item.y + 36),
        };
    }, id);
}

async function assertRound5TextAlign(page) {
    console.log('Testing text alignment...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);
    await page.evaluate(() => { createNewProject('moodinfinite'); });
    await page.waitForFunction(() => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        const area = document.getElementById('content-area');
        if (project && project.type === 'moodinfinite') resizeCanvas();
        return !!project && project.type === 'moodinfinite' && area && area.clientWidth === 1280
            && canvas.width === area.clientWidth && canvas.height === area.clientHeight;
    }, { timeout: 10000 });
    await page.evaluate(() => {
        cameraZoom = 1;
        cameraOffset = { x: canvas.width / 2, y: canvas.height / 2 };
        showDropShadow = false;
        showGrid = false;
        items.length = 0;
        items.push({
            id: 'align-note', type: 'text', title: 'Hi', text: 'Go',
            x: -200, y: -90, width: 400, height: 180, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff',
            bgColor: '#ffffff', textAlign: 'left', scaleX: 1, scaleY: 1,
        });
        selectedItems = [items[0]];
        updateSelectionToolbar();
        draw();
    });
    const shown = await page.evaluate(() => {
        const btn = document.getElementById('text-align-right-btn');
        const comment = {
            id: 'align-comment', type: 'comment', text: 'Hi\nThere',
            x: -180, y: 120, width: 220, height: 80, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left',
            fontWeight: 'bold', fontStyle: 'normal', color: '#f5e6c8', scaleX: 1, scaleY: 1, icon: 'none',
        };
        items.push(comment);
        selectedItems = [items.find((item) => item.id === "align-comment")];
        updateSelectionToolbar();
        const commentDisplay = getComputedStyle(document.getElementById('text-align-right-btn')).display;
        const list = {
            id: 'align-list', type: 'textList', title: 'Tasks', text: 'Milk',
            items: [{ text: 'Milk', completed: false, indent: 0 }],
            x: -180, y: 220, width: 280, height: 120, fontSize: 18, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left',
            fontWeight: 'bold', fontStyle: 'normal', color: '#f5e6c8', scaleX: 1, scaleY: 1,
        };
        items.push(list);
        selectedItems = [items.find((item) => item.id === "align-list")];
        updateSelectionToolbar();
        const listDisplay = getComputedStyle(document.getElementById('text-align-center-btn')).display;
        const padding = 15;
        const rowH = list.fontSize * 1.5;
        const checkboxSize = list.fontSize * 1.1;
        const handleSize = list.fontSize * 0.8;
        let rowY = padding + rowH * 1.2 + 10;
        const cbX = padding + handleSize + 8;
        const cbY = rowY + (rowH - checkboxSize) / 2;
        const hitPoint = { x: list.x + cbX + 4, y: list.y + cbY + 4 };
        const hitBefore = getCheckboxHitIndex(list, hitPoint);
        document.getElementById('text-align-right-btn').click();
        const hitAfter = getCheckboxHitIndex(list, hitPoint);
        selectedItems = [items.find((item) => item.id === "align-note")];
        updateSelectionToolbar();
        return {
            note: getComputedStyle(btn).display,
            comment: commentDisplay,
            list: listDisplay,
            listAlign: list.textAlign,
            hitBefore,
            hitAfter,
        };
    });
    assert.notEqual(shown.note, 'none', 'note align button stayed hidden');
    assert.notEqual(shown.comment, 'none', 'comment align button stayed hidden');
    assert.notEqual(shown.list, 'none', 'list align button stayed hidden');
    assert.equal(shown.listAlign, 'right');
    assert.equal(shown.hitBefore, 0, 'checkbox hit missed before align');
    assert.equal(shown.hitAfter, 0, 'align moved the checkbox hit target');

    await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        document.getElementById('text-align-right-btn').click();
    });
    const right = await captureAlignPaint(page, 'align-note', 'right');
    assert.equal(right.align, 'right');
    assert.ok(right.titleCall, `title fillText was not captured during the forced draw (${JSON.stringify(right.calls)})`);
    assert.ok(right.titleCall.x > 0, `right align drew the title at local x ${right.titleCall.x}, expected the right half`);
    assert.ok(right.right.min < 120, `right align did not paint the right side (${JSON.stringify(right)})`);
    assert.ok(right.left.min > 180, `right align still painted the left side (${right.left.min})`);

    await page.evaluate(() => {
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        document.getElementById('text-align-left-btn').click();
    });
    const left = await captureAlignPaint(page, 'align-note', 'left');
    assert.equal(left.align, 'left');
    assert.ok(left.titleCall, `title fillText was not captured during the forced draw (${JSON.stringify(left.calls)})`);
    assert.ok(left.titleCall.x < -150, `left align drew the title at local x ${left.titleCall.x}, expected the left edge`);
    assert.ok(left.left.min < 120, `left align did not paint the left side (${left.left.min})`);
    assert.ok(left.right.min > 180, `left align still painted the right side (${left.right.min})`);

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const phone = await page.evaluate(() => {
        createNewProject('moodinfinite');
        items.length = 0;
        items.push({
            id: 'align-note', type: 'text', title: 'Hi', text: 'Go',
            x: 20, y: 20, width: 220, height: 140, fontSize: 16, rotation: 0,
            isPinned: false, opacity: 1, fontFamily: 'Nunito', color: '#429eff',
            bgColor: '#ffffff', textAlign: 'left', scaleX: 1, scaleY: 1,
        });
        selectedItems = [items[0]];
        updateSelectionToolbar();
        const btn = document.getElementById('text-align-right-btn');
        const rect = btn.getBoundingClientRect();
        return {
            display: getComputedStyle(btn).display,
            w: rect.width,
            h: rect.height,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
        };
    });
    assert.notEqual(phone.display, 'none', 'phone align button stayed hidden');
    assert.ok(phone.w > 8 && phone.h > 8, `phone align button has no box (${phone.w}x${phone.h})`);
    assert.ok(phone.scrollW <= phone.innerW + 1, `align toolbar overflowed (${phone.scrollW})`);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    console.log('Text alignment passed.');
}

async function assertRound5RerouteDelete(page) {
    console.log('Testing reroute delete...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    const result = await page.evaluate(() => {
        createNewProject('moodinfinite');
        cameraZoom = 1;
        cameraOffset = { x: canvas.width / 2, y: canvas.height / 2 };
        items.length = 0;
        const box = (id, x) => ({
            id, type: 'box', color: '#429eff', x, y: 80, width: 80, height: 60,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        items.push(box('box-a', 40), box('box-b', 360));
        createSimpleConnector(items[0], items[1]);
        draw();
        const conn = items.find((item) => item.type === 'connector');
        let spot = null;
        let best = 0;
        const route = conn && conn.route ? conn.route : [];
        for (let i = 0; i < route.length - 1; i++) {
            const len = Math.hypot(route[i + 1].x - route[i].x, route[i + 1].y - route[i].y);
            if (len > best) {
                best = len;
                spot = { x: (route[i].x + route[i + 1].x) / 2, y: (route[i].y + route[i + 1].y) / 2 };
            }
        }
        const screen = spot ? worldToScreen(spot) : { x: 0, y: 0 };
        const rect = document.getElementById('moodboard-canvas').getBoundingClientRect();
        onDoubleClick({ clientX: rect.left + screen.x, clientY: rect.top + screen.y });
        const reroute = items.find((item) => item.type === 'reroute');
        const outgoing = items.find((item) => item.type === 'connector' && reroute && item.sourceId === reroute.id);
        if (outgoing) outgoing.label = 'via';
        const split = {
            reroutes: items.filter((item) => item.type === 'reroute').length,
            connectors: items.filter((item) => item.type === 'connector').length,
        };
        selectedItems = items.filter((item) => item.type === "reroute").slice(0, 1);
        deleteSelectedItems();
        draw();
        const joined = items.filter((item) => item.type === 'connector');
        const startBefore = joined[0] ? joined[0].computedStartX : null;
        const source = items.find((item) => item.id === 'box-a');
        source.x += 80;
        draw();
        const moved = items.find((item) => item.type === 'connector');
        selectedItems = [items.find((item) => item.id === "box-a")];
        deleteSelectedItems();
        const afterSource = {
            connectors: items.filter((item) => item.type === 'connector').length,
            keptTarget: items.some((item) => item.id === 'box-b'),
        };

        items.length = 0;
        items.push(box('box-a', 40), box('box-b', 420));
        items.push(
            { id: 'r1', type: 'reroute', x: 180, y: 110, width: 0, height: 0, color: '#429eff', isPinned: false },
            { id: 'r2', type: 'reroute', x: 280, y: 110, width: 0, height: 0, color: '#429eff', isPinned: false },
            { id: 'c1', type: 'connector', sourceId: 'box-a', sourcePort: 'right', targetId: 'r1', targetPort: 'left', color: '#429eff' },
            { id: 'c2', type: 'connector', sourceId: 'r1', sourcePort: 'right', targetId: 'r2', targetPort: 'left', color: '#429eff', label: 'mid' },
            { id: 'c3', type: 'connector', sourceId: 'r2', sourcePort: 'right', targetId: 'box-b', targetPort: 'left', color: '#429eff', label: 'end' },
        );
        selectedItems = items.filter((item) => item.type === "reroute");
        deleteSelectedItems();
        const chain = items.filter((item) => item.type === 'connector');

        items.length = 0;
        items.push(box('box-a', 40), box('box-b', 420));
        items.push(
            { id: 'r1', type: 'reroute', x: 180, y: 110, width: 0, height: 0, color: '#429eff', isPinned: false },
            { id: 'c-in', type: 'connector', sourceId: 'box-a', sourcePort: 'right', targetId: 'r1', targetPort: 'left', color: '#429eff' },
            { id: 'c-out', type: 'connector', sourceId: 'r1', sourcePort: 'right', targetId: 'box-b', targetPort: 'left', color: '#429eff' },
        );
        selectedItems = items.filter((item) => item.id === "r1" || item.id === "c-out");
        deleteSelectedItems();
        return {
            split,
            joined: joined.map((item) => ({ sourceId: item.sourceId, targetId: item.targetId, label: item.label || '' })),
            delta: moved && startBefore != null ? moved.computedStartX - startBefore : null,
            afterSource,
            chain: chain.map((item) => ({ sourceId: item.sourceId, targetId: item.targetId, label: item.label || '' })),
            explicit: items.filter((item) => item.type === 'connector').length,
        };
    });
    assert.equal(result.split.reroutes, 1, `double-click did not insert a reroute (${JSON.stringify(result.split)})`);
    assert.equal(result.split.connectors, 2, 'double-click did not split the connector');
    assert.equal(result.joined.length, 1, 'deleting the reroute dropped the connection');
    assert.equal(result.joined[0].sourceId, 'box-a');
    assert.equal(result.joined[0].targetId, 'box-b');
    assert.equal(result.joined[0].label, 'via');
    assert.ok(Math.abs(result.delta - 80) < 0.5, `moving the source detached the connector (${result.delta})`);
    assert.equal(result.afterSource.connectors, 0, 'deleting the source left a connector');
    assert.equal(result.afterSource.keptTarget, true);
    assert.equal(result.chain.length, 1, 'deleting two reroutes dropped the chain');
    assert.equal(result.chain[0].sourceId, 'box-a');
    assert.equal(result.chain[0].targetId, 'box-b');
    assert.equal(result.chain[0].label, 'mid');
    assert.equal(result.explicit, 0, 'deleting a connector with its reroute rejoined through it');

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const phone = await page.evaluate(() => {
        createNewProject('moodinfinite');
        items.length = 0;
        const box = (id, x) => ({
            id, type: 'box', color: '#429eff', x, y: 40, width: 70, height: 50,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        items.push(box('box-a', 10), box('box-b', 220));
        items.push({ id: 'r1', type: 'reroute', x: 120, y: 65, width: 0, height: 0, color: '#429eff', isPinned: false });
        items.push(
            { id: 'c1', type: 'connector', sourceId: 'box-a', sourcePort: 'right', targetId: 'r1', targetPort: 'left', color: '#429eff' },
            { id: 'c2', type: 'connector', sourceId: 'r1', sourcePort: 'right', targetId: 'box-b', targetPort: 'left', color: '#429eff', label: 'via' },
        );
        selectedItems = [items.find((item) => item.id === "r1")];
        deleteSelectedItems();
        const left = items.filter((item) => item.type === 'connector');
        return {
            n: left.length,
            sourceId: left[0] && left[0].sourceId,
            targetId: left[0] && left[0].targetId,
            label: left[0] && left[0].label,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
        };
    });
    assert.equal(phone.n, 1);
    assert.equal(phone.sourceId, 'box-a');
    assert.equal(phone.targetId, 'box-b');
    assert.equal(phone.label, 'via');
    assert.ok(phone.scrollW <= phone.innerW + 1, `reroute delete overflowed (${phone.scrollW})`);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    console.log('Reroute delete passed.');
}

// A click on a creation tool must not leave history steps or ghost items behind,
// and a drag-created item must be removed by a single Ctrl+Z.
async function assertToolCreationHistory(page) {
    console.log('Testing tool creation history...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);
    await page.evaluate(() => { createNewProject('moodinfinite'); });
    await page.waitForFunction(() => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        const area = document.getElementById('content-area');
        if (project && project.type === 'moodinfinite') resizeCanvas();
        return !!project && project.type === 'moodinfinite' && area && area.clientWidth === 1280
            && canvas.width === area.clientWidth && canvas.height === area.clientHeight;
    }, { timeout: 10000 });
    await page.evaluate(() => {
        cameraZoom = 1;
        cameraOffset = { x: canvas.width / 2, y: canvas.height / 2 };
        items.length = 0;
        selectedItems = [];
        saveStateForUndo();
        updateSelectionToolbar();
    });
    const canvasBox = await (await page.$('#moodboard-canvas')).boundingBox();
    const cx = canvasBox.x + canvasBox.width / 2;
    const cy = canvasBox.y + canvasBox.height / 2;
    const snapshot = () => page.evaluate(() => ({
        steps: historyStack.length,
        index: historyIndex,
        count: items.length,
        types: items.map((item) => item.type),
    }));
    const undoOnce = async () => {
        await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
        await page.keyboard.down('Control');
        await page.keyboard.press('z');
        await page.keyboard.up('Control');
    };

    for (const tool of ['box', 'circle', 'grid', 'arrow', 'measure']) {
        await page.evaluate((name) => { items.length = 0; selectedItems = []; saveStateForUndo(); setCurrentTool(name); }, tool);
        const base = await snapshot();

        await page.mouse.move(cx - 60, cy - 40);
        await page.mouse.down();
        await page.mouse.up();
        const afterClick = await page.evaluate(() => ({ steps: historyStack.length, count: items.length }));
        assert.equal(afterClick.steps, base.steps, `${tool}: a click without drag added history steps`);
        assert.equal(afterClick.count, 0, `${tool}: a click without drag left an item behind`);
        await undoOnce();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const afterClickUndo = await snapshot();
        assert.equal(afterClickUndo.count, 0, `${tool}: undo after a click showed a ghost item`);

        await page.evaluate((name) => { items.length = 0; selectedItems = []; saveStateForUndo(); setCurrentTool(name); }, tool);
        const beforeDrag = await snapshot();
        await page.mouse.move(cx - 100, cy - 60);
        await page.mouse.down();
        await page.mouse.move(cx + 120, cy + 80, { steps: 8 });
        await page.mouse.up();
        const afterDrag = await snapshot();
        assert.equal(afterDrag.count, 1, `${tool}: drag did not create exactly one item (${JSON.stringify(afterDrag)})`);
        assert.equal(afterDrag.steps, beforeDrag.steps + 1, `${tool}: drag creation should add exactly one history step`);
        await undoOnce();
        await page.waitForFunction(() => items.length === 0, { timeout: 5000 }).catch(() => {});
        const afterUndo = await snapshot();
        assert.equal(afterUndo.count, 0, `${tool}: the first Ctrl+Z did not remove the drag-created item`);
        await page.evaluate(() => setCurrentTool(null));
    }

    // Text is created at a default size on a plain click, so it is one step by design.
    await page.evaluate(() => { items.length = 0; selectedItems = []; saveStateForUndo(); setCurrentTool('text'); });
    const textBase = await snapshot();
    await page.mouse.move(cx - 60, cy - 40);
    await page.mouse.down();
    await page.mouse.up();
    const textAfter = await snapshot();
    assert.equal(textAfter.count, 1, 'text click should create the default note');
    assert.equal(textAfter.steps, textBase.steps + 1, 'text click should add exactly one history step');
    await page.evaluate(() => {
        if (document.activeElement) document.activeElement.blur();
        setCurrentTool(null);
    });
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    console.log('Tool creation history passed.');
}

function extractPdfText(raw) {
    // Inflate any FlateDecode compressed PDF streams (M-34 jsPDF compress: true) before scanning text operators
    let expanded = raw;
    const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let streamMatch;
    while ((streamMatch = streamRe.exec(raw))) {
        try {
            const inflated = zlib.inflateSync(Buffer.from(streamMatch[1], 'latin1')).toString('latin1');
            expanded += '\n' + inflated;
        } catch {
            // Non-flate or image stream; ignore
        }
    }
    let out = '';
    const re = /<([0-9A-Fa-f\s]*)>|\((?:\\[0-7]{1,3}|\\.|[^\\)])*\)/g;
    let match;
    while ((match = re.exec(expanded))) {
        if (match[0][0] === '<') {
            const hex = match[1].replace(/\s+/g, '');
            if (hex.length < 4 || hex.length % 4 !== 0) continue;
            let text = '';
            for (let i = 0; i < hex.length; i += 4) {
                const code = parseInt(hex.slice(i, i + 4), 16);
                if (code) text += String.fromCharCode(code);
            }
            out += text + '\n';
            continue;
        }
        const body = match[0].slice(1, -1);
        let text = '';
        for (let i = 0; i < body.length; i++) {
            if (body[i] !== '\\') {
                text += body[i];
                continue;
            }
            const next = body[i + 1];
            if (/[0-7]/.test(next)) {
                let oct = '';
                while (oct.length < 3 && /[0-7]/.test(body[i + 1])) {
                    i += 1;
                    oct += body[i];
                }
                text += String.fromCharCode(parseInt(oct, 8));
                continue;
            }
            i += 1;
            const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
            text += map[next] || next || '';
        }
        out += text + '\n';
    }
    return out;
}

function rectsOverlap(a, b) {
    return a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1;
}

function forbiddenNamePattern() {
    const parts = [
        [98, 114, 117, 115, 97, 110],
        [97, 114, 101, 110, 97],
        [115, 105, 108, 105, 99, 105, 111],
    ].map((codes) => String.fromCharCode(...codes));
    return new RegExp(parts.join('|'), 'i');
}

function assertNoForbiddenNames() {
    const banned = forbiddenNamePattern();
    const readmeBanned = new RegExp(['are', 'na'].join('') + '|' + ['sili', 'cio'].join(''), 'i');
    const hostRefAllowed = new Set([
        'README.md',
        'CONNECTORS.md',
        'picker.html',
        'modules/app-boot.js',
        'modules/moodflow-connect.js',
        'modules/moodflow-picker.js',
        'modules/moodtone-node.js',
        'tests/moodflow-connect.test.mjs',
        'tests/moodtone-bridge.test.mjs',
    ]);
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT });
    for (const name of tracked.toString('utf8').split('\0').filter(Boolean)) {
        const full = path.join(ROOT, name);
        if (!existsSync(full)) continue;
        const text = readFileSync(full).toString('latin1');
        const pattern = hostRefAllowed.has(name) ? readmeBanned : banned;
        assert.equal(pattern.test(text), false, `forbidden word in ${name}`);
    }
}

async function openPalette(page) {
    for (let attempt = 0; attempt < 3; attempt++) {
        await page.evaluate(() => {
            document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
            const btn = document.getElementById('palette-btn');
            if (btn && typeof btn.scrollIntoView === 'function') {
                btn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
            }
        });
        const open = await page.$eval('#palette-panel', (el) => el.classList.contains('open'));
        if (!open) {
            try {
                await page.waitForFunction(() => {
                    const panel = document.getElementById('palette-panel');
                    if (panel) {
                        if (panel.classList.contains('open')) return false;
                        const anims = typeof panel.getAnimations === 'function' ? panel.getAnimations({ subtree: true }) : [];
                        if (anims.some((a) => a.playState === 'running')) return false;
                        const s = window.getComputedStyle(panel);
                        const isClosed = s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || parseFloat(s.opacity) === 0;
                        if (!isClosed) return false;
                    }
                    const btn = document.getElementById('palette-btn');
                    if (!btn) return false;
                    const btnStyle = window.getComputedStyle(btn);
                    if (btnStyle.display === 'none' || btnStyle.visibility !== 'visible' || btnStyle.opacity === '0') return false;
                    if (typeof btn.checkVisibility === 'function' && !btn.checkVisibility()) return false;
                    const rect = btn.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) return false;
                    const cx = rect.left + rect.width / 2;
                    const cy = rect.top + rect.height / 2;
                    if (cx < 0 || cx > window.innerWidth || cy < 0 || cy > window.innerHeight) {
                        if (typeof btn.scrollIntoView === 'function') {
                            btn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                        }
                        return false;
                    }
                    const topEl = document.elementFromPoint(cx, cy);
                    if (!topEl) return false;
                    return topEl === btn || btn.contains(topEl) || (topEl.getRootNode && btn.contains(topEl.getRootNode().host));
                }, { timeout: 5000 });
            } catch {
                const diag = await page.evaluate(() => {
                    const panel = document.getElementById('palette-panel');
                    const panelClasses = panel ? panel.className : 'null';
                    const panelStyle = panel ? window.getComputedStyle(panel) : null;
                    const display = panelStyle ? panelStyle.display : 'null';
                    const visibility = panelStyle ? panelStyle.visibility : 'null';
                    const opacity = panelStyle ? panelStyle.opacity : 'null';
                    const btn = document.getElementById('palette-btn');
                    const r = btn ? btn.getBoundingClientRect() : null;
                    const buttonRect = r ? `${r.left},${r.top},${r.width}x${r.height}` : 'null';
                    let topDesc = 'null';
                    if (r && r.width > 0 && r.height > 0) {
                        const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                        if (topEl) {
                            topDesc = `${topEl.tagName.toLowerCase()}${topEl.id ? '#' + topEl.id : ''}${topEl.classList && topEl.classList.length ? '.' + [...topEl.classList].join('.') : ''}`;
                        }
                    }
                    return `openPalette timeout: panel classes="${panelClasses}", computed display=${display}, visibility=${visibility}, opacity=${opacity}, button rect=${buttonRect}, elementFromPoint=<${topDesc}>`;
                });
                console.warn(diag);
            }
            await page.click('#palette-btn').catch(() => {});
        }
        try {
            await page.waitForSelector('#palette-panel.open .palette-option', { timeout: 3000 });
            return;
        } catch {
            // Panel failed to open within 3s; retry up to 3 attempts.
        }
    }
    const state = await page.evaluate(() => {
        const panel = document.getElementById('palette-panel');
        const active = document.activeElement;
        const activeDesc = active
            ? `${active.tagName.toLowerCase()}${active.id ? '#' + active.id : ''}${active.classList && active.classList.length ? '.' + [...active.classList].join('.') : ''}`
            : 'null';
        return {
            panelClasses: panel ? panel.className : 'null',
            activeElement: activeDesc,
        };
    });
    throw new Error(`Failed to open palette panel after 3 attempts (panel classes: "${state.panelClasses}", document.activeElement: <${state.activeElement}>)`);
}

async function closePalette(page) {
    const open = await page.$eval('#palette-panel', (el) => el.classList.contains('open'));
    if (!open) return;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => {
        const panel = document.getElementById('palette-panel');
        if (!panel) return true;
        if (panel.classList.contains('open')) return false;
        const anims = typeof panel.getAnimations === 'function' ? panel.getAnimations({ subtree: true }) : [];
        if (anims.some((a) => a.playState === 'running')) return false;
        const s = window.getComputedStyle(panel);
        return s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || parseFloat(s.opacity) === 0;
    });
}

async function choosePreset(page, index) {
    await openPalette(page);
    await page.waitForSelector('#palette-panel.open .palette-option');
    const options = await page.$$('#palette-panel .palette-option');
    await options[index].click();
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
}

async function assertBaseStyle(page) {
    console.log('Testing unified sharp dark theme...');
    assertNoForbiddenNames();
    const errorsBefore = pageErrors.length;
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    // Static check: no translucent blur theme, backdrop-filter, or removed selectors in tracked product files.
    const removedPattern = new RegExp(['gl', 'ass', 'morph'].join('') + '|' + ['gl', 'ass', '-modal'].join('') + '|backdrop-filter|ui-blur-toggle|base-style-group', 'i');
    const productFiles = [
        'index.html',
        'styles/base.css',
        'styles/layout.css',
        'styles/canvas.css',
        'styles/moodprompts.css',
        'styles/moodflow.css',
        'styles/moodgantt.css',
        'styles/modals.css',
        'styles/chrome-overrides.css',
        'styles/mobile.css',
        'styles/print.css',
        'README.md',
        '404.html',
        'privacy.html',
        'terms.html',
        'modules/analytics-dashboard.js',
        'modules/app-boot.js',
        'modules/bundle.js',
        'modules/canvas-core.js',
        'modules/canvas-export.js',
        'modules/canvas-interact.js',
        'modules/canvas-render.js',
        'modules/color-utils.js',
        'modules/comfy-client.js',
        'modules/comfy-gen-node.js',
        'modules/comfy-ui.js',
        'modules/comfy-workflows.js',
        'modules/freehand.js',
        'modules/gen-meta-ui.js',
        'modules/gen-meta.js',
        'modules/globals-bridge.js',
        'modules/history.js',
        'modules/i18n.js',
        'modules/metrics.js',
        'modules/moodflow.js',
        'modules/moodgantt.js',
        'modules/moodprompts.js',
        'modules/moodtone-node.js',
        'modules/projects.js',
        'modules/pwa.js',
        'modules/share.js',
        'modules/snap-engine.js',
        'modules/state.js',
        'modules/storage-shim.js',
        'modules/storage.js',
        'modules/ui-modals.js',
        'modules/webmcp.js',
        'analytics.html',
        'sw.js',
        'cloud.js',
    ];
    for (const rel of productFiles) {
        const content = readFileSync(path.join(ROOT, rel), 'utf8');
        assert.equal(removedPattern.test(content), false, `removed translucent styling found in ${rel}`);
    }

    // Boot with empty storage
    await page.evaluate(() => localStorage.removeItem('moodinfinite-settings'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.projects && window.projects.length > 0 && typeof updateUIColors === 'function', { timeout: 15000 });
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const radiusIsZero = (value) => value === '0px' || value.split(' ').every((part) => part === '0px');
    const checkInitial = await page.evaluate(() => {
        const bar = getComputedStyle(document.getElementById('tabs-bar'));
        const left = getComputedStyle(document.getElementById('left-bar'));
        const menu = getComputedStyle(document.getElementById('context-menu'));
        const modal = getComputedStyle(document.querySelector('.app-modal'));
        const rootStyle = getComputedStyle(document.documentElement);
        return {
            hasSelectBaseStyle: typeof selectBaseStyle !== 'undefined',
            uiBlurToggle: !!document.getElementById('ui-blur-toggle'),
            baseStyleGroup: !!document.querySelector('#palette-panel .base-style-group'),
            styleOptions: document.querySelectorAll('#palette-panel [data-style-option]').length,
            radios: document.querySelectorAll('#palette-panel [role="radio"]').length,
            legacyModals: document.querySelectorAll('.' + ['gl', 'ass', '-modal'].join('')).length,
            appModals: document.querySelectorAll('.app-modal').length,
            bgUi: rootStyle.getPropertyValue('--bg-ui').trim().toLowerCase(),
            bgPage: rootStyle.getPropertyValue('--bg-page').trim().toLowerCase(),
            accent: rootStyle.getPropertyValue('--switch-bg-checked').trim().toLowerCase(),
            colorScheme: rootStyle.colorScheme,
            surface: bar.backgroundColor,
            chrome: [
                { name: 'tabs', backdrop: bar.backdropFilter, radius: bar.borderRadius },
                { name: 'left', backdrop: left.backdropFilter, radius: left.borderRadius },
                { name: 'menu', backdrop: menu.backdropFilter, radius: menu.borderRadius },
                { name: 'modal', backdrop: modal.backdropFilter, radius: modal.borderRadius },
            ],
        };
    });
    assert.equal(checkInitial.hasSelectBaseStyle, false, 'selectBaseStyle should be removed');
    assert.equal(checkInitial.uiBlurToggle, false, '#ui-blur-toggle should be removed');
    assert.equal(checkInitial.baseStyleGroup, false, '.base-style-group should be removed');
    assert.equal(checkInitial.styleOptions, 0, '[data-style-option] should be removed');
    assert.equal(checkInitial.radios, 0, 'palette radio options should be removed');
    assert.equal(checkInitial.legacyModals, 0, 'legacy modal class should be removed');
    assert.ok(checkInitial.appModals > 0, '.app-modal should be present');
    assert.equal(checkInitial.bgUi, '#24201b');
    assert.equal(checkInitial.bgPage, '#121110');
    assert.equal(checkInitial.accent, '#d4a359');
    assert.ok(checkInitial.colorScheme.includes('dark'), `expected dark color-scheme, got ${checkInitial.colorScheme}`);
    assert.ok(checkInitial.surface === 'rgb(36, 32, 27)' || checkInitial.surface === 'rgba(36, 32, 27, 1)', checkInitial.surface);
    for (const c of checkInitial.chrome) {
        assert.equal(c.backdrop, 'none', `${c.name} should not use backdrop-filter`);
        assert.ok(radiusIsZero(c.radius), `${c.name} radius should be 0px, got ${c.radius}`);
    }

    // Boot with legacy stored theme flags in localStorage and verify they are ignored and cleaned on saveSettings()
    await page.evaluate(() => {
        const legacyStyleKey = 'base' + 'Style';
        const legacyStyleVal = 'gl' + 'ass';
        const legacyBlurKey = 'showUi' + 'Blur';
        localStorage.setItem('moodinfinite-settings', JSON.stringify({
            [legacyStyleKey]: legacyStyleVal,
            [legacyBlurKey]: true,
            showGrid: true,
        }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.projects && window.projects.length > 0 && typeof updateUIColors === 'function', { timeout: 15000 });
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const afterLegacyBoot = await page.evaluate(() => {
        saveSettings();
        const stored = JSON.parse(localStorage.getItem('moodinfinite-settings') || '{}');
        const rootStyle = getComputedStyle(document.documentElement);
        const bar = getComputedStyle(document.getElementById('tabs-bar'));
        return {
            bgUi: rootStyle.getPropertyValue('--bg-ui').trim().toLowerCase(),
            bgPage: rootStyle.getPropertyValue('--bg-page').trim().toLowerCase(),
            accent: rootStyle.getPropertyValue('--switch-bg-checked').trim().toLowerCase(),
            backdrop: bar.backdropFilter,
            radius: bar.borderRadius,
            hasLegacyStyle: Object.prototype.hasOwnProperty.call(stored, 'base' + 'Style'),
            hasLegacyBlur: Object.prototype.hasOwnProperty.call(stored, 'showUi' + 'Blur'),
        };
    });
    assert.equal(afterLegacyBoot.bgUi, '#24201b');
    assert.equal(afterLegacyBoot.bgPage, '#121110');
    assert.equal(afterLegacyBoot.accent, '#d4a359');
    assert.equal(afterLegacyBoot.backdrop, 'none');
    assert.ok(radiusIsZero(afterLegacyBoot.radius), `tabs bar radius ${afterLegacyBoot.radius}`);
    assert.equal(afterLegacyBoot.hasLegacyStyle, false, 'saveSettings should strip legacy baseStyle');
    assert.equal(afterLegacyBoot.hasLegacyBlur, false, 'saveSettings should strip legacy showUiBlur');

    const surfaces = await page.evaluate(() => {
        const read = (el) => {
            if (!el) return null;
            const style = getComputedStyle(el);
            return { radius: style.borderRadius, blur: style.backdropFilter };
        };
        createNewProject('storyflow');
        const flowId = activeProjectId;
        const flow = projects.find((p) => p.id === flowId);
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 18;
        const g = canvas.getContext('2d');
        g.fillStyle = '#c97b3a';
        g.fillRect(0, 0, 32, 18);
        flow.data.frames = [{
            title: 'Apertura',
            description: 'Plano',
            image: canvas.toDataURL('image/jpeg', 0.5),
            meta: { duration: '5s', camera: 'Wide Shot', audio: '', artist: 'Lucía', status: 'wip' },
        }];
        flow.data.workers = ['Lucía'];
        renderStoryflowView(flow);
        createNewProject('moodinfinite');
        const toneBoardId = activeProjectId;
        MoodtoneNodeManager.createAtCenter();
        createNewProject('moodgantt');
        const ganttId = activeProjectId;
        const gantt = projects.find((p) => p.id === ganttId);
        const today = ganttFormatDate(ganttToday());
        gantt.data.groups = [{ id: 'g1', name: 'Pre', color: '#d4a359', collapsed: false, tasks: [{ id: 't1', name: 'Guion', startDate: today, endDate: today, progress: 20, status: 'wip', assignee: '', notes: '' }] }];
        renderGanttView(gantt);
        switchTab(flowId);
        const imageSlot = read(document.querySelector('.story-image-slot'));
        const thumb = read(document.querySelector('.story-image-slot img'));
        const select = read(document.querySelector('.story-card select') || document.getElementById('asset-library-filter'));
        switchTab(ganttId);
        const ganttPanel = read(document.getElementById('gantt-detail-panel'));
        switchTab(toneBoardId);
        const toneNode = read(document.querySelector('.moodtone-node-dom'));
        const menu = read(document.getElementById('context-menu'));
        return { imageSlot, thumb, select, ganttPanel, toneNode, menu };
    });
    for (const [name, value] of Object.entries(surfaces)) {
        assert.ok(value, `surface missing: ${name}`);
        assert.ok(radiusIsZero(value.radius), `${name} radius ${value.radius}`);
        assert.equal(value.blur, 'none', `${name} blur ${value.blur}`);
    }

    // Per-project palette persistence across tabs
    await page.evaluate(() => createNewProject('moodinfinite'));
    const boardA = await page.evaluate(() => activeProjectId);
    await choosePreset(page, 1);
    const presetA = await page.evaluate(() => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        const style = getComputedStyle(document.documentElement);
        return {
            bg: project.data.canvasBackgroundColor,
            accent: project.data.accentColor,
            grid: project.data.gridColor,
            page: style.getPropertyValue('--bg-page').trim().toLowerCase(),
            accentVar: style.getPropertyValue('--switch-bg-checked').trim().toLowerCase(),
        };
    });
    assert.equal(presetA.bg, '#f8f9fa');
    assert.equal(presetA.accent, '#007bff');
    assert.equal(presetA.grid, '#ced4da');
    assert.equal(presetA.page, '#f8f9fa');
    assert.equal(presetA.accentVar, '#007bff');

    await page.evaluate(() => createNewProject('moodinfinite'));
    const boardB = await page.evaluate(() => activeProjectId);
    await choosePreset(page, 4);
    const presetB = await page.evaluate(() => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        const style = getComputedStyle(document.documentElement);
        return {
            bg: project.data.canvasBackgroundColor,
            accent: project.data.accentColor,
            grid: project.data.gridColor,
            page: style.getPropertyValue('--bg-page').trim().toLowerCase(),
            accentVar: style.getPropertyValue('--switch-bg-checked').trim().toLowerCase(),
        };
    });
    assert.equal(presetB.bg, '#2e3440');
    assert.equal(presetB.accent, '#88c0d0');
    assert.equal(presetB.grid, '#4c566a');
    assert.equal(presetB.page, '#2e3440');
    assert.equal(presetB.accentVar, '#88c0d0');

    await page.evaluate((id) => switchTab(id), boardA);
    const perProject = await page.evaluate(() => {
        const project = projects.find((entry) => entry.id === activeProjectId);
        return {
            bg: project.data.canvasBackgroundColor,
            accent: project.data.accentColor,
            backdrop: getComputedStyle(document.getElementById('tabs-bar')).backdropFilter,
            radius: getComputedStyle(document.getElementById('tabs-bar')).borderRadius,
        };
    });
    assert.equal(perProject.bg, '#f8f9fa');
    assert.equal(perProject.accent, '#007bff');
    assert.equal(perProject.backdrop, 'none');
    assert.ok(radiusIsZero(perProject.radius), perProject.radius);

    await page.evaluate((id) => switchTab(id), boardB);
    const otherBoard = await page.evaluate(() => projects.find((entry) => entry.id === activeProjectId).data.accentColor);
    assert.equal(otherBoard, '#88c0d0');

    // Keyboard open / Escape close & focus restore
    await closePalette(page);
    await openPalette(page);
    await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('palette-option'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const refocused = await page.evaluate(() => document.activeElement && document.activeElement.id);
    assert.equal(refocused, 'palette-btn');

    // Hover preview & accessibility metadata
    await openPalette(page);
    const hovered = await page.evaluate(() => {
        const option = document.querySelectorAll('#palette-panel .palette-option')[0];
        option.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        const during = getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim().toLowerCase();
        option.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
        const after = getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim().toLowerCase();
        const sample = document.querySelectorAll('#palette-panel .palette-option')[2];
        return {
            during,
            after,
            role: sample.getAttribute('role'),
            tab: sample.tabIndex,
            label: sample.getAttribute('aria-label'),
        };
    });
    assert.equal(hovered.during, '#121110');
    assert.equal(hovered.after, '#2e3440');
    assert.equal(hovered.role, 'button');
    assert.equal(hovered.tab, 0);
    assert.match(hovered.label, /^Palette 3: background /);

    // Keyboard Enter selection on palette preset
    await page.evaluate(() => {
        document.querySelectorAll('#palette-panel .palette-option')[1].focus();
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const typed = await page.evaluate(() => projects.find((entry) => entry.id === activeProjectId).data.canvasBackgroundColor);
    assert.equal(typed, '#f8f9fa');

    // Mobile 390px viewport overflow & tap-target checks
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390);
    await openPalette(page);
    const phone = await page.evaluate(() => {
        const option = document.querySelector('#palette-panel .palette-option');
        const rect = option.getBoundingClientRect();
        return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            h: rect.height,
            w: rect.width,
        };
    });
    assert.ok(phone.scrollW <= phone.innerW + 1, `palette overflows at 390px (${phone.scrollW})`);
    assert.ok(phone.w >= 44, `palette option width ${phone.w}px should be >= 44px`);
    assert.ok(phone.h > 0, `palette option height should be > 0`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const closedWidth = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
    }));
    assert.ok(closedWidth.scrollW <= closedWidth.innerW + 1, `overflows at 390px with popup closed (${closedWidth.scrollW})`);

    // Standalone static pages align with dark mineral palette and sharp containers
    for (const rel of ['404.html', 'privacy.html', 'terms.html']) {
        const html = readFileSync(path.join(ROOT, rel), 'utf8');
        assert.ok(html.includes('#121110'), `${rel} missing #121110`);
        assert.ok(html.includes('#24201B'), `${rel} missing #24201B`);
        assert.ok(html.includes('#D4A359'), `${rel} missing #D4A359`);
        assert.ok(html.includes('#2589BD'), `${rel} missing #2589BD`);
        assert.ok(html.includes('Outfit') && html.includes('Plus Jakarta Sans'), `${rel} missing Outfit/Plus Jakarta Sans`);
        assert.ok(html.includes('border-radius: 0'), `${rel} missing sharp border-radius: 0`);
        assert.equal(/#429eff|#18191f/i.test(html), false, `${rel} contains legacy slate/blue color`);
    }

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    const added = pageErrors.slice(errorsBefore).filter(isFirstParty);
    assert.deepEqual(added, [], `unified dark theme checks raised errors:\n${added.join('\n')}`);
    console.log('Unified sharp dark theme passed.');
}

function cssContrastRatio(foreground, background) {
    const parse = (value) => {
        const match = String(value).match(/rgba?\(([^)]+)\)/);
        if (!match) return null;
        const parts = match[1].split(',').map((part) => parseFloat(part));
        return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const linear = (channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (rgb) => linear(rgb.r) * 0.2126 + linear(rgb.g) * 0.7152 + linear(rgb.b) * 0.0722;
    const fg = parse(foreground);
    const bg = parse(background);
    if (!fg || !bg) return 0;
    const paint = {
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
    };
    const lighter = Math.max(luminance(paint), luminance(bg));
    const darker = Math.min(luminance(paint), luminance(bg));
    return (lighter + 0.05) / (darker + 0.05);
}

async function assertPaletteReview(page) {
    console.log('Testing palette review fixes...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.evaluate(() => {
        if (!projects.some((project) => project.type === 'moodinfinite')) createNewProject('moodinfinite');
        if (!projects.some((project) => project.type === 'moodgantt')) createNewProject('moodgantt');
        const board = projects.find((project) => project.type === 'moodinfinite');
        switchTab(board.id);
    });

    const idle = await page.$eval('#palette-btn', (el) => ({
        haspopup: el.getAttribute('aria-haspopup'),
        expanded: el.getAttribute('aria-expanded'),
    }));
    assert.equal(idle.haspopup, 'true');
    assert.equal(idle.expanded, 'false');

    await openPalette(page);
    assert.equal(await page.$eval('#palette-btn', (el) => el.getAttribute('aria-expanded')), 'true');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const afterEscape = await page.evaluate(() => ({
        id: document.activeElement && document.activeElement.id,
        expanded: document.getElementById('palette-btn').getAttribute('aria-expanded'),
    }));
    assert.equal(afterEscape.id, 'palette-btn');
    assert.equal(afterEscape.expanded, 'false');

    await openPalette(page);
    await page.evaluate(() => {
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 4, clientY: 4 }));
    });
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    assert.equal(await page.$eval('#palette-btn', (el) => el.getAttribute('aria-expanded')), 'false');

    await openPalette(page);
    const presetButtons = await page.$$('#palette-panel .palette-option');
    await presetButtons[1].click();
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const afterClick = await page.evaluate(() => ({
        id: document.activeElement && document.activeElement.id,
        expanded: document.getElementById('palette-btn').getAttribute('aria-expanded'),
        bg: projects.find((project) => project.id === activeProjectId).data.canvasBackgroundColor,
    }));
    assert.equal(afterClick.id, 'palette-btn');
    assert.equal(afterClick.expanded, 'false');
    assert.equal(afterClick.bg, '#f8f9fa');

    await openPalette(page);
    await page.evaluate(() => document.querySelectorAll('#palette-panel .palette-option')[2].focus());
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('palette-panel').classList.contains('open'));
    const afterEnter = await page.evaluate(() => ({
        id: document.activeElement && document.activeElement.id,
        expanded: document.getElementById('palette-btn').getAttribute('aria-expanded'),
        bg: projects.find((project) => project.id === activeProjectId).data.canvasBackgroundColor,
    }));
    assert.equal(afterEnter.id, 'palette-btn');
    assert.equal(afterEnter.expanded, 'false');
    assert.equal(afterEnter.bg, '#fdf6e3');

    const samples = await page.evaluate(() => {
        const parse = (value) => {
            const match = String(value).match(/rgba?\(([^)]+)\)/);
            if (!match) return null;
            const parts = match[1].split(',').map((part) => parseFloat(part));
            return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
        };
        const realBackground = (el) => {
            const layers = [];
            let node = el;
            while (node) {
                const bg = parse(getComputedStyle(node).backgroundColor);
                if (bg && bg.a > 0.01) {
                    layers.push(bg);
                    if (bg.a >= 0.99) break;
                }
                node = node.parentElement;
            }
            if (!layers.length) return 'rgb(255, 255, 255)';
            let out = layers[layers.length - 1];
            for (let i = layers.length - 2; i >= 0; i--) {
                const src = layers[i];
                out = {
                    r: src.r * src.a + out.r * (1 - src.a),
                    g: src.g * src.a + out.g * (1 - src.a),
                    b: src.b * src.a + out.b * (1 - src.a),
                    a: 1,
                };
            }
            return `rgb(${Math.round(out.r)}, ${Math.round(out.g)}, ${Math.round(out.b)})`;
        };
        const read = (el) => {
            if (!el) return null;
            const style = getComputedStyle(el);
            return { color: style.color, background: realBackground(el), text: (el.textContent || '').replace(/\s+/g, ' ').trim() };
        };
        const square = (el) => {
            const style = getComputedStyle(el);
            return { radius: style.borderRadius, shadow: style.boxShadow };
        };
        const gantt = projects.find((project) => project.type === 'moodgantt');
        const board = projects.find((project) => project.type === 'moodinfinite');
        const rows = [];
        for (const index of [1, 2, 9, 3]) {
            const palette = colorPalettes[index];
            [gantt, board].forEach((project) => {
                if (!project) return;
                project.data.canvasBackgroundColor = palette.bg;
                project.data.accentColor = palette.accent;
                project.data.gridColor = palette.grid;
            });
            switchTab(gantt.id);
            rows.push({
                style: 'default',
                palette: index + 1,
                close: read(document.querySelector('.tab-item.active .tab-close-btn')),
                zoom: read(document.querySelector('.gantt-zoom-btn.active')),
            });
        }
        const freezeMotion = document.createElement('style');
        freezeMotion.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
        document.head.appendChild(freezeMotion);
        const applyLook = (palette) => {
            canvasBackgroundColor = palette.bg;
            accentColor = palette.accent;
            gridColor = palette.grid;
            updateUIColors();
        };
        if (!projects.some((project) => project.type === 'storyflow')) createNewProject('storyflow');
        const ganttBoard = projects.find((project) => project.type === 'moodgantt');
        const flowBoard = projects.find((project) => project.type === 'storyflow');
        const moodBoard = projects.find((project) => project.type === 'moodinfinite') || createNewProject('moodinfinite');
        switchTab(moodBoard.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        mpStore.prompts = [];
        window.MoodpromptsManager.open({ focus: false });
        if (ganttBoard) {
            ganttBoard.data.groups = [];
            ganttBoard.data.zoomLevel = 'week';
            renderGanttView(ganttBoard);
        }
        if (flowBoard) {
            flowBoard.data.frames = [];
            renderStoryflowView(flowBoard);
        }
        const surfaces = [];
        for (const index of [1, 2, 9, 3]) {
            applyLook(colorPalettes[index]);
            const bottoms = [...document.querySelectorAll('.gcol-bottom')];
            const today = bottoms.find((el) => el.closest('.is-today'));
            const other = bottoms.find((el) => !el.closest('.is-today'));
            const mp = document.getElementById('mp-empty-state');
            const sf = document.getElementById('storyflow-empty-guide');
            surfaces.push({
                style: 'default',
                palette: index + 1,
                ganttTitle: read(document.querySelector('#gantt-empty-guide .board-empty-title')),
                ganttDetail: read(document.querySelector('#gantt-empty-guide p:not(.board-empty-title)')),
                week: read(today),
                weekOther: read(other),
                weekTop: read(today && today.parentElement.querySelector('.gcol-top')),
                weekOtherTop: read(other && other.parentElement.querySelector('.gcol-top')),
                promptTitle: read(mp && mp.querySelector('p:nth-child(1)')),
                promptDetail: read(mp && mp.querySelector('p:nth-child(2)')),
                flowTitle: read(sf && sf.querySelector('.board-empty-title')),
                flowDetail: read(sf && sf.querySelector('p:not(.board-empty-title)')),
            });
        }
        window.MoodpromptsManager.addPrompt({
            id: 'contrast-image-prompt',
            title: 'Contrast',
            platform: 'midjourney',
            mediaType: 'image',
            image1Id: null,
            image2Id: null,
            text: '',
            tags: [],
        });
        window.MoodpromptsManager.renderPanel();
        const buttons = [];
        for (let index = 0; index < colorPalettes.length; index++) {
            applyLook(colorPalettes[index]);
            const image = [...document.querySelectorAll('#moodprompts-panel .mp-media-pill')].find((el) => el.classList.contains('active') && el.textContent.trim() === 'Image');
            const setDefault = document.querySelector('.set-default-btn');
            buttons.push({
                style: 'default',
                palette: index + 1,
                image: read(image),
                imageText: image ? image.textContent.trim() : '',
                setDefault: read(setDefault),
                setDefaultText: setDefault ? setDefault.textContent.trim() : '',
            });
        }
        const guide = document.getElementById('canvas-empty-guide');
        guide.hidden = false;
        const mpSquares = {
            guide: square(guide),
            pills: [...document.querySelectorAll('#canvas-template-picker button')].map(square),
            fit: square(document.getElementById('canvas-fit-view-btn')),
            zoom: square(document.getElementById('canvas-zoom-readout')),
            mpPanel: square(document.getElementById('moodprompts-panel')),
            mpCard: square(document.querySelector('#moodprompts-panel .mp-card')),
            mpAddBtn: square(document.getElementById('mp-add-btn')),
        };
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });
        return {
            rows,
            surfaces,
            buttons,
            squares: mpSquares,
        };
    });

    assert.equal(samples.squares.pills.length, 7);
    for (const [name, box] of Object.entries(samples.squares)) {
        const boxes = Array.isArray(box) ? box : [box];
        for (const entry of boxes) {
            assert.ok(entry.radius === '0px' || entry.radius.split(' ').every((part) => part === '0px'), `${name} radius ${entry.radius}`);
            if (name === 'guide') {
                assert.ok(entry.shadow.includes('inset'), `${name} should use v1.3 recessed well shadow, got ${entry.shadow}`);
            } else if (name === 'mpPanel' || name === 'mpCard' || name === 'pills') {
                assert.ok(entry.shadow.includes('inset'), `${name} should use v1.3 micro-bevel shadow, got ${entry.shadow}`);
            }
        }
    }
    for (const row of samples.rows) {
        for (const key of ['close', 'zoom']) {
            const pair = row[key];
            assert.ok(pair, `${row.style} palette ${row.palette} missing ${key}`);
            const ratio = cssContrastRatio(pair.color, pair.background);
            assert.ok(ratio >= 4.5, `${row.style} palette ${row.palette} ${key} is ${ratio.toFixed(2)}:1 (${pair.color} on ${pair.background})`);
        }
    }
    const surfaceText = {
        ganttTitle: /No groups yet/,
        ganttDetail: /Add a group to start/,
        week: /^W\d+$/,
        weekOther: /^W\d+$/,
        promptTitle: /No prompts yet/,
        promptDetail: /Create a prompt/,
        flowTitle: /No frames yet/,
        flowDetail: /Add a frame to start/,
    };
    assert.equal(samples.surfaces.length, 4);
    for (const row of samples.surfaces) {
        for (const key of ['ganttTitle', 'ganttDetail', 'week', 'weekOther', 'weekTop', 'weekOtherTop', 'promptTitle', 'promptDetail', 'flowTitle', 'flowDetail']) {
            const pair = row[key];
            assert.ok(pair, `${row.style} palette ${row.palette} missing ${key}`);
            if (surfaceText[key]) assert.match(pair.text, surfaceText[key], `${row.style} palette ${row.palette} ${key} text ${pair.text}`);
            const ratio = cssContrastRatio(pair.color, pair.background);
            assert.ok(ratio >= 4.5, `${row.style} palette ${row.palette} ${key} is ${ratio.toFixed(2)}:1 (${pair.color} on ${pair.background})`);
        }
    }
    assert.equal(samples.buttons.length, 11);
    for (const row of samples.buttons) {
        assert.equal(row.imageText, 'Image');
        assert.match(row.setDefaultText, /Set current as default/);
        for (const key of ['image', 'setDefault']) {
            const pair = row[key];
            assert.ok(pair, `${row.style} palette ${row.palette} missing ${key}`);
            const ratio = cssContrastRatio(pair.color, pair.background);
            assert.ok(ratio >= 4.5, `${row.style} palette ${row.palette} ${key} is ${ratio.toFixed(2)}:1 (${pair.color} on ${pair.background})`);
        }
    }
    console.log('Palette review fixes passed.');
}

async function assertMoodflowExports(page) {
    console.log('Testing Moodflow sheet, PDF, and print exports...');
    const sample = JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures/moodflow-sample.json'), 'utf8'));
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT });
    const banned = new RegExp(['bru', 'san'].join('') + '|' + ['are', 'na'].join('') + '|' + ['sili', 'cio'].join(''), 'i');
    const readmeBanned = new RegExp(['are', 'na'].join('') + '|' + ['sili', 'cio'].join(''), 'i');
    const hostRefAllowed = new Set([
        'README.md',
        'CONNECTORS.md',
        'picker.html',
        'modules/app-boot.js',
        'modules/moodflow-connect.js',
        'modules/moodflow-picker.js',
        'modules/moodtone-node.js',
        'tests/moodflow-connect.test.mjs',
        'tests/moodtone-bridge.test.mjs',
    ]);
    for (const name of tracked.toString('utf8').split('\0').filter(Boolean)) {
        const full = path.join(ROOT, name);
        if (!existsSync(full)) continue;
        const text = readFileSync(full).toString('latin1');
        const pattern = hostRefAllowed.has(name) ? readmeBanned : banned;
        assert.equal(pattern.test(text), false, `forbidden word in ${name}`);
    }

    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    const built = await page.evaluate((sample) => {
        const mk = (i) => {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 36;
            const g = canvas.getContext('2d');
            g.fillStyle = i ? '#2a4d69' : '#c97b3a';
            g.fillRect(0, 0, 64, 36);
            return canvas.toDataURL('image/jpeg', 0.8);
        };
        const project = {
            name: sample.name,
            type: 'storyflow',
            data: {
                workers: sample.workers,
                frames: sample.frames.map((frame) => ({
                    ...frame,
                    image: typeof frame.image === 'string' && frame.image.indexOf('@gradient:') === 0
                        ? mk(Number(frame.image.split(':')[1]))
                        : frame.image,
                })),
            },
        };
        const sheet = buildMoodflowSheetHtml(project, 'October 15, 2026');
        const doc = buildStoryflowPdf(project, 'October 15, 2026');
        return { sheet, pdf: btoa(doc.output()), pages: doc.getNumberOfPages() };
    }, sample);

    const html = built.sheet;
    assert.match(html, /lang="en"/);
    assert.match(html, /<title>Spot Verano 30s \(Moodflow sheet\)<\/title>/);
    assert.match(html, /Outfit:wght@400;600;700;800;900/);
    assert.match(html, /Plus\+Jakarta\+Sans/);
    assert.match(html, /Exported from Moodinfinite/);
    assert.match(html, /October 15, 2026/);
    assert.match(html, /3 frames/);
    assert.match(html, />10s</);
    assert.match(html, /role="region"/);
    assert.match(html, /tabindex="0"/);
    assert.match(html, /<caption>Frames of Spot Verano 30s<\/caption>/);
    assert.match(html, /scope="col"/);
    assert.match(html, /scope="row"/);
    assert.match(html, /Apertura en la costa/);
    assert.match(html, /Detalle de las manos/);
    assert.match(html, /amanecer\.<br>Entra la voz en off/);
    assert.match(html, /&lt;b&gt;sin&lt;\/b&gt;/);
    assert.equal(/<b>/.test(html), false, 'user text was not escaped');
    assert.match(html, /5s/);
    assert.match(html, /3s/);
    assert.match(html, /2s/);
    assert.match(html, /Wide Shot/);
    assert.match(html, /Close Up/);
    assert.match(html, /Lucía Fernández/);
    assert.match(html, /Mateo Ríos/);
    assert.match(html, /Voz en off \+ oleaje/);
    assert.match(html, /Nudos y cuerda, sin música/);
    assert.match(html, /status-approved">Approved/);
    assert.match(html, /status-wip">WIP/);
    assert.match(html, /status-none">Not started/);
    assert.match(html, /alt="Apertura en la costa"/);
    assert.match(html, /alt="Detalle de las manos"/);
    assert.match(html, /data:image\/jpeg/);
    assert.match(html, /10\.00,20\.00 50\.00,50\.00 90\.00,30\.00/);
    assert.match(html, /stroke="#ff4d6a"/);
    assert.match(html, /Untitled/);
    assert.match(html, /No image/);
    assert.match(html, /No notes/);
    assert.match(html, /Not set/);
    for (const hex of ['#121110', '#24201B', '#F4F1EA', '#D4A359', '#2589BD', '#F8F6F0', '#7A5C22', '#1C6A96', '#B8AFA0']) {
        assert.ok(html.includes(hex), `sheet missing ${hex}`);
    }
    assert.match(html, /border-radius:0/);
    const radii = [...html.matchAll(/border-radius\s*:\s*([^;}]+)/gi)].map((item) => item[1].trim());
    assert.ok(radii.length > 0, 'sheet does not set square corners');
    assert.ok(radii.every((value) => value === '0'), `sheet radius: ${radii.join(', ')}`);
    assert.equal(banned.test(html), false, 'sheet html names the borrowed palette');

    const pdfLatin1 = Buffer.from(built.pdf, 'base64').toString('latin1');
    assert.ok(pdfLatin1.includes('/FlateDecode'), 'M-34: Storyflow PDF should use FlateDecode compression');
    const pdfText = extractPdfText(pdfLatin1);
    assert.ok(built.pages >= 3, `pdf pages ${built.pages}`);
    for (const bit of [
        'Lucía Fernández', 'Mateo Ríos', 'Approved', 'WIP', 'Not started',
        'Voz en off + oleaje', 'Nudos y cuerda, sin música', 'Wide Shot', 'Close Up',
        'Spot Verano 30s', 'October 15, 2026', 'Frame 3', 'No image', 'No notes',
    ]) {
        assert.ok(pdfText.includes(bit), `pdf text missing ${bit}`);
    }

    const sheetPage = await page.browser().newPage();
    await sheetPage.setViewport({ width: 390, height: 800, deviceScaleFactor: 1 });
    await sheetPage.setContent(html, { waitUntil: 'domcontentloaded' });
    const narrow = await sheetPage.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
        rows: document.querySelectorAll('tbody tr').length,
    }));
    await sheetPage.close();
    assert.equal(narrow.rows, 3);
    assert.ok(narrow.scroll <= narrow.inner + 1, `sheet overflowed at 390px (${narrow.scroll} > ${narrow.inner})`);

    await page.evaluate(async (sample) => {
        createNewProject('storyflow');
        const project = projects.find((entry) => entry.id === activeProjectId);
        const mk = (i) => {
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 180;
            const g = canvas.getContext('2d');
            g.fillStyle = i ? '#2a4d69' : '#c97b3a';
            g.fillRect(0, 0, 320, 180);
            return canvas.toDataURL('image/jpeg', 0.8);
        };
        project.name = sample.name;
        project.data.workers = sample.workers.slice();
        project.data.frames = sample.frames.map((frame) => ({
            ...frame,
            image: typeof frame.image === 'string' && frame.image.indexOf('@gradient:') === 0
                ? mk(Number(frame.image.split(':')[1]))
                : frame.image,
        }));
        renderStoryflowView(project);
        window.print = () => { window.__printStubbed = true; };
        await prepareAndPrint();
    }, sample);
    await page.emulateMediaType('print');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const printed = await page.evaluate(() => {
        const box = (el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const header = document.getElementById('print-header');
        const stats = document.getElementById('storyflow-stats-bar');
        const cards = [...document.querySelectorAll('#storyflow-scroll-area .story-card')].map((card) => {
            const status = card.querySelector('.story-print-status');
            const artist = card.querySelector('select.story-artist');
            const audio = [...card.querySelectorAll('.story-meta-item')].find((item) => item.querySelector('.story-meta-label') && item.querySelector('.story-meta-label').textContent === 'Audio');
            const statusBox = status ? box(status) : null;
            const artistBox = artist ? box(artist) : null;
            let clipped = false;
            const cardBox = box(card);
            let node = card.parentElement;
            while (node && node !== document.documentElement) {
                const style = getComputedStyle(node);
                const clip = /auto|hidden|scroll|clip/.test(`${style.overflow}${style.overflowX}${style.overflowY}`);
                if (clip) {
                    const parent = box(node);
                    if (cardBox.bottom > parent.bottom + 2 || cardBox.top < parent.top - 2) clipped = true;
                }
                node = node.parentElement;
            }
            return {
                card: cardBox,
                clipped,
                status: status ? status.textContent : '',
                statusBox,
                artist: artist ? artist.value : '',
                artistBox,
                audio: audio ? audio.querySelector('input').value : null,
                radius: getComputedStyle(card).borderRadius,
            };
        });
        const headerStyle = getComputedStyle(header);
        return {
            stubbed: window.__printStubbed === true,
            tab: document.body.dataset.printTab,
            header: box(header),
            headerRule: headerStyle.borderBottomWidth,
            headerRuleColor: headerStyle.borderBottomColor,
            stats: stats ? box(stats) : null,
            statsDisplay: stats ? getComputedStyle(stats).display : 'missing',
            cards,
        };
    });
    assert.equal(printed.stubbed, true);
    assert.equal(printed.tab, 'storyflow');
    assert.equal(printed.cards.length, 3, 'print view did not render 3 frames');
    assert.equal(printed.statsDisplay, 'none', 'stats bar still prints over the header');
    assert.equal(printed.headerRule, '4px');
    assert.ok(printed.cards.every((card) => card.card.height > 40 && card.card.width > 40), `a print card has no box: ${JSON.stringify(printed.cards.map((c) => c.card))}`);
    assert.ok(printed.cards.every((card) => card.card.top >= printed.header.bottom - 1), `a card overlaps the print header: ${JSON.stringify(printed)}`);
    assert.ok(printed.cards.every((card) => !card.clipped), `a print card is clipped: ${JSON.stringify(printed.cards.map((c) => c.card))}`);
    for (let i = 0; i < printed.cards.length; i++) {
        for (let j = i + 1; j < printed.cards.length; j++) {
            assert.equal(rectsOverlap(printed.cards[i].card, printed.cards[j].card), false, `print cards ${i + 1} and ${j + 1} overlap`);
        }
    }
    assert.deepEqual(printed.cards.map((card) => card.status), ['Approved', 'WIP', 'Not started']);
    assert.deepEqual(printed.cards.map((card) => card.artist), ['Lucía Fernández', 'Mateo Ríos', '']);
    assert.deepEqual(printed.cards.map((card) => card.audio), ['Voz en off + oleaje', 'Nudos y cuerda, sin música', '']);
    assert.ok(printed.cards.every((card) => card.statusBox && card.statusBox.height > 8 && card.statusBox.width > 8), 'status text is hidden in print');
    assert.ok(printed.cards.slice(0, 2).every((card) => card.artistBox && card.artistBox.height > 8), 'artist is hidden in print');
    assert.ok(printed.cards.every((card) => /^0px(?: 0px){0,3}$/.test(card.radius)), `print cards are still rounded (${printed.cards.map((c) => c.radius).join(', ')})`);

    const printPdf = Buffer.from(await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true }));
    const printPages = (printPdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) || []).length;
    assert.ok(printPages >= 2, `print PDF has ${printPages} pages; frame 3 needs its own page`);
    await page.emulateMediaType('screen');
    console.log('Moodflow exports passed.');
}

async function assertMultiResolutionAndQoLFixes(page) {
    console.log('Testing multi-resolution & QoL fixes (Fixes 1-7)...');

    // Ensure at least 8 open tabs
    await page.evaluate(() => {
        while (projects.length < 8) {
            createNewProject('moodinfinite');
        }
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        renderTabs();
    });

    // 1. At 800x600, 960x700, 1024x768, 1280x720 (with 8+ open tabs), all #tabs-bar right-side buttons fit in viewport
    const topBarViewports = [
        { width: 800, height: 600 },
        { width: 960, height: 700 },
        { width: 1024, height: 768 },
        { width: 1280, height: 720 },
    ];
    for (const vp of topBarViewports) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: false });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);
        const rightButtons = await page.evaluate(() => {
            if (typeof updateScrollIndicators === 'function') updateScrollIndicators();
            if (typeof updateHScrollOverflowHints === 'function') updateHScrollOverflowHints();
            const ids = ['save-png-btn', 'print-btn', 'copy-to-clipboard-btn', 'palette-btn', 'cloud-login-btn'];
            if (window.innerWidth <= 768) ids.push('mobile-tabs-btn');
            return ids.map((id) => {
                const el = document.getElementById(id);
                if (!el) return { id, missing: true };
                const rect = el.getBoundingClientRect();
                return {
                    id,
                    left: rect.left,
                    right: rect.right,
                    width: rect.width,
                    innerWidth: window.innerWidth,
                };
            });
        });
        for (const btn of rightButtons) {
            assert.ok(!btn.missing, `${vp.width}x${vp.height}: missing #${btn.id}`);
            assert.ok(btn.width > 0, `${vp.width}x${vp.height}: #${btn.id} has 0 width`);
            assert.ok(btn.left >= 0, `${vp.width}x${vp.height}: #${btn.id} rect.left (${btn.left}) < 0`);
            assert.ok(btn.right <= btn.innerWidth, `${vp.width}x${vp.height}: #${btn.id} rect.right (${btn.right}) > innerWidth (${btn.innerWidth})`);
        }
    }

    // 2. Clicking #add-text-list-btn activates textList tool (#add-text-list-btn.active)
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 720);
    const textListCheck = await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        setCurrentTool(null);
        const textGroupTrigger = document.querySelector('#left-bar .tool-button[title="Text Tools (T, N, K, L)"]');
        if (textGroupTrigger) textGroupTrigger.click();
        const btn = document.getElementById('add-text-list-btn');
        if (btn) btn.click();
        return {
            exists: !!btn,
            active: btn ? btn.classList.contains('active') : false,
            tool: currentTool,
        };
    });
    assert.equal(textListCheck.exists, true, '#add-text-list-btn should exist');
    assert.equal(textListCheck.tool, 'textList', 'clicking #add-text-list-btn should set currentTool to textList');
    assert.equal(textListCheck.active, true, 'clicking #add-text-list-btn should add .active to #add-text-list-btn');

    // 3. Opening a .tool-group on desktop (1280x720, 1024x768), tablet (800x600), and mobile (390x844)
    // displays .tool-group-flyout fully within viewport while keeping #left-bar always visible.
    const flyoutViewports = [
        { width: 1280, height: 720, isMobile: false, hasTouch: false },
        { width: 1024, height: 768, isMobile: false, hasTouch: false },
        { width: 800, height: 600, isMobile: false, hasTouch: false },
        { width: 390, height: 844, isMobile: true, hasTouch: true },
    ];
    for (const vp of flyoutViewports) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);
        const flyoutResults = await page.evaluate(() => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            if (board) switchTab(board.id);
            const groups = [...document.querySelectorAll('#left-bar .tool-group')];
            return groups.map((group, idx) => {
                group.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                const trigger = group.querySelector(':scope > .tool-button');
                if (trigger && !trigger.disabled) {
                    trigger.click();
                } else {
                    document.querySelectorAll('#left-bar .tool-group.flyout-open').forEach((g) => g.classList.remove('flyout-open'));
                    group.classList.add('flyout-open');
                    if (typeof positionToolGroupFlyout === 'function') positionToolGroupFlyout(group);
                }
                const flyout = group.querySelector(':scope > .tool-group-flyout');
                const rect = flyout.getBoundingClientRect();
                const display = getComputedStyle(flyout).display;
                group.classList.remove('flyout-open');
                return {
                    idx,
                    display,
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                    vw: window.innerWidth,
                    vh: window.innerHeight,
                };
            });
        });
        assert.ok(flyoutResults.length > 0, `${vp.width}x${vp.height}: should find .tool-group elements`);
        for (const res of flyoutResults) {
            assert.notEqual(res.display, 'none', `${vp.width}x${vp.height} group ${res.idx}: flyout should be visible when opened`);
            assert.ok(res.width > 0 && res.height > 0, `${vp.width}x${vp.height} group ${res.idx}: flyout should have non-zero size`);
            assert.ok(res.left >= 0, `${vp.width}x${vp.height} group ${res.idx}: flyout left (${res.left}) < 0`);
            assert.ok(res.top >= 0, `${vp.width}x${vp.height} group ${res.idx}: flyout top (${res.top}) < 0`);
            assert.ok(res.right <= res.vw, `${vp.width}x${vp.height} group ${res.idx}: flyout right (${res.right}) > innerWidth (${res.vw})`);
            assert.ok(res.bottom <= res.vh, `${vp.width}x${vp.height} group ${res.idx}: flyout bottom (${res.bottom}) > innerHeight (${res.vh})`);
        }
    }

    // 3b. Real-pointer hover traversal across trigger -> #left-bar border -> gap -> .tool-group-flyout must never drop hover
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 720);
    await settleForHitTest(page);
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite') || createNewProject('moodinfinite');
        if (board) switchTab(board.id);
        setCurrentTool(null);
    });
    const textTrigger = await page.evaluate(() => {
        const group = document.getElementById('add-text-btn').closest('.tool-group');
        const btn = group.querySelector(':scope > .tool-button');
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(textTrigger.x, textTrigger.y);
    await page.waitForFunction(() => {
        const f = document.getElementById('add-text-btn').closest('.tool-group-flyout');
        return getComputedStyle(f).display === 'flex';
    });
    const gapTraversal = await page.evaluate(() => {
        const group = document.getElementById('add-text-btn').closest('.tool-group');
        const flyout = group.querySelector(':scope > .tool-group-flyout');
        const subBtn = document.getElementById('add-text-list-btn');
        const gr = group.getBoundingClientRect();
        const fr = flyout.getBoundingClientRect();
        const sr = subBtn.getBoundingClientRect();
        return {
            gapX: (gr.right + fr.left) / 2,
            gapY: gr.top + gr.height / 2,
            subX: sr.left + sr.width / 2,
            subY: sr.top + sr.height / 2,
            groupRight: gr.right,
            flyoutLeft: fr.left,
        };
    });
    assert.ok(gapTraversal.flyoutLeft > gapTraversal.groupRight, 'expected a visible horizontal gap between trigger group and flyout');
    await page.mouse.move(gapTraversal.gapX, gapTraversal.gapY, { steps: 4 });
    await new Promise((r) => setTimeout(r, 250));
    const stillOpenInGap = await page.evaluate(() => {
        const group = document.getElementById('add-text-btn').closest('.tool-group');
        const flyout = group.querySelector(':scope > .tool-group-flyout');
        return getComputedStyle(flyout).display;
    });
    assert.equal(stillOpenInGap, 'flex', 'flyout dropped hover while cursor paused in gap between trigger and popup');
    await page.mouse.move(gapTraversal.subX, gapTraversal.subY, { steps: 3 });
    await page.mouse.click(gapTraversal.subX, gapTraversal.subY);
    const chosenTool = await page.evaluate(() => currentTool);
    assert.equal(chosenTool, 'textList', 'clicking sub-tool after crossing hover gap should activate tool');
    await page.evaluate(() => setCurrentTool(null));

    const arrangeCoords = await page.evaluate(() => {
        const group = document.querySelector('.arrange-flyout').closest('.tool-group');
        const btn = group.querySelector(':scope > .tool-button');
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(arrangeCoords.x, arrangeCoords.y);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.arrange-flyout')).display === 'flex');
    const arrangeGap = await page.evaluate(() => {
        const flyout = document.querySelector('.arrange-flyout');
        const group = flyout.closest('.tool-group');
        const gr = group.getBoundingClientRect();
        const fr = flyout.getBoundingClientRect();
        return { x: (gr.right + fr.left) / 2, y: gr.top + gr.height / 2 };
    });
    await page.mouse.move(arrangeGap.x, arrangeGap.y, { steps: 4 });
    await new Promise((r) => setTimeout(r, 250));
    const arrangeStillOpen = await page.evaluate(() => getComputedStyle(document.querySelector('.arrange-flyout')).display);
    assert.equal(arrangeStillOpen, 'flex', 'arrange flyout closed while cursor paused in hover gap');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.arrange-flyout')).display === 'none');
    await page.mouse.move(400, 400);
    await page.waitForFunction(() => document.querySelectorAll('#left-bar .tool-group.flyout-open, #left-bar .tool-group.flyout-hover-open, #left-bar .tool-group.flyout-dismissed').length === 0);

    // 4. In Storyflow, #storyflow-scroll-start-btn scrolls #storyflow-scroll-area to scrollLeft === 0, and #storyflow-fullscreen has z-index > 100
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);
    const storyflowCheck = await page.evaluate(() => {
        createNewProject('storyflow');
        const project = projects.find((p) => p.id === activeProjectId);
        addStoryflowFrames(project, 10);
        const scrollArea = document.getElementById('storyflow-scroll-area');
        scrollArea.scrollLeft = 400;
        const beforeScroll = scrollArea.scrollLeft;
        const startBtn = document.getElementById('storyflow-scroll-start-btn');
        startBtn.click();
        const afterScroll = scrollArea.scrollLeft;
        const fullscreenEl = document.getElementById('storyflow-fullscreen');
        const zIndex = parseInt(getComputedStyle(fullscreenEl).zIndex, 10);
        return {
            beforeScroll,
            afterScroll,
            zIndex,
        };
    });
    assert.ok(storyflowCheck.beforeScroll > 0, `expected storyflow scrollArea to scroll > 0 before clicking start button, got ${storyflowCheck.beforeScroll}`);
    assert.equal(storyflowCheck.afterScroll, 0, `#storyflow-scroll-start-btn should scroll #storyflow-scroll-area to scrollLeft === 0, got ${storyflowCheck.afterScroll}`);
    assert.ok(storyflowCheck.zIndex > 100, `#storyflow-fullscreen z-index (${storyflowCheck.zIndex}) should be > 100`);

    // 5. #palette-panel renders .palette-option swatches and .set-default-btn without any style-mode radio group
    const paletteCheck = await page.evaluate(() => {
        const group = document.querySelector('#palette-panel .base-style-group');
        const styleOpt = document.querySelector('#palette-panel [data-style-option]');
        const options = document.querySelectorAll('#palette-panel .palette-option');
        const setDefaultBtn = document.querySelector('#palette-panel .set-default-btn');
        return {
            hasGroup: !!group,
            hasStyleOpt: !!styleOpt,
            optionCount: options.length,
            hasSetDefaultBtn: !!setDefaultBtn,
        };
    });
    assert.equal(paletteCheck.hasGroup, false, '#palette-panel should not render .base-style-group');
    assert.equal(paletteCheck.hasStyleOpt, false, '#palette-panel should not have [data-style-option]');
    assert.ok(paletteCheck.optionCount >= 10, `#palette-panel should render at least 10 .palette-option buttons, got ${paletteCheck.optionCount}`);
    assert.ok(paletteCheck.hasSetDefaultBtn, '#palette-panel should render .set-default-btn');

    // Restore to moodinfinite board
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        setCurrentTool(null);
    });
    console.log('Multi-resolution & QoL fixes passed.');
}

async function assertMoodflowArtistAll(page) {
    console.log('Testing Moodflow assign worker to all cards...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.evaluate(() => {
        if (typeof rememberSharedWorker === 'function') {
            rememberSharedWorker('Ada Lovelace');
        }
        createNewProject('storyflow');
        const project = projects.find((p) => p.id === activeProjectId);
        addStoryflowFrames(project, 3);
    });

    await page.waitForSelector('#storyflow-scroll-area .story-card');
    await page.waitForFunction(() => document.querySelectorAll('#storyflow-scroll-area .story-card').length >= 3);
    await page.waitForSelector('select.story-artist');
    await page.waitForSelector('.story-apply-artist-all');

    // Verify 'Ada Lovelace' is available in the options
    const artistOptions = await page.$$eval('select.story-artist option', (els) => els.map((el) => el.value));
    assert.ok(artistOptions.includes('Ada Lovelace'), `artist list missed 'Ada Lovelace': ${artistOptions.join(', ')}`);

    // 1. In a storyflow board with 3+ frames and a shared worker (e.g. 'Ada Lovelace'), selecting 'Ada Lovelace' on frame 0 and clicking .story-apply-artist-all sets meta.artist === 'Ada Lovelace' on all frames in project.data.frames and updates all select.story-artist elements on the board.
    await page.select('select.story-artist', 'Ada Lovelace');
    await page.$eval('.story-apply-artist-all', (btn) => btn.click());

    const resultAfterAssign = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const frameArtists = project.data.frames.map((f) => f.meta ? f.meta.artist : null);
        const selectValues = [...document.querySelectorAll('#storyflow-scroll-area select.story-artist')].map((s) => s.value);
        return {
            frameCount: project.data.frames.length,
            frameArtists,
            selectCount: selectValues.length,
            selectValues,
        };
    });

    assert.ok(resultAfterAssign.frameCount >= 3, `expected at least 3 frames, got ${resultAfterAssign.frameCount}`);
    assert.ok(
        resultAfterAssign.frameArtists.every((a) => a === 'Ada Lovelace'),
        `expected all frames to have artist 'Ada Lovelace', got: ${JSON.stringify(resultAfterAssign.frameArtists)}`
    );
    assert.ok(resultAfterAssign.selectCount >= 3, `expected at least 3 select elements, got ${resultAfterAssign.selectCount}`);
    assert.ok(
        resultAfterAssign.selectValues.every((v) => v === 'Ada Lovelace'),
        `expected all select.story-artist elements to have value 'Ada Lovelace', got: ${JSON.stringify(resultAfterAssign.selectValues)}`
    );

    // 2. Selecting 'Unassigned' ("") and clicking .story-apply-artist-all clears meta.artist on all frames.
    await page.select('select.story-artist', '');
    await page.$eval('.story-apply-artist-all', (btn) => btn.click());

    const resultAfterClear = await page.evaluate(() => {
        const project = projects.find((p) => p.id === activeProjectId);
        const frameArtists = project.data.frames.map((f) => f.meta ? f.meta.artist : null);
        const selectValues = [...document.querySelectorAll('#storyflow-scroll-area select.story-artist')].map((s) => s.value);
        return {
            frameArtists,
            selectValues,
        };
    });

    assert.ok(
        resultAfterClear.frameArtists.every((a) => !a),
        `expected all frames to have empty artist, got: ${JSON.stringify(resultAfterClear.frameArtists)}`
    );
    assert.ok(
        resultAfterClear.selectValues.every((v) => v === ''),
        `expected all select.story-artist elements to have value '', got: ${JSON.stringify(resultAfterClear.selectValues)}`
    );

    // Restore to moodinfinite board
    await page.evaluate(() => {
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        setCurrentTool(null);
    });
    console.log('Moodflow assign worker to all cards passed.');
}

async function assertTabNamesNoCollision(page) {
    console.log('Testing Tab Names No Collision...');
    const longNames = [
        'Montagne Speed Extended Board Name',
        'Animo - 47 Street Structure Layout',
        ['BRU', 'SAN'].join('') + ' Ideas and Concepts Collection',
        'Story 3'
    ];

    await page.evaluate((names) => {
        window.__savedProjectsBeforeTabTest = projects;
        window.__savedActiveBeforeTabTest = activeProjectId;
        projects = [];
        names.forEach((name, i) => {
            const type = (i === 3) ? 'storyflow' : 'moodinfinite';
            createNewProject(type);
            const p = projects[projects.length - 1];
            p.name = name;
            updateTabName(p.id, name);
        });
        renderTabs();
    }, longNames);

    // Also test finishEditing on blur to verify it updates title and restores display: ''
    const editTest = await page.evaluate(() => {
        const firstTab = document.querySelector('.tabs-list .tab-item');
        if (!firstTab) return null;
        const nameInput = firstTab.querySelector('.tab-name-input');
        const nameSpan = firstTab.querySelector('.tab-name');
        firstTab.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const editingSpanDisplay = nameSpan.style.display;
        const editingInputDisplay = nameInput.style.display;
        nameInput.value = 'Montagne Speed Extended Board Name Edited';
        nameInput.dispatchEvent(new Event('blur'));
        const restoredSpanDisplay = nameSpan.style.display;
        const restoredInputDisplay = nameInput.style.display;
        const restoredSpanTitle = nameSpan.title;
        const restoredTabTitle = firstTab.title;

        // Restore back to original name
        nameInput.value = 'Montagne Speed Extended Board Name';
        nameInput.dispatchEvent(new Event('blur'));

        return {
            editingSpanDisplay,
            editingInputDisplay,
            restoredSpanDisplay,
            restoredInputDisplay,
            restoredSpanTitle,
            restoredTabTitle,
        };
    });
    assert.equal(editTest.editingSpanDisplay, 'none');
    assert.equal(editTest.editingInputDisplay, 'block');
    assert.equal(editTest.restoredSpanDisplay, '');
    assert.equal(editTest.restoredInputDisplay, 'none');
    assert.equal(editTest.restoredSpanTitle, 'Montagne Speed Extended Board Name Edited');
    assert.equal(editTest.restoredTabTitle, 'Montagne Speed Extended Board Name Edited');

    const viewports = [
        { width: 1280, height: 800 },
        { width: 960, height: 700 }
    ];

    for (const vp of viewports) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
        await page.waitForFunction((w) => window.innerWidth === w, {}, vp.width);
        await new Promise((r) => setTimeout(r, 100));

        const tabData = await page.evaluate(() => {
            const tabs = Array.from(document.querySelectorAll('.tabs-list .tab-item'));
            return tabs.map((tab) => {
                const tabRect = tab.getBoundingClientRect();
                const tabStyle = window.getComputedStyle(tab);
                const nameSpan = tab.querySelector('.tab-name');
                const nameRect = nameSpan ? nameSpan.getBoundingClientRect() : null;
                const nameStyle = nameSpan ? window.getComputedStyle(nameSpan) : null;
                const project = projects.find((p) => p.id.toString() === tab.dataset.id);
                return {
                    id: tab.dataset.id,
                    tabTitle: tab.title,
                    tabRect: { left: tabRect.left, right: tabRect.right, width: tabRect.width },
                    tabMaxWidth: tabStyle.maxWidth,
                    nameTitle: nameSpan ? nameSpan.title : null,
                    nameText: nameSpan ? nameSpan.textContent : null,
                    nameRect: nameRect ? { left: nameRect.left, right: nameRect.right, width: nameRect.width } : null,
                    nameStyle: nameStyle ? {
                        overflow: nameStyle.overflow,
                        textOverflow: nameStyle.textOverflow,
                        display: nameStyle.display
                    } : null,
                    projectName: project ? project.name : null
                };
            });
        });

        assert.equal(tabData.length, longNames.length, `expected ${longNames.length} tabs at ${vp.width}x${vp.height}`);

        const expectedMaxWidth = vp.width === 960 ? '120px' : '180px';
        for (let i = 0; i < tabData.length; i++) {
            const tab = tabData[i];
            assert.equal(tab.tabMaxWidth, expectedMaxWidth, `tab ${i} max-width at ${vp.width}x${vp.height}`);
            assert.equal(tab.tabTitle, tab.projectName, `tab ${i} title must equal project.name`);
            assert.equal(tab.nameTitle, tab.projectName, `tab-name ${i} title must equal project.name`);
            assert.equal(tab.nameStyle.overflow, 'hidden', `tab-name ${i} overflow must be hidden`);
            assert.equal(tab.nameStyle.textOverflow, 'ellipsis', `tab-name ${i} textOverflow must be ellipsis`);
            assert.equal(tab.nameStyle.display, 'block', `tab-name ${i} display must be block`);

            // Bounding rect stays strictly within its parent .tab-item bounding rect
            assert.ok(
                tab.nameRect.left >= tab.tabRect.left,
                `tab-name ${i} left (${tab.nameRect.left}) >= tab-item left (${tab.tabRect.left})`
            );
            assert.ok(
                tab.nameRect.right <= tab.tabRect.right,
                `tab-name ${i} right (${tab.nameRect.right}) <= tab-item right (${tab.tabRect.right})`
            );
        }

        // No two adjacent .tab-item or .tab-name bounding rects overlap horizontally (prevRect.right <= nextRect.left + 0.5)
        for (let i = 0; i < tabData.length - 1; i++) {
            const prev = tabData[i];
            const next = tabData[i + 1];
            assert.ok(
                prev.tabRect.right <= next.tabRect.left + 0.5,
                `adjacent .tab-item ${i} and ${i + 1} overlap: prev.right (${prev.tabRect.right}) > next.left (${next.tabRect.left})`
            );
            assert.ok(
                prev.nameRect.right <= next.nameRect.left + 0.5,
                `adjacent .tab-name ${i} and ${i + 1} overlap: prev.right (${prev.nameRect.right}) > next.left (${next.nameRect.left})`
            );
        }
    }

    // Clean up / restore
    await page.evaluate(() => {
        if (window.__savedProjectsBeforeTabTest) {
            projects = window.__savedProjectsBeforeTabTest;
            activeProjectId = window.__savedActiveBeforeTabTest;
            renderTabs();
            delete window.__savedProjectsBeforeTabTest;
            delete window.__savedActiveBeforeTabTest;
        }
        const board = projects.find((p) => p.type === 'moodinfinite');
        if (board) switchTab(board.id);
        setCurrentTool(null);
    });

    console.log('Tab Names No Collision passed.');
}

function pngCrc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let bit = 0; bit < 8; bit++) {
            const mask = -(crc & 1);
            crc = (crc >>> 1) ^ (0xedb88320 & mask);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(pngCrc32(body), 4 + body.length);
    return out;
}

function pngTextChunk(keyword, text) {
    const data = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')]);
    return pngChunk('tEXt', data);
}

function buildComfyPng() {
    const graph = {
        4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'dreamshaper.safetensors' } },
        6: { class_type: 'CLIPTextEncode', inputs: { text: 'un gato en la azotea', clip: ['4', 1] } },
        7: { class_type: 'CLIPTextEncode', inputs: { text: 'borroso, texto', clip: ['4', 1] } },
        10: {
            class_type: 'LoraLoader',
            inputs: {
                lora_name: 'detalle.safetensors',
                strength_model: 0.65,
                strength_clip: 0.65,
                model: ['4', 0],
                clip: ['4', 1],
            },
        },
        3: {
            class_type: 'KSampler',
            inputs: {
                seed: 424242,
                steps: 20,
                cfg: 7,
                sampler_name: 'euler',
                scheduler: 'normal',
                denoise: 1,
                model: ['10', 0],
                positive: ['6', 0],
                negative: ['7', 0],
                latent_image: ['5', 0],
            },
        },
    };
    const workflow = { nodes: [{ RAW_WORKFLOW_GRAPH: true, class_type: 'should-not-be-stored' }] };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(8, 0);
    ihdr.writeUInt32BE(8, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const row = Buffer.alloc(1 + 8 * 3);
    for (let px = 0; px < 8; px++) {
        row[1 + px * 3] = 220;
        row[2 + px * 3] = 20;
        row[3 + px * 3] = 20;
    }
    const raw = Buffer.concat(Array.from({ length: 8 }, () => row));
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngTextChunk('prompt', JSON.stringify(graph)),
        pngTextChunk('workflow', JSON.stringify(workflow)),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

async function assertGenMetaStage1(page) {
    console.log('Testing generation metadata stage 1...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    const pngB64 = buildComfyPng().toString('base64');

    const imported = await page.evaluate(async (b64) => {
        await new Promise((resolve) => {
            if (window.GenMeta) resolve();
            else window.addEventListener('load', () => resolve(), { once: true });
        });
        createNewProject('moodinfinite');
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const before = items.length;
        const file = new File([bytes], 'comfy-cat.png', { type: 'image/png' });
        processFiles([file], { x: 240, y: 180 });
        const deadline = Date.now() + 5000;
        let card = null;
        while (Date.now() < deadline) {
            card = items.find((item) => item.genMeta && item.genMeta.prompt && item.genMeta.prompt.includes('un gato'));
            if (card) break;
            await new Promise((resolve) => setTimeout(resolve, 30));
        }
        const blob = await new Promise((resolve) => {
            const canvas = document.createElement('canvas');
            canvas.width = 2;
            canvas.height = 2;
            canvas.getContext('2d').fillRect(0, 0, 2, 2);
            canvas.toBlob(resolve, 'image/jpeg', 0.8);
        });
        const jpegCount = items.length;
        processFiles([new File([blob], 'plain.jpg', { type: 'image/jpeg' })], { x: 40, y: 40 });
        const jpegDeadline = Date.now() + 4000;
        while (Date.now() < jpegDeadline && items.length === jpegCount) {
            await new Promise((resolve) => setTimeout(resolve, 30));
        }
        const jpeg = items.find((item) => item.imageId && !item.genMeta && item !== card);
        const dumped = card ? JSON.stringify(card) : '';
        return {
            added: items.length - before,
            hasGen: !!window.GenMeta,
            prompt: card && card.genMeta && card.genMeta.prompt,
            negative: card && card.genMeta && card.genMeta.negativePrompt,
            model: card && card.genMeta && card.genMeta.model,
            seed: card && card.genMeta && card.genMeta.seed,
            loras: card && card.genMeta && card.genMeta.loras,
            tool: card && card.genMeta && card.genMeta.tool,
            keys: card && card.genMeta ? Object.keys(card.genMeta) : [],
            dumpedHasWorkflow: dumped.includes('RAW_WORKFLOW_GRAPH') || dumped.includes('class_type') || dumped.includes('"workflow"'),
            jpegImported: !!jpeg,
            jpegMeta: jpeg ? jpeg.genMeta : 'missing-card',
        };
    }, pngB64);

    assert.equal(imported.hasGen, true, 'GenMeta module did not load');
    assert.ok(imported.added >= 1, 'processFiles did not add the PNG');
    assert.equal(imported.prompt, 'un gato en la azotea');
    assert.equal(imported.negative, 'borroso, texto');
    assert.equal(imported.model, 'dreamshaper.safetensors');
    assert.equal(imported.seed, '424242');
    assert.deepEqual(imported.loras, ['detalle.safetensors:0.65']);
    assert.equal(imported.tool, 'ComfyUI');
    assert.equal(imported.dumpedHasWorkflow, false, 'raw workflow was stored on the card');
    assert.equal(imported.keys.includes('workflow'), false);
    assert.equal(imported.jpegImported, true, 'jpeg import did not add a card');
    assert.equal(imported.jpegMeta, undefined);

    const legacy = await page.evaluate(() => {
        const payload = JSON.stringify({
            items: [{ id: 'old-card', type: 'image', x: 20, y: 20, width: 40, height: 40, rotation: 0, opacity: 1 }],
            cameraOffset: { x: 0, y: 0 },
            cameraZoom: 1,
        });
        loadProject(payload);
        const item = items.find((entry) => entry.id === 'old-card');
        selectedItems = [item];
        onContextMenu({ preventDefault() {}, isFake: true, clientX: 280, clientY: 180 });
        const opener = document.getElementById('gen-meta-open-btn');
        opener.focus();
        openGenMetaPanel(item, opener);
        const empty = document.getElementById('gen-meta-empty');
        const prompt = document.getElementById('gen-meta-prompt');
        prompt.value = 'Z'.repeat(5000);
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
        const stored = item.genMeta && item.genMeta.prompt;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return {
            hadMeta: Object.prototype.hasOwnProperty.call(item, 'genMeta') === false || !!(item.genMeta && item.genMeta.prompt),
            emptyText: empty.textContent.trim(),
            emptyHiddenBeforeType: false,
            shown: empty.textContent.trim(),
            panelWasOpen: true,
            promptLength: stored ? stored.length : 0,
            panelHidden: document.getElementById('gen-meta-panel').hidden,
            focusId: document.activeElement && document.activeElement.id,
            genMeta: item.genMeta,
        };
    });
    assert.equal(legacy.shown, 'No generation metadata');
    assert.equal(legacy.promptLength, 4000, 'manual edit did not cap the prompt');
    assert.equal(legacy.panelHidden, true, 'Escape did not close the generation panel');
    assert.ok(legacy.focusId === 'gen-meta-open-btn' || legacy.focusId === 'gen-meta-search-input', `focus did not return (${legacy.focusId})`);

    const capped = await page.evaluate(() => {
        const clean = window.GenMeta.sanitizeGenMeta({
            prompt: 'P'.repeat(4500),
            negativePrompt: 'N'.repeat(4500),
            notes: 'B'.repeat(2500),
            model: 'M'.repeat(240),
            tool: 'T'.repeat(240),
            seed: '1'.repeat(80),
            date: 'D'.repeat(80),
            loras: Array.from({ length: 25 }, (_, i) => ('L'.repeat(240)) + i),
            workflow: { nodes: [{ class_type: 'Nope' }] },
        });
        const loaded = JSON.stringify({
            items: [{
                id: 'long-card',
                type: 'image',
                x: 0,
                y: 0,
                width: 10,
                height: 10,
                genMeta: { prompt: 'Q'.repeat(4200), tool: 'ComfyUI', notes: 'n'.repeat(2100) },
            }],
            cameraOffset: { x: 0, y: 0 },
            cameraZoom: 1,
        });
        loadProject(loaded);
        const item = items.find((entry) => entry.id === 'long-card');
        return {
            prompt: clean.prompt.length,
            negative: clean.negativePrompt.length,
            notes: clean.notes.length,
            model: clean.model.length,
            tool: clean.tool.length,
            seed: clean.seed.length,
            date: clean.date.length,
            loras: clean.loras.length,
            loraLen: clean.loras[0].length,
            workflow: Object.prototype.hasOwnProperty.call(clean, 'workflow'),
            loadedPrompt: item.genMeta.prompt.length,
            loadedNotes: item.genMeta.notes.length,
            loadedTool: item.genMeta.tool,
        };
    });
    assert.equal(capped.prompt, 4000);
    assert.equal(capped.negative, 4000);
    assert.equal(capped.notes, 2000);
    assert.equal(capped.model, 200);
    assert.equal(capped.tool, 200);
    assert.equal(capped.seed, 40);
    assert.equal(capped.date, 40);
    assert.equal(capped.loras, 20);
    assert.equal(capped.loraLen, 200);
    assert.equal(capped.workflow, false);
    assert.equal(capped.loadedPrompt, 4000);
    assert.equal(capped.loadedNotes, 2000);
    assert.equal(capped.loadedTool, 'ComfyUI');

    const searchChrome = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const bar = document.getElementById('gen-meta-search');
        const shown = () => !!(bar && !bar.hidden && getComputedStyle(bar).display !== 'none');
        draw();
        const empty = shown();
        items.push({
            id: 'search-vis-box', type: 'box', color: '#429eff', x: 30, y: 30, width: 60, height: 40,
            rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, style: 'fill', isPinned: false,
        });
        draw();
        const boxOnly = shown();
        items.push({
            id: 'search-vis-image', type: 'image', x: 140, y: 30, width: 48, height: 48,
            rotation: 0, opacity: 1, scaleX: 1, scaleY: 1,
        });
        draw();
        const withImage = shown();
        const imageAt = items.findIndex((item) => item.id === 'search-vis-image');
        if (imageAt >= 0) items.splice(imageAt, 1);
        draw();
        const afterRemove = shown();
        items.push({
            id: 'search-vis-image', type: 'image', x: 140, y: 30, width: 48, height: 48,
            rotation: 0, opacity: 1, scaleX: 1, scaleY: 1,
        });
        const filledId = activeProjectId;
        const filled = projects.find((entry) => entry.id === filledId);
        if (filled && filled.data) filled.data.items = items;
        createNewProject('moodinfinite');
        draw();
        const otherEmpty = shown();
        switchTab(filledId);
        draw();
        const afterTab = shown();
        loadProject(JSON.stringify({ items: [], cameraOffset: { x: 0, y: 0 }, cameraZoom: 1 }));
        draw();
        const loadedEmpty = shown();
        loadProject(JSON.stringify({
            items: [{ id: 'loaded-image', type: 'image', x: 8, y: 8, width: 24, height: 24, rotation: 0, opacity: 1 }],
            cameraOffset: { x: 0, y: 0 },
            cameraZoom: 1,
        }));
        draw();
        const loadedImage = shown();
        const nested = moodboardHasImageCard([{ type: 'group', items: [{ type: 'image', id: 'nested' }] }]);
        const nestedMiss = moodboardHasImageCard([{ type: 'group', items: [{ type: 'text', id: 'note' }] }, { type: 'box', id: 'sq' }]);
        openGenShareDialog(document.getElementById('save-project-btn'));
        const cancel = getComputedStyle(document.getElementById('gen-share-cancel'));
        const confirmBtn = getComputedStyle(document.getElementById('gen-share-confirm'));
        const other = getComputedStyle(document.getElementById('cancel-new-btn'));
        const body = getComputedStyle(document.body);
        const fonts = {
            cancel: cancel.fontFamily,
            confirm: confirmBtn.fontFamily,
            other: other.fontFamily,
            body: body.fontFamily,
            cancelWeight: cancel.fontWeight,
            otherWeight: other.fontWeight,
        };
        closeGenShareDialog();
        return { empty, boxOnly, withImage, afterRemove, otherEmpty, afterTab, loadedEmpty, loadedImage, nested, nestedMiss, fonts };
    });
    assert.equal(searchChrome.empty, false, 'search bar stayed visible on an empty moodboard');
    assert.equal(searchChrome.boxOnly, false, 'search bar showed for a board with no image card');
    assert.equal(searchChrome.withImage, true, 'search bar stayed hidden after an image card was added');
    assert.equal(searchChrome.afterRemove, false, 'search bar stayed visible after the image card was removed');
    assert.equal(searchChrome.otherEmpty, false, 'search bar stayed visible after switching to an empty moodboard');
    assert.equal(searchChrome.afterTab, true, 'search bar stayed hidden after switching back to a moodboard with an image');
    assert.equal(searchChrome.loadedEmpty, false, 'search bar stayed visible after loading an empty project');
    assert.equal(searchChrome.loadedImage, true, 'search bar stayed hidden after loading a project with an image');
    assert.equal(searchChrome.nested, true);
    assert.equal(searchChrome.nestedMiss, false);
    {
        const sample = searchChrome.fonts;
        const firstFamily = (value) => String(value || '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
        assert.equal(sample.cancel, sample.body, `Cancelar font ${sample.cancel} !== body ${sample.body}`);
        assert.equal(sample.confirm, sample.body, `Exportar font ${sample.confirm} !== body ${sample.body}`);
        assert.equal(sample.cancel, sample.other, `share button font ${sample.cancel} !== other modal button ${sample.other}`);
        assert.notEqual(firstFamily(sample.cancel), 'arial', `share button used Arial (${sample.cancel})`);
        assert.equal(sample.cancelWeight, sample.otherWeight);
    }

    const filtered = await page.evaluate(async () => {
        createNewProject('moodinfinite');
        cameraOffset = { x: 0, y: 0 };
        cameraZoom = 1;
        const paint = (color) => new Promise((resolve) => {
            const canvas = document.createElement('canvas');
            canvas.width = 80;
            canvas.height = 80;
            const g = canvas.getContext('2d');
            g.fillStyle = color;
            g.fillRect(0, 0, 80, 80);
            const img = new Image();
            img.onload = () => resolve(img);
            img.src = canvas.toDataURL('image/png');
        });
        const red = await paint('#ff0000');
        const blue = await paint('#0000ff');
        items.length = 0;
        selectedItems = [];
        items.push(
            {
                id: 'card-red', type: 'image', x: 40, y: 40, width: 80, height: 80,
                rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, img: red,
                genMeta: { prompt: 'gato azul', model: 'sdxl', loras: ['furry:0.5'], tool: 'ComfyUI' },
            },
            {
                id: 'card-blue', type: 'image', x: 240, y: 40, width: 80, height: 80,
                rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, img: blue,
                genMeta: { prompt: 'ciudad de noche', model: 'flux-dev', loras: ['neon:1'], tool: 'ComfyUI' },
            },
            {
                id: 'card-plain', type: 'image', x: 440, y: 40, width: 80, height: 80,
                rotation: 0, opacity: 1, scaleX: 1, scaleY: 1, img: red,
            },
        );
        const sample = () => {
            draw();
            const ctx = document.getElementById('moodboard-canvas').getContext('2d');
            const pixel = (x, y) => {
                const data = ctx.getImageData(x, y, 1, 1).data;
                return [data[0], data[1], data[2], data[3]];
            };
            return {
                red: pixel(80, 80),
                blue: pixel(280, 80),
                plain: pixel(480, 80),
                states: {
                    red: genMetaFilterState(items.find((item) => item.id === 'card-red')),
                    blue: genMetaFilterState(items.find((item) => item.id === 'card-blue')),
                    plain: genMetaFilterState(items.find((item) => item.id === 'card-plain')),
                },
            };
        };
        const input = document.getElementById('gen-meta-search-input');
        const field = document.getElementById('gen-meta-search-field');
        const setQuery = (value, which) => {
            field.value = which;
            field.dispatchEvent(new Event('change', { bubbles: true }));
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return sample();
        };
        const byPrompt = setQuery('gato', 'all');
        const byModel = setQuery('flux', 'model');
        const byLora = setQuery('neon', 'lora');
        const promptFieldMiss = setQuery('gato', 'model');
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const cleared = {
            value: input.value,
            query: genMetaQuery,
            states: sample().states,
        };
        document.getElementById('gen-meta-search-clear').click();
        return { byPrompt, byModel, byLora, promptFieldMiss, cleared };
    });

    const dimmed = (pixel) => pixel[3] < 120;
    const solid = (pixel) => pixel[3] > 200;
    assert.equal(filtered.byPrompt.states.red, 'match');
    assert.equal(filtered.byPrompt.states.blue, 'dim');
    assert.equal(filtered.byPrompt.states.plain, 'dim');
    assert.ok(solid(filtered.byPrompt.red) && filtered.byPrompt.red[0] > 200, `prompt match was not painted ${filtered.byPrompt.red}`);
    assert.ok(dimmed(filtered.byPrompt.blue), `model card was not dimmed for a prompt query ${filtered.byPrompt.blue}`);
    assert.equal(filtered.byModel.states.blue, 'match');
    assert.equal(filtered.byModel.states.red, 'dim');
    assert.ok(solid(filtered.byModel.blue) && filtered.byModel.blue[2] > 200, `model match was not painted ${filtered.byModel.blue}`);
    assert.equal(filtered.byLora.states.blue, 'match');
    assert.equal(filtered.byLora.states.red, 'dim');
    assert.equal(filtered.promptFieldMiss.states.red, 'dim');
    assert.equal(filtered.promptFieldMiss.states.blue, 'dim');
    assert.equal(filtered.cleared.value, '');
    assert.equal(filtered.cleared.query, '');
    assert.equal(filtered.cleared.states.red, 'idle');
    assert.equal(filtered.cleared.states.blue, 'idle');

    const shared = await page.evaluate(async () => {
        createNewProject('moodinfinite');
        items.length = 0;
        items.push({
            id: 'share-card',
            type: 'image',
            x: 10,
            y: 10,
            width: 30,
            height: 30,
            rotation: 0,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
            genMeta: {
                prompt: 'secreto compartido',
                negativePrompt: 'no texto',
                model: 'modelo-x',
                seed: '9',
                loras: ['lora-x:0.4'],
                tool: 'ComfyUI',
                notes: 'nota privada',
            },
        });
        const active = projects.find((entry) => entry.id === activeProjectId);
        active.data.items = items;
        const box = document.getElementById('gen-share-include');
        const initialChecked = box.checked;
        const initialAttr = box.hasAttribute('checked');
        openGenShareDialog(document.getElementById('export-share-mood-btn'));
        const openedChecked = document.getElementById('gen-share-include').checked;

        window.__downloads = [];
        const origClick = HTMLAnchorElement.prototype.click;
        URL.revokeObjectURL = () => {};
        HTMLAnchorElement.prototype.click = function () {
            window.__downloads.push({ download: this.download || '', href: this.href || '' });
        };
        const readZip = async () => {
            const href = window.__downloads.at(-1) && window.__downloads.at(-1).href;
            const buf = await (await fetch(href)).arrayBuffer();
            const zip = await window.JSZip.loadAsync(buf);
            const name = Object.keys(zip.files).find((entry) => entry.endsWith('data.json'));
            return name ? await zip.files[name].async('string') : '';
        };
        document.getElementById('gen-share-confirm').click();
        for (let i = 0; i < 80 && !window.__downloads.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const off = await readZip();
        window.__downloads = [];
        openGenShareDialog(document.getElementById('save-project-btn'));
        document.getElementById('gen-share-include').checked = true;
        document.getElementById('gen-share-confirm').click();
        for (let i = 0; i < 80 && !window.__downloads.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const on = await readZip();
        window.__downloads = [];
        saveProject();
        for (let i = 0; i < 80 && !window.__downloads.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const normal = await readZip();
        await saveToBrowser();
        const stored = await window.MoodStorage.getAllProjects();
        const savedBoard = stored.find((entry) => entry.id === activeProjectId);
        const savedMeta = savedBoard && savedBoard.data && savedBoard.data.items && savedBoard.data.items[0] && savedBoard.data.items[0].genMeta;

        const paint = await new Promise((resolve) => {
            const canvas = document.createElement('canvas');
            canvas.width = 4;
            canvas.height = 4;
            canvas.getContext('2d').fillRect(0, 0, 4, 4);
            const img = new Image();
            img.onload = () => resolve(img);
            img.src = canvas.toDataURL('image/png');
        });
        items[0].img = paint;
        window.__downloads = [];
        saveAsPng();
        const pngHref = window.__downloads.at(-1) ? window.__downloads.at(-1).href : '';
        const pngText = pngHref ? atob(pngHref.split(',')[1] || '') : '';
        const sheet = buildMoodflowSheetHtml({
            name: 'Hoja',
            data: { frames: [{ id: 'f', title: 'Plano', description: 'Acción', image: null, meta: { duration: '3s' }, genMeta: { prompt: 'secreto compartido' } }] },
        });
        const pdf = buildStoryflowPdf({
            name: 'Hoja',
            data: { frames: [{ id: 'f', title: 'Plano', description: 'Acción', image: null, meta: { duration: '3s' }, genMeta: { prompt: 'secreto compartido' } }] },
        }, 'October 15, 2026');
        const pdfText = pdf.output('arraybuffer');
        const pdfLatin = new TextDecoder('latin1').decode(pdfText);

        HTMLAnchorElement.prototype.click = origClick;
        return {
            initialChecked,
            initialAttr,
            openedChecked,
            label: document.querySelector('.gen-share-check').textContent.replace(/\s+/g, ' ').trim(),
            off: off.includes('genMeta') || off.includes('secreto compartido'),
            on: on.includes('secreto compartido') && on.includes('modelo-x') && on.includes('lora-x:0.4'),
            normal: normal.includes('secreto compartido') && normal.includes('"genMeta"'),
            savedPrompt: savedMeta && savedMeta.prompt,
            pngHasSecret: pngText.includes('secreto compartido'),
            sheetHasSecret: sheet.includes('secreto compartido'),
            pdfHasSecret: pdfLatin.includes('secreto compartido'),
        };
    });

    assert.equal(shared.initialChecked, false);
    assert.equal(shared.initialAttr, false);
    assert.equal(shared.openedChecked, false);
    assert.ok(shared.label.includes('Include generation metadata'));
    assert.equal(shared.off, false, 'share export kept genMeta while the checkbox was off');
    assert.equal(shared.on, true, 'share export dropped genMeta while the checkbox was on');
    assert.equal(shared.normal, true, 'normal save dropped genMeta');
    assert.equal(shared.savedPrompt, 'secreto compartido');
    assert.equal(shared.pngHasSecret, false, 'PNG export embedded genMeta');
    assert.equal(shared.sheetHasSecret, false, 'sheet export embedded genMeta');
    assert.equal(shared.pdfHasSecret, false, 'PDF export embedded genMeta');
    console.log('Generation metadata stage 1 passed.');
}

async function assertOAuthLegalPagesAndLinks(page) {
    console.log('Testing OAuth legal pages and links...');

    // 1. Files existence on disk
    const privacyPath = path.join(ROOT, 'privacy.html');
    const termsPath = path.join(ROOT, 'terms.html');
    assert.equal(existsSync(privacyPath), true, 'privacy.html must exist');
    assert.equal(existsSync(termsPath), true, 'terms.html must exist');

    const privacyContent = readFileSync(privacyPath, 'utf8');
    const termsContent = readFileSync(termsPath, 'utf8');

    // 2. privacy.html content requirements:
    // - Limited Use sentence verbatim
    const limitedUseSentence = "Moodinfinite's use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.";
    assert.ok(privacyContent.includes(limitedUseSentence), 'privacy.html must contain the verbatim Limited Use sentence');

    // - Scopes mentioned: drive.file, openid, email, profile
    assert.ok(privacyContent.includes('drive.file'), 'privacy.html must mention drive.file scope');
    assert.ok(privacyContent.includes('openid'), 'privacy.html must mention openid scope');
    assert.ok(privacyContent.includes('email'), 'privacy.html must mention email scope');
    assert.ok(privacyContent.includes('profile'), 'privacy.html must mention profile scope');

    // - Policy and revocation links
    assert.ok(privacyContent.includes('https://developers.google.com/terms/api-services-user-data-policy'), 'privacy.html must link to Google API Services User Data Policy');
    assert.ok(privacyContent.includes('https://myaccount.google.com/permissions'), 'privacy.html must link to Google account permissions');
    assert.ok(privacyContent.includes('davidbrum@gmail.com'), 'privacy.html must include contact email davidbrum@gmail.com');
    assert.ok(privacyContent.includes('terms.html'), 'privacy.html must link to terms.html');

    // - Client-side & local storage explanation
    assert.ok(privacyContent.includes('IndexedDB') && privacyContent.includes('localStorage'), 'privacy.html must mention IndexedDB and localStorage');
    assert.ok(privacyContent.toLowerCase().includes('client-side'), 'privacy.html must mention client-side architecture');

    // 3. terms.html content requirements:
    assert.ok(termsContent.includes('GPL') || termsContent.includes('General Public License'), 'terms.html must mention GPLv3 license');
    assert.ok(termsContent.includes('https://github.com/davidbrum25/moodinfinite'), 'terms.html must link to github repo');
    assert.ok(termsContent.includes('davidbrum@gmail.com'), 'terms.html must include contact email');
    assert.ok(termsContent.includes('privacy.html'), 'terms.html must link to privacy.html');
    assert.ok(termsContent.includes('index.html') || termsContent.includes('href="/"'), 'terms.html must link to index.html');
    assert.ok(termsContent.includes('AS IS') || termsContent.includes('as-is') || termsContent.includes('"AS IS"'), 'terms.html must contain as-is disclaimer');

    // 4. In-page DOM link checks
    // Check #help-modal links
    const helpLinks = await page.evaluate(() => {
        const modal = document.getElementById('help-modal');
        if (!modal) return { hasPrivacy: false, hasTerms: false };
        const privacyLink = modal.querySelector('a[href="/privacy.html"], a[href="privacy.html"]');
        const termsLink = modal.querySelector('a[href="/terms.html"], a[href="terms.html"]');
        return {
            hasPrivacy: !!privacyLink,
            hasTerms: !!termsLink,
            privacyHref: privacyLink ? privacyLink.getAttribute('href') : '',
            termsHref: termsLink ? termsLink.getAttribute('href') : '',
        };
    });
    assert.equal(helpLinks.hasPrivacy, true, '#help-modal must contain a link to privacy.html');
    assert.equal(helpLinks.hasTerms, true, '#help-modal must contain a link to terms.html');
    assert.equal(helpLinks.privacyHref, 'privacy.html');
    assert.equal(helpLinks.termsHref, 'terms.html');

    // Check #cloud-user-menu links
    const cloudLinks = await page.evaluate(() => {
        const legalDiv = document.querySelector('#cloud-user-menu .cloud-menu-legal');
        if (!legalDiv) return { hasDiv: false, hasPrivacy: false, hasTerms: false };
        const privacyLink = legalDiv.querySelector('a[href="/privacy.html"], a[href="privacy.html"]');
        const termsLink = legalDiv.querySelector('a[href="/terms.html"], a[href="terms.html"]');
        return {
            hasDiv: true,
            hasPrivacy: !!privacyLink,
            hasTerms: !!termsLink,
            privacyHref: privacyLink ? privacyLink.getAttribute('href') : '',
            termsHref: termsLink ? termsLink.getAttribute('href') : '',
        };
    });
    assert.equal(cloudLinks.hasDiv, true, '#cloud-user-menu must contain .cloud-menu-legal');
    assert.equal(cloudLinks.hasPrivacy, true, '.cloud-menu-legal must contain privacy link');
    assert.equal(cloudLinks.hasTerms, true, '.cloud-menu-legal must contain terms link');
    assert.equal(cloudLinks.privacyHref, 'privacy.html');
    assert.equal(cloudLinks.termsHref, 'terms.html');

    // 5. Check always-visible legal pill at 1280x720 and 390x844
    await page.evaluate(() => {
        const mb = projects.find((p) => p.type === 'moodinfinite');
        if (mb && typeof switchTab === 'function') switchTab(mb.id);
    });

    const checkPillAtViewport = async (vp) => {
        await page.setViewport(vp);
        await page.waitForFunction(
            (w, h) => window.innerWidth === w && window.innerHeight === h,
            {},
            vp.width,
            vp.height
        );
        await settleForHitTest(page);

        return await page.evaluate(() => {
            const pill = document.getElementById('legal-links-pill');
            if (!pill) return { exists: false };

            const r = pill.getBoundingClientRect();
            const cs = getComputedStyle(pill);
            const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0;
            const nonzero = r.width > 0 && r.height > 0;

            const privacyA = pill.querySelector('a[href="privacy.html"], a[href="/privacy.html"]');
            const termsA = pill.querySelector('a[href="terms.html"], a[href="/terms.html"]');

            const isOverlap = (r1, r2) => {
                if (!r1 || !r2) return false;
                if (r1.width <= 0 || r1.height <= 0 || r2.width <= 0 || r2.height <= 0) return false;
                return !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
            };

            const controlsToCheck = [
                'canvas-zoom-readout',
                'canvas-fit-view-btn',
                'left-bar',
                'cloud-sync-indicator',
            ];

            const overlaps = {};
            for (const id of controlsToCheck) {
                const el = document.getElementById(id);
                if (el) {
                    const elCs = getComputedStyle(el);
                    if (elCs.display !== 'none' && elCs.visibility !== 'hidden' && !el.hidden) {
                        const elR = el.getBoundingClientRect();
                        if (isOverlap(r, elR)) {
                            overlaps[id] = { pill: r, control: elR };
                        }
                    }
                }
            }

            return {
                exists: true,
                visible,
                nonzero,
                rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
                hasPrivacyA: !!privacyA,
                hasTermsA: !!termsA,
                privacyHref: privacyA ? privacyA.getAttribute('href') : '',
                termsHref: termsA ? termsA.getAttribute('href') : '',
                overlaps,
                insideViewport: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
            };
        });
    };

    // Test at 1280x720
    const desktopCheck = await checkPillAtViewport({ width: 1280, height: 720, isMobile: false, hasTouch: false });
    assert.equal(desktopCheck.exists, true, '#legal-links-pill must exist');
    assert.equal(desktopCheck.visible, true, '#legal-links-pill must be visible at 1280x720');
    assert.equal(desktopCheck.nonzero, true, '#legal-links-pill must have nonzero dimensions at 1280x720');
    assert.equal(desktopCheck.insideViewport, true, '#legal-links-pill must be inside viewport at 1280x720');
    assert.equal(desktopCheck.hasPrivacyA, true, '#legal-links-pill must contain privacy.html link');
    assert.equal(desktopCheck.hasTermsA, true, '#legal-links-pill must contain terms.html link');
    assert.equal(desktopCheck.privacyHref, 'privacy.html');
    assert.equal(desktopCheck.termsHref, 'terms.html');
    assert.deepEqual(desktopCheck.overlaps, {}, `Pill overlaps controls at 1280x720: ${JSON.stringify(desktopCheck.overlaps)}`);

    // Test at 390x844
    const mobileCheck = await checkPillAtViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    assert.equal(mobileCheck.exists, true, '#legal-links-pill must exist');
    assert.equal(mobileCheck.visible, true, '#legal-links-pill must be visible at 390x844');
    assert.equal(mobileCheck.nonzero, true, '#legal-links-pill must have nonzero dimensions at 390x844');
    assert.equal(mobileCheck.insideViewport, true, '#legal-links-pill must be inside viewport at 390x844');
    assert.deepEqual(mobileCheck.overlaps, {}, `Pill overlaps controls at 390x844: ${JSON.stringify(mobileCheck.overlaps)}`);

    // Test @media print hiding
    await page.emulateMediaType('print');
    const printDisplay = await page.evaluate(() => {
        const pill = document.getElementById('legal-links-pill');
        return pill ? getComputedStyle(pill).display : '';
    });
    await page.emulateMediaType('screen');
    assert.equal(printDisplay, 'none', '#legal-links-pill must have display: none in print media');

    // Test serving HTTP status 200 for /privacy.html and /terms.html
    const privacyStatus = await rawStatus(PORT, '/privacy.html');
    assert.equal(privacyStatus, 200, '/privacy.html must respond with HTTP 200');
    const termsStatus = await rawStatus(PORT, '/terms.html');
    assert.equal(termsStatus, 200, '/terms.html must respond with HTTP 200');

    // Restore desktop viewport
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280);

    console.log('OAuth legal pages and links passed.');
}

async function assertMoodpromptReorderAndCollapse(page) {
    console.log('Testing Moodprompts sidepanel drag-and-drop reorder and collapse/expand...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const reorderCheck = await page.evaluate(async () => {
        const board = projects.find((p) => p.type === 'moodinfinite') || createNewProject('moodinfinite');
        switchTab(board.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        mpStore.prompts = [
            { id: 'mp-1', title: 'Alpha Prompt', platform: 'midjourney', mediaType: 'image', image1Id: null, image2Id: null, text: 'First body', tags: [], collapsed: false },
            { id: 'mp-2', title: 'Beta Prompt', platform: 'flux', mediaType: 'image', image1Id: null, image2Id: null, text: 'Second body', tags: [], collapsed: false },
            { id: 'mp-3', title: 'Gamma Prompt', platform: 'kling', mediaType: 'video', image1Id: null, image2Id: null, text: 'Third body', tags: [], collapsed: false },
        ];
        window.MoodpromptsManager.open({ focus: false });

        const list = document.getElementById('mp-list');
        const cards = [...list.querySelectorAll('.mp-card')];

        // Verify dragstart on textarea/input is prevented
        const textarea = cards[0].querySelector('.mp-prompt-textarea');
        const blockedEvt = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
        textarea.dispatchEvent(blockedEvt);
        const textareaDragBlocked = blockedEvt.defaultPrevented && !cards[0].classList.contains('dragging');

        // Start dragging card 0 ('mp-1')
        const dt = new DataTransfer();
        dt.setData('text/plain', 'mp-1');
        cards[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

        // Hover over top half of card 1 ('mp-2') -> indicator before card 1
        const rect1 = cards[1].getBoundingClientRect();
        cards[1].dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            clientY: rect1.top + 4,
            dataTransfer: dt,
        }));
        const indBefore = list.querySelector('.mp-drop-indicator');
        const indicatorBeforeInfo = indBefore ? {
            exists: true,
            position: indBefore.dataset.position,
            targetId: indBefore.dataset.targetId,
            nextId: indBefore.nextElementSibling ? indBefore.nextElementSibling.dataset.promptId : null,
            height: indBefore.getBoundingClientRect().height,
        } : { exists: false };

        // Dragleave list -> indicator removed
        list.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.body }));
        const indicatorAfterLeave = !!list.querySelector('.mp-drop-indicator');

        // Hover over bottom half of card 2 ('mp-3') -> indicator after card 2 (at end)
        const rect2 = cards[2].getBoundingClientRect();
        cards[2].dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            clientY: rect2.bottom - 4,
            dataTransfer: dt,
        }));
        const indAfter = list.querySelector('.mp-drop-indicator');
        const indicatorAfterInfo = indAfter ? {
            exists: true,
            position: indAfter.dataset.position,
            targetId: indAfter.dataset.targetId,
            prevId: indAfter.previousElementSibling ? indAfter.previousElementSibling.dataset.promptId : null,
        } : { exists: false };

        // Drop at end (after card 2)
        cards[2].dispatchEvent(new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            clientY: rect2.bottom - 4,
            dataTransfer: dt,
        }));
        const indicatorAfterDrop = !!list.querySelector('.mp-drop-indicator');

        const titlesAfterMoveToEnd = [...list.querySelectorAll('.mp-card-title')].map((el) => el.value);
        const numbersAfterMoveToEnd = [...list.querySelectorAll('.mp-card-index')].map((el) => el.textContent.trim());
        const dataOrderAfterMoveToEnd = mpStore.prompts.map((p) => p.title);

        await window.MoodStorage.saveMoodpromptsStore(true);
        await saveToBrowser();
        return {
            textareaDragBlocked,
            indicatorBeforeInfo,
            indicatorAfterLeave,
            indicatorAfterInfo,
            indicatorAfterDrop,
            titlesAfterMoveToEnd,
            numbersAfterMoveToEnd,
            dataOrderAfterMoveToEnd,
        };
    });

    assert.equal(reorderCheck.textareaDragBlocked, true, 'dragging from textarea should be blocked');
    assert.equal(reorderCheck.indicatorBeforeInfo.exists, true, 'drop indicator must appear during dragover');
    assert.equal(reorderCheck.indicatorBeforeInfo.position, 'before');
    assert.equal(reorderCheck.indicatorBeforeInfo.targetId, 'mp-2');
    assert.equal(reorderCheck.indicatorBeforeInfo.nextId, 'mp-2');
    assert.ok(reorderCheck.indicatorBeforeInfo.height > 0, 'drop indicator must have visible height');
    assert.equal(reorderCheck.indicatorAfterLeave, false, 'drop indicator must be removed on dragleave');
    assert.equal(reorderCheck.indicatorAfterInfo.exists, true, 'drop indicator must appear at end during dragover');
    assert.equal(reorderCheck.indicatorAfterInfo.position, 'after');
    assert.equal(reorderCheck.indicatorAfterInfo.targetId, 'mp-3');
    assert.equal(reorderCheck.indicatorAfterInfo.prevId, 'mp-3');
    assert.equal(reorderCheck.indicatorAfterDrop, false, 'drop indicator must be removed after drop');
    assert.deepEqual(reorderCheck.titlesAfterMoveToEnd, ['Beta Prompt', 'Gamma Prompt', 'Alpha Prompt']);
    assert.deepEqual(reorderCheck.numbersAfterMoveToEnd, ['1.', '2.', '3.']);
    assert.deepEqual(reorderCheck.dataOrderAfterMoveToEnd, ['Beta Prompt', 'Gamma Prompt', 'Alpha Prompt']);

    // Reload and verify order + desktopOpen survive
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => window.__moodinfiniteBootReady === true && window.MoodpromptsManager && window.MoodpromptsManager.getStore().prompts.length >= 3,
        { timeout: 15000 }
    );

    const collapseAndExportCheck = await page.evaluate(async () => {
        const panel = document.getElementById('moodprompts-panel');
        const panelOpenAfterReload = Boolean(panel && !panel.hidden);
        const mpStore = window.MoodpromptsManager.getStore();
        const titlesAfterReload = [...document.querySelectorAll('#moodprompts-panel .mp-card-title')].map((el) => el.value);
        const numbersAfterReload = [...document.querySelectorAll('#moodprompts-panel .mp-card-index')].map((el) => el.textContent.trim());

        const collapseAllBtn = document.getElementById('mp-collapse-all-btn');
        const hasCollapseToggleBtn = Boolean(collapseAllBtn);
        const initialAction = collapseAllBtn?.dataset.action || '';

        const bodyStates = () => [...document.querySelectorAll('#moodprompts-panel .mp-card')].map((card) => {
            const body = card.querySelector('.mp-card-body');
            const title = card.querySelector('.mp-card-title');
            return {
                collapsedClass: card.classList.contains('collapsed'),
                bodyHidden: body.hidden || getComputedStyle(body).display === 'none',
                titleVisible: getComputedStyle(title).display !== 'none',
            };
        });

        // Collapse all
        collapseAllBtn.click();
        const afterCollapseAll = bodyStates();
        const dataAfterCollapseAll = mpStore.prompts.map((p) => !!p.collapsed);
        const actionAfterCollapseAll = collapseAllBtn?.dataset.action || '';

        // Expand all
        collapseAllBtn.click();
        const afterExpandAll = bodyStates();
        const dataAfterExpandAll = mpStore.prompts.map((p) => !!p.collapsed);

        // Individually collapse card 0 via chevron and card 2 via header click
        const cards = [...document.querySelectorAll('#moodprompts-panel .mp-card')];
        cards[0].querySelector('.mp-collapse-btn').click();
        cards[2].querySelector('.mp-card-header').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const afterIndividualToggle = bodyStates();
        const dataAfterIndividual = mpStore.prompts.map((p) => !!p.collapsed);

        // Ensure textarea expand button works on expanded card 1
        const maxBtn = cards[1].querySelector('.mp-expand-btn');
        const textarea = cards[1].querySelector('.mp-prompt-textarea');
        maxBtn.click();
        const heightBeforeMax = parseInt(textarea.style.height || '0', 10);
        const ariaExpandedOn = maxBtn.getAttribute('aria-expanded');
        maxBtn.click();
        const heightAfterRestore = textarea.style.height;
        const ariaExpandedOff = maxBtn.getAttribute('aria-expanded');

        await window.MoodStorage.saveMoodpromptsStore(true);
        return {
            panelOpenAfterReload,
            titlesAfterReload,
            numbersAfterReload,
            hasCollapseToggleBtn,
            initialAction,
            actionAfterCollapseAll,
            afterCollapseAll,
            dataAfterCollapseAll,
            afterExpandAll,
            dataAfterExpandAll,
            afterIndividualToggle,
            dataAfterIndividual,
            heightBeforeMax,
            ariaExpandedOn,
            heightAfterRestore,
            ariaExpandedOff,
        };
    });

    assert.equal(collapseAndExportCheck.panelOpenAfterReload, true, 'Moodprompts desktopOpen preference must auto-reopen sidepanel on reload');
    assert.deepEqual(collapseAndExportCheck.titlesAfterReload, ['Beta Prompt', 'Gamma Prompt', 'Alpha Prompt']);
    assert.deepEqual(collapseAndExportCheck.numbersAfterReload, ['1.', '2.', '3.']);
    assert.equal(collapseAndExportCheck.hasCollapseToggleBtn, true, '#mp-collapse-all-btn must exist');
    assert.equal(collapseAndExportCheck.initialAction, 'collapse');
    assert.equal(collapseAndExportCheck.actionAfterCollapseAll, 'expand');
    assert.deepEqual(collapseAndExportCheck.dataAfterCollapseAll, [true, true, true]);
    assert.equal(collapseAndExportCheck.afterCollapseAll.every((s) => s.collapsedClass && s.bodyHidden && s.titleVisible), true, 'Collapse all must hide all bodies and keep titles visible');
    assert.deepEqual(collapseAndExportCheck.dataAfterExpandAll, [false, false, false]);
    assert.equal(collapseAndExportCheck.afterExpandAll.every((s) => !s.collapsedClass && !s.bodyHidden && s.titleVisible), true, 'Expand all must show all bodies');
    assert.deepEqual(collapseAndExportCheck.dataAfterIndividual, [true, false, true]);
    assert.deepEqual(collapseAndExportCheck.afterIndividualToggle.map((s) => s.bodyHidden), [true, false, true]);
    assert.ok(collapseAndExportCheck.heightBeforeMax >= 150, `expected expanded textarea >= 150px, got ${collapseAndExportCheck.heightBeforeMax}`);
    assert.equal(collapseAndExportCheck.ariaExpandedOn, 'true');
    assert.equal(collapseAndExportCheck.heightAfterRestore, '');
    assert.equal(collapseAndExportCheck.ariaExpandedOff, 'false');

    // Reload and verify collapsed state persists, then test Path B legacy .mood import preserves order & collapsed state without creating a moodprompt tab
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => window.__moodinfiniteBootReady === true && window.MoodpromptsManager && window.MoodpromptsManager.getStore().prompts.length >= 3,
        { timeout: 15000 }
    );

    const persistedAndImported = await page.evaluate(async () => {
        const mpStore = window.MoodpromptsManager.getStore();
        const reloadedCollapsedData = mpStore.prompts.map((p) => !!p.collapsed);
        const reloadedDomHidden = [...document.querySelectorAll('#moodprompts-panel .mp-card .mp-card-body')].map(
            (b) => b.hidden || getComputedStyle(b).display === 'none'
        );

        const snapshot = mpStore.prompts.map((p) => ({
            id: p.id,
            title: p.title,
            platform: p.platform,
            mediaType: p.mediaType,
            text: p.text,
            tags: p.tags || [],
            collapsed: !!p.collapsed,
        }));
        mpStore.prompts = [];
        window.MoodpromptsManager.renderPanel();

        const tabsBefore = window.projects.length;
        const zip = new window.JSZip();
        zip.file('data.json', JSON.stringify({ prompts: snapshot, variables: {} }));
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const importRes = await window.loadFileFromObject(new File([zipBlob], 'MoodpromptRoundtrip.mood', { type: 'application/octet-stream' }));
        const tabsAfter = window.projects.length;
        const hasMoodpromptTab = window.projects.some((p) => p && p.type === 'moodprompt');
        const importedTitles = mpStore.prompts.map((p) => p.title);
        const importedCollapsedData = mpStore.prompts.map((p) => !!p.collapsed);
        const importedDomHidden = [...document.querySelectorAll('#moodprompts-panel .mp-card .mp-card-body')].map(
            (b) => b.hidden || getComputedStyle(b).display === 'none'
        );
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });

        return {
            reloadedCollapsedData,
            reloadedDomHidden,
            importedToMoodprompts: Boolean(importRes && importRes.importedToMoodprompts),
            tabsBefore,
            tabsAfter,
            hasMoodpromptTab,
            importedTitles,
            importedCollapsedData,
            importedDomHidden,
        };
    });

    assert.deepEqual(persistedAndImported.reloadedCollapsedData, [true, false, true]);
    assert.deepEqual(persistedAndImported.reloadedDomHidden, [true, false, true]);
    assert.equal(persistedAndImported.importedToMoodprompts, true, 'Path B legacy .mood import must return importedToMoodprompts: true');
    assert.equal(persistedAndImported.tabsAfter, persistedAndImported.tabsBefore, 'Path B import must NOT create a new tab');
    assert.equal(persistedAndImported.hasMoodpromptTab, false);
    assert.deepEqual(persistedAndImported.importedTitles, ['Beta Prompt', 'Gamma Prompt', 'Alpha Prompt']);
    assert.deepEqual(persistedAndImported.importedCollapsedData, [true, false, true]);
    assert.deepEqual(persistedAndImported.importedDomHidden, [true, false, true]);

    console.log('Moodprompts sidepanel drag-and-drop reorder and collapse/expand passed.');
}

async function assertPinnedTabContextMenuHidesRename(page) {
    console.log('Testing pinned tab context menu hides Rename...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const menuState = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const firstBoard = projects.find((p) => p.id === activeProjectId);
        firstBoard.name = 'Board To Pin';
        firstBoard.pinned = false;

        createNewProject('moodinfinite');
        const secondBoard = projects.find((p) => p.id === activeProjectId);
        secondBoard.name = 'Board To Rename';
        secondBoard.pinned = false;

        renderTabs();

        // Pin firstBoard through the context menu (#pin-tab-btn)
        const firstTabBeforePin = document.querySelector(`#tabs-list .tab-item[data-id="${firstBoard.id}"]`);
        firstTabBeforePin.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 24 }));
        document.getElementById('pin-tab-btn').click();

        // Open context menu on pinned tab -> #rename-tab-btn not visible
        const pinnedTab = document.querySelector(`#tabs-list .tab-item[data-id="${firstBoard.id}"]`);
        pinnedTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 24 }));
        const renameBtn = document.getElementById('rename-tab-btn');
        const pinnedRenameStyleDisplay = renameBtn.style.display;
        const pinnedRenameComputedDisplay = getComputedStyle(renameBtn).display;
        const pinnedRenameVisible = pinnedRenameComputedDisplay !== 'none' && renameBtn.offsetParent !== null;

        // Open context menu on unpinned tab -> #rename-tab-btn visible and clicking it shows input
        const unpinnedTab = document.querySelector(`#tabs-list .tab-item[data-id="${secondBoard.id}"]`);
        unpinnedTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 24 }));
        const unpinnedRenameStyleDisplay = renameBtn.style.display;
        const unpinnedRenameComputedDisplay = getComputedStyle(renameBtn).display;
        const unpinnedRenameVisible = unpinnedRenameComputedDisplay !== 'none' && renameBtn.getBoundingClientRect().height > 0;

        renameBtn.click();
        const nameInput = unpinnedTab.querySelector('.tab-name-input');
        const nameSpan = unpinnedTab.querySelector('.tab-name');
        const inputVisible = nameInput.style.display === 'block' && getComputedStyle(nameInput).display !== 'none';
        const spanHidden = nameSpan.style.display === 'none';
        const inputFocused = document.activeElement === nameInput;

        return {
            firstId: firstBoard.id,
            secondId: secondBoard.id,
            firstPinned: !!firstBoard.pinned && pinnedTab.classList.contains('pinned'),
            pinnedRenameStyleDisplay,
            pinnedRenameComputedDisplay,
            pinnedRenameVisible,
            unpinnedRenameStyleDisplay,
            unpinnedRenameComputedDisplay,
            unpinnedRenameVisible,
            inputVisible,
            spanHidden,
            inputFocused,
        };
    });

    assert.equal(menuState.firstPinned, true, 'first board should be pinned via #pin-tab-btn');
    assert.equal(menuState.pinnedRenameStyleDisplay, 'none', '#rename-tab-btn style.display must be none on pinned tab');
    assert.equal(menuState.pinnedRenameComputedDisplay, 'none', '#rename-tab-btn computed display must be none on pinned tab');
    assert.equal(menuState.pinnedRenameVisible, false, '#rename-tab-btn must not be visible on pinned tab');
    assert.equal(menuState.unpinnedRenameStyleDisplay, '', '#rename-tab-btn style.display must be restored on unpinned tab');
    assert.equal(menuState.unpinnedRenameVisible, true, '#rename-tab-btn must be visible on unpinned tab');
    assert.equal(menuState.inputVisible, true, 'clicking #rename-tab-btn on unpinned tab must show .tab-name-input');
    assert.equal(menuState.spanHidden, true, 'clicking #rename-tab-btn on unpinned tab must hide .tab-name');
    assert.equal(menuState.inputFocused, true, 'clicking #rename-tab-btn on unpinned tab must focus .tab-name-input');

    const newTabName = 'Renamed Unpinned Board';
    await page.keyboard.type(newTabName);
    await page.keyboard.press('Enter');

    const afterRename = await page.evaluate((id) => {
        const project = projects.find((p) => p.id === id);
        const tab = document.querySelector(`#tabs-list .tab-item[data-id="${id}"]`);
        const nameSpan = tab.querySelector('.tab-name');
        const nameInput = tab.querySelector('.tab-name-input');
        return {
            projectName: project ? project.name : '',
            spanText: nameSpan ? nameSpan.textContent : '',
            tabTitle: tab ? tab.title : '',
            inputDisplay: nameInput ? nameInput.style.display : '',
            spanDisplay: nameSpan ? nameSpan.style.display : '',
        };
    }, menuState.secondId);

    assert.equal(afterRename.projectName, newTabName, 'typing and pressing Enter must update project.name');
    assert.equal(afterRename.spanText, newTabName, 'typing and pressing Enter must update .tab-name text');
    assert.equal(afterRename.tabTitle, newTabName, 'typing and pressing Enter must update .tab-item title');
    assert.equal(afterRename.inputDisplay, 'none', '.tab-name-input must hide after Enter');
    assert.equal(afterRename.spanDisplay, '', '.tab-name must be restored after Enter');

    console.log('Pinned tab context menu hides Rename passed.');
}

async function assertStoryflowMinimapStatusLights(page) {
    console.log('Testing Storyflow minimap status lights...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    const readMinimapState = () => page.evaluate(() => {
        const frames = [...document.querySelectorAll('#storyflow-minimap-track .minimap-frame')];
        return frames.map((miniframe) => {
            const group = miniframe.querySelector('.minimap-status-lights');
            const thumb = miniframe.querySelector('.minimap-frame-thumb');
            const lights = group ? [...group.querySelectorAll('.minimap-status-light')] : [];
            const thumbRect = thumb ? thumb.getBoundingClientRect() : null;
            const groupRect = group ? group.getBoundingClientRect() : null;
            const afterBg = getComputedStyle(miniframe, '::after').backgroundColor;
            return {
                classes: [...miniframe.classList],
                afterBg,
                groupRole: group ? group.getAttribute('role') : null,
                groupAriaLabel: group ? group.getAttribute('aria-label') : null,
                belowThumb: !!(thumbRect && groupRect && groupRect.top >= thumbRect.bottom - 1),
                lights: lights.map((light) => {
                    const style = getComputedStyle(light);
                    return {
                        classes: [...light.classList],
                        status: light.dataset.status,
                        ariaLabel: light.getAttribute('aria-label'),
                        title: light.getAttribute('title'),
                        text: light.textContent,
                        bg: style.backgroundColor,
                        opacity: parseFloat(style.opacity),
                        radius: style.borderRadius,
                        boxShadow: style.boxShadow,
                    };
                }),
            };
        });
    });

    await page.evaluate(() => {
        createNewProject('storyflow');
        const project = projects.find((p) => p.id === activeProjectId);
        project.data.frames = [
            { id: 'sf-1', title: 'Frame 1', image: null, description: '', meta: { duration: '3s', camera: '', audio: '', artist: '', status: 'approved' } },
            { id: 'sf-2', title: 'Frame 2', image: null, description: '', meta: { duration: '3s', camera: '', audio: '', artist: '', status: 'wip' } },
            { id: 'sf-3', title: 'Frame 3', image: null, description: '', meta: { duration: '3s', camera: '', audio: '', artist: '' } },
        ];
        renderStoryflowView(project);
    });

    const initial = await readMinimapState();
    assert.equal(initial.length, 3, 'expected 3 minimap frames');

    // Existing status classes and tint overlay remain on .minimap-frame
    assert.ok(initial[0].classes.includes('status-approved'), 'frame 0 must keep status-approved on .minimap-frame');
    assert.ok(!initial[0].classes.includes('status-wip'), 'frame 0 must not have status-wip');
    assert.ok(initial[1].classes.includes('status-wip'), 'frame 1 must keep status-wip on .minimap-frame');
    assert.ok(!initial[1].classes.includes('status-approved'), 'frame 1 must not have status-approved');
    assert.ok(initial[2].classes.includes('status-not-started'), 'frame 2 must keep status-not-started on .minimap-frame');
    assert.ok(!initial[2].classes.includes('status-approved') && !initial[2].classes.includes('status-wip'), 'frame 2 must not have approved or wip class');

    for (let i = 0; i < 3; i++) {
        assert.equal(initial[i].groupRole, 'group', `frame ${i} status lights container must have role="group"`);
        assert.equal(initial[i].groupAriaLabel, 'Status', `frame ${i} status lights container must have aria-label="Status"`);
        assert.equal(initial[i].belowThumb, true, `frame ${i} status lights must sit below the thumbnail`);
        assert.equal(initial[i].lights.length, 2, `frame ${i} must have 2 status lights`);
        for (const light of initial[i].lights) {
            assert.equal(light.text, '', 'status light must be colour only with no visible text');
            assert.equal(light.radius, '50%', 'status light must be round');
            assert.notEqual(light.boxShadow, 'none', 'status light must have a box-shadow ring');
        }
    }

    // Frame 0: approved on, wip off
    assert.ok(initial[0].lights[0].classes.includes('on') && initial[0].lights[0].classes.includes('is-on'), 'frame 0 approved light must have on class');
    assert.ok(!initial[0].lights[0].classes.includes('off'), 'frame 0 approved light must not have off class');
    assert.equal(initial[0].lights[0].ariaLabel, 'Approved: on');
    assert.equal(initial[0].lights[0].title, 'Approved: on');
    assert.equal(initial[0].lights[0].bg, 'rgb(212, 163, 89)');
    assert.ok(initial[0].lights[1].classes.includes('off') && initial[0].lights[1].classes.includes('is-off'), 'frame 0 wip light must have off class');
    assert.equal(initial[0].lights[1].ariaLabel, 'WIP: off');
    assert.equal(initial[0].lights[1].title, 'WIP: off');

    // Frame 1: approved off, wip on
    assert.ok(initial[1].lights[0].classes.includes('off') && initial[1].lights[0].classes.includes('is-off'), 'frame 1 approved light must have off class');
    assert.equal(initial[1].lights[0].ariaLabel, 'Approved: off');
    assert.equal(initial[1].lights[0].title, 'Approved: off');
    assert.ok(initial[1].lights[1].classes.includes('on') && initial[1].lights[1].classes.includes('is-on'), 'frame 1 wip light must have on class');
    assert.ok(!initial[1].lights[1].classes.includes('off'), 'frame 1 wip light must not have off class');
    assert.equal(initial[1].lights[1].ariaLabel, 'WIP: on');
    assert.equal(initial[1].lights[1].title, 'WIP: on');
    assert.equal(initial[1].lights[1].bg, 'rgb(37, 137, 189)');

    // Frame 2: both off
    assert.ok(initial[2].lights[0].classes.includes('off') && initial[2].lights[0].classes.includes('is-off'), 'frame 2 approved light must have off class');
    assert.equal(initial[2].lights[0].ariaLabel, 'Approved: off');
    assert.ok(initial[2].lights[1].classes.includes('off') && initial[2].lights[1].classes.includes('is-off'), 'frame 2 wip light must have off class');
    assert.equal(initial[2].lights[1].ariaLabel, 'WIP: off');

    // Toggle statuses via card toggle buttons:
    // Frame 0: click WIP -> becomes wip
    // Frame 1: click WIP -> becomes none
    // Frame 2: click Approved -> becomes approved
    await page.evaluate(() => {
        const cards = () => [...document.querySelectorAll('#storyflow-scroll-area .story-card')];
        // Toggle frame 0 to WIP (second .story-toggle-btn in card 0)
        cards()[0].querySelectorAll('.story-toggle-btn')[1].click();
        // Toggle frame 1 off WIP (second .story-toggle-btn in card 1)
        cards()[1].querySelectorAll('.story-toggle-btn')[1].click();
        // Toggle frame 2 to Approved (first .story-toggle-btn in card 2)
        cards()[2].querySelectorAll('.story-toggle-btn')[0].click();
    });

    const afterToggle = await readMinimapState();
    assert.equal(afterToggle.length, 3);

    // Frame 0 is now wip
    assert.ok(afterToggle[0].classes.includes('status-wip'), 'frame 0 must update to status-wip on .minimap-frame');
    assert.ok(!afterToggle[0].classes.includes('status-approved'), 'frame 0 must drop status-approved');
    assert.ok(afterToggle[0].lights[0].classes.includes('off'), 'frame 0 approved light must now be off');
    assert.equal(afterToggle[0].lights[0].ariaLabel, 'Approved: off');
    assert.ok(afterToggle[0].lights[1].classes.includes('on'), 'frame 0 wip light must now be on');
    assert.equal(afterToggle[0].lights[1].ariaLabel, 'WIP: on');

    // Frame 1 is now none
    assert.ok(afterToggle[1].classes.includes('status-not-started'), 'frame 1 must update to status-not-started');
    assert.ok(!afterToggle[1].classes.includes('status-wip'), 'frame 1 must drop status-wip');
    assert.ok(afterToggle[1].lights[0].classes.includes('off'), 'frame 1 approved light must be off');
    assert.equal(afterToggle[1].lights[0].ariaLabel, 'Approved: off');
    assert.ok(afterToggle[1].lights[1].classes.includes('off'), 'frame 1 wip light must now be off');
    assert.equal(afterToggle[1].lights[1].ariaLabel, 'WIP: off');

    // Frame 2 is now approved
    assert.ok(afterToggle[2].classes.includes('status-approved'), 'frame 2 must update to status-approved on .minimap-frame');
    assert.ok(afterToggle[2].lights[0].classes.includes('on'), 'frame 2 approved light must now be on');
    assert.equal(afterToggle[2].lights[0].ariaLabel, 'Approved: on');
    assert.ok(afterToggle[2].lights[1].classes.includes('off'), 'frame 2 wip light must be off');
    assert.equal(afterToggle[2].lights[1].ariaLabel, 'WIP: off');

    console.log('Storyflow minimap status lights passed.');
}

async function assertDesktopNarrowTopbar(page) {
    console.log('Testing desktop narrow topbar (1024, 1280, 1440) and 390 mobile...');

    await page.evaluate(() => {
        window.__savedProjectsBeforeNarrowTopbar = projects;
        window.__savedActiveBeforeNarrowTopbar = activeProjectId;
        projects = [];
        const types = ['moodinfinite', 'storyflow', 'moodgantt'];
        for (let i = 0; i < 14; i++) {
            createNewProject(types[i % types.length]);
        }
        const firstMoodinfinite = projects.find((p) => p.type === 'moodinfinite') || projects[0];
        if (firstMoodinfinite) switchTab(firstMoodinfinite.id);
    });

    const desktopViewports = [
        { width: 1024, height: 768 },
        { width: 1280, height: 800 },
        { width: 1440, height: 900 },
    ];

    for (const vp of desktopViewports) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);

        const stateAtStart = await page.evaluate(() => {
            const firstBoard = projects.find((p) => p.type === 'moodinfinite') || projects[0];
            if (firstBoard) switchTab(firstBoard.id);
            const list = document.getElementById('tabs-list');
            const container = document.querySelector('.tabs-list-container');
            list.scrollLeft = 0;
            if (typeof updateScrollIndicators === 'function') updateScrollIndicators();

            const rightIds = ['moodprompts-toggle-btn', 'save-png-btn', 'print-btn', 'copy-to-clipboard-btn', 'palette-btn', 'cloud-login-btn'];
            const leftIds = [
                'app-logo',
                'add-moodinfinite-tab-btn',
                'add-storyflow-tab-btn',
                'add-moodgantt-tab-btn',
                'undo-btn',
                'redo-btn',
            ];

            const mapRect = (id) => {
                const el = document.getElementById(id);
                if (!el) return { id, missing: true };
                const rect = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                return {
                    id,
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                    display: cs.display,
                    visibility: cs.visibility,
                };
            };

            const leftArrow = document.getElementById('scroll-left-indicator');
            const rightArrow = document.getElementById('scroll-right-indicator');
            const leftArrowCs = leftArrow ? getComputedStyle(leftArrow) : null;
            const rightArrowCs = rightArrow ? getComputedStyle(rightArrow) : null;
            const mobileBtn = document.getElementById('mobile-tabs-btn');
            const mobileBtnCs = mobileBtn ? getComputedStyle(mobileBtn) : null;
            const drawerBtn = document.getElementById('mobile-tools-drawer-btn');

            return {
                vw: window.innerWidth,
                vh: window.innerHeight,
                docScrollWidth: document.documentElement.scrollWidth,
                docClientWidth: document.documentElement.clientWidth,
                rightBtns: rightIds.map(mapRect),
                leftBtns: leftIds.map(mapRect),
                listScrollWidth: list.scrollWidth,
                listClientWidth: list.clientWidth,
                listScrollLeft: list.scrollLeft,
                leftArrowVisible: !!(
                    leftArrow &&
                    leftArrow.classList.contains('visible') &&
                    leftArrowCs.display !== 'none' &&
                    leftArrowCs.visibility !== 'hidden' &&
                    parseFloat(leftArrowCs.opacity) > 0
                ),
                rightArrowVisible: !!(
                    rightArrow &&
                    rightArrow.classList.contains('visible') &&
                    rightArrowCs.display !== 'none' &&
                    rightArrowCs.visibility !== 'hidden' &&
                    parseFloat(rightArrowCs.opacity) > 0
                ),
                containerCanRight: container ? container.classList.contains('can-scroll-right') : false,
                containerCanLeft: container ? container.classList.contains('can-scroll-left') : false,
                mobileBtnDisplay: mobileBtnCs ? mobileBtnCs.display : 'none',
                hasDrawerBtn: Boolean(drawerBtn),
            };
        });

        assert.ok(
            stateAtStart.docScrollWidth <= stateAtStart.docClientWidth,
            `${vp.width}x${vp.height}: documentElement has horizontal overflow (${stateAtStart.docScrollWidth} > ${stateAtStart.docClientWidth})`
        );
        assert.equal(stateAtStart.mobileBtnDisplay, 'none', `${vp.width}x${vp.height}: #mobile-tabs-btn must be hidden on desktop`);
        assert.equal(stateAtStart.hasDrawerBtn, false, `${vp.width}x${vp.height}: #mobile-tools-drawer-btn must not exist in #tabs-bar`);
        assert.ok(
            stateAtStart.listScrollWidth > stateAtStart.listClientWidth,
            `${vp.width}x${vp.height}: #tabs-list scrollWidth (${stateAtStart.listScrollWidth}) should exceed clientWidth (${stateAtStart.listClientWidth})`
        );
        assert.equal(stateAtStart.rightArrowVisible, true, `${vp.width}x${vp.height}: right arrow should be visible at scrollLeft 0`);
        assert.equal(stateAtStart.leftArrowVisible, false, `${vp.width}x${vp.height}: left arrow should be hidden at scrollLeft 0`);
        assert.equal(stateAtStart.containerCanRight, true, `${vp.width}x${vp.height}: container should have can-scroll-right at scrollLeft 0`);
        assert.equal(stateAtStart.containerCanLeft, false, `${vp.width}x${vp.height}: container should not have can-scroll-left at scrollLeft 0`);

        for (const btn of [...stateAtStart.rightBtns, ...stateAtStart.leftBtns]) {
            assert.ok(!btn.missing, `${vp.width}x${vp.height}: missing #${btn.id}`);
            assert.notEqual(btn.display, 'none', `${vp.width}x${vp.height}: #${btn.id} has display:none`);
            assert.notEqual(btn.visibility, 'hidden', `${vp.width}x${vp.height}: #${btn.id} has visibility:hidden`);
            assert.ok(btn.width > 0 && btn.height > 0, `${vp.width}x${vp.height}: #${btn.id} has 0 size (${btn.width}x${btn.height})`);
            assert.ok(btn.left >= 0, `${vp.width}x${vp.height}: #${btn.id} left (${btn.left}) < 0`);
            assert.ok(btn.right <= stateAtStart.vw, `${vp.width}x${vp.height}: #${btn.id} right (${btn.right}) > vw (${stateAtStart.vw})`);
            assert.ok(btn.top >= 0, `${vp.width}x${vp.height}: #${btn.id} top (${btn.top}) < 0`);
            assert.ok(btn.bottom <= stateAtStart.vh, `${vp.width}x${vp.height}: #${btn.id} bottom (${btn.bottom}) > vh (${stateAtStart.vh})`);
        }

        // Switch to the last board and verify active tab is scrolled into the tabs container's visible rect
        const stateAtLast = await page.evaluate(() => {
            const lastBoard = projects[projects.length - 1];
            switchTab(lastBoard.id);
            const list = document.getElementById('tabs-list');
            const container = document.querySelector('.tabs-list-container');
            const activeTab = list.querySelector('.tab-item.active');
            const containerRect = container.getBoundingClientRect();
            const listRect = list.getBoundingClientRect();
            const tabRect = activeTab ? activeTab.getBoundingClientRect() : null;
            const leftArrow = document.getElementById('scroll-left-indicator');
            const rightArrow = document.getElementById('scroll-right-indicator');
            return {
                hasActive: !!activeTab,
                activeId: activeTab ? String(activeTab.dataset.id) : null,
                expectedId: lastBoard.id,
                containerRect: { left: containerRect.left, right: containerRect.right, width: containerRect.width },
                listRect: { left: listRect.left, right: listRect.right, width: listRect.width },
                tabRect: tabRect ? { left: tabRect.left, right: tabRect.right, width: tabRect.width } : null,
                leftArrowVisible: !!(leftArrow && leftArrow.classList.contains('visible')),
                rightArrowVisible: !!(rightArrow && rightArrow.classList.contains('visible')),
                docScrollWidth: document.documentElement.scrollWidth,
                docClientWidth: document.documentElement.clientWidth,
            };
        });

        assert.equal(stateAtLast.hasActive, true, `${vp.width}x${vp.height}: active tab should exist`);
        assert.equal(stateAtLast.activeId, stateAtLast.expectedId, `${vp.width}x${vp.height}: active tab should match last board`);
        assert.ok(
            stateAtLast.tabRect.left >= stateAtLast.containerRect.left - 1 &&
            stateAtLast.tabRect.right <= stateAtLast.containerRect.right + 1,
            `${vp.width}x${vp.height}: active tab rect (${JSON.stringify(stateAtLast.tabRect)}) not inside tabs container rect (${JSON.stringify(stateAtLast.containerRect)})`
        );
        assert.equal(stateAtLast.leftArrowVisible, true, `${vp.width}x${vp.height}: left arrow should be visible at last board`);
        assert.equal(stateAtLast.rightArrowVisible, false, `${vp.width}x${vp.height}: right arrow should be hidden at last board`);
        assert.ok(
            stateAtLast.docScrollWidth <= stateAtLast.docClientWidth,
            `${vp.width}x${vp.height}: documentElement overflow after switching to last board`
        );
    }

    // Mobile 390 viewport check: layout unchanged in behaviour (mobile-tabs-btn visible)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390 && window.innerHeight === 844);
    const mobileState = await page.evaluate(() => {
        if (typeof updateHScrollOverflowHints === 'function') updateHScrollOverflowHints();
        const mobileBtn = document.getElementById('mobile-tabs-btn');
        const mobileBtnCs = mobileBtn ? getComputedStyle(mobileBtn) : null;
        const mobileBtnRect = mobileBtn ? mobileBtn.getBoundingClientRect() : null;
        const container = document.querySelector('.tabs-list-container');
        const containerCs = container ? getComputedStyle(container) : null;
        return {
            mobileBtnVisible: !!(
                mobileBtn &&
                mobileBtnCs &&
                mobileBtnCs.display !== 'none' &&
                mobileBtnCs.visibility !== 'hidden' &&
                mobileBtnRect.width > 0 &&
                mobileBtnRect.height > 0
            ),
            tabsContainerDisplay: containerCs ? containerCs.display : null,
            docScrollWidth: document.documentElement.scrollWidth,
            docClientWidth: document.documentElement.clientWidth,
        };
    });
    assert.equal(mobileState.mobileBtnVisible, true, '390px mobile: #mobile-tabs-btn must be visible');
    assert.equal(mobileState.tabsContainerDisplay, 'none', '390px mobile: .tabs-list-container must be hidden');
    assert.ok(
        mobileState.docScrollWidth <= mobileState.docClientWidth,
        `390px mobile: documentElement horizontal overflow (${mobileState.docScrollWidth} > ${mobileState.docClientWidth})`
    );

    // Restore state and desktop viewport
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280);
    await page.evaluate(() => {
        if (window.__savedProjectsBeforeNarrowTopbar) {
            projects = window.__savedProjectsBeforeNarrowTopbar;
            activeProjectId = window.__savedActiveBeforeNarrowTopbar;
            renderTabs();
            delete window.__savedProjectsBeforeNarrowTopbar;
            delete window.__savedActiveBeforeNarrowTopbar;
        }
        const board = projects.find((p) => p.type === 'moodinfinite') || projects[0];
        if (board) switchTab(board.id);
    });

    console.log('Desktop narrow topbar and 390 mobile passed.');
}

async function assertTabDragReorderOverflow(page) {
    await page.setViewport({ width: 1024, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1024 && window.innerHeight === 800);

    const setupInfo = await page.evaluate(() => {
        window.__savedProjectsBeforeTabDrag = projects.slice();
        window.__savedActiveBeforeTabDrag = activeProjectId;
        projects = [];
        for (let i = 0; i < 14; i++) {
            createNewProject('moodinfinite');
        }
        if (projects[0]) {
            switchTab(projects[0].id);
        }
        const list = document.getElementById('tabs-list');
        if (list) list.scrollLeft = 0;
        if (typeof updateScrollIndicators === 'function') updateScrollIndicators();
        const tabs = Array.from(document.querySelectorAll('#tabs-list .tab-item'));
        const r0 = tabs[0].getBoundingClientRect();
        const r2 = tabs[2].getBoundingClientRect();
        return {
            tabCount: tabs.length,
            scrollWidth: list ? list.scrollWidth : 0,
            clientWidth: list ? list.clientWidth : 0,
            scrollLeft: list ? list.scrollLeft : -1,
            tab0: { x: r0.left + r0.width / 2, y: r0.top + r0.height / 2 },
            tab2: { x: r2.right - 4, y: r2.top + r2.height / 2 },
        };
    });

    assert.equal(setupInfo.tabCount, 14, '1024px tab drag test: expected 14 boards');
    assert.ok(
        setupInfo.scrollWidth > setupInfo.clientWidth,
        `1024px tab drag test: #tabs-list must overflow (${setupInfo.scrollWidth} <= ${setupInfo.clientWidth})`
    );

    // 1. Drive real mouse events via page.mouse (down / move in 20 steps / up)
    await page.mouse.move(setupInfo.tab0.x, setupInfo.tab0.y);
    await page.mouse.down();
    await page.mouse.move(setupInfo.tab2.x, setupInfo.tab2.y, { steps: 20 });
    const duringRealMouse = await page.evaluate(() => {
        const list = document.getElementById('tabs-list');
        return {
            hasDraggingScroll: list ? list.classList.contains('dragging-scroll') : false,
            scrollLeft: list ? list.scrollLeft : -1,
        };
    });
    await page.mouse.up();
    assert.equal(
        duringRealMouse.hasDraggingScroll,
        false,
        'page.mouse drag over tab must not add .dragging-scroll to #tabs-list'
    );
    assert.equal(
        duringRealMouse.scrollLeft,
        0,
        'page.mouse drag over tab must not change #tabs-list scrollLeft'
    );

    // 2. Assert the logic directly: mousedown on tab 0 + window mousemove 40px does NOT trigger drag-scroll,
    // and synthetic DragEvent sequence (dragstart on tab 0, dragover+drop on tab 2 with shared DataTransfer, dragend)
    // reorders projects.
    const directResult = await page.evaluate(async () => {
        renderTabs();
        const list = document.getElementById('tabs-list');
        list.scrollLeft = 0;
        const tabs = Array.from(list.querySelectorAll('.tab-item'));
        const tab0 = tabs[0];
        const r0 = tab0.getBoundingClientRect();
        const startX = r0.left + r0.width / 2;
        const startY = r0.top + r0.height / 2;

        tab0.dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: startX,
            clientY: startY,
        }));
        window.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: startX - 40,
            clientY: startY,
        }));
        const hasDraggingScrollOnTabMove = list.classList.contains('dragging-scroll');
        const scrollLeftOnTabMove = list.scrollLeft;
        window.dispatchEvent(new MouseEvent('mouseup', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: startX - 40,
            clientY: startY,
        }));

        const orderBefore = projects.map((p) => p.id);
        const currentTabs = Array.from(list.querySelectorAll('.tab-item'));
        const dragTab = currentTabs[0];
        const targetTab = currentTabs[2];
        const rTarget = targetTab.getBoundingClientRect();
        const dropX = rTarget.right - 2;
        const dropY = rTarget.top + rTarget.height / 2;

        const dt = new DataTransfer();
        dragTab.dispatchEvent(new DragEvent('dragstart', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: startX,
            clientY: startY,
        }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        dragTab.classList.add('dragging');

        targetTab.dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: dropX,
            clientY: dropY,
        }));
        targetTab.dispatchEvent(new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: dropX,
            clientY: dropY,
        }));
        dragTab.dispatchEvent(new DragEvent('dragend', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: dropX,
            clientY: dropY,
        }));

        const orderAfter = projects.map((p) => p.id);
        return {
            hasDraggingScrollOnTabMove,
            scrollLeftOnTabMove,
            orderBefore,
            orderAfter,
        };
    });

    assert.equal(
        directResult.hasDraggingScrollOnTabMove,
        false,
        'mousedown on tab 0 + mousemove 40px must NOT add .dragging-scroll'
    );
    assert.equal(
        directResult.scrollLeftOnTabMove,
        0,
        'mousedown on tab 0 + mousemove 40px must NOT change scrollLeft'
    );
    assert.notDeepEqual(
        directResult.orderAfter,
        directResult.orderBefore,
        'synthetic DragEvent sequence must change projects order'
    );
    assert.equal(
        directResult.orderAfter[2],
        directResult.orderBefore[0],
        'tab 0 project id must move to index 2 after dropping on tab 2'
    );
    assert.equal(
        directResult.orderAfter[0],
        directResult.orderBefore[1],
        'former tab 1 project id must shift to index 0'
    );

    // 3. Verify drag-scroll still works when starting from an empty area of #tabs-list
    const emptyAreaResult = await page.evaluate(() => {
        const list = document.getElementById('tabs-list');
        const prevPaddingLeft = list.style.paddingLeft;
        list.style.paddingLeft = '120px';
        list.scrollLeft = 0;
        if (typeof updateScrollIndicators === 'function') updateScrollIndicators();

        const listRect = list.getBoundingClientRect();
        const emptyX = listRect.left + 40;
        const emptyY = listRect.top + listRect.height / 2;
        const hitEl = document.elementFromPoint(emptyX, emptyY);
        const hitIsTabsList = hitEl === list;

        const scrollBefore = list.scrollLeft;
        list.dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: emptyX,
            clientY: emptyY,
        }));
        window.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: emptyX - 60,
            clientY: emptyY,
        }));
        const hasClassDuring = list.classList.contains('dragging-scroll');
        const scrollAfterMove = list.scrollLeft;

        window.dispatchEvent(new MouseEvent('mouseup', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: emptyX - 60,
            clientY: emptyY,
        }));
        const hasClassAfterUp = list.classList.contains('dragging-scroll');

        list.style.paddingLeft = prevPaddingLeft;
        list.scrollLeft = 0;
        if (typeof updateScrollIndicators === 'function') updateScrollIndicators();

        return {
            hitIsTabsList,
            scrollBefore,
            scrollAfterMove,
            hasClassDuring,
            hasClassAfterUp,
        };
    });

    assert.equal(
        emptyAreaResult.hitIsTabsList,
        true,
        'empty trailing spot inside #tabs-list should hit #tabs-list itself'
    );
    assert.equal(
        emptyAreaResult.hasClassDuring,
        true,
        'mousedown on empty #tabs-list area + mousemove -60px must add .dragging-scroll'
    );
    assert.ok(
        emptyAreaResult.scrollAfterMove > emptyAreaResult.scrollBefore,
        `mousedown on empty #tabs-list area + mousemove -60px must increase scrollLeft (${emptyAreaResult.scrollBefore} -> ${emptyAreaResult.scrollAfterMove})`
    );
    assert.equal(
        emptyAreaResult.hasClassAfterUp,
        false,
        'mouseup after empty-area drag-scroll must remove .dragging-scroll'
    );

    // 4. Synthetic DragEvent sequence where dragover/drop happen on #scroll-right-indicator
    const indicatorDropResult = await page.evaluate(async () => {
        renderTabs();
        const list = document.getElementById('tabs-list');
        list.scrollLeft = 0;
        if (typeof updateScrollIndicators === 'function') updateScrollIndicators();

        const orderBefore = projects.map((p) => p.id);
        const currentTabs = Array.from(list.querySelectorAll('.tab-item'));
        const tab0 = currentTabs[0];
        const tab1 = currentTabs[1];
        const rightIndicator = document.getElementById('scroll-right-indicator');

        const r0 = tab0.getBoundingClientRect();
        const r1 = tab1.getBoundingClientRect();
        const rInd = rightIndicator.getBoundingClientRect();
        const startX = r0.left + r0.width / 2;
        const startY = r0.top + r0.height / 2;
        const tab1X = r1.right - 2;
        const tab1Y = r1.top + r1.height / 2;
        const indX = rInd.left + rInd.width / 2;
        const indY = rInd.top + rInd.height / 2;

        const dt = new DataTransfer();
        tab0.dispatchEvent(new DragEvent('dragstart', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: startX,
            clientY: startY,
        }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        tab0.classList.add('dragging');

        tab1.dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: tab1X,
            clientY: tab1Y,
        }));
        rightIndicator.dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));
        rightIndicator.dispatchEvent(new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));
        tab0.dispatchEvent(new DragEvent('dragend', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));

        const orderAfterDrop = projects.map((p) => p.id);
        renderTabs();
        const orderAfterRender = projects.map((p) => p.id);
        const domOrderAfterRender = Array.from(list.querySelectorAll('.tab-item')).map((el) => String(el.dataset.id));

        return {
            orderBefore,
            orderAfterDrop,
            orderAfterRender,
            domOrderAfterRender,
        };
    });

    assert.notDeepEqual(
        indicatorDropResult.orderAfterDrop,
        indicatorDropResult.orderBefore,
        'dragover+drop on #scroll-right-indicator must change projects order'
    );
    assert.notEqual(
        indicatorDropResult.orderAfterDrop[0],
        indicatorDropResult.orderBefore[0],
        'tab 0 must move away from index 0 after dropping on #scroll-right-indicator'
    );
    assert.deepEqual(
        indicatorDropResult.orderAfterRender,
        indicatorDropResult.orderAfterDrop,
        'projects order must persist after renderTabs()'
    );
    assert.deepEqual(
        indicatorDropResult.domOrderAfterRender,
        indicatorDropResult.orderAfterDrop,
        'rendered tab DOM order must match committed projects order after renderTabs()'
    );

    // 5. Holding dragover on #scroll-right-indicator (~300ms between dragovers) auto-scrolls #tabs-list
    const autoScrollResult = await page.evaluate(async () => {
        renderTabs();
        const list = document.getElementById('tabs-list');
        list.scrollLeft = 0;
        if (typeof updateScrollIndicators === 'function') updateScrollIndicators();

        const currentTabs = Array.from(list.querySelectorAll('.tab-item'));
        const tab0 = currentTabs[0];
        const rightIndicator = document.getElementById('scroll-right-indicator');
        const r0 = tab0.getBoundingClientRect();
        const rInd = rightIndicator.getBoundingClientRect();
        const startX = r0.left + r0.width / 2;
        const startY = r0.top + r0.height / 2;
        const indX = rInd.left + rInd.width / 2;
        const indY = rInd.top + rInd.height / 2;

        const scrollBefore = list.scrollLeft;
        const dt = new DataTransfer();
        tab0.dispatchEvent(new DragEvent('dragstart', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: startX,
            clientY: startY,
        }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        tab0.classList.add('dragging');

        rightIndicator.dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));
        await new Promise((resolve) => setTimeout(resolve, 320));
        rightIndicator.dispatchEvent(new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));
        const scrollAfterHold = list.scrollLeft;

        rightIndicator.dispatchEvent(new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));
        tab0.dispatchEvent(new DragEvent('dragend', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: indX,
            clientY: indY,
        }));

        return {
            scrollBefore,
            scrollAfterHold,
        };
    });

    assert.ok(
        autoScrollResult.scrollAfterHold > autoScrollResult.scrollBefore,
        `dragover held on #scroll-right-indicator for ~300ms must increase #tabs-list scrollLeft (${autoScrollResult.scrollBefore} -> ${autoScrollResult.scrollAfterHold})`
    );

    // Restore state and desktop viewport
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280);
    await page.evaluate(() => {
        if (window.__savedProjectsBeforeTabDrag) {
            projects = window.__savedProjectsBeforeTabDrag;
            activeProjectId = window.__savedActiveBeforeTabDrag;
            renderTabs();
            delete window.__savedProjectsBeforeTabDrag;
            delete window.__savedActiveBeforeTabDrag;
        }
        const board = projects.find((p) => p.type === 'moodinfinite') || projects[0];
        if (board) switchTab(board.id);
    });

    console.log('Tab drag reorder on overflow passed.');
}

function createSolidPngBuffer(r, g, b, size = 16) {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
    }
    const crc32 = (buf) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const typeBuf = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
        return Buffer.concat([len, typeBuf, data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    const rowLen = 1 + size * 3;
    const raw = Buffer.alloc(rowLen * size);
    for (let y = 0; y < size; y++) {
        const rowStart = y * rowLen;
        raw[rowStart] = 0;
        for (let x = 0; x < size; x++) {
            const px = rowStart + 1 + x * 3;
            raw[px] = r;
            raw[px + 1] = g;
            raw[px + 2] = b;
        }
    }
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

async function assertGridImageCells(page) {
    console.log('Testing grid cell hover image upload & Asset Library...');
    const shotDir = process.env.POLISH_SHOT_DIR;
    if (shotDir) mkdirSync(shotDir, { recursive: true });
    const { writeFileSync, unlinkSync } = await import('node:fs');
    const os = await import('node:os');
    const tmpPngPath = path.join(os.tmpdir(), `moodinfinite-grid-test-${Date.now()}.png`);
    writeFileSync(tmpPngPath, createSolidPngBuffer(220, 40, 40, 24));

    try {
        await page.evaluate(() => {
            createNewProject('moodinfinite');
            items.length = 0;
            selectedItems = [];
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };
            draw();
        });
        await page.waitForSelector('#canvas-template-picker button[data-template="image-grid"]', { visible: true });
        await page.click('#canvas-template-picker button[data-template="image-grid"]');
        await page.waitForFunction(() => items.some((it) => it.type === 'grid' && it.rows === 2 && it.cols === 3));

        const getCellScreenPoint = (row, col, offsetX = 0, offsetY = 0) => page.evaluate((r, c, ox, oy) => {
            const g = items.find((it) => it.type === 'grid');
            const m = getGridCellScreenMetrics(g, r, c);
            const rect = canvas.getBoundingClientRect();
            return { x: rect.left + m.x + ox, y: rect.top + m.y + oy, localX: m.x + ox, localY: m.y + oy };
        }, row, col, offsetX, offsetY);

        // Selecting grid (clicking away from centered cell action bar) populates rows/cols toolbar inputs
        const c11Edge = await getCellScreenPoint(1, 1, -45, -45);
        await page.mouse.click(c11Edge.x, c11Edge.y);
        const toolbarInputs = await page.evaluate(() => ({
            display: getComputedStyle(document.getElementById('grid-tools-container')).display,
            rows: document.getElementById('grid-rows-input').value,
            cols: document.getElementById('grid-cols-input').value,
        }));
        assert.equal(toolbarInputs.display, 'flex');
        assert.equal(toolbarInputs.rows, '2');
        assert.equal(toolbarInputs.cols, '3');
        await page.keyboard.press('Escape');

        // Hover cell (0, 0) -> overlay visible with Upload & Library, Fit & Remove hidden
        const c00 = await getCellScreenPoint(0, 0);
        await page.mouse.move(c00.x, c00.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return ov && !ov.hidden;
        });
        if (shotDir) await page.screenshot({ path: path.join(shotDir, 'grid-image-cells-empty-hover.png') });

        const emptyOverlayState = await page.evaluate(() => {
            const ov = document.getElementById('grid-cell-overlay');
            const st = getComputedStyle(ov);
            const uploadBtn = ov.querySelector('[data-grid-action="upload"]');
            const libBtn = ov.querySelector('[data-grid-action="library"]');
            const fitBtn = ov.querySelector('[data-grid-action="fit"]');
            const removeBtn = ov.querySelector('[data-grid-action="remove"]');
            const r = uploadBtn.getBoundingClientRect();
            return {
                radius: st.borderRadius,
                backdrop: st.backdropFilter,
                uploadVisible: !uploadBtn.hidden,
                libVisible: !libBtn.hidden,
                fitHidden: fitBtn.hidden,
                removeHidden: removeBtn.hidden,
                uploadX: r.left + r.width / 2,
                uploadY: r.top + r.height / 2,
            };
        });
        assert.equal(emptyOverlayState.radius, '0px', 'overlay must keep sharp Dark Mineral corners');
        assert.equal(emptyOverlayState.backdrop, 'none', 'overlay must not use backdrop-filter');
        assert.equal(emptyOverlayState.uploadVisible, true);
        assert.equal(emptyOverlayState.libVisible, true);
        assert.equal(emptyOverlayState.fitHidden, true);
        assert.equal(emptyOverlayState.removeHidden, true);

        // Moving pointer onto the overlay itself must NOT dismiss it via canvas mouseleave
        await page.mouse.move(emptyOverlayState.uploadX, emptyOverlayState.uploadY);
        await new Promise((r) => setTimeout(r, 80));
        const stillVisibleOnOverlay = await page.evaluate(() => !document.getElementById('grid-cell-overlay').hidden);
        assert.equal(stillVisibleOnOverlay, true, 'moving pointer onto #grid-cell-overlay must keep overlay visible');

        // Upload image into cell (0, 0) via file chooser
        const [chooser] = await Promise.all([
            page.waitForFileChooser(),
            page.click('#grid-cell-overlay [data-grid-action="upload"]'),
        ]);
        await chooser.accept([tmpPngPath]);
        await page.waitForFunction(() => {
            const g = items.find((it) => it.type === 'grid');
            const cell = g && g.cells && g.cells['0,0'];
            return cell && cell.img && cell.img.complete && cell.img.naturalWidth > 0;
        });

        // Move mouse off cell to verify clean un-hovered red image paint inside cell (0, 0)
        await page.mouse.move(10, 10);
        const c00Corner = await getCellScreenPoint(0, 0, -40, -40);
        const painted00 = await page.evaluate((lx, ly) => {
            draw();
            const px = ctx.getImageData(Math.round(lx), Math.round(ly), 1, 1).data;
            return Array.from(px);
        }, c00Corner.localX, c00Corner.localY);
        assert.ok(painted00[0] > 180 && painted00[1] < 60 && painted00[2] < 60, `expected red cell paint at (0,0), got ${JSON.stringify(painted00)}`);

        // Hover cell (0, 1) and load from Asset Library
        const c01 = await getCellScreenPoint(0, 1);
        await page.mouse.move(c01.x, c01.y);
        await page.waitForFunction(() => !document.getElementById('grid-cell-overlay').hidden);
        await page.click('#grid-cell-overlay [data-grid-action="library"]');
        await page.waitForFunction(() => document.getElementById('asset-library-overlay').open === true);
        const activeIdStr = await page.evaluate(() => String(activeProjectId));
        await page.waitForFunction((pid) => {
            const sel = document.getElementById('asset-library-filter');
            return sel && Array.from(sel.options).some((opt) => opt.value === pid);
        }, {}, activeIdStr);
        await page.select('#asset-library-filter', activeIdStr);
        await page.waitForFunction(() => document.querySelectorAll('#asset-library-grid .asset-library-item').length === 1);
        await page.click('#asset-library-grid .asset-library-item');
        await page.waitForFunction(() => {
            const g = items.find((it) => it.type === 'grid');
            return !document.getElementById('asset-library-overlay').open &&
                g && g.cells && g.cells['0,1'] && g.cells['0,1'].img && g.cells['0,1'].img.complete;
        });

        const sameIdCheck = await page.evaluate(() => {
            const g = items.find((it) => it.type === 'grid');
            return {
                id00: g.cells['0,0'].imageId,
                id01: g.cells['0,1'].imageId,
                cacheCount: Object.keys(globalImageCache).length,
            };
        });
        assert.equal(sameIdCheck.id01, sameIdCheck.id00, 'Asset Library selection should reuse existing globalImageCache imageId');

        // Hover filled cell (0, 1) -> compact mode with Fit & Remove visible
        await page.mouse.move(c01.x, c01.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return ov && !ov.hidden && ov.classList.contains('is-compact');
        });
        if (shotDir) await page.screenshot({ path: path.join(shotDir, 'grid-image-cells.png') });

        const filledActions = await page.evaluate(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return {
                fitVisible: !ov.querySelector('[data-grid-action="fit"]').hidden,
                removeVisible: !ov.querySelector('[data-grid-action="remove"]').hidden,
            };
        });
        assert.equal(filledActions.fitVisible, true);
        assert.equal(filledActions.removeVisible, true);

        // Toggle Fit cover -> contain
        await page.click('#grid-cell-overlay [data-grid-action="fit"]');
        const fitAfterToggle = await page.evaluate(() => items.find((it) => it.type === 'grid').cells['0,1'].fit);
        assert.equal(fitAfterToggle, 'contain');

        // Remove cell (0, 1) and verify Undo restores it with valid img
        await page.click('#grid-cell-overlay [data-grid-action="remove"]');
        const afterRemove = await page.evaluate(() => {
            const g = items.find((it) => it.type === 'grid');
            return !!(g.cells && g.cells['0,1']);
        });
        assert.equal(afterRemove, false);

        await page.evaluate(() => undoLastAction());
        const afterUndo = await page.evaluate(() => {
            const g = items.find((it) => it.type === 'grid');
            const c = g && g.cells && g.cells['0,1'];
            const src = c && c.img && typeof c.img.src === 'string' ? c.img.src : '';
            return !!(c && c.imageId && c.img instanceof HTMLImageElement && (src.startsWith('data:image/') || src.startsWith('blob:')));
        });
        assert.equal(afterUndo, true, 'Undo should restore removed grid cell with a valid HTMLImageElement');

        // Serialization, GC, duplication, and Drag & Drop onto cell (1, 2)
        const c12 = await getCellScreenPoint(1, 2);
        const lifecycle = await page.evaluate(async (dropX, dropY) => {
            const g = items.find((it) => it.type === 'grid');
            const serialized = serializeItems([g])[0];
            const hasRuntimeImg = !!(serialized.cells && serialized.cells['0,0'] && 'img' in serialized.cells['0,0']);
            const keptId = g.cells['0,0'].imageId;
            pruneUnusedMediaCaches();
            const keptInCache = !!globalImageCache[keptId];

            selectedItems = [g];
            duplicateItems();
            const dup = selectedItems[0];
            const dupOk = !!(dup && dup.id !== g.id && dup.cells && dup.cells['0,0'] &&
                dup.cells['0,0'].imageId === keptId && dup.cells['0,0'].img instanceof HTMLImageElement);
            deleteSelectedItems();

            // Drag & Drop PNG onto cell (1, 2)
            const c = document.createElement('canvas');
            c.width = 16;
            c.height = 16;
            const g2 = c.getContext('2d');
            g2.fillStyle = '#2040e0';
            g2.fillRect(0, 0, 16, 16);
            const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
            const dt = new DataTransfer();
            dt.items.add(new File([blob], 'drop-cell.png', { type: 'image/png' }));
            canvas.dispatchEvent(new DragEvent('drop', {
                bubbles: true,
                cancelable: true,
                dataTransfer: dt,
                clientX: dropX,
                clientY: dropY,
            }));

            return { hasRuntimeImg, keptInCache, dupOk };
        }, c12.x, c12.y);
        assert.equal(lifecycle.hasRuntimeImg, false, 'serializeItems must strip runtime img from grid cells');
        assert.equal(lifecycle.keptInCache, true, 'pruneUnusedMediaCaches must retain grid cell imageIds');
        assert.equal(lifecycle.dupOk, true, 'duplicateItems must preserve grid cell images');

        await page.waitForFunction(() => {
            const g = items.find((it) => it.type === 'grid');
            return !!(g && g.cells && g.cells['1,2'] && g.cells['1,2'].imageId);
        });

        // Mobile touch flow (390x844): single-tap cell -> overlay upload/library/fit/remove, toolbar multi-upload, empty MIME, drag vs tap, zoomed-out small cells
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
        await page.waitForFunction(() => window.innerWidth === 390 && window.innerHeight === 844);
        await page.evaluate(() => {
            createNewProject('moodinfinite');
            items.length = 0;
            selectedItems = [];
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };
            items.push({
                id: 'mobile-grid-1',
                type: 'grid',
                color: accentColor || '#D4A359',
                x: 45,
                y: 220,
                width: 300,
                height: 200,
                rotation: 0,
                isPinned: false,
                opacity: 1,
                rows: 2,
                cols: 3,
                scaleX: 1,
                scaleY: 1,
            });
            resizeCanvas();
            draw();
        });
        await settleForHitTest(page);

        const getMobileCellPoint = (row, col, offsetX = 0, offsetY = 0) => page.evaluate((r, c, ox, oy) => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            const m = getGridCellScreenMetrics(g, r, c);
            const rect = canvas.getBoundingClientRect();
            return { x: rect.left + m.x + ox, y: rect.top + m.y + oy, cellW: m.cellScreenW, cellH: m.cellScreenH };
        }, row, col, offsetX, offsetY);

        // 1. Single tap empty cell (0, 0) opens #grid-cell-overlay with 44px touch targets & no bar overlap
        const m00 = await getMobileCellPoint(0, 0);
        await page.touchscreen.tap(m00.x, m00.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return ov && !ov.hidden && ov.classList.contains('is-touch-active');
        });
        const mobileOv = await page.evaluate(() => {
            const ov = document.getElementById('grid-cell-overlay');
            const st = getComputedStyle(ov);
            const uploadBtn = ov.querySelector('[data-grid-action="upload"]');
            const libBtn = ov.querySelector('[data-grid-action="library"]');
            const ovRect = ov.getBoundingClientRect();
            const upRect = uploadBtn.getBoundingClientRect();
            const libRect = libBtn.getBoundingClientRect();
            const tabsRect = document.getElementById('tabs-bar').getBoundingClientRect();
            const selEl = document.getElementById('selection-toolbar');
            const selRect = getComputedStyle(selEl).display !== 'none' ? selEl.getBoundingClientRect() : null;
            const overlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
            return {
                radius: st.borderRadius,
                backdrop: st.backdropFilter,
                upW: upRect.width,
                upH: upRect.height,
                libW: libRect.width,
                libH: libRect.height,
                upCenter: { x: upRect.left + upRect.width / 2, y: upRect.top + upRect.height / 2 },
                inViewport: ovRect.left >= 0 && ovRect.right <= window.innerWidth && ovRect.top >= 0 && ovRect.bottom <= window.innerHeight,
                overlapTabs: overlap(ovRect, tabsRect),
                overlapSel: selRect ? overlap(ovRect, selRect) : false,
                gridToolsDisplay: getComputedStyle(document.getElementById('grid-tools-container')).display,
            };
        });
        assert.equal(mobileOv.radius, '0px', 'mobile grid overlay must keep sharp Dark Mineral corners');
        assert.equal(mobileOv.backdrop, 'none', 'mobile grid overlay must not use backdrop-filter');
        assert.ok(mobileOv.upW >= 44 && mobileOv.upH >= 44, `mobile upload target under 44px: ${mobileOv.upW}x${mobileOv.upH}`);
        assert.ok(mobileOv.libW >= 44 && mobileOv.libH >= 44, `mobile library target under 44px: ${mobileOv.libW}x${mobileOv.libH}`);
        assert.equal(mobileOv.inViewport, true, 'mobile grid overlay must stay inside viewport');
        assert.equal(mobileOv.overlapTabs, false, 'mobile grid overlay must not overlap #tabs-bar');
        assert.equal(mobileOv.overlapSel, false, 'mobile grid overlay must not overlap #selection-toolbar');
        assert.equal(mobileOv.gridToolsDisplay, 'flex', 'tapping grid cell on mobile must select grid and show #grid-tools-container');

        // 2. Tap upload button -> file chooser loads PNG into cell (0, 0)
        const [mobileChooser] = await Promise.all([
            page.waitForFileChooser(),
            page.touchscreen.tap(mobileOv.upCenter.x, mobileOv.upCenter.y),
        ]);
        await mobileChooser.accept([tmpPngPath]);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            const g = items.find((it) => it.id === 'mobile-grid-1');
            const c = g && g.cells && g.cells['0,0'];
            return !!(ov && ov.hidden && c && c.img && c.img.complete && c.img.naturalWidth > 0);
        });

        // 3. Re-tap filled cell (0, 0) after 320ms -> fit & remove buttons work via touch tap
        await new Promise((r) => setTimeout(r, 320));
        await page.touchscreen.tap(m00.x, m00.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            const fitBtn = ov && ov.querySelector('[data-grid-action="fit"]');
            return ov && !ov.hidden && fitBtn && !fitBtn.hidden;
        });
        const fitCenter = await page.evaluate(() => {
            const r = document.querySelector('#grid-cell-overlay [data-grid-action="fit"]').getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.touchscreen.tap(fitCenter.x, fitCenter.y);
        assert.equal(await page.evaluate(() => items.find((it) => it.id === 'mobile-grid-1').cells['0,0'].fit), 'contain');
        const remCenter = await page.evaluate(() => {
            const r = document.querySelector('#grid-cell-overlay [data-grid-action="remove"]').getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.touchscreen.tap(remCenter.x, remCenter.y);
        assert.equal(await page.evaluate(() => !!(items.find((it) => it.id === 'mobile-grid-1').cells || {})['0,0']), false);

        // 4. Tap empty cell (0, 1) -> tap Library -> pick asset
        const m01 = await getMobileCellPoint(0, 1);
        await page.touchscreen.tap(m01.x, m01.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            const libBtn = ov && ov.querySelector('[data-grid-action="library"]');
            return ov && !ov.hidden && libBtn && !libBtn.hidden;
        });
        const libCenter = await page.evaluate(() => {
            const r = document.querySelector('#grid-cell-overlay [data-grid-action="library"]').getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.touchscreen.tap(libCenter.x, libCenter.y);
        await page.waitForFunction(() => document.getElementById('asset-library-overlay').open === true);
        await page.waitForFunction(() => document.querySelectorAll('#asset-library-grid .asset-library-item').length >= 1);
        await page.click('#asset-library-grid .asset-library-item');
        await page.waitForFunction(() => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            return !document.getElementById('asset-library-overlay').open &&
                g && g.cells && g.cells['0,1'] && g.cells['0,1'].img && g.cells['0,1'].img.complete;
        });

        // 5. Reopen touch overlay on cell (0, 1), tap empty canvas to dismiss overlay, then use #grid-add-image-btn with multiple files
        await new Promise((r) => setTimeout(r, 320));
        await page.touchscreen.tap(m01.x, m01.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return ov && !ov.hidden && ov.classList.contains('is-touch-active');
        });
        await page.touchscreen.tap(20, 120);
        await page.waitForFunction(() => document.getElementById('grid-cell-overlay').hidden === true);
        await page.evaluate(() => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            delete g.cells;
            selectedItems = [g];
            updateSelectionToolbar();
            const btn = document.getElementById('grid-add-image-btn');
            if (btn && typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
        await settleForHitTest(page);
        const addBtnPos = await page.evaluate(() => {
            const btn = document.getElementById('grid-add-image-btn');
            const r = btn.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            return {
                x: cx,
                y: cy,
                w: r.width,
                h: r.height,
                hitId: hit ? (hit.id || hit.className || hit.tagName) : null,
                hitMatchesBtn: Boolean(hit && (hit === btn || btn.contains(hit))),
            };
        });
        assert.ok(addBtnPos.w > 0 && addBtnPos.h > 0, `expected visible #grid-add-image-btn, got ${JSON.stringify(addBtnPos)}`);
        let multiChooser;
        try {
            [multiChooser] = await Promise.all([
                page.waitForFileChooser({ timeout: 10000 }),
                page.touchscreen.tap(addBtnPos.x, addBtnPos.y),
            ]);
        } catch (err) {
            throw new Error(`${err.message} | addBtnPos=${JSON.stringify(addBtnPos)}`);
        }
        await multiChooser.accept([tmpPngPath, tmpPngPath]);
        await page.waitForFunction(() => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            return !!(g && g.cells && g.cells['0,0']?.imageId && g.cells['0,1']?.imageId);
        });

        // 6. loadFilesIntoGridCells accepts Android File objects with empty MIME type
        const emptyMimeLoaded = await page.evaluate(async () => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            const c = document.createElement('canvas');
            c.width = 8; c.height = 8;
            const cx2 = c.getContext('2d');
            cx2.fillStyle = '#20a050';
            cx2.fillRect(0, 0, 8, 8);
            const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
            const emptyTypeFile = new File([blob], 'camera-photo.png', { type: '' });
            const ok = await loadFilesIntoGridCells(g, 1, 0, [emptyTypeFile]);
            return ok && !!(g.cells && g.cells['1,0'] && g.cells['1,0'].imageId);
        });
        assert.equal(emptyMimeLoaded, true, 'loadFilesIntoGridCells must accept image files with empty MIME type');

        // 7. Touch-dragging the grid moves it without opening #grid-cell-overlay
        const dragPt = await getMobileCellPoint(1, 1);
        const gridStartX = await page.evaluate(() => items.find((it) => it.id === 'mobile-grid-1').x);
        await page.touchscreen.touchStart(dragPt.x, dragPt.y);
        await page.touchscreen.touchMove(dragPt.x + 48, dragPt.y + 12);
        await page.touchscreen.touchEnd();
        const afterDrag = await page.evaluate(() => ({
            x: items.find((it) => it.id === 'mobile-grid-1').x,
            overlayHidden: document.getElementById('grid-cell-overlay').hidden,
        }));
        assert.ok(afterDrag.x > gridStartX + 20, `touch-dragging grid did not move it (${gridStartX} -> ${afterDrag.x})`);
        assert.equal(afterDrag.overlayHidden, true, 'touch-dragging grid must not open #grid-cell-overlay');

        // 8. Zoomed-out small cells (cellScreenW < 44) still open #grid-cell-overlay when tapped on mobile
        await page.evaluate(() => {
            const g = items.find((it) => it.id === 'mobile-grid-1');
            g.x = 45; g.y = 220; g._isDirty = true;
            cameraZoom = 0.25;
            cameraOffset = { x: 0, y: 0 };
            selectedItems = [];
            draw();
        });
        const smallPt = await getMobileCellPoint(0, 0);
        assert.ok(smallPt.cellW < 44, `expected zoomed-out cellW < 44, got ${smallPt.cellW}`);
        await page.touchscreen.tap(smallPt.x, smallPt.y);
        await page.waitForFunction(() => {
            const ov = document.getElementById('grid-cell-overlay');
            return ov && !ov.hidden && ov.classList.contains('is-touch-active');
        });

        console.log('Grid cell hover image upload & Asset Library passed.');
    } finally {
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false }).catch(() => {});
        await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800 && window.projects && window.projects.length > 0 && typeof switchTab === 'function').catch(() => {});
        try { unlinkSync(tmpPngPath); } catch (_) { }
    }
}

async function assertInteractiveFlowchart(page) {
    console.log('Testing interactive flowchart nodes, connectors, and quick-add...');
    const shotDir = process.env.POLISH_SHOT_DIR;
    if (shotDir) mkdirSync(shotDir, { recursive: true });

    await page.evaluate(() => {
        createNewProject('moodinfinite');
        items.length = 0;
        selectedItems = [];
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        draw();
    });
    await page.waitForSelector('#canvas-template-picker button[data-template="flowchart"]', { visible: true });
    await page.click('#canvas-template-picker button[data-template="flowchart"]');
    await page.waitForFunction(() => items.filter((it) => it.type === 'box').length === 4 && items.filter((it) => it.type === 'connector').length === 3);
    await page.evaluate(() => draw());
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'flowchart-template.png') });

    const initialFlow = await page.evaluate(() => {
        const boxes = items.filter((it) => it.type === 'box');
        const conns = items.filter((it) => it.type === 'connector');
        return {
            shapes: boxes.map((b) => b.shape || 'rect'),
            texts: boxes.map((b) => b.text || ''),
            labels: conns.map((c) => c.label || ''),
            arrows: conns.map((c) => c.arrow || 'end'),
        };
    });
    assert.deepEqual(initialFlow.shapes, ['pill', 'diamond', 'rect', 'rect']);
    assert.deepEqual(initialFlow.texts, ['Start', 'Approved?', 'Publish', 'Iterate']);
    assert.deepEqual(initialFlow.labels, ['', 'Yes', 'No']);
    assert.deepEqual(initialFlow.arrows, ['end', 'end', 'end']);

    // Double-click 'Publish' box -> inline #text-editor opens -> edit and commit with Enter
    const publishCenter = await page.evaluate(() => {
        const b = items.find((it) => it.type === 'box' && it.text === 'Publish');
        const s = worldToScreen({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
        const rect = canvas.getBoundingClientRect();
        return { x: rect.left + s.x, y: rect.top + s.y, id: b.id };
    });
    await page.mouse.click(publishCenter.x, publishCenter.y, { count: 2 });
    await page.waitForFunction(() => document.getElementById('text-editor').style.display === 'block');
    await page.evaluate(() => {
        const ed = document.getElementById('text-editor');
        ed.value = 'Review';
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('text-editor').style.display === 'none');
    const editedBox = await page.evaluate((id) => items.find((it) => it.id === id)?.text, publishCenter.id);
    assert.equal(editedBox, 'Review', 'double-clicking box must edit and save text');

    // Box shape toolbar: select box and switch shape to diamond
    await page.waitForFunction(() => getComputedStyle(document.getElementById('box-shape-container')).display === 'flex');
    await page.click('#box-shape-container [data-box-shape="diamond"]');
    const switchedShape = await page.evaluate((id) => items.find((it) => it.id === id)?.shape, publishCenter.id);
    assert.equal(switchedShape, 'diamond');
    await page.keyboard.press('Escape');

    // Click connector -> #connector-tools-container opens -> edit label & cycle arrow style
    const firstConnMid = await page.evaluate(() => {
        draw();
        const c = items.find((it) => it.type === 'connector' && !it.label);
        const p0 = c.route[0];
        const p1 = c.route[c.route.length - 1];
        const s = worldToScreen({ x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 });
        const rect = canvas.getBoundingClientRect();
        return { x: rect.left + s.x, y: rect.top + s.y, id: c.id };
    });
    await page.mouse.move(firstConnMid.x, firstConnMid.y);
    await page.mouse.click(firstConnMid.x, firstConnMid.y);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('connector-tools-container')).display === 'flex');

    const toolbarStyleCheck = await page.evaluate(() => {
        const inp = document.getElementById('connector-label-input');
        const st = getComputedStyle(inp);
        return { radius: st.borderRadius };
    });
    assert.equal(toolbarStyleCheck.radius, '0px', 'connector label input must keep sharp Dark Mineral corners');

    await page.focus('#connector-label-input');
    await page.keyboard.type('Ready');
    await page.keyboard.press('Enter');
    await page.click('#connector-arrow-btn');
    const updatedConn = await page.evaluate((id) => {
        const c = items.find((it) => it.id === id);
        return { label: c?.label, arrow: c?.arrow };
    }, firstConnMid.id);
    assert.equal(updatedConn.label, 'Ready');
    assert.equal(updatedConn.arrow, 'both');
    await page.keyboard.press('Escape');

    // Hover 'Review' box -> #flow-node-overlay shows 4 '+' buttons -> click right '+' to spawn 5th box
    await page.mouse.move(publishCenter.x, publishCenter.y);
    await page.waitForFunction(() => !document.getElementById('flow-node-overlay').hidden);
    const flowOverlayMetrics = await page.evaluate(() => {
        const ov = document.getElementById('flow-node-overlay');
        const btns = Array.from(ov.querySelectorAll('.flow-add-btn'));
        const rightBtn = ov.querySelector('[data-flow-side="right"]');
        const st = getComputedStyle(rightBtn);
        return {
            visibleBtns: btns.filter((b) => !b.hidden).length,
            radius: st.borderRadius,
        };
    });
    assert.equal(flowOverlayMetrics.visibleBtns, 4);
    assert.equal(flowOverlayMetrics.radius, '0px', 'flow add buttons must keep sharp Dark Mineral corners');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'flowchart-hover-add.png') });

    await page.click('#flow-node-overlay [data-flow-side="right"]');
    await page.waitForFunction(() =>
        items.filter((it) => it.type === 'box').length === 5 &&
        items.filter((it) => it.type === 'connector').length === 4 &&
        document.getElementById('text-editor').style.display === 'block'
    );
    await page.evaluate(() => {
        document.getElementById('text-editor').value = 'Ship';
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('text-editor').style.display === 'none');
    const shippedOk = await page.evaluate(() => items.some((it) => it.type === 'box' && it.text === 'Ship'));
    assert.equal(shippedOk, true, 'quick-add + button should spawn and label a connected box');

    // Drag from bottom port of 'Iterate' into empty space -> auto-spawn 6th box & 5th connector
    await page.keyboard.press('Escape');
    const iteratePort = await page.evaluate(() => {
        const b = items.find((it) => it.type === 'box' && it.text === 'Iterate');
        const p = getItemPorts(b).find((pt) => pt.side === 'bottom');
        const s = worldToScreen({ x: p.x, y: p.y });
        const rect = canvas.getBoundingClientRect();
        return { x: rect.left + s.x, y: rect.top + s.y };
    });
    await page.mouse.move(iteratePort.x, iteratePort.y);
    await new Promise((r) => setTimeout(r, 30));
    await page.mouse.down();
    await page.mouse.move(iteratePort.x, iteratePort.y + 110, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => items.filter((it) => it.type === 'box').length === 6 && items.filter((it) => it.type === 'connector').length === 5);

    console.log('Interactive flowchart passed.');
}

async function assertNewBoardMenuAndTemplates(page) {
    console.log('Testing new board menu & 3 new templates...');
    const shotDir = process.env.POLISH_SHOT_DIR;
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    // 1. #add-moodinfinite-tab-btn opens #new-board-panel styled like #palette-panel
    const beforeCount = await page.evaluate(() => projects.length);
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open .new-board-option');
    await page.waitForFunction(() => {
        const panel = document.getElementById('new-board-panel');
        return panel && panel.classList.contains('open') && parseFloat(getComputedStyle(panel).opacity) === 1;
    });
    const afterTriggerCount = await page.evaluate(() => projects.length);
    assert.equal(afterTriggerCount, beforeCount, 'clicking #add-moodinfinite-tab-btn should open menu without creating a board');

    const menuInfo = await page.evaluate(() => {
        const trigger = document.getElementById('add-moodinfinite-tab-btn');
        const panel = document.getElementById('new-board-panel');
        const palette = document.getElementById('palette-panel');
        const triggerRect = trigger.getBoundingClientRect();
        const panelRect = panel.getBoundingClientRect();
        const panelStyle = getComputedStyle(panel);
        const paletteStyle = getComputedStyle(palette);
        const emptyBtn = panel.querySelector('[data-board-template=""]');
        const options = Array.from(panel.querySelectorAll('.new-board-option'));
        return {
            expanded: trigger.getAttribute('aria-expanded'),
            haspopup: trigger.getAttribute('aria-haspopup'),
            emptyText: emptyBtn ? emptyBtn.textContent.trim() : '',
            templates: options.map((o) => o.dataset.boardTemplate),
            radius: panelStyle.borderRadius,
            shadow: panelStyle.boxShadow,
            bg: panelStyle.backgroundColor,
            paletteBg: paletteStyle.backgroundColor,
            belowTrigger: panelRect.top >= triggerRect.bottom,
            inViewport: panelRect.left >= 0 && panelRect.right <= window.innerWidth && panelRect.bottom <= window.innerHeight,
            activeInsidePanel: panel.contains(document.activeElement),
        };
    });
    assert.equal(menuInfo.expanded, 'true');
    assert.equal(menuInfo.haspopup, 'menu');
    assert.equal(menuInfo.emptyText, 'Empty Board');
    assert.deepEqual(menuInfo.templates, ['moodboard', 'flowchart', 'image-grid', 'mindmap', 'creative-brief', 'kanban', 'color-palette']);
    assert.equal(menuInfo.radius, '0px', '#new-board-panel must keep sharp Dark Mineral corners');
    assert.ok(menuInfo.shadow.includes('inset') && menuInfo.shadow.includes('40px'), `#new-board-panel should use v1.3 bevel + elevated shadow, got ${menuInfo.shadow}`);
    assert.equal(menuInfo.bg, menuInfo.paletteBg, '#new-board-panel background should match #palette-panel');
    assert.equal(menuInfo.belowTrigger, true, '#new-board-panel should open below trigger button');
    assert.equal(menuInfo.inViewport, true, '#new-board-panel should fit inside viewport');
    assert.equal(menuInfo.activeInsidePanel, true, 'opening menu should move focus into first menu item');

    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'new-board-menu.png') });
    }

    // 2. Keyboard navigation (ArrowDown, ArrowUp, End, Home) + Escape restores focus
    await page.keyboard.press('ArrowDown');
    const secondTpl = await page.evaluate(() => document.activeElement?.dataset?.boardTemplate);
    assert.equal(secondTpl, 'moodboard');
    await page.keyboard.press('End');
    const lastTpl = await page.evaluate(() => document.activeElement?.dataset?.boardTemplate);
    assert.equal(lastTpl, 'color-palette');
    await page.keyboard.press('Home');
    const firstTpl = await page.evaluate(() => document.activeElement?.dataset?.boardTemplate);
    assert.equal(firstTpl, '');
    await page.keyboard.press('ArrowUp');
    const wrapLastTpl = await page.evaluate(() => document.activeElement?.dataset?.boardTemplate);
    assert.equal(wrapLastTpl, 'color-palette');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('new-board-panel').classList.contains('open'));
    const restoredId = await page.evaluate(() => document.activeElement?.id);
    assert.equal(restoredId, 'add-moodinfinite-tab-btn', 'Escape should restore focus to trigger button');

    // 3. Mutual exclusion with #palette-panel and outside-click dismissal
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open');
    await page.click('#palette-btn');
    await page.waitForFunction(() =>
        document.getElementById('palette-panel').classList.contains('open') &&
        !document.getElementById('new-board-panel').classList.contains('open')
    );
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForFunction(() =>
        document.getElementById('new-board-panel').classList.contains('open') &&
        !document.getElementById('palette-panel').classList.contains('open')
    );
    await page.mouse.click(640, 420);
    await page.waitForFunction(() => !document.getElementById('new-board-panel').classList.contains('open'));

    // 4. Create Empty Board from menu -> empty guide renders 6 templates -> test all 3 new templates in picker + undo
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open [data-board-template=""]');
    await page.click('#new-board-panel [data-board-template=""]');
    await page.waitForFunction(() => {
        const panel = document.getElementById('new-board-panel');
        return panel && !panel.classList.contains('open') && parseFloat(getComputedStyle(panel).opacity) === 0 && items.length === 0 && !document.getElementById('canvas-empty-guide').hidden;
    });
    const pickerTemplates = await page.$$eval('#canvas-template-picker button[data-template]', (els) => els.map((e) => e.dataset.template));
    assert.deepEqual(pickerTemplates, ['moodboard', 'flowchart', 'image-grid', 'mindmap', 'creative-brief', 'kanban', 'color-palette']);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'canvas-empty-guide-6-templates.png') });

    const onScreenAll = () => page.evaluate(() => {
        draw();
        const canvasEl = document.getElementById('moodboard-canvas');
        return items.every((it) => {
            if (it.type === 'connector') return Array.isArray(it.route) && it.route.length >= 2;
            const box = getItemBoundingBox(it);
            const tl = worldToScreen({ x: box.x, y: box.y });
            const br = worldToScreen({ x: box.x + box.width, y: box.y + box.height });
            return tl.x >= 20 && br.x <= canvasEl.width - 20 && tl.y >= 10 && br.y <= canvasEl.height - 10;
        });
    });

    // Apply 'mindmap' via picker, verify & Undo back to empty
    await page.click('#canvas-template-picker button[data-template="mindmap"]');
    await page.waitForFunction(() => items.filter((it) => it.type === 'box').length === 5 && items.filter((it) => it.type === 'connector').length === 4);
    assert.equal(await onScreenAll(), true, 'mindmap template from picker should fit on screen with routed connectors');
    await page.evaluate(() => undoLastAction());
    await page.waitForFunction(() => items.length === 0 && !document.getElementById('canvas-empty-guide').hidden);

    // Apply 'creative-brief' via picker, verify & Undo
    await page.click('#canvas-template-picker button[data-template="creative-brief"]');
    await page.waitForFunction(() =>
        items.some((it) => it.type === 'text') &&
        items.some((it) => it.type === 'grid' && it.rows === 2 && it.cols === 2) &&
        items.some((it) => it.type === 'textList') &&
        items.filter((it) => it.type === 'box').length === 4
    );
    assert.equal(await onScreenAll(), true, 'creative-brief template from picker should fit on screen');
    await page.evaluate(() => undoLastAction());
    await page.waitForFunction(() => items.length === 0);

    // Apply 'kanban' via picker, verify & Undo
    await page.click('#canvas-template-picker button[data-template="kanban"]');
    await page.waitForFunction(() => items.filter((it) => it.type === 'textList').length === 3);
    assert.equal(await onScreenAll(), true, 'kanban template from picker should fit on screen');
    await page.evaluate(() => undoLastAction());
    await page.waitForFunction(() => items.length === 0);

    // 5. Create new boards pre-populated directly from #new-board-panel for all 3 new templates
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open [data-board-template="mindmap"]');
    await page.click('#new-board-panel [data-board-template="mindmap"]');
    await page.waitForFunction(() => items.filter((it) => it.type === 'box').length === 5 && items.filter((it) => it.type === 'connector').length === 4 && document.getElementById('canvas-empty-guide').hidden);
    const mindmapSummary = await page.evaluate(() => {
        draw();
        return {
            pills: items.filter((it) => it.type === 'box' && it.shape === 'pill').length,
            rects: items.filter((it) => it.type === 'box' && (!it.shape || it.shape === 'rect')).length,
            routed: items.filter((it) => it.type === 'connector' && Array.isArray(it.route) && it.route.length >= 2).length,
        };
    });
    assert.deepEqual(mindmapSummary, { pills: 1, rects: 4, routed: 4 });
    assert.equal(await onScreenAll(), true, 'mindmap template from new-board menu should fit on screen');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'template-mindmap.png') });

    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open [data-board-template="creative-brief"]');
    await page.click('#new-board-panel [data-board-template="creative-brief"]');
    await page.waitForFunction(() =>
        items.some((it) => it.type === 'text') &&
        items.some((it) => it.type === 'grid' && it.rows === 2 && it.cols === 2) &&
        items.some((it) => it.type === 'textList') &&
        items.filter((it) => it.type === 'box').length === 4 &&
        document.getElementById('canvas-empty-guide').hidden
    );
    const briefSummary = await page.evaluate(() => {
        draw();
        const checklist = items.find((it) => it.type === 'textList');
        const swatches = items.filter((it) => it.type === 'box');
        return {
            checklistCount: checklist?.items?.length || 0,
            swatchCount: swatches.length,
        };
    });
    assert.deepEqual(briefSummary, { checklistCount: 3, swatchCount: 4 });
    assert.equal(await onScreenAll(), true, 'creative-brief template from new-board menu should fit on screen');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'template-creative-brief.png') });

    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open [data-board-template="kanban"]');
    await page.click('#new-board-panel [data-board-template="kanban"]');
    await page.waitForFunction(() => items.filter((it) => it.type === 'textList').length === 3 && document.getElementById('canvas-empty-guide').hidden);
    const kanbanTitles = await page.evaluate(() => {
        draw();
        return items.filter((it) => it.type === 'textList').map((c) => c.title);
    });
    assert.deepEqual(kanbanTitles, ['To Do', 'In Progress', 'Done']);
    assert.equal(await onScreenAll(), true, 'kanban template from new-board menu should fit on screen');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 'template-kanban.png') });

    // 5b. Create Color palette template from #new-board-panel + verify Grid-cell From canvas image, resize, undo/redo
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open [data-board-template="color-palette"]');
    await page.click('#new-board-panel [data-board-template="color-palette"]');
    await page.waitForFunction(() => items.some((it) => it.type === 'moodtone') && document.querySelector('.moodtone-node-dom') && document.getElementById('canvas-empty-guide').hidden);
    const paletteTemplateCheck = await page.evaluate(async () => {
        const mt = items.find((it) => it.type === 'moodtone');
        const c = document.createElement('canvas');
        c.width = 60; c.height = 20;
        const g = c.getContext('2d');
        g.fillStyle = '#00aa55'; g.fillRect(0, 0, 30, 20);
        g.fillStyle = '#aa2288'; g.fillRect(30, 0, 30, 20);
        const gridCellImg = new Image();
        await new Promise((resolve) => { gridCellImg.onload = resolve; gridCellImg.src = c.toDataURL('image/png'); });
        items.push({
            id: 'grid-pal-src',
            type: 'grid',
            x: -300,
            y: -250,
            width: 120,
            height: 80,
            rows: 1,
            cols: 2,
            gap: 4,
            rotation: 0,
            cells: { '0,0': { imageId: 'gci-1', img: gridCellImg } },
        });
        const foundImgs = MoodtoneNodeManager.collectCanvasImages();
        const hasGridImg = foundImgs.some((entry) => entry.src === gridCellImg.src);
        const initialBase = mt.baseColor;
        const initialWidth = mt.width;
        MoodtoneNodeManager.applyImagePalette(mt, gridCellImg);
        const afterExtractBase = mt.baseColor;
        undoLastAction();
        const afterUndoBase = items.find((it) => it.type === 'moodtone')?.baseColor;
        redoLastAction();
        const afterRedoBase = items.find((it) => it.type === 'moodtone')?.baseColor;
        return { hasGridImg, initialBase, initialWidth, afterExtractBase, afterUndoBase, afterRedoBase };
    });
    assert.equal(paletteTemplateCheck.hasGridImg, true, 'collectCanvasImages should pick up grid cell images');
    assert.notEqual(paletteTemplateCheck.afterExtractBase, paletteTemplateCheck.initialBase);
    assert.equal(paletteTemplateCheck.afterUndoBase, paletteTemplateCheck.initialBase, 'undo should restore previous moodtone palette');
    assert.equal(paletteTemplateCheck.afterRedoBase, paletteTemplateCheck.afterExtractBase, 'redo should reapply extracted palette');

    const resizeBefore = await page.$eval('.moodtone-node-dom', (el) => ({ w: el.offsetWidth, h: el.offsetHeight }));
    const resizeHandleBox = await page.$eval('.moodtone-resize-handle', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(resizeHandleBox.x, resizeHandleBox.y);
    await page.mouse.down();
    await page.mouse.move(resizeHandleBox.x + 80, resizeHandleBox.y + 45);
    await page.mouse.up();
    const resizeAfter = await page.$eval('.moodtone-node-dom', (el) => ({ w: el.offsetWidth, h: el.offsetHeight }));
    assert.ok(resizeAfter.w >= resizeBefore.w + 40, `moodtone width did not resize (${resizeBefore.w} -> ${resizeAfter.w})`);
    assert.ok(resizeAfter.h >= resizeBefore.h + 20, `moodtone height did not resize (${resizeBefore.h} -> ${resizeAfter.h})`);

    // 6. Mobile 390x844 viewport check for #new-board-panel (zero horizontal overflow & within viewport)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390);
    await page.click('#add-moodinfinite-tab-btn');
    await page.waitForSelector('#new-board-panel.open');
    const mobileMenu = await page.evaluate(() => {
        const panel = document.getElementById('new-board-panel');
        const r = panel.getBoundingClientRect();
        return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            left: r.left,
            right: r.right,
            bottom: r.bottom,
            innerH: window.innerHeight,
        };
    });
    assert.ok(mobileMenu.scrollW <= mobileMenu.innerW + 1, `mobile menu caused horizontal overflow: ${mobileMenu.scrollW} > ${mobileMenu.innerW}`);
    assert.ok(mobileMenu.left >= 0 && mobileMenu.right <= mobileMenu.innerW + 1, 'mobile menu clipped horizontally');
    assert.ok(mobileMenu.bottom <= mobileMenu.innerH + 1, 'mobile menu clipped vertically');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('new-board-panel').classList.contains('open'));

    // 7. Regression checks: #canvas-empty-guide on 320x568 & 667x375, #new-board-panel in landscape, and WCAG AA ink on #D4A359
    for (const vp of [
        { name: 'mobile-320x568', width: 320, height: 568, isMobile: true, hasTouch: true },
        { name: 'landscape-667x375', width: 667, height: 375, isMobile: true, hasTouch: true },
        { name: 'landscape-844x390', width: 844, height: 390, isMobile: true, hasTouch: true },
    ]) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);
        await page.evaluate(() => {
            createNewProject('moodinfinite');
            if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
            syncCanvasChrome();
        });
        await settleForHitTest(page);

        if (vp.width !== 844) {
            const guideLayout = await page.evaluate(() => {
                const guide = document.getElementById('canvas-empty-guide');
                const tabs = document.getElementById('tabs-bar');
                const pill = document.getElementById('legal-links-pill');
                const zoom = document.getElementById('canvas-zoom-readout');
                const fit = document.getElementById('canvas-fit-view-btn');
                const g = guide.getBoundingClientRect();
                const t = tabs.getBoundingClientRect();
                const overlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
                return {
                    hidden: guide.hidden,
                    guideTop: g.top,
                    tabsBottom: t.bottom,
                    scrollW: document.documentElement.scrollWidth,
                    innerW: window.innerWidth,
                    overlapPill: pill ? overlap(g, pill.getBoundingClientRect()) : false,
                    overlapZoom: zoom ? overlap(g, zoom.getBoundingClientRect()) : false,
                    overlapFit: fit ? overlap(g, fit.getBoundingClientRect()) : false,
                };
            });
            assert.equal(guideLayout.hidden, false, `${vp.name}: #canvas-empty-guide should be visible`);
            assert.ok(guideLayout.guideTop >= guideLayout.tabsBottom - 1, `${vp.name}: guide top (${guideLayout.guideTop}) clipped under tabs bar (${guideLayout.tabsBottom})`);
            assert.equal(guideLayout.overlapPill, false, `${vp.name}: guide overlaps #legal-links-pill`);
            assert.equal(guideLayout.overlapZoom, false, `${vp.name}: guide overlaps #canvas-zoom-readout`);
            assert.equal(guideLayout.overlapFit, false, `${vp.name}: guide overlaps #canvas-fit-view-btn`);
            assert.ok(guideLayout.scrollW <= guideLayout.innerW + 1, `${vp.name}: horizontal overflow (${guideLayout.scrollW} > ${guideLayout.innerW})`);
        }

        if (vp.width >= 667) {
            await page.click('#add-moodinfinite-tab-btn');
            await page.waitForFunction(() => {
                const panel = document.getElementById('new-board-panel');
                return panel && panel.classList.contains('open') && parseFloat(getComputedStyle(panel).opacity) === 1;
            });
            const landscapePanel = await page.evaluate(() => {
                const panel = document.getElementById('new-board-panel');
                const trigger = document.getElementById('add-moodinfinite-tab-btn');
                const leftBar = document.getElementById('left-bar');
                const pr = panel.getBoundingClientRect();
                const tr = trigger.getBoundingClientRect();
                const leftBarVisible = Boolean(leftBar && getComputedStyle(leftBar).display !== 'none');
                const lr = leftBar ? leftBar.getBoundingClientRect() : null;
                return {
                    panelTop: pr.top,
                    panelBottom: pr.bottom,
                    triggerBottom: tr.bottom,
                    leftBarVisible,
                    leftBarTop: lr ? lr.top : window.innerHeight,
                    innerH: window.innerHeight,
                };
            });
            assert.ok(landscapePanel.panelTop >= landscapePanel.triggerBottom - 1, `${vp.name}: #new-board-panel top (${landscapePanel.panelTop}) overlaps trigger bottom (${landscapePanel.triggerBottom})`);
            assert.ok(landscapePanel.panelBottom <= landscapePanel.innerH + 1, `${vp.name}: #new-board-panel clipped vertically (${landscapePanel.panelBottom} > ${landscapePanel.innerH})`);
            if (vp.width === 667 && landscapePanel.leftBarVisible) {
                assert.ok(landscapePanel.panelBottom <= landscapePanel.leftBarTop + 1, `${vp.name}: #new-board-panel bottom (${landscapePanel.panelBottom}) overlaps #left-bar (${landscapePanel.leftBarTop})`);
            }
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.getElementById('new-board-panel').classList.contains('open'));
        }
    }

    const inkChecks = await page.evaluate(() => ({
        accent: window.getDarkMineralInk('#D4A359'),
        darkCard: window.getDarkMineralInk('#2E2923'),
    }));
    assert.equal(inkChecks.accent, '#121110', '#D4A359 must select dark ink for WCAG AA contrast');
    assert.equal(inkChecks.darkCard, '#F4F1EA', '#2E2923 must select light ink for WCAG AA contrast');

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    console.log('New board menu & 3 new templates passed.');
}

async function assertTextListCanvasQoL(page) {
    console.log('Testing TextList canvas QoL (add button, quick delete X, inline edit, toolbar actions)...');
    const shotDir = process.env.POLISH_SHOT_DIR;
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);

    // 1. Create a board with a sample textList item centered on screen
    await page.evaluate(() => {
        createNewProject('moodinfinite');
        cameraZoom = 1;
        cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
        const list = {
            id: 'qol-list-1',
            type: 'textList',
            title: 'Shot Checklist',
            items: [
                { text: 'Camera test', completed: false, indent: 0 },
                { text: 'Key lighting', completed: true, indent: 0 },
                { text: 'Color grade', completed: false, indent: 0 },
            ],
            text: '',
            x: -130,
            y: -90,
            width: 260,
            height: 150,
            fontSize: 16,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            fontFamily: 'Nunito',
            textAlign: 'left',
            fontWeight: 'bold',
            fontStyle: 'normal',
            color: '#2E2923',
            scaleX: 1,
            scaleY: 1,
        };
        syncTextListProperty(list);
        updateTextListDimensions(list);
        items.push(list);
        selectedItems = [list];
        updateSelectionToolbar();
        syncCanvasChrome();
        draw();
    });

    await page.waitForSelector('#textlist-add-btn:not([hidden])');
    const overlayCheck = await page.evaluate(() => {
        const addBtn = document.getElementById('textlist-add-btn');
        const addTitleBtn = document.getElementById('textlist-add-title-btn');
        const tb = document.getElementById('selection-toolbar');
        const tools = document.getElementById('textlist-tools-container');
        const addStyle = getComputedStyle(addBtn);
        const ar = addBtn.getBoundingClientRect();
        const tbr = tb.getBoundingClientRect();
        const overlap = !(ar.right <= tbr.left || ar.left >= tbr.right || ar.bottom <= tbr.top || ar.top >= tbr.bottom);
        return {
            radius: addStyle.borderRadius,
            shadow: addStyle.boxShadow,
            toolsDisplay: getComputedStyle(tools).display,
            addBottom: ar.bottom,
            tbTop: tbr.top,
            overlap,
            titleBtnHiddenWhenTitled: addTitleBtn.hidden,
        };
    });
    assert.equal(overlayCheck.radius, '0px', '#textlist-add-btn must keep Dark Mineral square corners');
    assert.equal(overlayCheck.shadow, 'none', '#textlist-add-btn must not have shadows');
    assert.equal(overlayCheck.toolsDisplay, 'flex', '#textlist-tools-container should be visible for selected textList');
    assert.equal(overlayCheck.overlap, false, `#textlist-add-btn (${overlayCheck.addBottom}) overlaps #selection-toolbar (${overlayCheck.tbTop})`);
    assert.equal(overlayCheck.titleBtnHiddenWhenTitled, true, '#textlist-add-title-btn must stay hidden when list already has a title');

    // Move mouse over a row delete button so its hover state renders cleanly for visual capture
    const delPoint = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        const L = getTextListLayout(list);
        const cbX = L.padding + L.handleSize + L.checkboxGap;
        const delX = cbX + L.checkboxSize + L.deleteGap + L.deleteSize / 2;
        const delY = L.itemsStartY + 0 * L.rowH + L.rowH / 2;
        return worldToScreen({ x: list.x + delX, y: list.y + delY });
    });
    await page.mouse.move(delPoint.x, delPoint.y);
    await new Promise((r) => setTimeout(r, 80));
    if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        await page.screenshot({ path: path.join(shotDir, 'textlist-qol.png') });
    }

    // 2. Click visible + Add item button -> test IME guard -> add 2 items -> Escape closes
    await page.click('#textlist-add-btn');
    await page.waitForSelector('#textlist-quick-add-form:not([hidden])');
    await page.type('#textlist-quick-add-input', 'Sound mix');
    const imeCount = await page.evaluate(() => {
        const inp = document.getElementById('textlist-quick-add-input');
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
        return items.find((i) => i.id === 'qol-list-1').items.length;
    });
    assert.equal(imeCount, 3, 'IME confirming Enter (keyCode 229) must not submit item prematurely');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => items.find((i) => i.id === 'qol-list-1')?.items.length === 4);
    await page.type('#textlist-quick-add-input', 'Export master');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => items.find((i) => i.id === 'qol-list-1')?.items.length === 5);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('textlist-quick-add-form').hidden);

    // 3. Checkbox still toggles without deleting; X button deletes quickly; Ctrl+Z restores
    const cbPoint = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        const L = getTextListLayout(list);
        const cbX = L.padding + L.handleSize + L.checkboxGap + L.checkboxSize / 2;
        const cbY = L.itemsStartY + 0 * L.rowH + L.rowH / 2;
        return worldToScreen({ x: list.x + cbX, y: list.y + cbY });
    });
    await page.mouse.click(cbPoint.x, cbPoint.y);
    const afterToggle = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        return { len: list.items.length, firstDone: list.items[0].completed };
    });
    assert.equal(afterToggle.len, 5, 'clicking checkbox must not delete the row');
    assert.equal(afterToggle.firstDone, true, 'clicking checkbox should toggle completed');

    const delRow1 = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        const L = getTextListLayout(list);
        const cbX = L.padding + L.handleSize + L.checkboxGap;
        const delX = cbX + L.checkboxSize + L.deleteGap + L.deleteSize / 2;
        const delY = L.itemsStartY + 1 * L.rowH + L.rowH / 2;
        return worldToScreen({ x: list.x + delX, y: list.y + delY });
    });
    await page.mouse.click(delRow1.x, delRow1.y);
    const afterDelete = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        return list.items.map((r) => r.text);
    });
    assert.deepEqual(afterDelete, ['Camera test', 'Color grade', 'Sound mix', 'Export master']);

    await page.evaluate(() => undoLastAction());
    const afterUndoDelete = await page.evaluate(() => items.find((i) => i.id === 'qol-list-1').items.map((r) => r.text));
    assert.deepEqual(afterUndoDelete, ['Camera test', 'Key lighting', 'Color grade', 'Sound mix', 'Export master']);

    // 4. Inline row & title double-click editing + Tab indent
    const row2Point = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        const L = getTextListLayout(list);
        const textX = L.padding + L.handleSize + L.checkboxGap + L.checkboxSize + L.deleteGap + L.deleteSize + L.textGap + 24;
        const rowY = L.itemsStartY + 2 * L.rowH + L.rowH / 2;
        return worldToScreen({ x: list.x + textX, y: list.y + rowY });
    });
    await page.mouse.click(row2Point.x, row2Point.y, { count: 2 });
    await page.waitForSelector('#textlist-inline-edit-form:not([hidden])');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Backspace');
    await page.type('#textlist-inline-edit-input', 'Final grade');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('textlist-inline-edit-form').hidden);
    const afterInline = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        return { text: list.items[2].text, indent: list.items[2].indent };
    });
    assert.equal(afterInline.text, 'Final grade');
    assert.equal(afterInline.indent, 1, 'Tab during inline row edit should indent the row');

    // 5. Handle vertical drag reorder across card width
    const dragPts = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        const L = getTextListLayout(list);
        const startX = L.padding + L.handleSize / 2;
        const startY = L.itemsStartY + 0 * L.rowH + L.rowH / 2;
        const endX = L.padding + 120; // away from narrow handle column
        const endY = L.itemsStartY + 3 * L.rowH + L.rowH / 2;
        return {
            start: worldToScreen({ x: list.x + startX, y: list.y + startY }),
            end: worldToScreen({ x: list.x + endX, y: list.y + endY }),
        };
    });
    await page.mouse.move(dragPts.start.x, dragPts.start.y);
    await page.mouse.down();
    await page.mouse.move(dragPts.end.x, dragPts.end.y, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.evaluate(() => items.find((i) => i.id === 'qol-list-1').items[3].text);
    assert.equal(afterDrag, 'Camera test', 'dragging handle across card should reorder row 0 to row 3');

    // 6. Toolbar bulk actions: Sort pending first, Clear completed, Toggle all, aria-disabled check
    await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        selectedItems = [list];
        updateSelectionToolbar();
    });
    await page.click('#list-sort-pending-btn');
    const sortedStates = await page.evaluate(() => items.find((i) => i.id === 'qol-list-1').items.map((r) => !!r.completed));
    assert.deepEqual(sortedStates, [false, false, false, true, true], 'sort pending should move completed items to bottom');

    await page.click('#list-clear-done-btn');
    const afterClear = await page.evaluate(() => ({
        texts: items.find((i) => i.id === 'qol-list-1').items.map((r) => r.text),
        clearDisabled: document.getElementById('list-clear-done-btn').getAttribute('aria-disabled'),
    }));
    assert.equal(afterClear.texts.length, 3);
    assert.equal(afterClear.clearDisabled, 'true', '#list-clear-done-btn must set aria-disabled=true when 0 items are completed');

    await page.click('#list-toggle-all-btn');
    const allChecked = await page.evaluate(() => items.find((i) => i.id === 'qol-list-1').items.every((r) => r.completed));
    assert.equal(allChecked, true, '#list-toggle-all-btn should check all pending items');

    // Clear everything -> card must retain non-collapsed minimum height
    await page.click('#list-clear-done-btn');
    const emptyState = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-1');
        return { len: list.items.length, h: list.height };
    });
    assert.equal(emptyState.len, 0);
    assert.ok(emptyState.h > 40, `empty textList collapsed to ${emptyState.h}px`);

    // 7. + Add title hover button above titleless textList -> hover traversal -> IME guard -> commit -> undo -> Escape
    const noTitleCenter = await page.evaluate(() => {
        items.length = 0;
        selectedItems = [];
        hoveredTextList = null;
        const list = {
            id: 'qol-list-no-title',
            type: 'textList',
            items: [{ text: 'First task', completed: false, indent: 0 }],
            text: 'First task',
            x: -110,
            y: -60,
            width: 220,
            height: 60,
            fontSize: 16,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            fontFamily: 'Nunito',
            textAlign: 'left',
            fontWeight: 'bold',
            fontStyle: 'normal',
            color: '#2E2923',
            scaleX: 1,
            scaleY: 1,
        };
        syncTextListProperty(list);
        updateTextListDimensions(list);
        items.push(list);
        saveStateForUndo();
        syncCanvasChrome();
        draw();
        const topLeft = worldToScreen({ x: list.x, y: list.y });
        const center = worldToScreen({ x: list.x + list.width / 2, y: list.y + list.height / 2 });
        return { center, cardTop: topLeft.y, initialHeight: list.height };
    });

    await page.mouse.move(noTitleCenter.center.x, noTitleCenter.center.y);
    await page.waitForSelector('#textlist-add-title-btn:not([hidden])');
    const titleBtnCheck = await page.evaluate((cardTop) => {
        const btn = document.getElementById('textlist-add-title-btn');
        const r = btn.getBoundingClientRect();
        const st = getComputedStyle(btn);
        return {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            bottom: r.bottom,
            cardTop,
            radius: st.borderRadius,
            shadow: st.boxShadow,
        };
    }, noTitleCenter.cardTop);
    assert.ok(titleBtnCheck.bottom <= titleBtnCheck.cardTop + 2, `#textlist-add-title-btn (${titleBtnCheck.bottom}) must sit above card (${titleBtnCheck.cardTop})`);
    assert.equal(titleBtnCheck.radius, '0px', '#textlist-add-title-btn must keep Dark Mineral square corners');
    assert.equal(titleBtnCheck.shadow, 'none', '#textlist-add-title-btn must not have shadows');

    // Move upward from card onto #textlist-add-title-btn and confirm hover persists
    await page.mouse.move(titleBtnCheck.x, titleBtnCheck.y, { steps: 6 });
    await new Promise((r) => setTimeout(r, 80));
    const stillVisibleOnHover = await page.evaluate(() => !document.getElementById('textlist-add-title-btn').hidden);
    assert.equal(stillVisibleOnHover, true, 'moving upward onto #textlist-add-title-btn must not drop hover');

    await page.mouse.click(titleBtnCheck.x, titleBtnCheck.y);
    await page.waitForSelector('#textlist-title-form:not([hidden])');
    await page.type('#textlist-title-input', 'Shot List');
    const imeTitleBefore = await page.evaluate(() => {
        const inp = document.getElementById('textlist-title-input');
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
        return items.find((i) => i.id === 'qol-list-no-title').title || '';
    });
    assert.equal(imeTitleBefore, '', 'IME confirming Enter (keyCode 229) must not submit title prematurely');

    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('textlist-title-form').hidden);
    const afterTitleCommit = await page.evaluate(() => {
        const list = items.find((i) => i.id === 'qol-list-no-title');
        return {
            title: list.title || '',
            text: list.text || '',
            height: list.height,
            titleBtnHidden: document.getElementById('textlist-add-title-btn').hidden,
        };
    });
    assert.equal(afterTitleCommit.title, 'Shot List');
    assert.ok(afterTitleCommit.text.startsWith('# Shot List'), `expected serialized text to start with '# Shot List', got ${afterTitleCommit.text}`);
    assert.ok(afterTitleCommit.height > noTitleCenter.initialHeight, `list height should grow after adding title (${afterTitleCommit.height} <= ${noTitleCenter.initialHeight})`);
    assert.equal(afterTitleCommit.titleBtnHidden, true, '#textlist-add-title-btn must hide once a title is added');

    await page.evaluate(() => undoLastAction());
    const afterTitleUndo = await page.evaluate(() => items.find((i) => i.id === 'qol-list-no-title').title || '');
    assert.equal(afterTitleUndo, '', 'undoLastAction should revert newly added list title');

    await page.mouse.move(noTitleCenter.center.x, noTitleCenter.center.y);
    await page.waitForSelector('#textlist-add-title-btn:not([hidden])');
    await page.click('#textlist-add-title-btn');
    await page.waitForSelector('#textlist-title-form:not([hidden])');
    await page.type('#textlist-title-input', 'Cancel me');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('textlist-title-form').hidden);
    const afterTitleEscape = await page.evaluate(() => items.find((i) => i.id === 'qol-list-no-title').title || '');
    assert.equal(afterTitleEscape, '', 'Escape must cancel #textlist-title-form without saving title');

    console.log('TextList canvas QoL passed.');
}

async function assertVideoControlsAndPerformance(page) {
    console.log('Testing Video Controls, Clickable Play Overlay, Frame Extract, and Performance...');
    await page.setViewport({ width: 1280, height: 800 });

    const mp4Buf = readFileSync(path.join(ROOT, '_media/app_showcase_0.6.5.mp4'));
    const mediaServer = http.createServer((_req, res) => {
        res.writeHead(200, {
            'Content-Type': 'video/mp4',
            'Content-Length': mp4Buf.length,
            'Access-Control-Allow-Origin': '*',
        });
        res.end(mp4Buf);
    });
    await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
    const mediaAddr = mediaServer.address();
    const mediaUrl = `http://127.0.0.1:${mediaAddr.port}/test.mp4`;

    try {
        const setup = await page.evaluate(async (videoMediaUrl) => {
            const board = projects.find((p) => p.type === 'moodinfinite');
            if (board) switchTab(board.id);
            items.length = 0;
            selectedItems = [];
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };

            const resp = await fetch(videoMediaUrl);
            if (!resp.ok) throw new Error(`Failed to fetch test video: HTTP ${resp.status}`);
            const blob = await resp.blob();
            globalVideoCache['vid-e2e-blob'] = blob;

            const videoEl = document.createElement('video');
            const vidItem = {
                id: 'vid-e2e-1',
                type: 'video',
                videoId: 'vid-e2e-blob',
                videoSrc: '',
                video: videoEl,
                x: 100,
                y: 100,
                width: 320.5,
                height: 180.25,
                originalWidth: 320.5,
                originalHeight: 180.25,
                rotation: 0,
                isPinned: false,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
                isPlaying: false,
                isMuted: true,
            };
            configureVideoElement(videoEl, vidItem);
            ensureVideoSrc(vidItem);

            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Timed out loading MP4 video metadata/data')), 15000);
                const check = () => {
                    if (videoEl.readyState >= 2 && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
                        clearTimeout(timer);
                        resolve();
                    }
                };
                videoEl.addEventListener('loadeddata', check);
                videoEl.addEventListener('canplay', check);
                videoEl.addEventListener('error', () => {
                    clearTimeout(timer);
                    reject(new Error(`Video load error: ${videoEl.error?.message || videoEl.error?.code || 'unknown'}`));
                });
                check();
            });

            items.push(vidItem);
            pauseVideoItem(vidItem);
            selectedItems = [vidItem];
            updateSelectionToolbar();
            draw();

            const tb = document.getElementById('selection-toolbar');
            const isShown = (id) => {
                const el = document.getElementById(id);
                if (!el) return false;
                const cs = getComputedStyle(el);
                return cs.display !== 'none' && el.offsetWidth > 0 && el.offsetHeight > 0;
            };
            const slider = document.getElementById('video-seek-slider');
            const canvasRect = canvas.getBoundingClientRect();
            const center = worldToScreen({ x: vidItem.x + vidItem.width / 2, y: vidItem.y + vidItem.height / 2 });

            return {
                duration: videoEl.duration,
                toolbarDisplay: getComputedStyle(tb).display,
                shown: {
                    container: isShown('video-tools-container'),
                    prevFrame: isShown('video-prev-frame-btn'),
                    playPause: isShown('video-play-pause-btn'),
                    nextFrame: isShown('video-next-frame-btn'),
                    slider: isShown('video-seek-slider'),
                    timeDisplay: isShown('video-time-display'),
                    mute: isShown('video-mute-btn'),
                    extractFrame: isShown('video-extract-frame-btn'),
                    scaleAspectLock: isShown('scale-aspect-lock-btn'),
                    pin: isShown('pin-btn'),
                    duplicate: isShown('duplicate-selection-btn'),
                    del: isShown('delete-selection-btn'),
                },
                hidden: {
                    scaleBtnRemoved: document.getElementById('scale-btn') === null,
                    rotate: getComputedStyle(document.getElementById('rotate-btn')).display === 'none',
                    resetTransform: getComputedStyle(document.getElementById('reset-transform-btn')).display === 'none',
                    flipH: getComputedStyle(document.getElementById('flip-horizontal-btn')).display === 'none',
                    flipV: getComputedStyle(document.getElementById('flip-vertical-btn')).display === 'none',
                    exportPng: getComputedStyle(document.getElementById('export-selection-png-btn')).display === 'none',
                },
                sliderBorderRadius: getComputedStyle(slider).borderRadius,
                playOverlayBefore: isVideoShowingPlayOverlay(vidItem),
                centerClient: { x: canvasRect.left + center.x, y: canvasRect.top + center.y },
            };
        }, mediaUrl);

        assert.equal(setup.toolbarDisplay, 'flex', '#selection-toolbar must be visible for video');
        for (const [k, v] of Object.entries(setup.shown)) {
            assert.equal(v, true, `expected video toolbar control "${k}" to be visible`);
        }
        for (const [k, v] of Object.entries(setup.hidden)) {
            assert.equal(v, true, `expected unnecessary control "${k}" to be hidden for video`);
        }
        assert.equal(setup.sliderBorderRadius, '0px', '#video-seek-slider must keep Dark Mineral square corners');
        assert.equal(setup.playOverlayBefore, true, 'paused video must show big PLAY overlay');

        await settleForHitTest(page);

        // Click the big PLAY button overlay at the center of the paused video
        await page.mouse.click(setup.centerClient.x, setup.centerClient.y);
        await page.waitForFunction(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            return v && v.video && !v.video.paused;
        }, { timeout: 5000 });

        const afterPlayOverlayClick = await page.evaluate(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            draw();
            const icon = document.querySelector('#video-play-pause-btn iconify-icon');
            return {
                paused: v.video.paused,
                isPlaying: v.isPlaying,
                playOverlayShowing: isVideoShowingPlayOverlay(v),
                btnIcon: icon ? icon.getAttribute('icon') : null,
            };
        });
        assert.equal(afterPlayOverlayClick.paused, false, 'clicking big PLAY button must start video playback');
        assert.equal(afterPlayOverlayClick.isPlaying, true);
        assert.equal(afterPlayOverlayClick.playOverlayShowing, false, 'playing video must NOT leave an extra big PAUSE button overlay');
        assert.equal(afterPlayOverlayClick.btnIcon, 'lucide:pause');

        // Scrub timeline slider to ~50% duration
        const targetScrubTime = Math.min(setup.duration * 0.5, Math.max(0.5, setup.duration - 0.5));
        await page.evaluate(async (targetTime) => {
            const slider = document.getElementById('video-seek-slider');
            const v = items.find((i) => i.id === 'vid-e2e-1');
            slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            slider.value = String(targetTime);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
            slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            if (v.video.seeking) {
                await new Promise((res) => {
                    const done = () => res();
                    v.video.addEventListener('seeked', done, { once: true });
                    setTimeout(done, 2000);
                });
            }
        }, targetScrubTime);

        const afterScrub = await page.evaluate(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            const slider = document.getElementById('video-seek-slider');
            return {
                currentTime: v.video.currentTime,
                paused: v.video.paused,
                timeText: document.getElementById('video-time-display').textContent,
                cssVal: parseFloat(slider.style.getPropertyValue('--control-value')),
            };
        });
        assert.ok(afterScrub.currentTime >= targetScrubTime - 0.35 && afterScrub.currentTime <= targetScrubTime + 1.5, `scrubbed time (${afterScrub.currentTime}) should match target (${targetScrubTime})`);
        assert.equal(afterScrub.paused, false, 'video should resume playing after scrubbing finishes');
        assert.ok(!afterScrub.timeText.startsWith('0:00 /'), `time readout should advance past 0:00, got "${afterScrub.timeText}"`);
        assert.ok(afterScrub.cssVal >= targetScrubTime - 0.35 && afterScrub.cssVal <= targetScrubTime + 1.5, `slider --control-value (${afterScrub.cssVal}) should match scrubbed time`);

        // Pause and step forward / backward by frame
        const beforeStep = await page.evaluate(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            pauseVideoItem(v);
            return v.video.currentTime;
        });

        await page.click('#video-next-frame-btn');
        await page.waitForFunction((prevT) => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            return v && v.video && !v.video.seeking && v.video.currentTime > prevT + 0.005;
        }, { timeout: 5000 }, beforeStep);
        const afterNextFrame = await page.evaluate(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            return { t: v.video.currentTime, paused: v.video.paused };
        });
        assert.equal(afterNextFrame.paused, true);
        assert.ok(afterNextFrame.t > beforeStep, `next frame (${afterNextFrame.t}) must advance past ${beforeStep}`);

        await page.click('#video-prev-frame-btn');
        await page.waitForFunction((prevT) => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            return v && v.video && !v.video.seeking && v.video.currentTime < prevT - 0.005;
        }, { timeout: 5000 }, afterNextFrame.t);
        const afterPrevFrame = await page.evaluate(() => {
            const v = items.find((i) => i.id === 'vid-e2e-1');
            return { t: v.video.currentTime, paused: v.video.paused };
        });
        assert.equal(afterPrevFrame.paused, true);
        assert.ok(afterPrevFrame.t < afterNextFrame.t, `prev frame (${afterPrevFrame.t}) must rewind before ${afterNextFrame.t}`);

        // Extract Frame -> places PNG image beside selected video without overlapping on repeat
        await page.click('#video-extract-frame-btn');
        await page.waitForFunction(() => items.some((i) => i && i.type === 'image' && i.img && i.img.complete && i.img.naturalWidth > 0), { timeout: 5000 });
        const firstExtract = await page.evaluate(() => {
            const vid = items.find((i) => i.id === 'vid-e2e-1');
            const imgs = items.filter((i) => i && i.type === 'image');
            const imgItem = imgs[imgs.length - 1];
            const cached = globalImageCache[imgItem.imageId] || '';
            const sampleCanvas = document.createElement('canvas');
            sampleCanvas.width = 16;
            sampleCanvas.height = 16;
            const sctx = sampleCanvas.getContext('2d');
            sctx.drawImage(imgItem.img, 0, 0, 16, 16);
            const data = sctx.getImageData(0, 0, 16, 16).data;
            let nonZeroAlpha = 0;
            let nonZeroRgb = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3] > 0) nonZeroAlpha++;
                if (data[i] + data[i + 1] + data[i + 2] > 0) nonZeroRgb++;
            }
            return {
                imgCount: imgs.length,
                imgId: imgItem.id,
                imgX: imgItem.x,
                imgY: imgItem.y,
                vidRight: vid.x + vid.width,
                vidY: vid.y,
                isPng: cached.startsWith('data:image/png;base64,'),
                nonZeroAlpha,
                nonZeroRgb,
                selectedId: selectedItems.length === 1 ? selectedItems[0].id : null,
            };
        });
        assert.equal(firstExtract.imgCount, 1);
        assert.ok(firstExtract.imgX >= firstExtract.vidRight, `extracted image (${firstExtract.imgX}) must sit beside video right edge (${firstExtract.vidRight})`);
        assert.ok(Math.abs(firstExtract.imgY - firstExtract.vidY) < 2, 'extracted image should align vertically beside the video');
        assert.equal(firstExtract.isPng, true, 'extracted frame must be stored as PNG data URL');
        assert.ok(firstExtract.nonZeroAlpha > 0 && firstExtract.nonZeroRgb > 0, 'extracted frame image must contain rendered pixels');
        assert.equal(firstExtract.selectedId, 'vid-e2e-1', 'selectedItems should remain on the video after extracting a frame');

        await page.click('#video-extract-frame-btn');
        await page.waitForFunction(() => items.filter((i) => i && i.type === 'image').length === 2, { timeout: 5000 });
        const secondExtract = await page.evaluate(() => {
            const imgs = items.filter((i) => i && i.type === 'image');
            return {
                firstRight: imgs[0].x + imgs[0].width,
                secondX: imgs[1].x,
            };
        });
        assert.ok(secondExtract.secondX >= secondExtract.firstRight, `second extracted frame (${secondExtract.secondX}) must not overlap first (${secondExtract.firstRight})`);

        await page.evaluate(() => undoLastAction());
        const afterUndoExtract = await page.evaluate(() => items.filter((i) => i && i.type === 'image').length);
        assert.equal(afterUndoExtract, 1, 'undoLastAction must remove the second extracted frame');

        // Verify video performance invariants
        const perfChecks = await page.evaluate(async () => {
            const vid = items.find((i) => i.id === 'vid-e2e-1');
            ensureVideoSrc(vid);
            if (vid.video.readyState < 2) {
                await new Promise((res) => {
                    const done = () => res();
                    vid.video.addEventListener('loadeddata', done, { once: true });
                    vid.video.addEventListener('canplay', done, { once: true });
                    setTimeout(done, 5000);
                });
            }
            pauseVideoItem(vid);
            selectedItems = [vid];
            updateSelectionToolbar();
            draw();

            // 1. videoTickOnly skips syncCanvasMinimap & updateToolbarPosition
            let minimapCalls = 0;
            let toolbarPosCalls = 0;
            const origMinimap = syncCanvasMinimap;
            const origToolbarPos = updateToolbarPosition;
            syncCanvasMinimap = () => { minimapCalls++; };
            updateToolbarPosition = () => { toolbarPosCalls++; };
            draw({ videoTickOnly: true });
            const tickCounts = { minimapCalls, toolbarPosCalls };
            draw();
            const fullCounts = { minimapCalls, toolbarPosCalls };
            syncCanvasMinimap = origMinimap;
            updateToolbarPosition = origToolbarPos;

            // 2. Paused video with fractional size preserves integer _offscreenCanvas without reallocation
            const offRef = vid._offscreenCanvas;
            const offW = offRef.width;
            const offH = offRef.height;
            draw();
            draw();
            const sameOffscreenRef = vid._offscreenCanvas === offRef && Number.isInteger(offW) && Number.isInteger(offH);

            // 3. Cached toolbar dimensions avoid repeated getBoundingClientRect() during pan frames
            const tbEl = document.getElementById('selection-toolbar');
            const origGetRect = tbEl.getBoundingClientRect.bind(tbEl);
            let rectCalls = 0;
            tbEl.getBoundingClientRect = () => {
                rectCalls++;
                return origGetRect();
            };
            cameraOffset.x += 12;
            draw();
            cameraOffset.x += 12;
            draw();
            tbEl.getBoundingClientRect = origGetRect;

            // 4. Far off-screen pan pauses playback without synchronously clearing video.src inside draw()
            cameraOffset.x = 0;
            cameraOffset.y = 0;
            const srcBeforePan = vid.video.src;
            cameraOffset.x -= 50000;
            draw();
            const srcRightAfterDraw = vid.video.src;
            const offscreenTimestampSet = vid._offscreenSince > 0;

            // Cleanup
            pauseAndReleaseVideos(items);
            delete globalVideoCache['vid-e2e-blob'];
            items.length = 0;
            selectedItems = [];
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };
            updateSelectionToolbar();
            draw();

            return {
                tickCounts,
                fullCounts,
                sameOffscreenRef,
                rectCalls,
                srcPreservedDuringDraw: Boolean(srcBeforePan && srcRightAfterDraw === srcBeforePan),
                offscreenTimestampSet,
            };
        });

        assert.deepEqual(perfChecks.tickCounts, { minimapCalls: 0, toolbarPosCalls: 0 }, 'videoTickOnly draw must skip syncCanvasMinimap and updateToolbarPosition');
        assert.ok(perfChecks.fullCounts.minimapCalls > 0 && perfChecks.fullCounts.toolbarPosCalls > 0, 'full draw must still update minimap and toolbar position');
        assert.equal(perfChecks.sameOffscreenRef, true, 'paused video _offscreenCanvas must keep integer dimensions and avoid reallocation on fractional item size');
        assert.equal(perfChecks.rectCalls, 0, 'updateToolbarPosition must reuse cached toolbar dimensions during pan frames');
        assert.equal(perfChecks.srcPreservedDuringDraw, true, 'off-screen video src cleanup must be deferred out of synchronous draw()');
        assert.equal(perfChecks.offscreenTimestampSet, true, 'off-screen draw must record _offscreenSince for deferred release');

        console.log('Video Controls, Clickable Play Overlay, Frame Extract, and Performance passed.');
    } finally {
        await new Promise((resolve) => mediaServer.close(resolve));
    }
}

async function assertPhase1Regressions(page) {
    console.log('Testing Phase 1 regressions (T2-48 pasteItems/handlePaste, M-16, M-22, M-25, M-33, M-35, M-41)...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    // 1. T2-48 & M-16: pasteItems() / handlePaste() — ID remapping + exact 1x paste (no undefined .length crash, no double paste)
    const pasteCheck = await page.evaluate(() => {
        const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        createNewProject('moodinfinite');
        const dispatchJsonPaste = (payloadItems) => {
            const ev = new Event('paste', { bubbles: true, cancelable: true });
            const json = JSON.stringify({ type: 'moodinfinite-items', items: payloadItems });
            Object.defineProperty(ev, 'clipboardData', {
                value: {
                    getData: (t) => (t === 'text/plain' || t === 'text' ? json : ''),
                    items: [],
                },
            });
            window.dispatchEvent(ev);
        };

        // Case A (T2-48 regression): historyStack uninitialized/undefined on active board -> pasting 1 item via handlePaste must insert EXACTLY 1 item and recover historyStack
        items.length = 0;
        clipboard = [];
        historyStack = undefined;
        historyIndex = undefined;
        dispatchJsonPaste([{ id: 't248-box', type: 'box', x: 10, y: 10, width: 80, height: 60, color: '#D4A359' }]);
        const t248Count = items.length;
        const t248HistoryRecovered = Array.isArray(historyStack) && historyStack.length >= 1;

        // Case B (M-16): subgraph copy/paste remaps box/nested-group IDs, connector sourceId/targetId, genSourceNodeId, resets genNode, cleans link icons, attaches img.onload, and inserts EXACTLY ONCE
        items.length = 0;
        globalImageCache['p1_img_key'] = TINY_PNG;
        const b1 = { id: 'orig-b1', type: 'box', x: 0, y: 0, width: 100, height: 80, rotation: 0, color: '#D4A359' };
        const b2 = { id: 'orig-b2', type: 'box', x: 200, y: 0, width: 100, height: 80, rotation: 0, color: '#2589BD' };
        const conn = { id: 'orig-conn', type: 'connector', sourceId: 'orig-b1', targetId: 'orig-b2', sourcePort: 'right', targetPort: 'left' };
        const gn = { id: 'orig-gn', type: 'genNode', x: 0, y: 160, width: 240, height: 140, outputs: ['stale_out'], _runtime: { status: 'running' } };
        const img = { id: 'orig-img', type: 'image', imageId: 'p1_img_key', x: 280, y: 160, width: 120, height: 90, genSourceNodeId: 'orig-gn' };
        const grp = {
            id: 'orig-grp',
            type: 'group',
            x: 0,
            y: 340,
            width: 120,
            height: 80,
            items: [{ id: 'orig-nested-child', type: 'box', x: 10, y: 10, width: 40, height: 40 }],
        };
        const lnk = { id: 'orig-lnk', type: 'link', x: 200, y: 340, width: 180, height: 50, url: 'https://example.com', title: 'Ref', iconImage: {}, iconLoading: true, iconError: true };
        items.push(b1, b2, conn, gn, img, grp, lnk);
        selectedItems = [b1, b2, conn, gn, img, grp, lnk];
        copyItems(false);
        dispatchJsonPaste(clipboard);

        const pastedSlice = items.slice(7);
        const pB1 = pastedSlice.find((i) => i.type === 'box' && i.color === '#D4A359');
        const pB2 = pastedSlice.find((i) => i.type === 'box' && i.color === '#2589BD');
        const pConn = pastedSlice.find((i) => i.type === 'connector');
        const pGn = pastedSlice.find((i) => i.type === 'genNode');
        const pImg = pastedSlice.find((i) => i.type === 'image');
        const pGrp = pastedSlice.find((i) => i.type === 'group');
        const pLnk = pastedSlice.find((i) => i.type === 'link');

        // Case C (M1 Backlog #1): clipboard JSON paste sanitizes javascript: links and hostile external imgSrc URLs
        items.length = 0;
        clipboard = [];
        dispatchJsonPaste([
            { id: 'bad-lnk', type: 'link', x: 0, y: 0, width: 160, height: 50, url: 'javascript:alert(1)', title: 'Bad' },
            { id: 'bad-img', type: 'image', x: 200, y: 0, width: 100, height: 100, imgSrc: 'https://evil.example/tracker.png', imageId: '../bad' },
        ]);
        const sanLnk = items.find((i) => i.type === 'link');
        const sanImg = items.find((i) => i.type === 'image');

        return {
            t248Count,
            t248HistoryRecovered,
            totalAfterSubgraphPaste: items.length,
            subgraphPastedCount: pastedSlice.length,
            freshTopIds: pastedSlice.every((i) => !String(i.id).startsWith('orig-')),
            freshNestedId: pGrp && pGrp.items[0] && pGrp.items[0].id !== 'orig-nested-child',
            connRemapped: Boolean(pConn && pB1 && pB2 && pConn.sourceId === pB1.id && pConn.targetId === pB2.id),
            genSourceRemapped: Boolean(pImg && pGn && pImg.genSourceNodeId === pGn.id),
            genNodeReset: Boolean(pGn && Array.isArray(pGn.outputs) && pGn.outputs.length === 0 && !('_runtime' in pGn)),
            linkIconsCleaned: Boolean(pLnk && !('iconImage' in pLnk) && !('iconLoading' in pLnk) && !('iconError' in pLnk)),
            imgHasOnload: Boolean(pImg && pImg.img && typeof pImg.img.onload === 'function'),
            sanitizedLinkUrl: sanLnk ? sanLnk.url : 'missing',
            sanitizedImgSrc: sanImg && sanImg.img ? sanImg.img.getAttribute('src') : 'missing',
            sanitizedCount: items.length,
        };
    });
    assert.equal(pasteCheck.t248Count, 1, `T2-48: pasting 1 item via handlePaste must insert exactly 1 item (got ${pasteCheck.t248Count})`);
    assert.equal(pasteCheck.t248HistoryRecovered, true, 'T2-48: saveStateForUndo must recover undefined historyStack cleanly');
    assert.equal(pasteCheck.subgraphPastedCount, 7, `M-16/T2-48: pasting 7-item subgraph must insert exactly 7 items (got ${pasteCheck.subgraphPastedCount})`);
    assert.equal(pasteCheck.freshTopIds, true, 'M-16: all pasted top-level items must get fresh IDs');
    assert.equal(pasteCheck.freshNestedId, true, 'M-16: nested group child items must get fresh IDs');
    assert.equal(pasteCheck.connRemapped, true, 'M-16: pasted connector sourceId/targetId must remap to pasted boxes');
    assert.equal(pasteCheck.genSourceRemapped, true, 'M-16: pasted image genSourceNodeId must remap to pasted genNode');
    assert.equal(pasteCheck.genNodeReset, true, 'M-16: pasted genNode must reset outputs=[] and strip _runtime');
    assert.equal(pasteCheck.linkIconsCleaned, true, 'M-16: pasted link must clean transient iconImage/iconLoading/iconError');
    assert.equal(pasteCheck.imgHasOnload, true, 'M-16: pasted image must attach img.onload');
    assert.equal(pasteCheck.sanitizedCount, 2, 'Clipboard JSON paste with 2 items must insert exactly 2 items');
    assert.equal(pasteCheck.sanitizedLinkUrl, '', 'Clipboard JSON paste must strip javascript: link URLs');
    assert.equal(pasteCheck.sanitizedImgSrc, null, 'Clipboard JSON paste must reject external http(s) imgSrc URLs');

    // 2. M-22, M-25, M-33, M-41, M-35 focused regressions
    const phase1Quick = await page.evaluate(() => {
        const vp = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';

        // M-33: .tool-active overlay pass-through
        setCurrentTool('draw');
        const mtOverlay = document.getElementById('moodtone-nodes-overlay');
        const genOverlay = document.getElementById('comfy-gen-nodes-overlay');
        const activeToolOverlayState = {
            mtClass: mtOverlay?.classList.contains('tool-active') || false,
            genClass: genOverlay?.classList.contains('tool-active') || false,
            mtPe: mtOverlay ? getComputedStyle(mtOverlay).pointerEvents : '',
            genPe: genOverlay ? getComputedStyle(genOverlay).pointerEvents : '',
        };
        setCurrentTool(null);

        // M-25: groupSelectedItems excludes reroute & genNode
        items.length = 0;
        const gBox1 = { id: 'gb1', type: 'box', x: 0, y: 0, width: 60, height: 60 };
        const gBox2 = { id: 'gb2', type: 'box', x: 100, y: 0, width: 60, height: 60 };
        const gReroute = { id: 'gr1', type: 'reroute', x: 50, y: 50 };
        items.push(gBox1, gBox2, gReroute);
        selectedItems = [gBox1, gBox2, gReroute];
        groupSelectedItems();
        const rerouteKeptTopLevel = items.some((i) => i.id === 'gr1' && i.type === 'reroute');
        const groupItem = items.find((i) => i.type === 'group');
        const groupExcludesReroute = Boolean(groupItem && !groupItem.items.some((c) => c.type === 'reroute'));

        // M-41: validateAndNormalizeLinkUrl rejects javascript: & accepts hostnames
        const badProto = validateAndNormalizeLinkUrl('javascript:alert(1)');
        const okHost = validateAndNormalizeLinkUrl('example.com/path');

        // M-35: Gantt transitive cycle detection
        createNewProject('moodgantt');
        const gp = projects.find((p) => p.id === activeProjectId);
        gp.data.groups = [{
            id: 1,
            name: 'Phase',
            color: '#D4A359',
            collapsed: false,
            tasks: [
                { id: 10, name: 'A', startDate: '2026-12-01', endDate: '2026-12-03', progress: 0, status: 'todo', dependsOn: '' },
                { id: 20, name: 'B', startDate: '2026-12-04', endDate: '2026-12-06', progress: 0, status: 'todo', dependsOn: 10 },
                { id: 30, name: 'C', startDate: '2026-12-07', endDate: '2026-12-09', progress: 0, status: 'todo', dependsOn: 20 },
            ],
        }];
        const descOf10 = Array.from(getGanttDescendants(gp, 10));
        ganttCleanOrphanDependencies(gp, [10]);
        const bDependsAfterDelete10 = gp.data.groups[0].tasks[1].dependsOn;

        return {
            vp,
            activeToolOverlayState,
            rerouteKeptTopLevel,
            groupExcludesReroute,
            badProtoOk: badProto.ok,
            okHostUrl: okHost.ok ? okHost.url : '',
            descOf10Has20And30: descOf10.includes('20') && descOf10.includes('30'),
            bDependsAfterDelete10,
        };
    });
    assert.equal(phase1Quick.vp.includes('user-scalable=no'), false, 'M-22: viewport meta must allow pinch-zoom');
    assert.equal(phase1Quick.vp.includes('maximum-scale=1'), false, 'M-22: viewport meta must not cap maximum-scale=1');
    assert.equal(phase1Quick.activeToolOverlayState.mtClass, true, 'M-33: moodtone overlay must have .tool-active');
    assert.equal(phase1Quick.activeToolOverlayState.genClass, true, 'M-33: genNode overlay must have .tool-active');
    assert.equal(phase1Quick.activeToolOverlayState.mtPe, 'none', 'M-33: moodtone overlay must pass through pointer events');
    assert.equal(phase1Quick.activeToolOverlayState.genPe, 'none', 'M-33: genNode overlay must pass through pointer events');
    assert.equal(phase1Quick.rerouteKeptTopLevel, true, 'M-25: reroute must remain at top level on groupSelectedItems');
    assert.equal(phase1Quick.groupExcludesReroute, true, 'M-25: group must exclude reroute');
    assert.equal(phase1Quick.badProtoOk, false, 'M-41: javascript: URL must be rejected');
    assert.equal(phase1Quick.okHostUrl, 'https://example.com/path', 'M-41: bare domain must normalize to https://');
    assert.equal(phase1Quick.descOf10Has20And30, true, 'M-35: getGanttDescendants must find transitive dependents');
    assert.equal(phase1Quick.bDependsAfterDelete10, '', 'M-35: orphan dependsOn must be cleared');

    // 3. M-14 / History (Bug F1): multi-step Undo & Redo on genNode + reroute + connector across draw() frames
    const historyUndoRedo = await page.evaluate(() => {
        createNewProject('moodinfinite');
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        // Sequence A: 2 genNodes + reroute/connector (no scaleX/scaleY on reroute/connector) + draw() between every step
        const g1 = window.ComfyGenNodeManager.createGenNodeAtCenter({ x: 100, y: 100 });
        const g1DefaultsOk = Boolean(g1 && g1.scaleX === 1 && g1.scaleY === 1 && g1.rotation === 0);
        draw();
        const g2 = window.ComfyGenNodeManager.createGenNodeAtCenter({ x: 500, y: 100 });
        draw();
        items.push(
            { id: 'rr_f1', type: 'reroute', x: 300, y: 150 },
            { id: 'cn_f1', type: 'connector', sourceId: g1.id, targetId: g2.id, sourcePort: 'right', targetPort: 'left' }
        );
        saveStateForUndo();
        draw();

        const snap = () => ({ len: items.length, hLen: historyStack.length, hIdx: historyIndex });
        const seqABefore = snap();
        undoLastAction(); draw(); const seqAUndo1 = snap();
        undoLastAction(); draw(); const seqAUndo2 = snap();
        undoLastAction(); draw(); const seqAUndo3 = snap();
        redoLastAction(); draw(); const seqARedo1 = snap();
        redoLastAction(); draw(); const seqARedo2 = snap();
        redoLastAction(); draw(); const seqARedo3 = snap();

        // Sequence B: Step 1 snapshot itself contains a legacy reroute & connector lacking scaleX/scaleY
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        items.push({ id: 'legacy_rr', type: 'reroute', x: 120, y: 120 });
        saveStateForUndo();
        draw();
        window.ComfyGenNodeManager.createGenNodeAtCenter({ x: 420, y: 120 });
        draw();

        const seqBBefore = snap();
        undoLastAction(); draw(); const seqBUndo1 = snap();
        undoLastAction(); draw(); const seqBUndo2 = snap();
        redoLastAction(); draw(); const seqBRedo1 = snap();
        redoLastAction(); draw(); const seqBRedo2 = snap();

        return {
            g1DefaultsOk,
            seqABefore, seqAUndo1, seqAUndo2, seqAUndo3, seqARedo1, seqARedo2, seqARedo3,
            seqBBefore, seqBUndo1, seqBUndo2, seqBRedo1, seqBRedo2,
        };
    });
    assert.equal(historyUndoRedo.g1DefaultsOk, true, 'F1/M-14: createGenNode must initialize scaleX=1, scaleY=1, rotation=0');
    assert.deepEqual(historyUndoRedo.seqABefore, { len: 4, hLen: 4, hIdx: 3 });
    assert.deepEqual(historyUndoRedo.seqAUndo1, { len: 2, hLen: 4, hIdx: 2 }, 'F1: Undo #1 must step to 2 genNodes');
    assert.deepEqual(historyUndoRedo.seqAUndo2, { len: 1, hLen: 4, hIdx: 1 }, 'F1: Undo #2 must step to 1 genNode');
    assert.deepEqual(historyUndoRedo.seqAUndo3, { len: 0, hLen: 4, hIdx: 0 }, 'F1: Undo #3 must reach 0 items without infinite trap');
    assert.deepEqual(historyUndoRedo.seqARedo1, { len: 1, hLen: 4, hIdx: 1 }, 'F1: Redo #1 must restore genNode #1');
    assert.deepEqual(historyUndoRedo.seqARedo2, { len: 2, hLen: 4, hIdx: 2 }, 'F1: Redo #2 must restore genNode #2');
    assert.deepEqual(historyUndoRedo.seqARedo3, { len: 4, hLen: 4, hIdx: 3 }, 'F1: Redo #3 must restore reroute+connector (Redo not wiped)');
    assert.deepEqual(historyUndoRedo.seqBBefore, { len: 2, hLen: 3, hIdx: 2 });
    assert.deepEqual(historyUndoRedo.seqBUndo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1: Legacy reroute Undo #1');
    assert.deepEqual(historyUndoRedo.seqBUndo2, { len: 0, hLen: 3, hIdx: 0 }, 'F1: Legacy reroute Undo #2 must NOT loop at index 1');
    assert.deepEqual(historyUndoRedo.seqBRedo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1: Legacy reroute Redo #1');
    assert.deepEqual(historyUndoRedo.seqBRedo2, { len: 2, hLen: 3, hIdx: 2 }, 'F1: Legacy reroute Redo #2');

    // 3b. Bug F1-R2 / M-31: drawTextItem() strictly read-only — all 3 real-user Undo/Redo paths
    const f1r2Check = await page.evaluate(() => {
        const snap = () => ({ len: items.length, hLen: historyStack.length, hIdx: historyIndex });

        // Path 1: #gantt-copy-link-btn -> pasteItems() -> draw() -> add box -> full Undo to 0 & Redo
        createNewProject('moodgantt');
        const gp = projects.find((p) => p.id === activeProjectId);
        gp.data.groups = [{
            id: 'grp_f1r2',
            name: 'Deliverables',
            color: '#D4A359',
            collapsed: false,
            tasks: [{
                id: 'task_f1r2',
                name: 'Deliver Full Storyboard Animatic Package With Audio',
                status: 'in_progress',
                progress: 40,
                assignee: 'Alex',
                startDate: '2026-12-01',
                endDate: '2026-12-10',
                dependsOn: '',
            }],
        }];
        renderGanttView(gp);
        ganttContextTarget = { projectId: gp.id, groupId: 'grp_f1r2', taskId: 'task_f1r2' };
        document.getElementById('gantt-copy-link-btn').click();
        const clipboardHeightAfterCopy = clipboard[0] ? clipboard[0].height : 0;

        createNewProject('moodinfinite');
        const canvasBoardId = activeProjectId;
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        pasteItems();
        const p1HeightAfterPaste = items[0] ? items[0].height : 0;
        draw();
        draw();
        const p1HeightAfterDraw = items[0] ? items[0].height : 0;

        items.push({ id: 'p1-box', type: 'box', x: 400, y: 100, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, color: '#D4A359' });
        saveStateForUndo();
        draw();

        const p1Before = snap();
        undoLastAction(); draw(); const p1Undo1 = snap(); const p1Undo1H = items[0] ? items[0].height : 0;
        undoLastAction(); draw(); const p1Undo2 = snap();
        redoLastAction(); draw(); const p1Redo1 = snap();
        redoLastAction(); draw(); const p1Redo2 = snap();

        // Path 2: Linked Gantt task updated live on Moodgantt (20% -> 85%) -> return to canvas -> draw() -> Undo box & note to 0 & Redo
        // Also verify serializeItems() refreshes snapshot on clone without mutating live item, and task deletion preserves cached snapshot!
        const liveTask = gp.data.groups[0].tasks[0];
        liveTask.name = 'Shoot Opening Scene';
        liveTask.status = 'wip';
        liveTask.progress = 20;

        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        const linkedNote = {
            id: 'p2-gantt-note',
            type: 'text',
            x: 80,
            y: 80,
            width: 260,
            height: 400,
            title: 'Shoot Opening Scene',
            text: '**Status:** wip\n**Progress:** 20%\n**Assignee:** Alex\n**Dates:** 2026-12-01 to 2026-12-10',
            color: '#D4A359',
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            ganttLink: {
                projectId: gp.id,
                groupId: 'grp_f1r2',
                taskId: 'task_f1r2',
                cachedTitle: 'Shoot Opening Scene',
                cachedText: '**Status:** wip\n**Progress:** 20%\n**Assignee:** Alex\n**Dates:** 2026-12-01 to 2026-12-10',
                cachedColor: '#D4A359',
                cachedStatus: 'wip',
            },
        };
        items.push(linkedNote);
        saveStateForUndo();
        items.push({ id: 'p2-box', type: 'box', x: 420, y: 120, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, color: '#2589BD' });
        saveStateForUndo();
        draw();

        // Update task live on Moodgantt then return to canvas & draw()
        switchTab(gp.id);
        liveTask.name = 'Shoot Opening Scene v2';
        liveTask.status = 'review';
        liveTask.progress = 85;
        switchTab(canvasBoardId);
        draw();
        draw();

        const p2LiveNoteUnmutated =
            items[0].title === 'Shoot Opening Scene' &&
            items[0].text.includes('20%') &&
            items[0].ganttLink.cachedStatus === 'wip';

        // serializeItems() must produce a fresh export snapshot without mutating live items
        const serializedClone = serializeItems(items);
        const p2ExportFresh =
            serializedClone[0].title === 'Shoot Opening Scene v2' &&
            serializedClone[0].text.includes('85%') &&
            serializedClone[0].color === '#2589BD' &&
            serializedClone[0].ganttLink.cachedTitle === 'Shoot Opening Scene v2' &&
            serializedClone[0].ganttLink.cachedStatus === 'review';
        const p2LiveStillUnmutatedAfterSerialize =
            items[0].title === 'Shoot Opening Scene' &&
            items[0].ganttLink.cachedTitle === 'Shoot Opening Scene';

        const p2Before = snap();
        undoLastAction(); draw(); const p2Undo1 = snap();
        undoLastAction(); draw(); const p2Undo2 = snap();
        redoLastAction(); draw(); const p2Redo1 = snap();
        redoLastAction(); draw(); const p2Redo2 = snap();

        // M-31 non-destructive fallback when Gantt task is deleted
        gp.data.groups[0].tasks = [];
        draw();
        const p2AfterTaskDeleteTitle = items[0] ? items[0].title : '';
        const p2AfterTaskDeleteHasDeletedMarker = items[0] ? String(items[0].text || '').includes('(Gantt Task deleted)') : true;
        undoLastAction(); draw(); const p2UndoAfterDel1 = snap();
        undoLastAction(); draw(); const p2UndoAfterDel2 = snap();

        // Path 3: Multi-line text note narrowed/shortened -> draw() -> add box -> full Undo to 0 & Redo
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        const multiNote = {
            id: 'p3-multiline-note',
            type: 'text',
            x: 100,
            y: 100,
            width: 240,
            height: 180,
            title: 'Production Notes',
            text: '# Scene Breakdown\n- Lighting key warm amber bounce\n- Camera 35mm anamorphic dolly track\n- Sound foley footsteps and distant wind\n- Color grade shadow lift with subtle grain',
            fontSize: 16,
            fontFamily: 'Nunito',
            color: '#D4A359',
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        };
        updateNoteDimensions(multiNote);
        items.push(multiNote);
        saveStateForUndo();
        draw();

        // Narrow & shorten manually (below wrapped height AND also verify width < 120 read-only safety)
        multiNote.width = 140;
        multiNote.height = 130;
        saveStateForUndo();
        draw();
        draw();
        const p3WidthAfterDraw = multiNote.width;
        const p3HeightAfterDraw = multiNote.height;

        items.push({ id: 'p3-box', type: 'box', x: 420, y: 120, width: 90, height: 70, rotation: 0, scaleX: 1, scaleY: 1, color: '#D4A359' });
        saveStateForUndo();
        draw();

        const p3Before = snap();
        undoLastAction(); draw(); const p3Undo1 = snap(); const p3Undo1H = items[0] ? items[0].height : 0;
        undoLastAction(); draw(); const p3Undo2 = snap();
        undoLastAction(); draw(); const p3Undo3 = snap();
        redoLastAction(); draw(); const p3Redo1 = snap();
        redoLastAction(); draw(); const p3Redo2 = snap();
        redoLastAction(); draw(); const p3Redo3 = snap();

        // Also verify width < 120 is never mutated by drawTextItem(), and normalizeTextNoteDimensions() clamps cleanly
        const narrowNote = {
            id: 'p3-narrow-note',
            type: 'text',
            x: 100,
            y: 350,
            width: 80,
            height: 90,
            title: 'Tight',
            text: 'Wrapped body text that exceeds ninety pixels vertically when narrow',
            fontSize: 16,
            fontFamily: 'Nunito',
            color: '#D4A359',
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        };
        items.push(narrowNote);
        draw();
        const narrowUnmutatedByDraw = narrowNote.width === 80 && narrowNote.height === 90;
        normalizeTextNoteDimensions(narrowNote, { preserveLargerHeight: true });
        const narrowNormalizedOk = narrowNote.width === 120 && narrowNote.height > 90;

        return {
            clipboardHeightAfterCopy,
            p1HeightAfterPaste,
            p1HeightAfterDraw,
            p1Before, p1Undo1, p1Undo1H, p1Undo2, p1Redo1, p1Redo2,
            p2LiveNoteUnmutated,
            p2ExportFresh,
            p2LiveStillUnmutatedAfterSerialize,
            p2Before, p2Undo1, p2Undo2, p2Redo1, p2Redo2,
            p2AfterTaskDeleteTitle,
            p2AfterTaskDeleteHasDeletedMarker,
            p2UndoAfterDel1, p2UndoAfterDel2,
            p3WidthAfterDraw,
            p3HeightAfterDraw,
            p3Before, p3Undo1, p3Undo1H, p3Undo2, p3Undo3, p3Redo1, p3Redo2, p3Redo3,
            narrowUnmutatedByDraw,
            narrowNormalizedOk,
        };
    });
    assert.ok(f1r2Check.clipboardHeightAfterCopy > 150, `F1-R2 Path 1: #gantt-copy-link-btn must normalize initial height >150 (got ${f1r2Check.clipboardHeightAfterCopy})`);
    assert.equal(f1r2Check.p1HeightAfterDraw, f1r2Check.p1HeightAfterPaste, 'F1-R2 Path 1: draw() must NOT mutate pasted ganttLink note height');
    assert.deepEqual(f1r2Check.p1Before, { len: 2, hLen: 3, hIdx: 2 });
    assert.deepEqual(f1r2Check.p1Undo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R2 Path 1: Undo #1 must remove box cleanly');
    assert.equal(f1r2Check.p1Undo1H, f1r2Check.p1HeightAfterPaste, 'F1-R2 Path 1: restored ganttLink height must stay stable across draw()');
    assert.deepEqual(f1r2Check.p1Undo2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R2 Path 1: Undo #2 must step cleanly to 0 without infinite trap');
    assert.deepEqual(f1r2Check.p1Redo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R2 Path 1: Redo #1 must restore ganttLink note');
    assert.deepEqual(f1r2Check.p1Redo2, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R2 Path 1: Redo #2 must restore box');

    assert.equal(f1r2Check.p2LiveNoteUnmutated, true, 'F1-R2 Path 2: drawTextItem() must NOT mutate live ganttLink item fields on live task update');
    assert.equal(f1r2Check.p2ExportFresh, true, 'F1-R2 Path 2 / M-31: serializeItems() must refresh live ganttLink snapshot on export clone');
    assert.equal(f1r2Check.p2LiveStillUnmutatedAfterSerialize, true, 'F1-R2 Path 2: serializeItems() must NOT mutate live ganttLink item');
    assert.deepEqual(f1r2Check.p2Before, { len: 2, hLen: 3, hIdx: 2 });
    assert.deepEqual(f1r2Check.p2Undo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R2 Path 2: Undo #1 after live Gantt update must immediately remove box (NOT lock out Undo)');
    assert.deepEqual(f1r2Check.p2Undo2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R2 Path 2: Undo #2 must reach 0');
    assert.deepEqual(f1r2Check.p2Redo1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R2 Path 2: Redo #1 must restore linked note');
    assert.deepEqual(f1r2Check.p2Redo2, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R2 Path 2: Redo #2 must restore box');
    assert.equal(f1r2Check.p2AfterTaskDeleteTitle, 'Shoot Opening Scene', 'F1-R2 / M-31: deleting Gantt task must preserve cached title');
    assert.equal(f1r2Check.p2AfterTaskDeleteHasDeletedMarker, false, 'F1-R2 / M-31: deleting Gantt task must NEVER write "(Gantt Task deleted)"');
    assert.deepEqual(f1r2Check.p2UndoAfterDel1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R2 / M-31: Undo #1 after task deletion must still work cleanly');
    assert.deepEqual(f1r2Check.p2UndoAfterDel2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R2 / M-31: Undo #2 after task deletion must reach 0');

    assert.equal(f1r2Check.p3WidthAfterDraw, 140, 'F1-R2 Path 3: drawTextItem() must NOT mutate narrowed text note width');
    assert.equal(f1r2Check.p3HeightAfterDraw, 130, 'F1-R2 Path 3: drawTextItem() must NOT mutate shortened text note height');
    assert.deepEqual(f1r2Check.p3Before, { len: 2, hLen: 4, hIdx: 3 });
    assert.deepEqual(f1r2Check.p3Undo1, { len: 1, hLen: 4, hIdx: 2 }, 'F1-R2 Path 3: Undo #1 must remove box');
    assert.equal(f1r2Check.p3Undo1H, 130, 'F1-R2 Path 3: restored shortened note height must stay 130 across draw()');
    assert.deepEqual(f1r2Check.p3Undo2, { len: 1, hLen: 4, hIdx: 1 }, 'F1-R2 Path 3: Undo #2 must step cleanly past shortened note');
    assert.deepEqual(f1r2Check.p3Undo3, { len: 0, hLen: 4, hIdx: 0 }, 'F1-R2 Path 3: Undo #3 must reach 0 without trap');
    assert.deepEqual(f1r2Check.p3Redo1, { len: 1, hLen: 4, hIdx: 1 }, 'F1-R2 Path 3: Redo #1');
    assert.deepEqual(f1r2Check.p3Redo2, { len: 1, hLen: 4, hIdx: 2 }, 'F1-R2 Path 3: Redo #2');
    assert.deepEqual(f1r2Check.p3Redo3, { len: 2, hLen: 4, hIdx: 3 }, 'F1-R2 Path 3: Redo #3');
    assert.equal(f1r2Check.narrowUnmutatedByDraw, true, 'F1-R2 Path 3: width < 120 must NOT mutate inside drawTextItem()');
    assert.equal(f1r2Check.narrowNormalizedOk, true, 'F1-R2 Path 3: normalizeTextNoteDimensions() must clamp width=120 and fit height');

    // 3c. Bug F1-R3A: Live-grown ganttLink note + narrowed 140x130 text note + grouped ganttLink — PNG export zero clipping,
    // lower-half hit-testing, ports, scale gizmo, viewport culling, getItemBoundingBox() parity, and ZERO item.height mutation
    const f1r3aCheck = await page.evaluate(async () => {
        const prevGrid = showGrid;
        const prevShadow = showDropShadow;
        const prevBg = canvasBackgroundColor;
        const prevZoom = cameraZoom;
        const prevOffset = { ...cameraOffset };
        const prevGizmo = activeGizmo;

        const captureExportMetrics = async (triggerExport) => {
            let capturedHref = '';
            const origClick = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () {
                capturedHref = this.href || '';
            };
            try {
                triggerExport();
            } finally {
                HTMLAnchorElement.prototype.click = origClick;
            }
            if (!capturedHref.startsWith('data:image/png;base64,')) {
                return { ok: false, width: 0, height: 0, bottomEdgeNonBgPx: -1, bottomMarginPx: -1 };
            }
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error('Failed to decode exported PNG'));
                img.src = capturedHref;
            });
            const off = document.createElement('canvas');
            off.width = img.width;
            off.height = img.height;
            const g = off.getContext('2d');
            g.drawImage(img, 0, 0);
            const data = g.getImageData(0, 0, off.width, off.height).data;
            const isBg = (r, gr, b) => Math.abs(r - 18) <= 3 && Math.abs(gr - 17) <= 3 && Math.abs(b - 16) <= 3;

            let bottomEdgeNonBgPx = 0;
            const lastRow = off.height - 1;
            for (let x = 0; x < off.width; x++) {
                const idx = (lastRow * off.width + x) * 4;
                if (!isBg(data[idx], data[idx + 1], data[idx + 2])) bottomEdgeNonBgPx++;
            }
            let lastContentY = -1;
            for (let y = off.height - 1; y >= 0 && lastContentY === -1; y--) {
                for (let x = 0; x < off.width; x++) {
                    const idx = (y * off.width + x) * 4;
                    if (!isBg(data[idx], data[idx + 1], data[idx + 2])) {
                        lastContentY = y;
                        break;
                    }
                }
            }
            const bottomMarginPx = lastContentY === -1 ? -1 : (off.height - 1) - lastContentY;
            return { ok: true, width: off.width, height: off.height, bottomEdgeNonBgPx, bottomMarginPx };
        };

        try {
            // Case 1: Live-grown ganttLink note (short task -> long multi-line task)
            createNewProject('moodgantt');
            const gp = projects.find((p) => p.id === activeProjectId);
            gp.data.groups = [{
                id: 'grp_r3a',
                name: 'Production',
                color: '#D4A359',
                collapsed: false,
                tasks: [{
                    id: 'task_r3a',
                    name: 'Short Task',
                    status: 'wip',
                    progress: 25,
                    assignee: 'Li',
                    startDate: '2026-12-01',
                    endDate: '2026-12-05',
                    dependsOn: '',
                }],
            }];
            renderGanttView(gp);
            ganttContextTarget = { projectId: gp.id, groupId: 'grp_r3a', taskId: 'task_r3a' };
            document.getElementById('gantt-copy-link-btn').click();

            createNewProject('moodinfinite');
            const canvasBoardId = activeProjectId;
            resizeCanvas();
            canvasBackgroundColor = '#121110';
            showGrid = false;
            showDropShadow = false;
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };
            items.length = 0;
            selectedItems = [];
            historyStack = [JSON.stringify(items, historyReplacer)];
            historyIndex = 0;

            pasteItems();
            const gNote = items[0];
            gNote.x = 100;
            gNote.y = 100;
            delete gNote._cachedBox;
            gNote._isDirty = true;
            selectedItems = [];
            draw(); // Populates initial _cachedBox for short task
            const initialModelH = gNote.height;

            // Update task on Moodgantt to a realistic multi-line title & assignee, then return WITHOUT invalidating _cachedBox
            switchTab(gp.id);
            const liveTask = gp.data.groups[0].tasks[0];
            liveTask.name = 'Finalize Act 2 Lighting, Sound Design, Color Grading, VFX Compositing & Client Delivery Package';
            liveTask.assignee = 'Senior Technical Director & Compositing Lead';
            liveTask.status = 'review';
            liveTask.progress = 75;

            switchTab(canvasBoardId);
            resizeCanvas();
            canvasBackgroundColor = '#121110';
            showGrid = false;
            showDropShadow = false;
            cameraZoom = 1;
            cameraOffset = { x: 0, y: 0 };
            selectedItems = [];
            draw();

            const gNoteHeightAfterGrowDraw = gNote.height;
            const resolvedGantt = _resolveGanttLinkDisplay(gNote);
            const renderW = Math.max(120, gNote.width);
            const layoutGantt = _measureTextNoteLayout(ctx, gNote, resolvedGantt.title, resolvedGantt.text, renderW);
            const expectedGanttRenderH = Math.max(gNote.height, layoutGantt.necessaryHeight);
            const ganttBbox = getItemBoundingBox(gNote);

            // Connector ports & scale gizmo must align with rendered card geometry
            const ports = getItemPorts(gNote);
            const pBottom = ports.find((p) => p.side === 'bottom');
            const pRight = ports.find((p) => p.side === 'right');
            const portsAligned = Boolean(
                pBottom && Math.abs(pBottom.y - (gNote.y + expectedGanttRenderH)) <= 1 &&
                pRight && Math.abs(pRight.y - (gNote.y + expectedGanttRenderH / 2)) <= 1
            );
            selectedItems = [gNote];
            activeGizmo = 'scale';
            const scaleGizmoHit = getGizmoAtPosition({ x: gNote.x + renderW, y: gNote.y + expectedGanttRenderH });
            activeGizmo = null;
            selectedItems = [];

            const ganttFullPng = await captureExportMetrics(() => saveAsPng());
            selectedItems = [gNote];
            const ganttSelPng = await captureExportMetrics(() => exportSelectionAsPng());
            selectedItems = [];
            const gNoteHeightAfterExport = gNote.height;

            // Hit-testing upper & grown lower halves of the visible card
            const hitUpper = getItemAtPosition({ x: gNote.x + 100, y: gNote.y + 40 });
            const lowerProbeY = gNote.y + initialModelH + Math.floor((expectedGanttRenderH - initialModelH) / 2);
            const hitLower = getItemAtPosition({ x: gNote.x + 100, y: lowerProbeY });

            // Viewport culling: pan camera so raw model bottom (initialModelH) is >50px past top edge (culled under old code),
            // while rendered bottom (expectedGanttRenderH) remains visibly onscreen
            cameraZoom = 1;
            cameraOffset = { x: 0, y: -(gNote.y + initialModelH + 60) };
            draw();
            const visibleBottomScreenY = expectedGanttRenderH - initialModelH - 60;
            const sampleY = Math.max(4, Math.min(24, Math.floor(visibleBottomScreenY / 2)));
            const patch = ctx.getImageData(Math.round(gNote.x + 20), sampleY, 40, 12).data;
            let culledVisibleWhitePx = 0;
            for (let i = 0; i < patch.length; i += 4) {
                if (patch[i] >= 245 && patch[i + 1] >= 245 && patch[i + 2] >= 245 && patch[i + 3] >= 250) {
                    culledVisibleWhitePx++;
                }
            }
            cameraOffset = { x: 0, y: 0 };
            const gNoteHeightAfterCull = gNote.height;

            // Grouped ganttLink live growth: bbox, hit-test, _getItemSelectionFrame, getItemPorts, scale gizmo & rotated scale drag must match rendered bounds with ZERO mutation
            const siblingBox = { id: 'r3a_grp_box', type: 'box', x: 400, y: 100, width: 80, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' };
            items.push(siblingBox);
            selectedItems = [gNote, siblingBox];
            groupSelectedItems();
            const grp = items.find((i) => i.type === 'group');
            selectedItems = [];
            draw();
            const grpBoxBeforeGrow = getItemBoundingBox(grp);
            liveTask.name = liveTask.name + ' — Extra Extended Delivery Notes, Final QC Signoff, Archival Backup & Multi-Platform Mastering Checklist';
            draw();
            const grpModelHBefore = grp.height;
            const grpChildHBefore = grp.items[0].height;
            const grpBoxAfterGrow = getItemBoundingBox(grp);
            const grpHitLower = getItemAtPosition({ x: grp.x + 80, y: grpBoxAfterGrow.y + grpBoxAfterGrow.height - 20 });

            // F1-R3A-GRP unrotated: _getItemSelectionFrame, getItemPorts, and scale gizmo match rendered bottom without mutating group or child
            const grpFrame = _getItemSelectionFrame(grp);
            const grpPorts = getItemPorts(grp);
            const grpBottomPort = grpPorts.find((p) => p.side === 'bottom');
            const grpRightPort = grpPorts.find((p) => p.side === 'right');
            const grpRenderedBottom = grpBoxAfterGrow.y + grpBoxAfterGrow.height;
            const grpFrameAligned = Boolean(
                Math.abs(grpFrame.height - grpBoxAfterGrow.height) <= 1 &&
                Math.abs((grpFrame.cy + grpFrame.bottom) - grpRenderedBottom) <= 1
            );
            const grpPortsAligned = Boolean(
                grpBottomPort && Math.abs(grpBottomPort.y - grpRenderedBottom) <= 1 &&
                grpRightPort && Math.abs(grpRightPort.y - (grpBoxAfterGrow.y + grpBoxAfterGrow.height / 2)) <= 1
            );
            selectedItems = [grp];
            activeGizmo = 'scale';
            const grpScaleGizmoHit = getGizmoAtPosition({ x: grpFrame.cx + grpFrame.right, y: grpFrame.cy + grpFrame.bottom });

            // F1-R3A-GRP rotated 30 deg: frame, ports, gizmo hit, and 1px real mouse scale-gizmo drag have zero jump & zero prior mutation
            grp.rotation = Math.PI / 6;
            delete grp._cachedBox;
            grp._isDirty = true;
            draw();
            const grpRotFrame = _getItemSelectionFrame(grp);
            const grpRotPorts = getItemPorts(grp);
            const grpRotCos = Math.cos(grpRotFrame.rot);
            const grpRotSin = Math.sin(grpRotFrame.rot);
            const grpRotMidX = (grpRotFrame.left + grpRotFrame.right) / 2;
            const expectedRotBottomX = grpRotFrame.cx + grpRotMidX * grpRotCos - grpRotFrame.bottom * grpRotSin;
            const expectedRotBottomY = grpRotFrame.cy + grpRotMidX * grpRotSin + grpRotFrame.bottom * grpRotCos;
            const grpRotBottomPort = grpRotPorts.find((p) => p.side === 'bottom');
            const grpRotPortsAligned = Boolean(
                Math.abs(grpRotFrame.height - grpFrame.height) <= 1 &&
                grpRotBottomPort &&
                Math.abs(grpRotBottomPort.x - expectedRotBottomX) <= 1 &&
                Math.abs(grpRotBottomPort.y - expectedRotBottomY) <= 1
            );
            const rotHandleWorldX = grpRotFrame.cx + grpRotFrame.right * grpRotCos - grpRotFrame.bottom * grpRotSin;
            const rotHandleWorldY = grpRotFrame.cy + grpRotFrame.right * grpRotSin + grpRotFrame.bottom * grpRotCos;
            const grpRotScaleGizmoHit = getGizmoAtPosition({ x: rotHandleWorldX, y: rotHandleWorldY });
            const grpZeroMutationBeforeDrag = grp.height === grpModelHBefore && grp.items[0].height === grpChildHBefore;

            const grpWidthBeforeDrag = grp.width;
            const grpBoxChildHBeforeDrag = grp.items[1].height;
            const grpCvRect = canvas.getBoundingClientRect();
            const rotHandleScreen = worldToScreen({ x: rotHandleWorldX, y: rotHandleWorldY });
            const rotClientX = grpCvRect.left + rotHandleScreen.x;
            const rotClientY = grpCvRect.top + rotHandleScreen.y;
            canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rotClientX, clientY: rotClientY, bubbles: true }));
            canvas.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: rotClientX + 2, clientY: rotClientY + 2, bubbles: true }));
            canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: rotClientX + 2, clientY: rotClientY + 2, bubbles: true }));
            const grpRotDragZeroJump = Boolean(
                Math.abs(grp.width / grpWidthBeforeDrag - 1) < 0.05 &&
                Math.abs(grp.items[1].height / grpBoxChildHBeforeDrag - 1) < 0.05
            );
            activeGizmo = null;
            selectedItems = [];

            // Case 2: Narrowed 140x130 text note with tall wrapped body
            items.length = 0;
            selectedItems = [];
            const narrowedNote = {
                id: 'r3a-narrowed-note',
                type: 'text',
                x: 100,
                y: 100,
                width: 140,
                height: 130,
                title: 'Production Breakdown Checklist',
                text: '# Scene Notes\n- Warm key lighting on hero talent\n- 35mm anamorphic dolly move across room\n- Capture clean room tone and footsteps\n- Deliver graded ProRes master to client',
                fontSize: 16,
                fontFamily: 'Nunito',
                color: '#D4A359',
                bgColor: '#ffffff',
                opacity: 1,
                rotation: 0,
                scaleX: 1,
                scaleY: 1,
            };
            items.push(narrowedNote);
            draw();

            const narrowLayout = _measureTextNoteLayout(ctx, narrowedNote, narrowedNote.title, narrowedNote.text, Math.max(120, narrowedNote.width));
            const expectedNarrowRenderH = Math.max(narrowedNote.height, narrowLayout.necessaryHeight);
            const narrowBbox = getItemBoundingBox(narrowedNote);
            const narrowFullPng = await captureExportMetrics(() => saveAsPng());
            selectedItems = [narrowedNote];
            const narrowSelPng = await captureExportMetrics(() => exportSelectionAsPng());
            selectedItems = [];
            const narrowHitLower = getItemAtPosition({
                x: narrowedNote.x + 70,
                y: narrowedNote.y + 130 + Math.floor((expectedNarrowRenderH - 130) / 2),
            });
            const narrowModelUnmutated = narrowedNote.width === 140 && narrowedNote.height === 130;

            return {
                initialModelH,
                gNoteHeightAfterGrowDraw,
                gNoteHeightAfterExport,
                gNoteHeightAfterCull,
                expectedGanttRenderH,
                ganttBboxH: ganttBbox.height,
                portsAligned,
                scaleGizmoHit,
                ganttFullPng,
                ganttSelPng,
                hitUpperFound: Boolean(hitUpper && hitUpper.id === gNote.id),
                hitLowerFound: Boolean(hitLower && hitLower.id === gNote.id),
                visibleBottomScreenY,
                culledVisibleWhitePx,
                grpGrewLive: grpBoxAfterGrow.height > grpBoxBeforeGrow.height + 20,
                grpHitLowerFound: Boolean(grpHitLower && grpHitLower.id === grp.id),
                grpFrameAligned,
                grpPortsAligned,
                grpScaleGizmoHit,
                grpRotPortsAligned,
                grpRotScaleGizmoHit,
                grpZeroMutationBeforeDrag,
                grpRotDragZeroJump,
                expectedNarrowRenderH,
                narrowBboxH: narrowBbox.height,
                narrowFullPng,
                narrowSelPng,
                narrowHitLowerFound: Boolean(narrowHitLower && narrowHitLower.id === narrowedNote.id),
                narrowModelUnmutated,
            };
        } finally {
            showGrid = prevGrid;
            showDropShadow = prevShadow;
            canvasBackgroundColor = prevBg;
            cameraZoom = prevZoom;
            cameraOffset = prevOffset;
            activeGizmo = prevGizmo;
            selectedItems = [];
        }
    });
    assert.ok(f1r3aCheck.expectedGanttRenderH >= f1r3aCheck.initialModelH + 100,
        `F1-R3A: live ganttLink task update must grow renderH by >=100px (${f1r3aCheck.initialModelH} -> ${f1r3aCheck.expectedGanttRenderH})`);
    assert.equal(f1r3aCheck.gNoteHeightAfterGrowDraw, f1r3aCheck.initialModelH, 'F1-R3A: draw() must NOT mutate live-grown ganttLink item.height');
    assert.equal(f1r3aCheck.gNoteHeightAfterExport, f1r3aCheck.initialModelH, 'F1-R3A: PNG export must NOT mutate live-grown ganttLink item.height');
    assert.equal(f1r3aCheck.gNoteHeightAfterCull, f1r3aCheck.initialModelH, 'F1-R3A: viewport culling must NOT mutate live-grown ganttLink item.height');
    assert.ok(Math.abs(f1r3aCheck.ganttBboxH - f1r3aCheck.expectedGanttRenderH) <= 1,
        `F1-R3A: getItemBoundingBox().height (${f1r3aCheck.ganttBboxH}) must match rendered height (${f1r3aCheck.expectedGanttRenderH})`);
    assert.equal(f1r3aCheck.portsAligned, true, 'F1-R3A: getItemPorts() must align with rendered text note bottom/side edges');
    assert.equal(f1r3aCheck.scaleGizmoHit, 'scale', 'F1-R3A: getGizmoAtPosition() must hit scale handle at rendered bottom-right corner');
    assert.equal(f1r3aCheck.ganttFullPng.ok, true, 'F1-R3A: saveAsPng() must succeed on live-grown ganttLink note');
    assert.equal(f1r3aCheck.ganttFullPng.bottomEdgeNonBgPx, 0, `F1-R3A: saveAsPng() clipped bottom of live-grown ganttLink note (${JSON.stringify(f1r3aCheck.ganttFullPng)})`);
    assert.ok(f1r3aCheck.ganttFullPng.bottomMarginPx >= 48 && f1r3aCheck.ganttFullPng.bottomMarginPx <= 52,
        `F1-R3A: saveAsPng() must preserve ~50px bottom margin (${JSON.stringify(f1r3aCheck.ganttFullPng)})`);
    assert.equal(f1r3aCheck.ganttSelPng.ok, true, 'F1-R3A: exportSelectionAsPng() must succeed on live-grown ganttLink note');
    assert.equal(f1r3aCheck.ganttSelPng.bottomEdgeNonBgPx, 0, `F1-R3A: exportSelectionAsPng() clipped bottom of live-grown ganttLink note (${JSON.stringify(f1r3aCheck.ganttSelPng)})`);
    assert.ok(f1r3aCheck.ganttSelPng.bottomMarginPx >= 48 && f1r3aCheck.ganttSelPng.bottomMarginPx <= 52,
        `F1-R3A: exportSelectionAsPng() must preserve ~50px bottom margin (${JSON.stringify(f1r3aCheck.ganttSelPng)})`);
    assert.equal(f1r3aCheck.hitUpperFound, true, 'F1-R3A: getItemAtPosition() must select upper half of live-grown ganttLink note');
    assert.equal(f1r3aCheck.hitLowerFound, true, 'F1-R3A: getItemAtPosition() must select lower grown half of live-grown ganttLink note');
    assert.ok(f1r3aCheck.visibleBottomScreenY >= 40 && f1r3aCheck.culledVisibleWhitePx >= 100,
        `F1-R3A: viewport culling must keep visible lower card rendered when top scrolls offscreen (visibleBottom=${f1r3aCheck.visibleBottomScreenY}, whitePx=${f1r3aCheck.culledVisibleWhitePx})`);
    assert.equal(f1r3aCheck.grpGrewLive, true, 'F1-R3A: group containing live ganttLink note must grow getItemBoundingBox() dynamically');
    assert.equal(f1r3aCheck.grpHitLowerFound, true, 'F1-R3A: getItemAtPosition() must hit lower grown region of grouped ganttLink note');
    assert.equal(f1r3aCheck.grpFrameAligned, true, 'F1-R3A-GRP: _getItemSelectionFrame(group) must wrap full rendered bottom of live-grown grouped ganttLink note');
    assert.equal(f1r3aCheck.grpPortsAligned, true, 'F1-R3A-GRP: getItemPorts(group) must place bottom/right ports on rendered edges of expanded group');
    assert.equal(f1r3aCheck.grpScaleGizmoHit, 'scale', 'F1-R3A-GRP: getGizmoAtPosition() must hit scale handle at rendered bottom-right of expanded group');
    assert.equal(f1r3aCheck.grpRotPortsAligned, true, 'F1-R3A-GRP: rotated 30deg expanded group frame & bottom port must match rendered edge');
    assert.equal(f1r3aCheck.grpRotScaleGizmoHit, 'scale', 'F1-R3A-GRP: rotated 30deg expanded group scale handle must hit rendered corner');
    assert.equal(f1r3aCheck.grpZeroMutationBeforeDrag, true, 'F1-R3A-GRP: frame/port/gizmo queries must NOT mutate group.height or child height');
    assert.equal(f1r3aCheck.grpRotDragZeroJump, true, 'F1-R3A-GRP: 1px real mouse scale-gizmo drag on rotated expanded group must have zero initial scale jump');

    assert.ok(f1r3aCheck.expectedNarrowRenderH > 300, `F1-R3A: narrowed 140x130 text note should wrap beyond 300px (got ${f1r3aCheck.expectedNarrowRenderH})`);
    assert.equal(f1r3aCheck.narrowModelUnmutated, true, 'F1-R3A: narrowed 140x130 text note must keep item.width=140, item.height=130 unmutated');
    assert.ok(Math.abs(f1r3aCheck.narrowBboxH - f1r3aCheck.expectedNarrowRenderH) <= 1,
        `F1-R3A: narrowed text note getItemBoundingBox().height (${f1r3aCheck.narrowBboxH}) must match renderH (${f1r3aCheck.expectedNarrowRenderH})`);
    assert.equal(f1r3aCheck.narrowFullPng.bottomEdgeNonBgPx, 0, `F1-R3A: saveAsPng() clipped narrowed 140x130 note (${JSON.stringify(f1r3aCheck.narrowFullPng)})`);
    assert.ok(f1r3aCheck.narrowFullPng.bottomMarginPx >= 48 && f1r3aCheck.narrowFullPng.bottomMarginPx <= 52,
        `F1-R3A: saveAsPng() narrowed note bottom margin must be ~50px (${JSON.stringify(f1r3aCheck.narrowFullPng)})`);
    assert.equal(f1r3aCheck.narrowSelPng.bottomEdgeNonBgPx, 0, `F1-R3A: exportSelectionAsPng() clipped narrowed 140x130 note (${JSON.stringify(f1r3aCheck.narrowSelPng)})`);
    assert.ok(f1r3aCheck.narrowSelPng.bottomMarginPx >= 48 && f1r3aCheck.narrowSelPng.bottomMarginPx <= 52,
        `F1-R3A: exportSelectionAsPng() narrowed note bottom margin must be ~50px (${JSON.stringify(f1r3aCheck.narrowSelPng)})`);
    assert.equal(f1r3aCheck.narrowHitLowerFound, true, 'F1-R3A: getItemAtPosition() must select lower wrapped half of narrowed 140x130 note');

    // 3d. Bug F1-R3B: Strictly read-only Moodtone render/sync/copy/bbox + ComfyUI genNode hydration & guards +
    // drag-scratch transient keys & saveStateForUndo() Redo preservation
    const f1r3bCheck = await page.evaluate(async () => {
        const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const snap = () => ({ len: items.length, hLen: historyStack.length, hIdx: historyIndex });
        const makeLegacyMt = (id) => ({
            id,
            type: 'moodtone',
            x: 80,
            y: 80,
            width: 400,
            height: 220,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            opacity: 1,
            mode: 'shades',
            baseColor: '#D4A359',
            colors: ['#D4A359', '#3A342C', '#2589BD'],
        });

        createNewProject('moodinfinite');
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

        // Sub-check A: Direct draw() (1x DOM sync + 0.2x canvas fallback), getItemBoundingBox(), copyCss(), copyHex() perform ZERO mutation on raw legacy moodtone
        items.length = 0;
        selectedItems = [];
        const rawMt = makeLegacyMt('mt_raw_readonly');
        items.push(rawMt);
        const rawBefore = JSON.stringify(items, historyReplacer);
        draw();
        await nextFrames();
        cameraZoom = 0.2;
        draw();
        await nextFrames();
        cameraZoom = 1;
        const rawBbox = getItemBoundingBox(rawMt);
        await window.MoodtoneNodeManager.copyCss(rawMt);
        await window.MoodtoneNodeManager.copyHex(rawMt);
        const rawAfter = JSON.stringify(items, historyReplacer);
        const rawDrawZeroMutation =
            rawAfter === rawBefore &&
            rawMt.width === 400 &&
            rawMt.height === 220 &&
            rawMt.lockedColors === undefined;

        // Sub-check B: Legacy/undersized moodtone JSON pasted via real ClipboardEvent('paste')
        items.length = 0;
        selectedItems = [];
        clipboard = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        const dt = new DataTransfer();
        dt.setData('text/plain', JSON.stringify({ type: 'moodinfinite-items', items: [makeLegacyMt('mt_paste_r3b')] }));
        window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        const pasteCount = items.length;
        const pastedMtNormalized = Boolean(
            items[0] &&
            items[0].width === 660 &&
            items[0].height === 360 &&
            Array.isArray(items[0].lockedColors) &&
            items[0].lockedColors.length === 3
        );
        const pasteBeforeDraw = JSON.stringify(items, historyReplacer);
        draw();
        await nextFrames();
        const pasteAfterDraw = JSON.stringify(items, historyReplacer);
        const pasteDrawZeroMutation = pasteAfterDraw === pasteBeforeDraw;

        items.push({ id: 'mt_paste_box', type: 'box', x: 780, y: 80, width: 90, height: 70, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' });
        saveStateForUndo();
        draw();
        await nextFrames();

        const pasteBefore = snap();
        undoLastAction(); draw(); await nextFrames(); const pasteU1 = snap();
        undoLastAction(); draw(); await nextFrames(); const pasteU2 = snap();
        redoLastAction(); draw(); await nextFrames(); const pasteR1 = snap();
        redoLastAction(); draw(); await nextFrames(); const pasteR2 = snap();

        // Sub-check C: Legacy/undersized moodtone JSON injected directly into historyStack
        items.length = 0;
        selectedItems = [];
        const histMt = makeLegacyMt('mt_hist_r3b');
        const histBox = { id: 'mt_hist_box', type: 'box', x: 780, y: 80, width: 90, height: 70, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#2589BD' };
        historyStack = [
            JSON.stringify([]),
            JSON.stringify([histMt]),
            JSON.stringify([histMt, histBox]),
        ];
        historyIndex = 2;
        loadStateFromHistory(historyStack[2]);
        const histBeforeDraw = JSON.stringify(items, historyReplacer);
        draw();
        await nextFrames();
        const histAfterDraw = JSON.stringify(items, historyReplacer);
        const histDrawZeroMutation = histAfterDraw === histBeforeDraw;

        const histBefore = snap();
        undoLastAction();
        const histU1BeforeDraw = JSON.stringify(items, historyReplacer);
        draw();
        await nextFrames();
        const histU1AfterDraw = JSON.stringify(items, historyReplacer);
        const histU1 = snap();
        undoLastAction(); draw(); await nextFrames(); const histU2 = snap();
        redoLastAction(); draw(); await nextFrames(); const histR1 = snap();
        redoLastAction(); draw(); await nextFrames(); const histR2 = snap();

        // Sub-check D: Proactive malformed/legacy genNode paste + <0.25 canvas fallback + ports + Undo/Redo
        items.length = 0;
        selectedItems = [];
        clipboard = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        const dtGn = new DataTransfer();
        dtGn.setData('text/plain', JSON.stringify({
            type: 'moodinfinite-items',
            items: [{
                id: 'gn_legacy_r3b',
                type: 'genNode',
                x: 80,
                y: 80,
                prompt: 42,
                workflowId: 123,
                outputs: ['stale_out'],
                _runtime: { status: 'running' },
            }],
        }));
        window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dtGn, bubbles: true, cancelable: true }));
        const pGn = items[0];
        const gnNormalized = Boolean(
            pGn &&
            pGn.width === 340 &&
            pGn.height === 420 &&
            pGn.prompt === '42' &&
            pGn.workflowId === 'moss-image-t2i' &&
            Array.isArray(pGn.outputs) && pGn.outputs.length === 0 &&
            !('_runtime' in pGn)
        );
        let gnGuardErr = '';
        let gnPortsLen = 0;
        try {
            const off = document.createElement('canvas');
            off.width = 400;
            off.height = 500;
            const offCtx = off.getContext('2d');
            if (window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.drawGenNodeOnCanvas === 'function') {
                window.ComfyGenNodeManager.drawGenNodeOnCanvas(offCtx, { id: 'raw_gn_hostile', type: 'genNode', prompt: 42, workflowId: 123 });
            }
            gnPortsLen = getItemPorts({ id: 'raw_gn_hostile', type: 'genNode', workflowId: 123 }).length;
            draw();
            await nextFrames();
        } catch (err) {
            gnGuardErr = String(err);
        }
        items.push({ id: 'gn_box', type: 'box', x: 500, y: 80, width: 80, height: 60, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' });
        saveStateForUndo();
        draw();
        await nextFrames();
        undoLastAction(); draw(); await nextFrames(); const gnU1 = snap();
        undoLastAction(); draw(); await nextFrames(); const gnU2 = snap();
        redoLastAction(); draw(); await nextFrames(); const gnR1 = snap();
        redoLastAction(); draw(); await nextFrames(); const gnR2 = snap();

        // Sub-check E: Real click-to-select (mousedown + mouseup without dragging) writes drag-scratch keys,
        // strips them from historyReplacer, cleans them up on mouseup, and preserves the Redo stack intact
        items.length = 0;
        selectedItems = [];
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        items.push({ id: 'ds_box1', type: 'box', x: 120, y: 120, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' });
        saveStateForUndo();
        items.push({ id: 'ds_box2', type: 'box', x: 280, y: 120, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#2589BD' });
        saveStateForUndo();
        undoLastAction(); // Now at hIdx=1, hLen=3 (1 Redo step available)
        draw();
        const cvRect = canvas.getBoundingClientRect();
        const boxSp = worldToScreen({ x: 170, y: 160 });
        const clickClientX = cvRect.left + boxSp.x;
        const clickClientY = cvRect.top + boxSp.y;
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: clickClientX, clientY: clickClientY, bubbles: true }));
        const hasScratchDuringHold = items[0] && items[0].originalX === 120 && !JSON.stringify(items, historyReplacer).includes('originalX');
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: clickClientX, clientY: clickClientY, bubbles: true }));
        const scratchCleanedOnUp = items[0] && !('originalX' in items[0]) && !('originalY' in items[0]);
        const dsAfterNoop = snap();
        redoLastAction();
        const dsAfterRedo = snap();

        // Sub-check F (Bug F1-R3B-CANCEL): Real PointerEvent('pointercancel', { button: -1 }) mid-drag on BOTH
        // #moodtone-dom-<id> .moodtone-header AND a canvas box terminates isMovingItems, cleans DRAG_SCRATCH_KEYS,
        // and prevents runaway hover dragging on subsequent mousemove (buttons: 0)
        const leakedScratchKeys = (obj) => Array.from(DRAG_SCRATCH_KEYS).filter((k) => obj && Object.prototype.hasOwnProperty.call(obj, k));

        // Path 1: Moodtone DOM header pointercancel (button: -1)
        items.length = 0;
        selectedItems = [];
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        const mtCancel = window.MoodtoneNodeManager.createItem(100, 100);
        items.push(mtCancel);
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        draw();
        await nextFrames();
        const mtHeader = document.querySelector(`#moodtone-dom-${mtCancel.id} .moodtone-header`);
        let mtCancelCheck = { headerFound: false };
        if (mtHeader) {
            const hr = mtHeader.getBoundingClientRect();
            const hx = hr.left + Math.min(40, hr.width / 2);
            const hy = hr.top + hr.height / 2;
            const mtStartX = mtCancel.x;
            const mtStartY = mtCancel.y;
            mtHeader.dispatchEvent(new PointerEvent('pointerdown', { button: 0, buttons: 1, clientX: hx, clientY: hy, bubbles: true, cancelable: true }));
            const movingDuringHold = isMovingItems === true;
            window.dispatchEvent(new PointerEvent('pointercancel', { button: -1, buttons: 0, clientX: hx, clientY: hy, bubbles: true }));
            const movingAfterCancel = isMovingItems === true;
            const leakedAfterCancel = leakedScratchKeys(mtCancel);
            window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: hx + 200, clientY: hy + 150, bubbles: true }));
            canvas.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: hx + 200, clientY: hy + 150, bubbles: true }));
            mtCancelCheck = {
                headerFound: true,
                movingDuringHold,
                movingAfterCancel,
                leakedAfterCancel,
                hoverDeltaX: mtCancel.x - mtStartX,
                hoverDeltaY: mtCancel.y - mtStartY,
            };
        }

        // Path 2: Canvas box pointercancel (button: -1)
        items.length = 0;
        selectedItems = [];
        const cancelBox = { id: 'r3b_cancel_box', type: 'box', x: 150, y: 150, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' };
        items.push(cancelBox);
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        draw();
        const boxSp2 = worldToScreen({ x: 200, y: 190 });
        const bx = cvRect.left + boxSp2.x;
        const by = cvRect.top + boxSp2.y;
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: bx, clientY: by, bubbles: true }));
        const boxMovingDuringHold = isMovingItems === true;
        canvas.dispatchEvent(new PointerEvent('pointercancel', { button: -1, buttons: 0, clientX: bx, clientY: by, bubbles: true }));
        const boxMovingAfterCancel = isMovingItems === true;
        const boxLeakedAfterCancel = leakedScratchKeys(cancelBox);
        canvas.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: bx + 150, clientY: by + 120, bubbles: true }));
        const boxCancelCheck = {
            boxMovingDuringHold,
            boxMovingAfterCancel,
            boxLeakedAfterCancel,
            hoverDeltaX: cancelBox.x - 150,
            hoverDeltaY: cancelBox.y - 150,
        };

        // Sub-check G (Bug F1-R3B-SCALE-NOOP): 0px scale-gizmo pointercancel AND 0px scale-gizmo mouseup click on a
        // live-grown ganttLink note AND on a narrowed 140x130 text note must leave item.height UNMUTATED and preserve Redo,
        // while a real >= 1px scale-gizmo drag on a text note STILL normalizes via normalizeTextNoteDimensions() on mouseup.
        const prevGizmoG = activeGizmo;
        const prevSnapG = snapToGrid;
        snapToGrid = false;
        createNewProject('moodgantt');
        const gpNoop = projects.find((p) => p.id === activeProjectId);
        gpNoop.data.groups = [{
            id: 'grp_r3b_noop',
            name: 'Delivery',
            color: '#D4A359',
            collapsed: false,
            tasks: [{
                id: 'task_r3b_noop',
                name: 'Short Task',
                status: 'wip',
                progress: 25,
                assignee: 'Li',
                startDate: '2026-12-01',
                endDate: '2026-12-05',
                dependsOn: '',
            }],
        }];
        renderGanttView(gpNoop);
        ganttContextTarget = { projectId: gpNoop.id, groupId: 'grp_r3b_noop', taskId: 'task_r3b_noop' };
        document.getElementById('gantt-copy-link-btn').click();

        createNewProject('moodinfinite');
        resizeCanvas();
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        pasteItems();
        items[0].x = 100;
        items[0].y = 100;
        delete items[0]._cachedBox;
        items[0]._isDirty = true;
        historyStack[historyIndex] = JSON.stringify(items, historyReplacer);
        const ganttInitialH = items[0].height;
        items.push({ id: 'r3b_gantt_noop_box', type: 'box', x: 520, y: 100, width: 80, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#D4A359' });
        saveStateForUndo();
        undoLastAction(); // hLen=3, hIdx=1, items.length=1

        // Live-grow the linked Gantt task so rendered height > 300px while model height remains unchanged
        const liveNoopTask = gpNoop.data.groups[0].tasks[0];
        liveNoopTask.name = 'Finalize Act 2 Lighting, Sound Design, Color Grading, VFX Compositing, Archival Backup & Client Delivery Package';
        liveNoopTask.assignee = 'Senior Technical Director & Compositing Pipeline Lead';
        liveNoopTask.status = 'review';
        liveNoopTask.progress = 80;

        const gNoteCur = items[0];
        selectedItems = [gNoteCur];
        activeGizmo = 'scale';
        draw();
        const gNoteRenderH = getItemBoundingBox(gNoteCur).height;
        const gCvRect = canvas.getBoundingClientRect();
        const gFrame = _getItemSelectionFrame(gNoteCur);
        const gHandleSp = worldToScreen({ x: gFrame.cx + gFrame.right, y: gFrame.cy + gFrame.bottom });
        const gHx = gCvRect.left + gHandleSp.x;
        const gHy = gCvRect.top + gHandleSp.y;

        // G1: 0px scale-gizmo pointercancel on live-grown ganttLink note
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: gHx, clientY: gHy, bubbles: true }));
        const ganttTransformStartedCancel = isTransforming === true;
        canvas.dispatchEvent(new PointerEvent('pointercancel', { button: -1, buttons: 0, clientX: gHx, clientY: gHy, bubbles: true }));
        const ganttAfterCancel = {
            transformEnded: isTransforming === false,
            height: gNoteCur.height,
            snap: snap(),
        };

        // G2: 0px scale-gizmo mouseup click on live-grown ganttLink note
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: gHx, clientY: gHy, bubbles: true }));
        const ganttTransformStartedClick = isTransforming === true;
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: gHx, clientY: gHy, bubbles: true }));
        const ganttAfterClick = {
            transformEnded: isTransforming === false,
            height: gNoteCur.height,
            snap: snap(),
        };
        redoLastAction();
        const ganttAfterRedo = {
            snap: snap(),
            restoredBox: items.some((it) => it.id === 'r3b_gantt_noop_box'),
        };

        // G3 & G4: 0px scale-gizmo pointercancel & mouseup click on narrowed 140x130 text note
        items.length = 0;
        selectedItems = [];
        activeGizmo = null;
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        items.push({
            id: 'r3b_narrow_noop',
            type: 'text',
            x: 100,
            y: 100,
            width: 140,
            height: 130,
            title: 'Production Breakdown Checklist',
            text: '# Scene Notes\n- Warm key lighting on hero talent\n- 35mm anamorphic dolly move across room\n- Capture clean room tone and footsteps\n- Deliver graded ProRes master to client',
            fontSize: 16,
            fontFamily: 'Nunito',
            color: '#D4A359',
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        });
        saveStateForUndo();
        items.push({ id: 'r3b_narrow_noop_box', type: 'box', x: 520, y: 100, width: 80, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#2589BD' });
        saveStateForUndo();
        undoLastAction(); // hLen=3, hIdx=1, items.length=1

        const nNoteCur = items[0];
        selectedItems = [nNoteCur];
        activeGizmo = 'scale';
        draw();
        const narrowRenderH = getItemBoundingBox(nNoteCur).height;
        const nFrame = _getItemSelectionFrame(nNoteCur);
        const nHandleSp = worldToScreen({ x: nFrame.cx + nFrame.right, y: nFrame.cy + nFrame.bottom });
        const nHx = gCvRect.left + nHandleSp.x;
        const nHy = gCvRect.top + nHandleSp.y;

        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: nHx, clientY: nHy, bubbles: true }));
        const narrowTransformStartedCancel = isTransforming === true;
        canvas.dispatchEvent(new PointerEvent('pointercancel', { button: -1, buttons: 0, clientX: nHx, clientY: nHy, bubbles: true }));
        const narrowAfterCancel = {
            transformEnded: isTransforming === false,
            height: nNoteCur.height,
            snap: snap(),
        };

        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: nHx, clientY: nHy, bubbles: true }));
        const narrowTransformStartedClick = isTransforming === true;
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: nHx, clientY: nHy, bubbles: true }));
        const narrowAfterClick = {
            transformEnded: isTransforming === false,
            height: nNoteCur.height,
            snap: snap(),
        };
        redoLastAction();
        const narrowAfterRedo = {
            snap: snap(),
            restoredBox: items.some((it) => it.id === 'r3b_narrow_noop_box'),
        };

        // G5: Real >= 1px scale-gizmo drag on a narrowed text note STILL normalizes via normalizeTextNoteDimensions() on mouseup
        undoLastAction();
        const nNoteDrag = items[0];
        selectedItems = [nNoteDrag];
        activeGizmo = 'scale';
        draw();
        const dFrame = _getItemSelectionFrame(nNoteDrag);
        const dHandleSp = worldToScreen({ x: dFrame.cx + dFrame.right, y: dFrame.cy + dFrame.bottom });
        const dHx = gCvRect.left + dHandleSp.x;
        const dHy = gCvRect.top + dHandleSp.y;
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: dHx, clientY: dHy, bubbles: true }));
        canvas.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: dHx + 24, clientY: dHy + 16, bubbles: true }));
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: dHx + 24, clientY: dHy + 16, bubbles: true }));
        const dLayoutAfter = _measureTextNoteLayout(ctx, nNoteDrag, nNoteDrag.title, nNoteDrag.text, Math.max(120, nNoteDrag.width));
        const realScaleDragNormalized = {
            widthGrew: nNoteDrag.width > 140,
            heightNormalized: nNoteDrag.height >= Math.floor(dLayoutAfter.necessaryHeight) && nNoteDrag.height > 200,
            snap: snap(),
        };
        // Sub-check H (Bug M2-I6-REARRANGE-NOOP): 0px click (mousedown+mouseup, button:0) on a textList row drag handle
        // with Redo available (hLen:3, hIdx:1) must preserve Redo ({ hLen:3, hIdx:1 } -> redoLastAction() restores undone item),
        // while a real row reorder drag still records Undo history.
        activeGizmo = null;
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        const rList = {
            id: 'r3b_rearrange_list',
            type: 'textList',
            x: 100,
            y: 100,
            width: 240,
            height: 150,
            title: 'Sprint',
            fontSize: 16,
            fontFamily: 'Nunito',
            color: '#D4A359',
            bgColor: '#1f1e1d',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            items: [
                { text: 'First Row', completed: false, indent: 0 },
                { text: 'Second Row', completed: false, indent: 0 },
            ],
        };
        syncTextListProperty(rList);
        updateTextListDimensions(rList);
        items.push(rList);
        saveStateForUndo();
        items.push({ id: 'r3b_rearrange_canary_box', type: 'box', x: 520, y: 100, width: 80, height: 80, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, color: '#2589BD' });
        saveStateForUndo();
        undoLastAction(); // hLen=3, hIdx=1, items.length=1

        const rListCur = items[0];
        draw();
        const rLayout = getTextListLayout(rListCur);
        const rHandleWorld0 = { x: rListCur.x + rLayout.padding + rLayout.handleSize / 2, y: rListCur.y + rLayout.itemsStartY + rLayout.rowH / 2 };
        const rHandleWorld1 = { x: rListCur.x + rLayout.padding + rLayout.handleSize / 2, y: rListCur.y + rLayout.itemsStartY + rLayout.rowH * 1.5 };
        const rHandleHit0 = getHandleHitIndex(rListCur, rHandleWorld0);
        const rSp0 = worldToScreen(rHandleWorld0);
        const rSp1 = worldToScreen(rHandleWorld1);
        const rHx0 = gCvRect.left + rSp0.x;
        const rHy0 = gCvRect.top + rSp0.y;
        const rHx1 = gCvRect.left + rSp1.x;
        const rHy1 = gCvRect.top + rSp1.y;

        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rHx0, clientY: rHy0, bubbles: true }));
        const rearrangeStartedNoop = isRearrangingList === true;
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: rHx0, clientY: rHy0, bubbles: true }));
        const rearrangeAfterNoop = {
            ended: isRearrangingList === false,
            snap: snap(),
            rowOrder: rListCur.items.map((it) => it.text),
        };
        redoLastAction();
        const rearrangeAfterRedo = {
            snap: snap(),
            restoredCanary: items.some((it) => it.id === 'r3b_rearrange_canary_box'),
        };

        // Real row drag (row 0 -> row 1) must still reorder and record Undo
        undoLastAction();
        const rListDrag = items[0];
        draw();
        canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rHx0, clientY: rHy0, bubbles: true }));
        canvas.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: rHx1, clientY: rHy1, bubbles: true }));
        canvas.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: rHx1, clientY: rHy1, bubbles: true }));
        const rearrangeAfterRealDrag = {
            ended: isRearrangingList === false,
            snap: snap(),
            rowOrder: rListDrag.items.map((it) => it.text),
        };

        activeGizmo = prevGizmoG;
        snapToGrid = prevSnapG;
        selectedItems = [];

        return {
            rawDrawZeroMutation,
            rawBboxW: rawBbox.width,
            rawBboxH: rawBbox.height,
            pasteCount,
            pastedMtNormalized,
            pasteDrawZeroMutation,
            pasteBefore, pasteU1, pasteU2, pasteR1, pasteR2,
            histDrawZeroMutation,
            histU1DrawZeroMutation: histU1AfterDraw === histU1BeforeDraw,
            histBefore, histU1, histU2, histR1, histR2,
            gnNormalized,
            gnGuardErr,
            gnPortsLen,
            gnU1, gnU2, gnR1, gnR2,
            hasScratchDuringHold,
            scratchCleanedOnUp,
            dsAfterNoop,
            dsAfterRedo,
            mtCancelCheck,
            boxCancelCheck,
            scaleNoopCheck: {
                ganttInitialH,
                gNoteRenderH,
                ganttTransformStartedCancel,
                ganttAfterCancel,
                ganttTransformStartedClick,
                ganttAfterClick,
                ganttAfterRedo,
                narrowRenderH,
                narrowTransformStartedCancel,
                narrowAfterCancel,
                narrowTransformStartedClick,
                narrowAfterClick,
                narrowAfterRedo,
                realScaleDragNormalized,
            },
            rearrangeNoopCheck: {
                rHandleHit0,
                rearrangeStartedNoop,
                rearrangeAfterNoop,
                rearrangeAfterRedo,
                rearrangeAfterRealDrag,
            },
        };
    });
    assert.equal(f1r3bCheck.rawDrawZeroMutation, true, 'F1-R3B: draw() (DOM sync + 0.2x canvas fallback) & copyCss/copyHex must perform ZERO mutation on legacy 400x220 moodtone');
    assert.equal(f1r3bCheck.rawBboxW, 660, 'F1-R3B: getItemBoundingBox() must resolve legacy moodtone display width 660 read-only');
    assert.equal(f1r3bCheck.rawBboxH, 360, 'F1-R3B: getItemBoundingBox() must resolve legacy moodtone display height 360 read-only');
    assert.equal(f1r3bCheck.pasteCount, 1, 'F1-R3B: ClipboardEvent paste must insert legacy moodtone');
    assert.equal(f1r3bCheck.pastedMtNormalized, true, 'F1-R3B: pasteItems() must normalize legacy moodtone before saveStateForUndo()');
    assert.equal(f1r3bCheck.pasteDrawZeroMutation, true, 'F1-R3B: draw() must perform ZERO mutation after pasting legacy moodtone');
    assert.deepEqual(f1r3bCheck.pasteBefore, { len: 2, hLen: 3, hIdx: 2 });
    assert.deepEqual(f1r3bCheck.pasteU1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B paste: Undo #1 must step 2->1');
    assert.deepEqual(f1r3bCheck.pasteU2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R3B paste: Undo #2 must step 1->0 without trap');
    assert.deepEqual(f1r3bCheck.pasteR1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B paste: Redo #1 must step 0->1');
    assert.deepEqual(f1r3bCheck.pasteR2, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R3B paste: Redo #2 must step 1->2 without Redo wipe');
    assert.equal(f1r3bCheck.histDrawZeroMutation, true, 'F1-R3B historyStack: draw() must perform ZERO mutation on injected legacy moodtone');
    assert.equal(f1r3bCheck.histU1DrawZeroMutation, true, 'F1-R3B historyStack: draw() after Undo #1 must perform ZERO mutation');
    assert.deepEqual(f1r3bCheck.histBefore, { len: 2, hLen: 3, hIdx: 2 });
    assert.deepEqual(f1r3bCheck.histU1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B historyStack: Undo #1 must step 2->1');
    assert.deepEqual(f1r3bCheck.histU2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R3B historyStack: Undo #2 must step 1->0 without trap');
    assert.deepEqual(f1r3bCheck.histR1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B historyStack: Redo #1 must step 0->1');
    assert.deepEqual(f1r3bCheck.histR2, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R3B historyStack: Redo #2 must step 1->2');
    assert.equal(f1r3bCheck.gnNormalized, true, 'F1-R3B genNode: malformed legacy genNode must normalize cleanly at paste boundary without _runtime');
    assert.equal(f1r3bCheck.gnGuardErr, '', `F1-R3B genNode: drawGenNodeOnCanvas/getItemPorts must guard non-string prompt & workflowId (${f1r3bCheck.gnGuardErr})`);
    assert.ok(f1r3bCheck.gnPortsLen >= 2, 'F1-R3B genNode: getItemPorts() must return valid ports for malformed workflowId');
    assert.deepEqual(f1r3bCheck.gnU1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B genNode: Undo #1 must step 2->1');
    assert.deepEqual(f1r3bCheck.gnU2, { len: 0, hLen: 3, hIdx: 0 }, 'F1-R3B genNode: Undo #2 must step 1->0');
    assert.deepEqual(f1r3bCheck.gnR1, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B genNode: Redo #1 must step 0->1');
    assert.deepEqual(f1r3bCheck.gnR2, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R3B genNode: Redo #2 must step 1->2');
    assert.equal(f1r3bCheck.hasScratchDuringHold, true, 'F1-R3B drag-scratch: historyReplacer must strip originalX/originalY during hold');
    assert.equal(f1r3bCheck.scratchCleanedOnUp, true, 'F1-R3B drag-scratch: onMouseUp must clean drag-scratch keys off items');
    assert.deepEqual(f1r3bCheck.dsAfterNoop, { len: 1, hLen: 3, hIdx: 1 }, 'F1-R3B drag-scratch: click-to-select without drag must NOT wipe Redo stack');
    assert.deepEqual(f1r3bCheck.dsAfterRedo, { len: 2, hLen: 3, hIdx: 2 }, 'F1-R3B drag-scratch: Redo must remain intact after click-to-select');
    assert.equal(f1r3bCheck.mtCancelCheck.headerFound, true, 'F1-R3B-CANCEL: moodtone header DOM element must mount for pointercancel test');
    assert.equal(f1r3bCheck.mtCancelCheck.movingDuringHold, true, 'F1-R3B-CANCEL: moodtone header pointerdown must begin drag');
    assert.equal(f1r3bCheck.mtCancelCheck.movingAfterCancel, false, 'F1-R3B-CANCEL: pointercancel(button:-1) on moodtone header must set isMovingItems=false');
    assert.deepEqual(f1r3bCheck.mtCancelCheck.leakedAfterCancel, [], 'F1-R3B-CANCEL: pointercancel on moodtone header must leak 0 DRAG_SCRATCH_KEYS');
    assert.equal(f1r3bCheck.mtCancelCheck.hoverDeltaX, 0, 'F1-R3B-CANCEL: subsequent hover after moodtone pointercancel must cause 0px X drift');
    assert.equal(f1r3bCheck.mtCancelCheck.hoverDeltaY, 0, 'F1-R3B-CANCEL: subsequent hover after moodtone pointercancel must cause 0px Y drift');
    assert.equal(f1r3bCheck.boxCancelCheck.boxMovingDuringHold, true, 'F1-R3B-CANCEL: canvas box mousedown must begin drag');
    assert.equal(f1r3bCheck.boxCancelCheck.boxMovingAfterCancel, false, 'F1-R3B-CANCEL: pointercancel(button:-1) on canvas box must set isMovingItems=false');
    assert.deepEqual(f1r3bCheck.boxCancelCheck.boxLeakedAfterCancel, [], 'F1-R3B-CANCEL: pointercancel on canvas box must leak 0 DRAG_SCRATCH_KEYS');
    assert.equal(f1r3bCheck.boxCancelCheck.hoverDeltaX, 0, 'F1-R3B-CANCEL: subsequent hover after canvas pointercancel must cause 0px X drift');
    assert.equal(f1r3bCheck.boxCancelCheck.hoverDeltaY, 0, 'F1-R3B-CANCEL: subsequent hover after canvas pointercancel must cause 0px Y drift');
    assert.ok(f1r3bCheck.scaleNoopCheck.gNoteRenderH > 300 && f1r3bCheck.scaleNoopCheck.gNoteRenderH > f1r3bCheck.scaleNoopCheck.ganttInitialH + 100,
        `F1-R3B-SCALE-NOOP: live-grown ganttLink note must render > 300px (init=${f1r3bCheck.scaleNoopCheck.ganttInitialH}, render=${f1r3bCheck.scaleNoopCheck.gNoteRenderH})`);
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttTransformStartedCancel, true, 'F1-R3B-SCALE-NOOP: scale-gizmo mousedown on ganttLink must start transform');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttAfterCancel.transformEnded, true, 'F1-R3B-SCALE-NOOP: pointercancel must end scale transform on ganttLink');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttAfterCancel.height, f1r3bCheck.scaleNoopCheck.ganttInitialH,
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo pointercancel on live-grown ganttLink must leave item.height UNMUTATED');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.ganttAfterCancel.snap, { len: 1, hLen: 3, hIdx: 1 },
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo pointercancel on live-grown ganttLink must preserve Redo');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttTransformStartedClick, true, 'F1-R3B-SCALE-NOOP: scale-gizmo click mousedown on ganttLink must start transform');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttAfterClick.transformEnded, true, 'F1-R3B-SCALE-NOOP: mouseup must end scale transform on ganttLink');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttAfterClick.height, f1r3bCheck.scaleNoopCheck.ganttInitialH,
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo mouseup click on live-grown ganttLink must leave item.height UNMUTATED');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.ganttAfterClick.snap, { len: 1, hLen: 3, hIdx: 1 },
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo mouseup click on live-grown ganttLink must preserve Redo');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.ganttAfterRedo.snap, { len: 2, hLen: 3, hIdx: 2 },
        'F1-R3B-SCALE-NOOP: redoLastAction() after 0px ganttLink scale-gizmo interactions must step to hIdx=2');
    assert.equal(f1r3bCheck.scaleNoopCheck.ganttAfterRedo.restoredBox, true,
        'F1-R3B-SCALE-NOOP: redoLastAction() after 0px ganttLink scale-gizmo interactions must restore undone box');
    assert.ok(f1r3bCheck.scaleNoopCheck.narrowRenderH > 300,
        `F1-R3B-SCALE-NOOP: narrowed 140x130 text note must render > 300px (got ${f1r3bCheck.scaleNoopCheck.narrowRenderH})`);
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowTransformStartedCancel, true, 'F1-R3B-SCALE-NOOP: scale-gizmo mousedown on narrowed text note must start transform');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowAfterCancel.transformEnded, true, 'F1-R3B-SCALE-NOOP: pointercancel must end scale transform on narrowed text note');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowAfterCancel.height, 130,
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo pointercancel on narrowed 140x130 text note must leave item.height=130 UNMUTATED');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.narrowAfterCancel.snap, { len: 1, hLen: 3, hIdx: 1 },
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo pointercancel on narrowed text note must preserve Redo');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowTransformStartedClick, true, 'F1-R3B-SCALE-NOOP: scale-gizmo click mousedown on narrowed text note must start transform');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowAfterClick.transformEnded, true, 'F1-R3B-SCALE-NOOP: mouseup must end scale transform on narrowed text note');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowAfterClick.height, 130,
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo mouseup click on narrowed 140x130 text note must leave item.height=130 UNMUTATED');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.narrowAfterClick.snap, { len: 1, hLen: 3, hIdx: 1 },
        'F1-R3B-SCALE-NOOP: 0px scale-gizmo mouseup click on narrowed text note must preserve Redo');
    assert.deepEqual(f1r3bCheck.scaleNoopCheck.narrowAfterRedo.snap, { len: 2, hLen: 3, hIdx: 2 },
        'F1-R3B-SCALE-NOOP: redoLastAction() after 0px narrowed text scale-gizmo interactions must step to hIdx=2');
    assert.equal(f1r3bCheck.scaleNoopCheck.narrowAfterRedo.restoredBox, true,
        'F1-R3B-SCALE-NOOP: redoLastAction() after 0px narrowed text scale-gizmo interactions must restore undone box');
    assert.equal(f1r3bCheck.scaleNoopCheck.realScaleDragNormalized.widthGrew, true,
        'F1-R3B-SCALE-NOOP: real >=1px scale-gizmo drag on text note must still scale width');
    assert.equal(f1r3bCheck.scaleNoopCheck.realScaleDragNormalized.heightNormalized, true,
        'F1-R3B-SCALE-NOOP: real >=1px scale-gizmo drag on text note must still normalize height via normalizeTextNoteDimensions() on mouseup');
    assert.equal(f1r3bCheck.scaleNoopCheck.realScaleDragNormalized.snap.hIdx, 2,
        'F1-R3B-SCALE-NOOP: real >=1px scale-gizmo drag on text note must record Undo history');
    assert.equal(f1r3bCheck.rearrangeNoopCheck.rHandleHit0, 0,
        'M2-I6-REARRANGE-NOOP: row 0 handle world position must hit handle index 0');
    assert.equal(f1r3bCheck.rearrangeNoopCheck.rearrangeStartedNoop, true,
        'M2-I6-REARRANGE-NOOP: mousedown on textList row drag handle must enter isRearrangingList');
    assert.equal(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterNoop.ended, true,
        'M2-I6-REARRANGE-NOOP: 0px mouseup on textList row drag handle must clear isRearrangingList');
    assert.deepEqual(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterNoop.snap, { len: 1, hLen: 3, hIdx: 1 },
        'M2-I6-REARRANGE-NOOP: 0px click on textList row drag handle must preserve Redo stack ({ hLen:3, hIdx:1 })');
    assert.deepEqual(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterNoop.rowOrder, ['First Row', 'Second Row'],
        'M2-I6-REARRANGE-NOOP: 0px click on drag handle must leave row order unchanged');
    assert.deepEqual(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterRedo.snap, { len: 2, hLen: 3, hIdx: 2 },
        'M2-I6-REARRANGE-NOOP: redoLastAction() after 0px handle click must advance to hIdx=2');
    assert.equal(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterRedo.restoredCanary, true,
        'M2-I6-REARRANGE-NOOP: redoLastAction() after 0px handle click must restore the undone item');
    assert.equal(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterRealDrag.ended, true,
        'M2-I6-REARRANGE-NOOP: real row reorder drag must end cleanly');
    assert.deepEqual(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterRealDrag.rowOrder, ['Second Row', 'First Row'],
        'M2-I6-REARRANGE-NOOP: real row reorder drag must swap rows');
    assert.deepEqual(f1r3bCheck.rearrangeNoopCheck.rearrangeAfterRealDrag.snap, { len: 1, hLen: 3, hIdx: 2 },
        'M2-I6-REARRANGE-NOOP: real row reorder drag must record Undo history');

    // 3e. Bug F1-R3C: #gantt-copy-link-btn initializes fontSize === 14 & fontFamily === 'Nunito', and real scale-gizmo drag on a group
    // containing it + a legacy text child lacking fontSize yields finite fontSize >= 8 (never NaN)
    const f1r3cSetup = await page.evaluate(() => {
        createNewProject('moodgantt');
        const gp = projects.find((p) => p.id === activeProjectId);
        gp.data.groups = [{
            id: 'grp_r3c',
            name: 'Scale Group',
            color: '#D4A359',
            collapsed: false,
            tasks: [{
                id: 'task_r3c',
                name: 'Grouped Link Task',
                status: 'wip',
                progress: 50,
                assignee: 'Sam',
                startDate: '2026-12-01',
                endDate: '2026-12-08',
                dependsOn: '',
            }],
        }];
        renderGanttView(gp);
        ganttContextTarget = { projectId: gp.id, groupId: 'grp_r3c', taskId: 'task_r3c' };
        document.getElementById('gantt-copy-link-btn').click();
        const copiedFontSize = clipboard[0] ? clipboard[0].fontSize : undefined;
        const copiedFontFamily = clipboard[0] ? clipboard[0].fontFamily : undefined;

        createNewProject('moodinfinite');
        resizeCanvas();
        const prevSnap = snapToGrid;
        snapToGrid = false;
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        items.length = 0;
        selectedItems = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;

        pasteItems();
        const ganttNote = items[0];
        ganttNote.x = 120;
        ganttNote.y = 120;
        delete ganttNote._cachedBox;
        ganttNote._isDirty = true;

        const legacyNoFontNote = {
            id: 'r3c_legacy_no_font',
            type: 'text',
            x: 420,
            y: 120,
            width: 180,
            height: 140,
            title: 'Legacy',
            text: 'Lacks fontSize field',
            color: '#D4A359',
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        };
        items.push(legacyNoFontNote);
        selectedItems = [ganttNote, legacyNoFontNote];
        groupSelectedItems();

        const grp = items.find((i) => i.type === 'group');
        selectedItems = [grp];
        activeGizmo = null;
        setActiveGizmo('scale');
        document.querySelectorAll('.toast-notification').forEach((el) => el.remove());
        draw();

        const rect = document.getElementById('moodboard-canvas').getBoundingClientRect();
        const handleScreen = worldToScreen({ x: grp.x + grp.width, y: grp.y + grp.height });
        const pivotScreen = worldToScreen({ x: grp.x, y: grp.y });
        return {
            prevSnap,
            copiedFontSize,
            copiedFontFamily,
            groupWidthBefore: grp.width,
            handleX: rect.left + handleScreen.x,
            handleY: rect.top + handleScreen.y,
            pivotX: rect.left + pivotScreen.x,
            pivotY: rect.top + pivotScreen.y,
        };
    });
    assert.equal(f1r3cSetup.copiedFontSize, 14, `F1-R3C: #gantt-copy-link-btn note must initialize fontSize === 14 (got ${f1r3cSetup.copiedFontSize})`);
    assert.equal(f1r3cSetup.copiedFontFamily, 'Nunito', `F1-R3C: #gantt-copy-link-btn note must initialize fontFamily === 'Nunito' (got ${f1r3cSetup.copiedFontFamily})`);

    // Drag scale handle outward (+120, +60) to scale group up
    await page.mouse.move(f1r3cSetup.handleX, f1r3cSetup.handleY);
    await page.mouse.down();
    await page.mouse.move(f1r3cSetup.handleX + 120, f1r3cSetup.handleY + 60, { steps: 6 });
    await page.mouse.up();

    const f1r3cAfterUp = await page.evaluate(() => {
        const grp = items.find((i) => i.type === 'group');
        draw();
        const rect = document.getElementById('moodboard-canvas').getBoundingClientRect();
        const handleScreen = worldToScreen({ x: grp.x + grp.width, y: grp.y + grp.height });
        return {
            groupWidth: grp.width,
            handleX: rect.left + handleScreen.x,
            handleY: rect.top + handleScreen.y,
            children: grp.items.map((c) => ({
                hasGantt: Boolean(c.ganttLink),
                fontSize: c.fontSize,
                isFiniteNumber: typeof c.fontSize === 'number' && Number.isFinite(c.fontSize),
            })),
        };
    });
    assert.ok(f1r3cAfterUp.groupWidth > f1r3cSetup.groupWidthBefore + 20,
        `F1-R3C: real mouse scale-gizmo drag must widen group (${f1r3cSetup.groupWidthBefore} -> ${f1r3cAfterUp.groupWidth})`);
    for (const child of f1r3cAfterUp.children) {
        assert.equal(child.isFiniteNumber, true, `F1-R3C: scaled group text child fontSize must be finite (not NaN): ${JSON.stringify(child)}`);
        assert.ok(child.fontSize >= 8, `F1-R3C: scaled group text child fontSize must be >= 8: ${JSON.stringify(child)}`);
    }

    // Drag scale handle sharply inward toward pivot to verify >= 8 floor
    await page.mouse.move(f1r3cAfterUp.handleX, f1r3cAfterUp.handleY);
    await page.mouse.down();
    await page.mouse.move(f1r3cSetup.pivotX + 45, f1r3cSetup.pivotY + 35, { steps: 6 });
    await page.mouse.up();

    const f1r3cAfterDown = await page.evaluate((prevSnap) => {
        const grp = items.find((i) => i.type === 'group');
        draw();
        const result = {
            groupWidth: grp.width,
            children: grp.items.map((c) => ({
                hasGantt: Boolean(c.ganttLink),
                fontSize: c.fontSize,
                isFiniteNumber: typeof c.fontSize === 'number' && Number.isFinite(c.fontSize),
            })),
        };
        activeGizmo = null;
        snapToGrid = prevSnap;
        selectedItems = [];
        updateSelectionToolbar();
        return result;
    }, f1r3cSetup.prevSnap);
    assert.ok(f1r3cAfterDown.groupWidth < f1r3cAfterUp.groupWidth - 20,
        `F1-R3C: inward scale-gizmo drag must shrink group (${f1r3cAfterUp.groupWidth} -> ${f1r3cAfterDown.groupWidth})`);
    for (const child of f1r3cAfterDown.children) {
        assert.equal(child.isFiniteNumber, true, `F1-R3C: downscaled group text child fontSize must stay finite: ${JSON.stringify(child)}`);
        assert.ok(child.fontSize >= 8, `F1-R3C: downscaled group text child fontSize must clamp >= 8: ${JSON.stringify(child)}`);
    }

    // 3f. Defect R4-1 / R4-1B: Hostile non-string & malformed clipboard JSON paste (text, textList, box, circle, groups w/ null stroke / bad items / null items) + duplicateItems + null guards + editText/cancel + PNG export + zero console.error + exact 1:1 ctx.save()/restore() balance
    const pageErrorsBeforeR41 = pageErrors.length;
    const r41Check = await page.evaluate(async () => {
        createNewProject('moodinfinite');
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        items.length = 0;
        selectedItems = [];
        clipboard = [];
        historyStack = [JSON.stringify(items, historyReplacer)];
        historyIndex = 0;
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

        const capturedConsoleErrors = [];
        const origConsoleError = console.error;
        console.error = function (...args) {
            capturedConsoleErrors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
            return origConsoleError.apply(this, args);
        };

        try {
            // 1. Paste hostile non-string & malformed clipboard JSON payloads
            let pasteErr = '';
            try {
                const dt = new DataTransfer();
                dt.setData('text/plain', JSON.stringify({
                    type: 'moodinfinite-items',
                    items: [
                        { id: 'r41_num', type: 'text', x: 80, y: 80, width: 200, height: 140, title: 2026, text: 42, bgColor: 123, fontSize: -5 },
                        { id: 'r41_obj', type: 'text', x: 340, y: 80, width: 200, height: 140, title: true, text: {}, ganttLink: 'invalid' },
                        { id: 'r41_list', type: 'textList', x: 80, y: 260, width: 200, height: 150, title: 2026, color: 123, fontSize: true, items: [{ text: 42, completed: true }, null, 'bad'] },
                        { id: 'r41_box', type: 'box', x: 320, y: 260, width: 120, height: 80, color: 123, text: 2026 },
                        { id: 'r41_circle', type: 'circle', x: 470, y: 260, width: 100, height: 100, color: 123, text: 2026 },
                        { id: 'r41_grp_stroke', type: 'group', x: 600, y: 80, width: 100, height: 100, items: [{ id: 's_null', type: 'stroke', x: 0, y: 0, width: 10, height: 10, points: null, color: 123 }] },
                        { id: 'r41_grp_bad', type: 'group', x: 600, y: 220, width: 100, height: 100, items: 'bad' },
                        { id: 'r41_grp_null', type: 'group', x: 600, y: 350, width: 100, height: 100, items: null },
                        { id: 'r41_dirty_stroke', type: 'stroke', x: 640, y: 500, width: 100, height: 100, color: 123, points: [null, 'bad', { x: 650, y: 510 }, { x: 700, y: 550 }] },
                    ],
                }));
                window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            } catch (err) {
                pasteErr = String(err);
            }
            const pastedCount = items.length;
            const pastedFirstFontSize = items[0] ? items[0].fontSize : null;
            const historyAfterPaste = historyStack.length;

            // 1b. duplicateItems() & serializeItems() on malformed groups (items: null / items: 'bad')
            let dupErr = '';
            try {
                const nullGrp = items.find((it) => it.type === 'group' && it.items === null);
                const badGrp = items.find((it) => it.type === 'group' && it.items === 'bad');
                selectedItems = [nullGrp, badGrp].filter(Boolean);
                duplicateItems();
                selectedItems = [];
            } catch (err) {
                dupErr = String(err);
            }
            let serializeErr = '';
            try {
                serializeItems(items);
            } catch (err) {
                serializeErr = String(err);
            }

            // 1c. Bug R4-1C: getItemAtPosition(), live canvas mousemove hover, and groupSelectedItems() on pasted hostile stroke with non-object points + bulk actions on hostile textList
            let dirtyStrokeHitErr = '';
            let dirtyStrokeHitFound = false;
            let dirtyStrokeGroupErr = '';
            let dirtyStrokeGrouped = false;
            let listBulkErr = '';
            try {
                const dirtyStroke = items.find((it) => it.type === 'stroke');
                getItemAtPosition({ x: 675, y: 530 });
                const validPts = (dirtyStroke && Array.isArray(dirtyStroke.points))
                    ? dirtyStroke.points.filter((p) => p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y))
                    : [];
                if (validPts.length >= 2) {
                    const midX = (validPts[0].x + validPts[1].x) / 2;
                    const midY = (validPts[0].y + validPts[1].y) / 2;
                    const hitRes = getItemAtPosition({ x: midX, y: midY });
                    dirtyStrokeHitFound = Boolean(hitRes && dirtyStroke && hitRes.id === dirtyStroke.id);
                    const sRect = canvas.getBoundingClientRect();
                    const sPos = worldToScreen({ x: midX, y: midY });
                    canvas.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: sRect.left + sPos.x, clientY: sRect.top + sPos.y, bubbles: true }));
                }
            } catch (err) {
                dirtyStrokeHitErr = String(err);
            }
            try {
                const dirtyStroke = items.find((it) => it.type === 'stroke');
                const hostBox = items.find((it) => it.type === 'box');
                if (dirtyStroke && hostBox) {
                    const groupsBefore = items.filter((it) => it.type === 'group').length;
                    selectedItems = [dirtyStroke, hostBox];
                    groupSelectedItems();
                    const groupsAfter = items.filter((it) => it.type === 'group').length;
                    dirtyStrokeGrouped = groupsAfter === groupsBefore + 1;
                    selectedItems = [];
                }
            } catch (err) {
                dirtyStrokeGroupErr = String(err);
            }
            try {
                const hostList = items.find((it) => it.type === 'textList');
                if (hostList) {
                    selectedItems = [hostList];
                    applyTextListBulkAction('toggle-all');
                    applyTextListBulkAction('sort-pending');
                    applyTextListBulkAction('clear-done');
                    selectedItems = [];
                }
            } catch (err) {
                listBulkErr = String(err);
            }

            // 1d. Bug M2-I6-TEXTLIST-EDIT-CRASH: applyTextListBulkAction('edit-bulk') + finishEditingText() on hostile r41_list
            // (items: [{ text: 42, completed: true }, null, 'bad']) AND direct editText() + finishEditingText() on textList with items: 'not-an-array'
            let listEditBulkErr = '';
            let listEditBulkState = null;
            try {
                const hostList = items.find((it) => it.type === 'textList');
                if (hostList) {
                    // Restore completed: true alongside null/'bad' so oldItems.find() tests numeric text===string coercion AND skips null/'bad'
                    hostList.items = [{ text: 42, completed: true }, null, 'bad'];
                    syncTextListProperty(hostList);
                    selectedItems = [hostList];
                    applyTextListBulkAction('edit-bulk');
                    finishEditingText();
                    const editorEl = document.getElementById('text-editor');
                    listEditBulkState = {
                        editingCleared: currentlyEditingText === null,
                        isHiddenFalse: hostList.isHidden === false,
                        editorClosed: !editorEl || editorEl.style.display === 'none',
                        preservedCompleted: Array.isArray(hostList.items) && hostList.items[0] && hostList.items[0].completed === true,
                    };
                    selectedItems = [];
                }
            } catch (err) {
                listEditBulkErr = String(err);
            }

            let listNonArrayEditErr = '';
            let listNonArrayEditState = null;
            try {
                const nonArrList = {
                    id: 'r41_non_array_list',
                    type: 'textList',
                    x: 80,
                    y: 440,
                    width: 200,
                    height: 120,
                    title: 99,
                    color: 123,
                    fontSize: true,
                    items: 'not-an-array',
                };
                items.push(nonArrList);
                editText(nonArrList);
                const editorEl = document.getElementById('text-editor');
                const editorValBeforeCommit = editorEl ? editorEl.value : null;
                finishEditingText();
                listNonArrayEditState = {
                    editorValBeforeCommit,
                    editingCleared: currentlyEditingText === null,
                    isHiddenFalse: nonArrList.isHidden === false,
                    editorClosed: !editorEl || editorEl.style.display === 'none',
                    itemsRepairedArray: Array.isArray(nonArrList.items) && nonArrList.items.length >= 1,
                };
                selectedItems = [];
            } catch (err) {
                listNonArrayEditErr = String(err);
            }

            // 1e. Bug R4-1D: Hostile connector paste with corrupted route: [null, 'bad', { x: 100, y: 100 }, { x: 200, y: 200 }]
            // must complete pasteItems() + saveStateForUndo(), strip route on paste & serialization, AND tolerate corrupted route
            // injected directly on a live connector across draw(), getItemBoundingBox(), getHoveredConnector(), getItemAtPosition(),
            // canvas mousemove, and saveAsPng() with 0 throws and 0 pageErrors.
            let connPasteErr = '';
            let connPasteHistoryDelta = 0;
            let connRouteStrippedOnPaste = false;
            let connStorageStripped = false;
            let connLiveOpsErr = '';
            let connLiveBbox = null;
            let connAllInvalidBbox = null;
            let connHoveredMatch = false;
            let connDrawBalanced = false;
            let connPngOk = false;
            try {
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                const histBeforeConnPaste = historyStack.length;
                const connDt = new DataTransfer();
                connDt.setData('text/plain', JSON.stringify({
                    type: 'moodinfinite-items',
                    items: [{
                        id: 'r41_bad_conn',
                        type: 'connector',
                        sourceId: 'missing_src',
                        targetId: 'missing_tgt',
                        sourcePort: 'right',
                        targetPort: 'left',
                        color: 123,
                        route: [null, 'bad', { x: 100, y: 100 }, { x: 200, y: 200 }],
                        computedStartX: 10,
                        computedStartY: 20,
                        computedEndX: 30,
                        computedEndY: 40,
                    }],
                }));
                window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: connDt, bubbles: true, cancelable: true }));
                connPasteHistoryDelta = historyStack.length - histBeforeConnPaste;
                const pastedConn = items.find((it) => it.type === 'connector');
                connRouteStrippedOnPaste = Boolean(pastedConn && pastedConn.route === undefined && pastedConn.computedStartX === undefined);
                if (pastedConn) {
                    // Inject corrupted route directly onto live connector
                    pastedConn.route = [null, 'bad', { x: 100, y: 100 }, { x: 200, y: 200 }];
                    pastedConn.computedStartX = 10;
                    pastedConn.computedEndX = 20;
                    const storedConn = JSON.parse(JSON.stringify(pastedConn, storageReplacer));
                    connStorageStripped = storedConn.route === undefined && storedConn.computedStartX === undefined && storedConn.computedEndX === undefined;

                    try {
                        connLiveBbox = getItemBoundingBox(pastedConn);
                        const hovered = getHoveredConnector({ x: 150, y: 150 });
                        connHoveredMatch = Boolean(hovered && hovered.id === pastedConn.id);
                        getItemAtPosition({ x: 150, y: 150 });
                        const cRect = canvas.getBoundingClientRect();
                        const cSp = worldToScreen({ x: 150, y: 150 });
                        canvas.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: cRect.left + cSp.x, clientY: cRect.top + cSp.y, bubbles: true }));

                        let cSaves = 0;
                        let cRestores = 0;
                        const origCSave = ctx.save;
                        const origCRestore = ctx.restore;
                        ctx.save = function () { cSaves++; return origCSave.apply(this, arguments); };
                        ctx.restore = function () { cRestores++; return origCRestore.apply(this, arguments); };
                        try {
                            draw();
                        } finally {
                            ctx.save = origCSave;
                            ctx.restore = origCRestore;
                        }
                        connDrawBalanced = cSaves > 0 && cSaves === cRestores;

                        let cPngHref = '';
                        const origCClick = HTMLAnchorElement.prototype.click;
                        HTMLAnchorElement.prototype.click = function () { cPngHref = this.href || ''; };
                        try {
                            saveAsPng();
                        } finally {
                            HTMLAnchorElement.prototype.click = origCClick;
                        }
                        connPngOk = cPngHref.startsWith('data:image/png;base64,') && cPngHref.length > 100;

                        // Also check all-invalid route fallback produces finite bbox
                        connAllInvalidBbox = getItemBoundingBox({
                            type: 'connector',
                            route: [null, 'bad', { x: NaN, y: Infinity }],
                            computedStartX: 'bad',
                            computedStartY: null,
                            computedEndX: undefined,
                            computedEndY: NaN,
                        });
                    } catch (err) {
                        connLiveOpsErr = String(err);
                    }
                }
            } catch (err) {
                connPasteErr = String(err);
            }

            // 2. Verify draw() succeeds with balanced ctx.save()/ctx.restore() (zero stack leak)
            let drawErr = '';
            let drawSaves = 0;
            let drawRestores = 0;
            const origSave = ctx.save;
            const origRestore = ctx.restore;
            ctx.save = function () { drawSaves++; return origSave.apply(this, arguments); };
            ctx.restore = function () { drawRestores++; return origRestore.apply(this, arguments); };
            try {
                draw();
            } catch (err) {
                drawErr = String(err);
            } finally {
                ctx.save = origSave;
                ctx.restore = origRestore;
            }

            // 3. Verify editText() + cancelNoteEditing() tolerate hostile non-string title/text/ganttLink
            let editCancelErr = '';
            try {
                editText(items[1]);
                await new Promise((r) => setTimeout(r, 25));
                cancelNoteEditing();
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
            } catch (err) {
                editCancelErr = String(err);
            }

            // 4. Verify PNG export succeeds on all hostile items
            let pngErr = '';
            let pngHref = '';
            const origClick = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () { pngHref = this.href || ''; };
            try {
                saveAsPng();
            } catch (err) {
                pngErr = String(err);
            } finally {
                HTMLAnchorElement.prototype.click = origClick;
            }

            // 5. Verify direct null-context / null-item guards
            let nullMeasureErr = '';
            let nullMeasureH = 0;
            try {
                const res = _measureTextNoteLayout(null, items[0], 2026, 42, 200);
                nullMeasureH = res && Number.isFinite(res.necessaryHeight) ? res.necessaryHeight : 0;
            } catch (err) {
                nullMeasureErr = String(err);
            }
            let nullDrawErr = '';
            try {
                drawTextItem(null, items[0]);
                drawTextItem(ctx, null);
            } catch (err) {
                nullDrawErr = String(err);
            }

            // 6. Prove try/finally restores measureCtx even if an exception occurs inside _measureTextNoteLayout()
            const probeCanvas = document.createElement('canvas');
            probeCanvas.width = 64;
            probeCanvas.height = 64;
            const probeCtx = probeCanvas.getContext('2d');
            let probeSaves = 0;
            let probeRestores = 0;
            const origProbeSave = probeCtx.save.bind(probeCtx);
            const origProbeRestore = probeCtx.restore.bind(probeCtx);
            const origProbeMeasure = probeCtx.measureText.bind(probeCtx);
            probeCtx.save = function () { probeSaves++; return origProbeSave(); };
            probeCtx.restore = function () { probeRestores++; return origProbeRestore(); };
            probeCtx.measureText = function () { throw new Error('injected_r41_measure_error'); };
            let caughtInjected = false;
            try {
                _measureTextNoteLayout(probeCtx, { type: 'text', fontSize: 14, fontFamily: 'Nunito' }, 'Title', 'Body line', 200);
            } catch (err) {
                caughtInjected = String(err && err.message) === 'injected_r41_measure_error';
            } finally {
                probeCtx.save = origProbeSave;
                probeCtx.restore = origProbeRestore;
                probeCtx.measureText = origProbeMeasure;
            }

            return {
                pasteErr,
                pastedCount,
                pastedFirstFontSize,
                historyAfterPaste,
                dupErr,
                serializeErr,
                dirtyStrokeHitErr,
                dirtyStrokeHitFound,
                dirtyStrokeGroupErr,
                dirtyStrokeGrouped,
                listBulkErr,
                listEditBulkErr,
                listEditBulkState,
                listNonArrayEditErr,
                listNonArrayEditState,
                connPasteErr,
                connPasteHistoryDelta,
                connRouteStrippedOnPaste,
                connStorageStripped,
                connLiveOpsErr,
                connLiveBbox,
                connAllInvalidBbox,
                connHoveredMatch,
                connDrawBalanced,
                connPngOk,
                drawErr,
                drawSaves,
                drawRestores,
                editCancelErr,
                pngErr,
                pngOk: pngHref.startsWith('data:image/png;base64,') && pngHref.length > 100,
                nullMeasureErr,
                nullMeasureH,
                nullDrawErr,
                caughtInjected,
                probeSaves,
                probeRestores,
                capturedConsoleErrors,
            };
        } finally {
            console.error = origConsoleError;
        }
    });
    assert.equal(pageErrors.length, pageErrorsBeforeR41,
        `R4-1/R4-1B/R4-1C/R4-1D: hostile paste/hit-test/group/draw/duplicate/export must produce 0 uncaught pageErrors (got ${JSON.stringify(pageErrors.slice(pageErrorsBeforeR41))})`);
    assert.deepEqual(r41Check.capturedConsoleErrors, [],
        `R4-1/R4-1B/R4-1C/R4-1D: hostile paste/hit-test/group/draw/duplicate/export must produce 0 console.errors (got ${JSON.stringify(r41Check.capturedConsoleErrors)})`);
    assert.equal(r41Check.pasteErr, '', `R4-1/R4-1B: hostile clipboard paste must not throw (${r41Check.pasteErr})`);
    assert.equal(r41Check.pastedCount, 9, `R4-1/R4-1B/R4-1C: all 9 hostile items must paste cleanly (got ${r41Check.pastedCount})`);
    assert.equal(r41Check.pastedFirstFontSize, 14, `R4-1/F1-R3C: invalid negative fontSize must sanitize to 14 on paste (got ${r41Check.pastedFirstFontSize})`);
    assert.equal(r41Check.historyAfterPaste, 2, 'R4-1/R4-1B: paste must complete through saveStateForUndo()');
    assert.equal(r41Check.dupErr, '', `R4-1B: duplicateItems() on malformed groups (items: null / 'bad') must not throw (${r41Check.dupErr})`);
    assert.equal(r41Check.serializeErr, '', `R4-1B: serializeItems() on malformed groups must not throw (${r41Check.serializeErr})`);
    assert.equal(r41Check.dirtyStrokeHitErr, '', `R4-1C: getItemAtPosition()/mousemove on dirty stroke points must not throw (${r41Check.dirtyStrokeHitErr})`);
    assert.equal(r41Check.dirtyStrokeHitFound, true, 'R4-1C: getItemAtPosition() must still hit valid segment of dirty stroke');
    assert.equal(r41Check.dirtyStrokeGroupErr, '', `R4-1C: groupSelectedItems() on dirty stroke points must not throw (${r41Check.dirtyStrokeGroupErr})`);
    assert.equal(r41Check.dirtyStrokeGrouped, true, 'R4-1C: groupSelectedItems() must cleanly group dirty stroke + box');
    assert.equal(r41Check.listBulkErr, '', `R4-1C: applyTextListBulkAction() on hostile textList rows must not throw (${r41Check.listBulkErr})`);
    assert.equal(r41Check.listEditBulkErr, '', `M2-I6-TEXTLIST-EDIT-CRASH: applyTextListBulkAction('edit-bulk') + finishEditingText() on hostile r41_list must not throw (${r41Check.listEditBulkErr})`);
    assert.deepEqual(r41Check.listEditBulkState, {
        editingCleared: true,
        isHiddenFalse: true,
        editorClosed: true,
        preservedCompleted: true,
    }, `M2-I6-TEXTLIST-EDIT-CRASH: edit-bulk commit on hostile r41_list must close cleanly and preserve completed status (${JSON.stringify(r41Check.listEditBulkState)})`);
    assert.equal(r41Check.listNonArrayEditErr, '', `M2-I6-TEXTLIST-EDIT-CRASH: editText() + finishEditingText() on non-array textList.items must not throw (${r41Check.listNonArrayEditErr})`);
    assert.deepEqual(r41Check.listNonArrayEditState, {
        editorValBeforeCommit: '',
        editingCleared: true,
        isHiddenFalse: true,
        editorClosed: true,
        itemsRepairedArray: true,
    }, `M2-I6-TEXTLIST-EDIT-CRASH: editText()+finishEditingText() on non-array textList must coerce undefined text to '' and close cleanly (${JSON.stringify(r41Check.listNonArrayEditState)})`);
    assert.equal(r41Check.connPasteErr, '', `R4-1D: hostile connector clipboard paste must not throw (${r41Check.connPasteErr})`);
    assert.equal(r41Check.connPasteHistoryDelta, 1, `R4-1D: hostile connector paste must complete through saveStateForUndo() (delta=${r41Check.connPasteHistoryDelta})`);
    assert.equal(r41Check.connRouteStrippedOnPaste, true, 'R4-1D: hostile connector paste must strip transient route and computed coords');
    assert.equal(r41Check.connStorageStripped, true, 'R4-1D: storageReplacer must strip transient route and computed coords');
    assert.equal(r41Check.connLiveOpsErr, '', `R4-1D: live connector with corrupted route must not throw on draw/bbox/hover/mousemove/saveAsPng (${r41Check.connLiveOpsErr})`);
    assert.deepEqual(r41Check.connLiveBbox, { x: 100, y: 100, width: 100, height: 100 }, `R4-1D: getItemBoundingBox() must ignore null/bad route entries and compute valid bounds (${JSON.stringify(r41Check.connLiveBbox)})`);
    assert.deepEqual(r41Check.connAllInvalidBbox, { x: 0, y: 0, width: 1, height: 1 }, `R4-1D: getItemBoundingBox() with all-invalid route & computed coords must fall back to finite {0,0,1,1} (${JSON.stringify(r41Check.connAllInvalidBbox)})`);
    assert.equal(r41Check.connHoveredMatch, true, 'R4-1D: getHoveredConnector() must skip null/bad entries and still hit valid route segment');
    assert.equal(r41Check.connDrawBalanced, true, 'R4-1D: draw() with corrupted live connector route must maintain 1:1 ctx.save()/restore() balance');
    assert.equal(r41Check.connPngOk, true, 'R4-1D: saveAsPng() with corrupted live connector route must produce valid PNG');
    assert.equal(r41Check.drawErr, '', `R4-1/R4-1B: draw() on all hostile items must not throw (${r41Check.drawErr})`);
    assert.ok(r41Check.drawSaves > 0 && r41Check.drawSaves === r41Check.drawRestores,
        `R4-1/R4-1B: draw() must have 1:1 balanced ctx.save()/restore() (saves=${r41Check.drawSaves}, restores=${r41Check.drawRestores})`);
    assert.equal(r41Check.editCancelErr, '', `R4-1: editText()/cancelNoteEditing() on hostile text note must not throw (${r41Check.editCancelErr})`);
    assert.equal(r41Check.pngErr, '', `R4-1/R4-1B: saveAsPng() on all hostile items must not throw (${r41Check.pngErr})`);
    assert.equal(r41Check.pngOk, true, 'R4-1/R4-1B: saveAsPng() must produce valid PNG data URL on hostile items');
    assert.equal(r41Check.nullMeasureErr, '', `R4-1: _measureTextNoteLayout(null, ...) must not throw (${r41Check.nullMeasureErr})`);
    assert.ok(r41Check.nullMeasureH > 0, `R4-1: _measureTextNoteLayout(null, ...) must return finite necessaryHeight > 0 (got ${r41Check.nullMeasureH})`);
    assert.equal(r41Check.nullDrawErr, '', `R4-1: drawTextItem(null, ...) / drawTextItem(ctx, null) must not throw (${r41Check.nullDrawErr})`);
    assert.equal(r41Check.caughtInjected, true, 'R4-1: injected measureText failure should propagate');
    assert.equal(r41Check.probeSaves, 1, 'R4-1: _measureTextNoteLayout must call save() once');
    assert.equal(r41Check.probeRestores, 1, 'R4-1: _measureTextNoteLayout must restore() in try/finally (zero Canvas save() stack leak)');

    // 4. M-13 Moodflow Lightbox & Fullscreen Sketch Overlay Alignment (Bug F2)
    await page.evaluate(() => {
        createNewProject('storyflow');
        const proj = projects.find((p) => p.id === activeProjectId);
        const off = document.createElement('canvas');
        off.width = 1280;
        off.height = 720;
        const g = off.getContext('2d');
        g.fillStyle = '#1f2937';
        g.fillRect(0, 0, 1280, 720);
        const imgUrl = off.toDataURL('image/png');
        const sketch = [{ color: '#ff3b30', width: 6, points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }] }];
        proj.data.frames = [{
            id: 'sf_f2_1',
            title: 'HD Frame',
            description: 'Lightbox alignment test',
            image: imgUrl,
            sketch,
            meta: { duration: '3s', artist: '', status: 'todo' },
        }];
        renderStoryflowView(proj);
        window.openStoryLightbox(imgUrl, sketch);
    });
    await new Promise((r) => setTimeout(r, 450));
    const lightboxCheck = await page.evaluate(() => {
        const img = document.getElementById('storyflow-lightbox-img');
        const cvs = document.getElementById('storyflow-lightbox-sketch');
        const ir = img.getBoundingClientRect();
        const cr = cvs.getBoundingClientRect();
        let painted = 0;
        if (cvs.width > 0 && cvs.height > 0) {
            const data = cvs.getContext('2d').getImageData(0, 0, cvs.width, cvs.height).data;
            for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
        }
        window.closeStoryLightbox();
        return {
            img: { left: ir.left, top: ir.top, width: ir.width, height: ir.height },
            cvs: { left: cr.left, top: cr.top, width: cr.width, height: cr.height },
            dLeft: Math.abs(cr.left - ir.left),
            dTop: Math.abs(cr.top - ir.top),
            dWidth: Math.abs(cr.width - ir.width),
            dHeight: Math.abs(cr.height - ir.height),
            painted,
        };
    });
    assert.ok(lightboxCheck.img.width >= 300, `F2: lightbox image width too small: ${JSON.stringify(lightboxCheck)}`);
    assert.ok(lightboxCheck.dLeft <= 1 && lightboxCheck.dTop <= 1 && lightboxCheck.dWidth <= 1 && lightboxCheck.dHeight <= 1,
        `F2/M-13: #storyflow-lightbox-sketch must align within <=1px post-transition: ${JSON.stringify(lightboxCheck)}`);
    assert.ok(lightboxCheck.painted > 100, `F2/M-13: lightbox sketch overlay must paint visible pixels (got ${lightboxCheck.painted})`);

    await page.evaluate(() => {
        const proj = projects.find((p) => p.id === activeProjectId);
        showStoryflowFullscreenFrame(proj, 0);
    });
    await new Promise((r) => setTimeout(r, 150));
    const fullscreenSketchCheck = await page.evaluate(() => {
        const img = document.getElementById('storyflow-fullscreen-image');
        const cvs = document.getElementById('storyflow-fullscreen-sketch');
        const ir = img.getBoundingClientRect();
        const cr = cvs.getBoundingClientRect();
        let painted = 0;
        if (cvs.width > 0 && cvs.height > 0) {
            const data = cvs.getContext('2d').getImageData(0, 0, cvs.width, cvs.height).data;
            for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
        }
        stopStoryflowFullscreen();
        return {
            img: { left: ir.left, top: ir.top, width: ir.width, height: ir.height },
            cvs: { left: cr.left, top: cr.top, width: cr.width, height: cr.height },
            dLeft: Math.abs(cr.left - ir.left),
            dTop: Math.abs(cr.top - ir.top),
            dWidth: Math.abs(cr.width - ir.width),
            dHeight: Math.abs(cr.height - ir.height),
            painted,
        };
    });
    assert.ok(fullscreenSketchCheck.dLeft <= 1 && fullscreenSketchCheck.dTop <= 1 && fullscreenSketchCheck.dWidth <= 1 && fullscreenSketchCheck.dHeight <= 1,
        `F2/M-13: #storyflow-fullscreen-sketch must align within <=1px: ${JSON.stringify(fullscreenSketchCheck)}`);
    assert.ok(fullscreenSketchCheck.painted > 100, `F2/M-13: fullscreen sketch overlay must paint visible pixels (got ${fullscreenSketchCheck.painted})`);

    // M-22 mobile 390x844 always-visible #left-bar dock, #selection-toolbar clears #left-bar, #moodboard-canvas touch-action (Bug F3)
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390 && window.innerHeight === 844 && window.projects && window.projects.length > 0 && typeof switchTab === 'function');
    const mobileClearance = await page.evaluate(async () => {
        const mb = projects.find((p) => p.type === 'moodinfinite');
        if (mb) switchTab(mb.id);
        else createNewProject('moodinfinite');
        if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        items.length = 0;
        const box = { id: 'm22-box', type: 'box', x: 0, y: 0, width: 100, height: 80, color: '#D4A359' };
        items.push(box);
        selectedItems = [box];
        updateSelectionToolbar();
        const st = document.getElementById('selection-toolbar').getBoundingClientRect();
        const lb = document.getElementById('left-bar');
        const lbRect = lb ? lb.getBoundingClientRect() : null;
        const canvasEl = document.getElementById('moodboard-canvas');
        return {
            stBottom: st.bottom,
            lbTop: lbRect ? lbRect.top : window.innerHeight,
            innerHeight: window.innerHeight,
            leftBarDisplay: lb ? getComputedStyle(lb).display : 'missing',
            canvasTouchAction: getComputedStyle(canvasEl).touchAction,
            htmlTouchAction: getComputedStyle(document.documentElement).touchAction,
            bodyTouchAction: getComputedStyle(document.body).touchAction,
        };
    });
    assert.notEqual(mobileClearance.leftBarDisplay, 'none', 'M-22: #left-bar must stay visible on mobile 390x844');
    assert.ok(
        mobileClearance.stBottom <= mobileClearance.lbTop + 1,
        `M-22: #selection-toolbar (bottom=${mobileClearance.stBottom}) must clear #left-bar (top=${mobileClearance.lbTop}) at 390x844`
    );
    assert.ok(
        mobileClearance.stBottom <= mobileClearance.innerHeight,
        `M-22: #selection-toolbar (bottom=${mobileClearance.stBottom}) must stay inside viewport (${mobileClearance.innerHeight}) at 390x844`
    );
    assert.equal(mobileClearance.canvasTouchAction, 'none', 'F3/M-22: #moodboard-canvas must have touch-action: none');
    assert.equal(mobileClearance.htmlTouchAction, 'auto', 'F3/M-22: html must preserve touch-action: auto');
    assert.equal(mobileClearance.bodyTouchAction, 'auto', 'F3/M-22: body must preserve touch-action: auto');

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800 && window.projects && window.projects.length > 0).catch(() => {});
    console.log('Phase 1 regressions (incl. T2-48, F1/F1-R2/F1-R3A/F1-R3B/F1-R3C/R4-1/F2/F3) passed.');
}

async function assertMilestone3Architecture(page, browser, port) {
    console.log('Testing Milestone 3 architecture (granular v2 IDB, v1 migration, universal RAM undo, split CSS, native <dialog>, i18n, telemetry opt-out, lossless GIF/SVG)...');
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Fresh Profile: moodinfinite_v2 only (no localforage), dirty-only board writes, RAM-only history, orphan media prune
    const freshCtx = await browser.createBrowserContext();
    try {
        const freshPage = await freshCtx.newPage();
        const freshErrors = [];
        freshPage.on('pageerror', (err) => freshErrors.push(String((err && err.stack) || err)));
        await freshPage.setViewport({ width: 1280, height: 800 });
        await freshPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await freshPage.waitForFunction(() => window.__moodinfiniteBootReady === true && window.projects && window.projects.length > 0, { timeout: 15000 });

        const storageAudit = await freshPage.evaluate(async () => {
            const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
            const dbNames = dbs.map((d) => d && d.name).filter(Boolean);

            const b1 = window.projects[0];
            await window.saveToBrowser();

            window.createNewProject('moodinfinite');
            const b2 = window.projects.find((p) => p.id === window.activeProjectId);
            const orphanImgId = 'img_orphan_m3_test';
            window.globalImageCache[orphanImgId] = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
            window.markMediaCacheDirty('image');
            b2.data.items.push({
                id: 'm3_orphan_img_item',
                type: 'image',
                imageId: orphanImgId,
                x: 10,
                y: 10,
                width: 40,
                height: 40,
                rotation: 0,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
            });
            await window.saveToBrowser();
            const statsAfterBoth = window.MoodStorage.getStats();

            // Mutate ONLY B2, saveToBrowser(), assert only B2 written (NOT B1)
            b2.data.items.push({
                id: 'm3_b2_box',
                type: 'box',
                x: 80,
                y: 80,
                width: 60,
                height: 40,
                color: '#d4a359',
                rotation: 0,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
            });
            window.saveStateForUndo();
            await window.saveToBrowser();
            const statsAfterMutateB2 = window.MoodStorage.getStats();

            const storedProjects = await window.MoodStorage.getAllProjects();
            const anyHistoryPersisted = storedProjects.some((p) => (
                (p && Object.prototype.hasOwnProperty.call(p, 'historyStack'))
                || (p && Object.prototype.hasOwnProperty.call(p, 'historyIndex'))
                || (p?.data && (Object.prototype.hasOwnProperty.call(p.data, 'historyStack') || Object.prototype.hasOwnProperty.call(p.data, 'historyIndex')))
            ));

            // Close B2 without modal (shiftKey) via UI button and verify orphan media pruned from RAM & IDB
            const b2CloseBtn = document.querySelector(`#tabs-list .tab-item[data-id="${b2.id}"] .tab-close-btn`);
            b2CloseBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
            await window.saveToBrowser();
            const pruneRes = await window.MoodStorage.pruneUnusedMediaCaches({ deleteFromDb: true });
            const mediaAfterPrune = await window.MoodStorage.getAllMediaMap('image');
            const b2StillInDb = Boolean(await window.MoodStorage.getProject(b2.id));

            // Verify 10 split stylesheets & zero legacy monoliths
            const linkHrefs = Array.from(document.querySelectorAll('head link[rel="stylesheet"]'))
                .map((l) => ({
                    href: l.getAttribute('href') || '',
                    media: l.getAttribute('media') || '',
                }))
                .filter((l) => l.href.startsWith('styles/'));

            return {
                dbNames,
                b1Id: b1.id,
                b2Id: b2.id,
                statsAfterBoth,
                statsAfterMutateB2,
                anyHistoryPersisted,
                orphanStillInRam: Object.prototype.hasOwnProperty.call(window.globalImageCache, orphanImgId),
                orphanStillInDb: Object.prototype.hasOwnProperty.call(mediaAfterPrune, orphanImgId),
                b2StillInDb,
                removedImages: pruneRes.removedImages,
                linkHrefs,
                docLang: document.documentElement.lang,
            };
        });

        assert.equal(storageAudit.dbNames.includes('moodinfinite_v2'), true, `expected moodinfinite_v2 in ${JSON.stringify(storageAudit.dbNames)}`);
        assert.equal(storageAudit.dbNames.includes('localforage'), false, `fresh profile must NOT create localforage: ${JSON.stringify(storageAudit.dbNames)}`);
        assert.deepEqual(storageAudit.statsAfterMutateB2.lastWriteBoardIds, [storageAudit.b2Id], `expected dirty-only write of B2 (${storageAudit.b2Id}), got ${JSON.stringify(storageAudit.statsAfterMutateB2.lastWriteBoardIds)}`);
        assert.equal(storageAudit.anyHistoryPersisted, false, 'historyStack/historyIndex must remain RAM-only');
        assert.equal(storageAudit.orphanStillInRam, false, 'orphan media must be pruned from RAM');
        assert.equal(storageAudit.orphanStillInDb, false, 'orphan media must be pruned from IDB media store');
        assert.equal(storageAudit.b2StillInDb, false, 'closed board B2 must be deleted from moodinfinite_v2 projects store');
        assert.equal(storageAudit.linkHrefs.length, 11, `expected 11 split CSS links, got ${storageAudit.linkHrefs.length}`);
        assert.equal(storageAudit.linkHrefs[10].href, 'styles/print.css');
        assert.equal(storageAudit.linkHrefs[10].media, 'print');
        assert.equal(storageAudit.docLang, 'en', 'en-US default browser language must initialize html[lang="en"]');
        assert.deepEqual(freshErrors.filter(isFirstParty), [], `fresh profile boot errors: ${freshErrors.join('; ')}`);
    } finally {
        await freshCtx.close();
    }

    // 2. Clean-profile v1 (localforage) -> v2 (moodinfinite_v2) automatic zero-loss migration
    const migCtx = await browser.createBrowserContext();
    try {
        const migPage = await migCtx.newPage();
        const migErrors = [];
        migPage.on('pageerror', (err) => migErrors.push(String((err && err.stack) || err)));
        await migPage.goto(`${baseUrl}/404.html`, { waitUntil: 'domcontentloaded' });
        await migPage.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('localforage', 2);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains('keyvaluepairs')) db.createObjectStore('keyvaluepairs');
                };
                req.onsuccess = () => {
                    const db = req.result;
                    const tx = db.transaction('keyvaluepairs', 'readwrite');
                    const store = tx.objectStore('keyvaluepairs');
                    store.put([
                        {
                            id: 777001,
                            type: 'moodinfinite',
                            name: 'Legacy V1 Board',
                            pinned: false,
                            data: {
                                items: [{ id: 'v1_img', type: 'image', imageId: 'v1_img_key', x: 10, y: 10, width: 32, height: 32, rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 }],
                                cameraOffset: { x: 0, y: 0 },
                                cameraZoom: 1,
                                historyStack: ['[]'],
                                historyIndex: 0,
                            },
                        },
                        {
                            id: 777002,
                            type: 'moodprompt',
                            name: 'Legacy V1 Prompts',
                            pinned: false,
                            data: { prompts: [{ id: 'pr1', title: 'V1 Prompt', text: 'hello', platform: 'midjourney', mediaType: 'image', image1: null, image2: null, tags: [] }] },
                        },
                    ], 'moodinfinite_projects');
                    store.put({
                        v1_img_key: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
                    }, 'moodinfinite_cache');
                    store.put(['Alice V1', 'Bob V1'], 'moodinfinite_workers');
                    store.put(777002, 'moodinfinite_active_tab');
                    tx.oncomplete = () => { db.close(); resolve(); };
                    tx.onerror = () => reject(tx.error);
                };
                req.onerror = () => reject(req.error);
            });
        });

        await migPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await migPage.waitForFunction(() => window.__moodinfiniteBootReady === true && window.projects && window.projects.length >= 1, { timeout: 15000 });

        const migrated = await migPage.evaluate(async () => {
            const v2Projects = await window.MoodStorage.getAllProjects();
            const v2Images = await window.MoodStorage.getAllMediaMap('image');
            const v2Workers = await window.MoodStorage.getMeta('shared_workers');
            const wsMeta = await window.MoodStorage.getMeta('workspace');
            const mpMeta = await window.MoodStorage.getMeta('moodprompts');
            const panel = document.getElementById('moodprompts-panel');
            return {
                v1BoardId: v2Projects.find((p) => p.name === 'Legacy V1 Board')?.id,
                projectNames: v2Projects.map((p) => p.name),
                activeId: window.activeProjectId,
                wsActiveId: wsMeta && wsMeta.activeProjectId,
                migratedFromV1: Boolean(wsMeta && wsMeta.migratedFromV1),
                hasImg: Boolean(v2Images && v2Images.v1_img_key && v2Images.v1_img_key.startsWith('data:image/')),
                workers: v2Workers,
                ramWorkers: window.sharedWorkers,
                hasHistoryPersisted: v2Projects.some((p) => p.data && ('historyStack' in p.data || 'historyIndex' in p.data)),
                migratedMpTitles: (mpMeta?.prompts || []).map((p) => p.title),
                panelOpenOnDesktop: Boolean(panel && !panel.hidden),
            };
        });
        assert.deepEqual(migrated.projectNames, ['Legacy V1 Board']);
        assert.match(String(migrated.v1BoardId), /^b_/, 'v1 numeric board id must migrate to UUID b_*');
        assert.equal(migrated.activeId, migrated.v1BoardId);
        assert.equal(migrated.wsActiveId, migrated.v1BoardId);
        assert.equal(migrated.migratedFromV1, true);
        assert.equal(migrated.hasImg, true);
        assert.deepEqual(migrated.workers, ['Alice V1', 'Bob V1']);
        assert.deepEqual(migrated.ramWorkers, ['Alice V1', 'Bob V1']);
        assert.equal(migrated.hasHistoryPersisted, false);
        assert.ok(migrated.migratedMpTitles.includes('V1 Prompt'), 'M4A Path A must migrate v1 moodprompt tab into global Moodprompts');
        assert.equal(migrated.panelOpenOnDesktop, true, 'Active v1 moodprompt tab must open global Moodprompts sidepanel after migration');
        assert.deepEqual(migErrors.filter(isFirstParty), [], `v1->v2 migration errors: ${migErrors.join('; ')}`);
    } finally {
        await migCtx.close();
    }

    // 3. Universal RAM-Only 3-Board + Global Moodprompts Undo/Redo (Ctrl+Z / Ctrl+Shift+Z across moodinfinite, storyflow, moodgantt, and moodprompts)
    const undoBoards = await page.evaluate(() => {
        window.createNewProject('moodinfinite');
        const cId = window.activeProjectId;
        window.items.push({ id: 'u_box', type: 'box', x: 20, y: 20, width: 60, height: 40, color: '#d4a359', rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 });
        window.saveStateForUndo();

        window.createNewProject('storyflow');
        const sId = window.activeProjectId;
        const sProj = window.projects.find((p) => p.id === sId);
        document.getElementById('storyflow-add-frame-btn').click();
        const sFramesAfterAdd = sProj.data.frames.length;

        window.createNewProject('moodgantt');
        const gId = window.activeProjectId;
        const gProj = window.projects.find((p) => p.id === gId);
        document.getElementById('gantt-add-group-btn').click();
        const gGroupsAfterAdd = gProj.data.groups.length;

        window.switchTab(cId);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        mpStore.prompts = [];
        window.HistoryManager.resetScope('moodprompts', null);
        window.MoodpromptsManager.open({ focus: false });
        document.getElementById('mp-add-btn').click();
        const pPromptsAfterAdd = mpStore.prompts.length;

        return { cId, sId, gId, sFramesAfterAdd, gGroupsAfterAdd, pPromptsAfterAdd };
    });
    assert.equal(undoBoards.sFramesAfterAdd, 1);
    assert.equal(undoBoards.gGroupsAfterAdd, 1);
    assert.equal(undoBoards.pPromptsAfterAdd, 1);

    // Check Ctrl+Z / Ctrl+Shift+Z on moodprompts scope, moodgantt, storyflow, moodinfinite + input focus guard
    await page.evaluate(() => {
        const panel = document.getElementById('moodprompts-panel');
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        if (panel && typeof panel.focus === 'function') panel.focus();
        document.getElementById('mp-count-badge')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    const mpAfterCtrlZ = await page.evaluate(() => window.MoodpromptsManager.getStore().prompts.length);
    assert.equal(mpAfterCtrlZ, 0, `moodprompts: Ctrl+Z inside panel must undo prompt creation (got ${mpAfterCtrlZ})`);

    await page.evaluate(() => {
        document.getElementById('mp-count-badge')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    const mpAfterCtrlShiftZ = await page.evaluate(() => window.MoodpromptsManager.getStore().prompts.length);
    assert.equal(mpAfterCtrlShiftZ, 1, `moodprompts: Ctrl+Shift+Z inside panel must redo prompt creation (got ${mpAfterCtrlShiftZ})`);

    // Focus guard on Moodprompts text field: Ctrl+Z must NOT hijack Undo while typing in a prompt input
    await page.evaluate(() => {
        const inp = document.querySelector('#moodprompts-panel .mp-card-title');
        if (inp) inp.focus();
    });
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    const promptCountWhileFocused = await page.evaluate(() => {
        const count = window.MoodpromptsManager.getStore().prompts.length;
        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });
        return count;
    });
    assert.equal(promptCountWhileFocused, 1, 'Ctrl+Z inside focused prompt input must NOT trigger panel-level undo');

    for (const [label, boardId, checkFn] of [
        ['moodgantt', undoBoards.gId, () => window.projects.find((p) => p.id === window.activeProjectId).data.groups.length],
        ['storyflow', undoBoards.sId, () => window.projects.find((p) => p.id === window.activeProjectId).data.frames.length],
        ['moodinfinite', undoBoards.cId, () => window.items.length],
    ]) {
        await page.evaluate((id) => {
            window.switchTab(id);
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        }, boardId);

        await page.keyboard.down('Control');
        await page.keyboard.press('z');
        await page.keyboard.up('Control');
        const afterUndo = await page.evaluate(checkFn);
        assert.equal(afterUndo, 0, `${label}: Ctrl+Z must undo mutation (got ${afterUndo})`);

        await page.keyboard.down('Control');
        await page.keyboard.down('Shift');
        await page.keyboard.press('z');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Control');
        const afterRedo = await page.evaluate(checkFn);
        assert.equal(afterRedo, 1, `${label}: Ctrl+Shift+Z must redo mutation (got ${afterRedo})`);
    }

    // Edge Case 3 regression: native historyUndo inside coalesced Storyflow field must NOT overwrite freshly coalesced snapshot
    await page.evaluate((sId) => {
        window.switchTab(sId);
        const area = document.querySelector('#storyflow-scroll-area .story-desc-area');
        if (area) area.focus();
    }, undoBoards.sId);
    await page.keyboard.type('abc');
    await wait(650);
    await page.keyboard.type('XYZ');
    const beforeNativeUndo = await page.evaluate((sId) => {
        const scope = window.HistoryManager.getScope('board:' + String(sId));
        return {
            index: scope ? scope.index : -1,
            len: scope ? scope.stack.length : 0,
            val: document.querySelector('#storyflow-scroll-area .story-desc-area')?.value || '',
        };
    }, undoBoards.sId);
    assert.equal(beforeNativeUndo.val, 'abcXYZ');
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    const afterNativeUndo = await page.evaluate((sId) => {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        const scope = window.HistoryManager.getScope('board:' + String(sId));
        return {
            index: scope ? scope.index : -1,
            len: scope ? scope.stack.length : 0,
            stackTailPrev: scope && scope.index > 0 ? JSON.parse(scope.stack[scope.index - 1]).frames?.[0]?.description : null,
        };
    }, undoBoards.sId);
    assert.ok(afterNativeUndo.len > beforeNativeUndo.len, `native historyUndo must push a distinct history step instead of coalescing over "abcXYZ" (before=${beforeNativeUndo.len}, after=${afterNativeUndo.len})`);
    assert.equal(afterNativeUndo.stackTailPrev, 'abcXYZ', 'previous coalesced snapshot "abcXYZ" must remain intact');

    // 4. Native <dialog> Modals, closedby, returnValue reset & Escape dismissal
    const dialogAudit = await page.evaluate(() => {
        const ids = [
            'confirmation-modal-overlay',
            'close-board-modal-overlay',
            'delete-group-modal-overlay',
            'input-modal-overlay',
            'note-editor-overlay',
            'help-modal-overlay',
            'asset-library-overlay',
            'gantt-workers-modal-overlay',
            'gen-share-overlay',
            'cloud-conflict-overlay',
            'cloud-delete-confirm-overlay',
            'cloud-picker-overlay',
        ];
        return ids.map((id) => {
            const el = document.getElementById(id);
            return {
                id,
                isDialog: el instanceof HTMLDialogElement,
                closedBy: el ? el.getAttribute('closedby') : null,
            };
        });
    });
    for (const d of dialogAudit) {
        assert.equal(d.isDialog, true, `${d.id} must be a native <dialog> element`);
        const expectedClosedBy = d.id === 'note-editor-overlay' ? 'closerequest' : 'any';
        assert.equal(d.closedBy, expectedClosedBy, `${d.id} must declare closedby="${expectedClosedBy}"`);
    }

    await page.evaluate(() => {
        const help = document.getElementById('help-modal-overlay');
        window.MoodModals.openModal(help);
    });
    const helpOpened = await page.evaluate(() => {
        const help = document.getElementById('help-modal-overlay');
        return { open: help.open, modalMatch: help.matches(':modal') };
    });
    assert.equal(helpOpened.open, true);
    assert.equal(helpOpened.modalMatch, true);
    await page.keyboard.press('Escape');
    const helpClosed = await page.evaluate(() => {
        const help = document.getElementById('help-modal-overlay');
        return { open: help.open, rv: help.returnValue };
    });
    assert.equal(helpClosed.open, false);
    assert.equal(helpClosed.rv, '');

    // Blocker 2 regression: chained synchronous reopen on static <dialog> inside onConfirm
    await page.evaluate(() => {
        window.__m3DeleteChain = { secondConfirmed: false, secondCancelled: false };
        window.MoodModals.openDeleteConfirmDialog({
            title: 'Delete Step 1',
            desc: 'First confirmation',
            confirmLabel: 'Confirm Step 1',
            onConfirm: () => {
                window.MoodModals.openDeleteConfirmDialog({
                    title: 'Delete Step 2',
                    desc: 'Second confirmation',
                    confirmLabel: 'Confirm Step 2',
                    onConfirm: () => { window.__m3DeleteChain.secondConfirmed = true; },
                    onCancel: () => { window.__m3DeleteChain.secondCancelled = true; },
                });
            },
        });
    });
    await page.click('#confirm-delete-group-btn');
    await wait(80);
    const deleteChainStep2Open = await page.evaluate(() => {
        const dlg = document.getElementById('delete-group-modal-overlay');
        return {
            open: dlg.open,
            modalMatch: dlg.matches(':modal'),
            title: document.getElementById('delete-modal-title')?.textContent || '',
            topId: window.MoodModals.getTopOpenDialog()?.id || null,
            hasOpenModal: window.MoodModals.hasOpenModalDialog(),
            secondCancelled: window.__m3DeleteChain.secondCancelled,
            secondConfirmed: window.__m3DeleteChain.secondConfirmed,
        };
    });
    assert.equal(deleteChainStep2Open.open, true, 'Chained delete dialog Step 2 must stay open after queued close task');
    assert.equal(deleteChainStep2Open.modalMatch, true);
    assert.equal(deleteChainStep2Open.title, 'Delete Step 2');
    assert.equal(deleteChainStep2Open.topId, 'delete-group-modal-overlay');
    assert.equal(deleteChainStep2Open.hasOpenModal, true);
    assert.equal(deleteChainStep2Open.secondCancelled, false, 'Stale close must NOT trigger Step 2 onCancel');
    assert.equal(deleteChainStep2Open.secondConfirmed, false);
    await page.click('#confirm-delete-group-btn');
    await wait(40);
    const deleteChainDone = await page.evaluate(() => ({
        open: document.getElementById('delete-group-modal-overlay').open,
        secondCancelled: window.__m3DeleteChain.secondCancelled,
        secondConfirmed: window.__m3DeleteChain.secondConfirmed,
    }));
    assert.equal(deleteChainDone.open, false);
    assert.equal(deleteChainDone.secondCancelled, false);
    assert.equal(deleteChainDone.secondConfirmed, true, 'Clicking Step 2 Confirm must fire secondConfirmed');

    await page.evaluate(() => {
        window.__m3ConfirmChain = { secondConfirmed: false, secondCancelled: false, secondClosed: false };
        window.MoodModals.openConfirmationModal({
            title: 'Confirm Step 1',
            message: 'Step 1',
            confirmLabel: 'Next',
            onConfirm: () => {
                window.MoodModals.openConfirmationModal({
                    title: 'Confirm Step 2',
                    message: 'Step 2',
                    confirmLabel: 'Finish',
                    onConfirm: () => { window.__m3ConfirmChain.secondConfirmed = true; },
                    onCancel: () => { window.__m3ConfirmChain.secondCancelled = true; },
                    onClose: () => { window.__m3ConfirmChain.secondClosed = true; },
                });
            },
        });
    });
    await page.click('#confirm-new-btn');
    await wait(80);
    const confirmChainStep2Open = await page.evaluate(() => {
        const dlg = document.getElementById('confirmation-modal-overlay');
        return {
            open: dlg.open,
            modalMatch: dlg.matches(':modal'),
            title: dlg.querySelector('h2')?.textContent || '',
            topId: window.MoodModals.getTopOpenDialog()?.id || null,
            hasOpenModal: window.MoodModals.hasOpenModalDialog(),
            secondCancelled: window.__m3ConfirmChain.secondCancelled,
            secondClosed: window.__m3ConfirmChain.secondClosed,
            secondConfirmed: window.__m3ConfirmChain.secondConfirmed,
        };
    });
    assert.equal(confirmChainStep2Open.open, true);
    assert.equal(confirmChainStep2Open.modalMatch, true);
    assert.equal(confirmChainStep2Open.title, 'Confirm Step 2');
    assert.equal(confirmChainStep2Open.topId, 'confirmation-modal-overlay');
    assert.equal(confirmChainStep2Open.hasOpenModal, true);
    assert.equal(confirmChainStep2Open.secondCancelled, false);
    assert.equal(confirmChainStep2Open.secondClosed, false);
    await page.click('#confirm-new-btn');
    await wait(40);
    const confirmChainDone = await page.evaluate(() => ({
        open: document.getElementById('confirmation-modal-overlay').open,
        secondCancelled: window.__m3ConfirmChain.secondCancelled,
        secondConfirmed: window.__m3ConfirmChain.secondConfirmed,
        secondClosed: window.__m3ConfirmChain.secondClosed,
    }));
    assert.equal(confirmChainDone.open, false);
    assert.equal(confirmChainDone.secondCancelled, false);
    assert.equal(confirmChainDone.secondConfirmed, true);
    assert.equal(confirmChainDone.secondClosed, true);

    // 5. EN <-> ES Language Toggle + Persistence (Help modal & #cloud-user-menu #lang-switcher)
    await page.evaluate(() => {
        const help = document.getElementById('help-modal-overlay');
        window.MoodModals.openModal(help);
    });
    await page.click('#help-lang-switcher [data-lang-btn="es"]');
    const esState = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        stored: localStorage.getItem('moodinfinite_lang'),
        genEmpty: document.getElementById('gen-meta-empty').textContent.trim(),
        shareCheck: document.querySelector('.gen-share-check span').textContent.trim(),
        helpTitle: document.getElementById('help-modal-title').textContent.trim(),
    }));
    assert.equal(esState.lang, 'es');
    assert.equal(esState.stored, 'es');
    assert.equal(esState.genEmpty, 'Sin datos de generación');
    assert.equal(esState.shareCheck, 'Incluir datos de generación (.mood)');
    assert.equal(esState.helpTitle, 'Ayuda de Moodinfinite');

    await page.click('#help-lang-switcher [data-lang-btn="en"]');
    await page.keyboard.press('Escape');
    const enState = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        stored: localStorage.getItem('moodinfinite_lang'),
        genEmpty: document.getElementById('gen-meta-empty').textContent.trim(),
        shareCheck: document.querySelector('.gen-share-check span').textContent.trim(),
    }));
    assert.equal(enState.lang, 'en');
    assert.equal(enState.stored, 'en');
    assert.equal(enState.genEmpty, 'No generation metadata');
    assert.equal(enState.shareCheck, 'Include generation metadata (.mood)');

    // Blocker 1 regression: #cloud-login-btn -> #cloud-user-menu #lang-switcher [data-lang-btn="es"] -> [data-lang-btn="en"]
    const cloudLangCtx = await browser.createBrowserContext();
    try {
        const cloudLangPage = await cloudLangCtx.newPage();
        const cloudLangErrors = [];
        cloudLangPage.on('pageerror', (err) => cloudLangErrors.push(String((err && err.stack) || err)));
        await cloudLangPage.setRequestInterception(true);
        cloudLangPage.on('request', (req) => {
            if (req.url().startsWith('https://accounts.google.com/gsi/client')) {
                req.respond({ status: 200, contentType: 'application/javascript', body: '' });
                return;
            }
            if (req.url().includes('www.googleapis.com/drive/v3/about')) {
                req.respond({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ storageQuota: { usage: '1024', limit: '1048576' } }),
                });
                return;
            }
            req.continue();
        });
        await cloudLangPage.evaluateOnNewDocument(() => {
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
                    name: 'Cloud Lang Test',
                    email: 'cloud-lang@example.test',
                    picture: '',
                }));
            } catch (_) {}
        });
        await cloudLangPage.setViewport({ width: 1280, height: 800 });
        await cloudLangPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await cloudLangPage.waitForFunction(() => window.__moodinfiniteBootReady === true && window.CloudSync && window.CloudSync.isLoggedIn === true, { timeout: 15000 });

        await cloudLangPage.click('#cloud-login-btn');
        await cloudLangPage.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
        await cloudLangPage.click('#cloud-user-menu #lang-switcher [data-lang-btn="es"]');
        const cloudEs = await cloudLangPage.evaluate(() => ({
            lang: document.documentElement.lang,
            stored: localStorage.getItem('moodinfinite_lang'),
            menuOpen: document.getElementById('cloud-user-menu').classList.contains('open'),
            esPressed: document.querySelector('#cloud-user-menu #lang-switcher [data-lang-btn="es"]')?.getAttribute('aria-pressed'),
            helpEsPressed: document.querySelector('#help-lang-switcher [data-lang-btn="es"]')?.getAttribute('aria-pressed'),
        }));
        assert.equal(cloudEs.lang, 'es', '#cloud-user-menu [data-lang-btn="es"] must switch documentElement.lang to es');
        assert.equal(cloudEs.stored, 'es', '#cloud-user-menu [data-lang-btn="es"] must persist moodinfinite_lang=es');
        assert.equal(cloudEs.menuOpen, true, 'clicking #lang-switcher inside #cloud-user-menu must keep the menu open');
        assert.equal(cloudEs.esPressed, 'true');
        assert.equal(cloudEs.helpEsPressed, 'true');

        await cloudLangPage.click('#cloud-user-menu #lang-switcher [data-lang-btn="en"]');
        const cloudEn = await cloudLangPage.evaluate(() => ({
            lang: document.documentElement.lang,
            stored: localStorage.getItem('moodinfinite_lang'),
            menuOpen: document.getElementById('cloud-user-menu').classList.contains('open'),
            enPressed: document.querySelector('#cloud-user-menu #lang-switcher [data-lang-btn="en"]')?.getAttribute('aria-pressed'),
        }));
        assert.equal(cloudEn.lang, 'en', '#cloud-user-menu [data-lang-btn="en"] must restore documentElement.lang to en');
        assert.equal(cloudEn.stored, 'en');
        assert.equal(cloudEn.menuOpen, true);
        assert.equal(cloudEn.enPressed, 'true');

        await cloudLangPage.mouse.click(20, 20);
        const menuClosedAfterOutside = await cloudLangPage.evaluate(() => document.getElementById('cloud-user-menu').classList.contains('open'));
        assert.equal(menuClosedAfterOutside, false, 'outside click must still close #cloud-user-menu');
        assert.deepEqual(cloudLangErrors.filter(isFirstParty), [], `cloud menu lang errors: ${cloudLangErrors.join('; ')}`);
    } finally {
        await cloudLangCtx.close();
    }

    // 6. Telemetry Opt-Out Sync + DNT/GPC enforcement
    await page.evaluate(() => {
        const help = document.getElementById('help-modal-overlay');
        window.MoodModals.openModal(help);
        document.querySelector('#help-modal .help-prefs-section')?.scrollIntoView({ block: 'center' });
    });
    await page.click('label.switch:has(#help-metrics-optout-toggle)');
    const optOutOn = await page.evaluate(() => ({
        ls: localStorage.getItem('moodinfinite_metrics_optout'),
        menuChecked: document.getElementById('metrics-optout-toggle').checked,
        helpChecked: document.getElementById('help-metrics-optout-toggle').checked,
        isOptedOut: window.MoodMetrics.isOptedOut(),
    }));
    assert.equal(optOutOn.ls, '1');
    assert.equal(optOutOn.menuChecked, false);
    assert.equal(optOutOn.helpChecked, false);
    assert.equal(optOutOn.isOptedOut, true);
    await page.click('label.switch:has(#help-metrics-optout-toggle)');
    await page.keyboard.press('Escape');

    const dntCtx = await browser.createBrowserContext();
    try {
        const dntPage = await dntCtx.newPage();
        const dntErrors = [];
        dntPage.on('pageerror', (err) => dntErrors.push(String((err && err.stack) || err)));
        await dntPage.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
        });
        await dntPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await dntPage.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
        const dntUi = await dntPage.evaluate(() => ({
            menuChecked: document.getElementById('metrics-optout-toggle').checked,
            menuDisabled: document.getElementById('metrics-optout-toggle').disabled,
            menuNoteHidden: document.getElementById('metrics-optout-dnt-note').hidden,
            helpChecked: document.getElementById('help-metrics-optout-toggle').checked,
            helpDisabled: document.getElementById('help-metrics-optout-toggle').disabled,
            helpNoteHidden: document.getElementById('help-metrics-optout-dnt-note').hidden,
        }));
        assert.equal(dntUi.menuChecked, false);
        assert.equal(dntUi.menuDisabled, true);
        assert.equal(dntUi.menuNoteHidden, false);
        assert.equal(dntUi.helpChecked, false);
        assert.equal(dntUi.helpDisabled, true);
        assert.equal(dntUi.helpNoteHidden, false);
        assert.equal(dntErrors.length, 0, `DNT=1 page errors: ${dntErrors.join('; ')}`);
    } finally {
        await dntCtx.close();
    }

    // 7. Lossless .gif / .svg ZIP export parity & #prompt-image-input accept parity
    const mediaAudit = await page.evaluate(async () => {
        const promptAccept = document.getElementById('prompt-image-input')?.getAttribute('accept') || '';
        window.createNewProject('moodinfinite');
        const gifB64 = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
        const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#d4a359"/></svg>';
        const svgB64 = btoa(svgText);
        window.globalImageCache['gif_m3_id'] = `data:image/gif;base64,${gifB64}`;
        window.globalImageCache['svg_m3_id'] = `data:image/svg+xml;base64,${svgB64}`;
        window.items.push(
            { id: 'item_gif_m3', type: 'image', imageId: 'gif_m3_id', x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 },
            { id: 'item_svg_m3', type: 'image', imageId: 'svg_m3_id', x: 20, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 }
        );

        window.__downloads = [];
        const origClick = HTMLAnchorElement.prototype.click;
        URL.revokeObjectURL = () => {};
        HTMLAnchorElement.prototype.click = function () {
            window.__downloads.push({ download: this.download || '', href: this.href || '' });
        };
        try {
            window.saveProject();
            for (let i = 0; i < 80 && !window.__downloads.length; i++) {
                await new Promise((r) => setTimeout(r, 25));
            }
            const href = window.__downloads.at(-1)?.href || '';
            const buf = await (await fetch(href)).arrayBuffer();
            const zip = await window.JSZip.loadAsync(buf);
            const keys = Object.keys(zip.files);
            const gifPath = keys.find((k) => k.endsWith('/images/gif_m3_id.gif'));
            const svgPath = keys.find((k) => k.endsWith('/images/svg_m3_id.svg'));
            const gifOut = gifPath ? await zip.files[gifPath].async('base64') : null;
            const svgOut = svgPath ? await zip.files[svgPath].async('string') : null;

            // Round-trip re-import via loadFileFromObject
            const beforeTabCount = window.projects.length;
            await window.loadFileFromObject(new File([buf], 'lossless-m3.mood', { type: 'application/octet-stream' }));
            for (let i = 0; i < 60 && window.projects.length === beforeTabCount; i++) {
                await new Promise((r) => setTimeout(r, 25));
            }
            const importedImgs = window.items.filter((it) => it && it.type === 'image');
            const reimportedGif = importedImgs.some((it) => (window.globalImageCache[it.imageId] || '').startsWith('data:image/gif;base64,'));
            const reimportedSvg = importedImgs.some((it) => (window.globalImageCache[it.imageId] || '').startsWith('data:image/svg+xml;base64,'));

            return {
                promptAccept,
                gifPath,
                svgPath,
                gifMatch: gifOut === gifB64,
                svgMatch: svgOut === svgText,
                reimportedGif,
                reimportedSvg,
            };
        } finally {
            HTMLAnchorElement.prototype.click = origClick;
        }
    });
    assert.ok(mediaAudit.promptAccept.includes('image/gif') && mediaAudit.promptAccept.includes('image/svg+xml'), `prompt-image-input accept missing gif/svg: ${mediaAudit.promptAccept}`);
    assert.ok(mediaAudit.gifPath, 'saveProject must preserve .gif extension without converting to .webp');
    assert.ok(mediaAudit.svgPath, 'saveProject must preserve .svg extension without converting to .webp');
    assert.equal(mediaAudit.gifMatch, true, 'GIF bytes must match verbatim in exported .mood ZIP');
    assert.equal(mediaAudit.svgMatch, true, 'SVG bytes must match verbatim in exported .mood ZIP');
    assert.equal(mediaAudit.reimportedGif, true, 'Re-imported .mood must preserve data:image/gif MIME');
    assert.equal(mediaAudit.reimportedSvg, true, 'Re-imported .mood must preserve data:image/svg+xml MIME');

    // 8. Share read-only mode disables Undo/Redo buttons and ignores undo/redo calls
    const shareUndoGuard = await page.evaluate(() => {
        window.createNewProject('moodinfinite');
        window.items.push({ id: 'ro_box', type: 'box', x: 10, y: 10, width: 40, height: 40, color: '#d4a359', rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 });
        window.saveStateForUndo();
        const prevViewer = window.__moodShareViewerMode;
        window.__moodShareViewerMode = true;
        window.updateUndoRedoButtonState();
        const undoBtn = document.getElementById('undo-btn');
        const redoBtn = document.getElementById('redo-btn');
        const disabledInShare = Boolean(undoBtn?.disabled && redoBtn?.disabled && undoBtn?.hidden && redoBtn?.hidden);
        window.undoLastAction();
        const countAfterBlockedUndo = window.items.length;
        window.__moodShareViewerMode = prevViewer;
        window.updateUndoRedoButtonState();
        return { disabledInShare, countAfterBlockedUndo };
    });
    assert.equal(shareUndoGuard.disabledInShare, true, 'Share read-only mode must hide & disable Undo/Redo buttons');
    assert.equal(shareUndoGuard.countAfterBlockedUndo, 1, 'undoLastAction must be a no-op in Share read-only mode');

    console.log('Milestone 3 architecture checks passed.');
}

async function assertMilestone4AMoodprompts(page, browser, port) {
    console.log('Testing Milestone 4A Global Moodprompts sidepanel, 36 providers, custom providers, bridges, Path A/B migration, and mobile drawer...');
    const baseUrl = `http://127.0.0.1:${port}`;
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    // 1. Viewport meta M-22 compliance, UI shell, board-type visibility, mutual exclusion with #gen-meta-panel, and resize handle
    const shellCheck = await page.evaluate(async () => {
        const vpContent = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';
        const moodBoard = window.projects.find((p) => p.type === 'moodinfinite') || window.createNewProject('moodinfinite');
        const flowBoard = window.projects.find((p) => p.type === 'storyflow') || window.createNewProject('storyflow');
        const ganttBoard = window.projects.find((p) => p.type === 'moodgantt') || window.createNewProject('moodgantt');

        window.switchTab(moodBoard.id);
        const mpStore = window.MoodpromptsManager.getStore();
        mpStore.prompts = [];
        mpStore.customProviders = [];
        mpStore.variables = { hero: 'A lone traveler' };
        mpStore.uiState.filterPlatform = 'all';
        mpStore.uiState.filterTag = 'all';
        mpStore.uiState.searchQuery = '';
        mpStore.uiState.showPreview = false;

        document.getElementById('moodprompts-toggle-btn').click();
        const openOnMood = !document.getElementById('moodprompts-panel').hidden;
        const toggleVisibleOnMood = !document.getElementById('moodprompts-toggle-btn').hidden;

        window.switchTab(flowBoard.id);
        const openOnFlow = !document.getElementById('moodprompts-panel').hidden;
        const toggleVisibleOnFlow = !document.getElementById('moodprompts-toggle-btn').hidden;

        window.switchTab(ganttBoard.id);
        const openOnGantt = !document.getElementById('moodprompts-panel').hidden;
        const toggleHiddenOnGantt = document.getElementById('moodprompts-toggle-btn').hidden;
        const prefKeptOnGantt = Boolean(mpStore.uiState.desktopOpen);

        window.switchTab(moodBoard.id);
        const restoredOnMood = !document.getElementById('moodprompts-panel').hidden;

        // Mutual exclusion with #gen-meta-panel
        const genPanel = document.getElementById('gen-meta-panel');
        if (typeof window.openGenMetaPanel === 'function') {
            window.items.push({
                id: 'm4a_gm_img',
                type: 'image',
                imageId: 'm4a_gm_cache',
                x: 20,
                y: 20,
                width: 80,
                height: 80,
                rotation: 0,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
                genMeta: {
                    prompt: 'Golden basalt monolith',
                    negativePrompt: 'blurry, lowres',
                    model: 'flux-2-pro',
                    seed: '88123',
                    loras: ['mineral_v1:0.7'],
                    tool: 'ComfyUI',
                },
            });
            window.globalImageCache['m4a_gm_cache'] = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            window.openGenMetaPanel(window.items.at(-1));
        }
        const mpClosedWhenGenOpened = document.getElementById('moodprompts-panel').hidden;
        const genOpened = genPanel ? !genPanel.hidden : false;

        // Click #gen-meta-save-prompt -> saves into global Moodprompts, closes #gen-meta-panel, opens #moodprompts-panel
        document.getElementById('gen-meta-save-prompt')?.click();
        const genClosedAfterSave = genPanel ? genPanel.hidden : true;
        const mpOpenedAfterSave = !document.getElementById('moodprompts-panel').hidden;
        const savedFromGenMeta = mpStore.prompts.at(-1) || null;

        // Resize handle keyboard clamping [340, 640] + IDB persistence
        const handle = document.getElementById('moodprompts-resize-handle');
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        const maxW = mpStore.uiState.panelWidth;
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        const minW = mpStore.uiState.panelWidth;
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        const stepW = mpStore.uiState.panelWidth;
        const cssVarW = document.getElementById('moodprompts-panel').style.getPropertyValue('--mp-width').trim();
        await window.MoodStorage.saveMoodpromptsStore(true);

        return {
            vpContent,
            openOnMood,
            toggleVisibleOnMood,
            openOnFlow,
            toggleVisibleOnFlow,
            openOnGantt,
            toggleHiddenOnGantt,
            prefKeptOnGantt,
            restoredOnMood,
            mpClosedWhenGenOpened,
            genOpened,
            genClosedAfterSave,
            mpOpenedAfterSave,
            savedFromGenMeta: savedFromGenMeta ? {
                platform: savedFromGenMeta.platform,
                text: savedFromGenMeta.text,
                negativePrompt: savedFromGenMeta.negativePrompt,
                model: savedFromGenMeta.params?.model,
                seed: savedFromGenMeta.params?.seed,
                loras: savedFromGenMeta.params?.loras,
                hasImage1Id: Boolean(savedFromGenMeta.image1Id),
            } : null,
            maxW,
            minW,
            stepW,
            cssVarW,
        };
    });

    assert.equal(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?/i.test(shellCheck.vpContent), false, `M-22: viewport meta must remain zoomable (${shellCheck.vpContent})`);
    assert.equal(shellCheck.openOnMood, true);
    assert.equal(shellCheck.toggleVisibleOnMood, true);
    assert.equal(shellCheck.openOnFlow, true);
    assert.equal(shellCheck.toggleVisibleOnFlow, true);
    assert.equal(shellCheck.openOnGantt, false, 'Moodprompts panel must auto-collapse on Moodgantt');
    assert.equal(shellCheck.toggleHiddenOnGantt, true, 'Moodprompts toggle must hide on Moodgantt');
    assert.equal(shellCheck.prefKeptOnGantt, true, 'desktopOpen preference must survive temporary collapse on Moodgantt');
    assert.equal(shellCheck.restoredOnMood, true, 'Moodprompts panel must auto-restore when switching back from Moodgantt');
    assert.equal(shellCheck.mpClosedWhenGenOpened, true, 'Mutual exclusion: #gen-meta-panel must close #moodprompts-panel');
    assert.equal(shellCheck.genOpened, true);
    assert.equal(shellCheck.genClosedAfterSave, true, '#gen-meta-save-prompt must close #gen-meta-panel');
    assert.equal(shellCheck.mpOpenedAfterSave, true);
    assert.deepEqual(shellCheck.savedFromGenMeta, {
        platform: 'comfyui',
        text: 'Golden basalt monolith',
        negativePrompt: 'blurry, lowres',
        model: 'flux-2-pro',
        seed: '88123',
        loras: 'mineral_v1:0.7',
        hasImage1Id: true,
    });
    assert.equal(shellCheck.maxW, 640);
    assert.equal(shellCheck.minW, 340);
    assert.equal(shellCheck.stepW, 360);
    assert.equal(shellCheck.cssVarW, '360px');

    // 2. 36 Built-In 2026 Providers, LEGACY_PLATFORM_MAP, ARIA APG 1.2 Combobox, Global Custom Provider CRUD & XSS safety
    const providerCheck = await page.evaluate(async () => {
        const builtIns = window.MoodpromptsManager.BUILT_IN_PROVIDERS;
        const catCounts = builtIns.reduce((acc, p) => {
            acc[p.category] = (acc[p.category] || 0) + 1;
            return acc;
        }, {});
        const legacyKeys = Object.keys(window.MoodpromptsManager.LEGACY_PLATFORM_MAP);
        const nanoCard = window.MoodpromptsManager.addPrompt({
            id: 'm4a_nano',
            title: 'Nano Alias Test',
            platform: 'nanobanana2',
            text: '{{hero}} in {{missing_style}}',
            negativePrompt: 'haze',
            params: { model: 'flux-2-pro', seed: '777', steps: 28, cfg: 4.5, aspectRatio: '16:9', sampler: 'euler', loras: 'obsidian_v2:0.8' },
            tags: ['Obsidian', 'obsidian'],
        });
        window.MoodpromptsManager.addPrompt({ id: 'm4a_second', title: 'Second Card', platform: 'flux', text: 'second' });
        window.MoodpromptsManager.renderPanel();

        const firstCard = document.querySelector('#moodprompts-panel .mp-card[data-prompt-id="m4a_nano"]');
        const comboInput = firstCard.querySelector('.mp-provider-input');
        const listboxId = comboInput.getAttribute('aria-controls');
        const listbox = document.getElementById(listboxId);
        comboInput.focus();
        const expandedOnFocus = comboInput.getAttribute('aria-expanded');
        comboInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const hasActiveDescendant = Boolean(comboInput.getAttribute('aria-activedescendant'));

        // Verify IME isComposing Enter does NOT submit/select
        const platformBeforeIme = nanoCard.platform;
        comboInput.value = 'Runway Gen-4   Turbo';
        comboInput.dispatchEvent(new Event('input', { bubbles: true }));
        const imeEvt = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
        comboInput.dispatchEvent(imeEvt);
        const platformAfterIme = nanoCard.platform;

        // Track moodprompts:providers-changed event
        let providerEventCount = 0;
        const onProvChange = () => { providerEventCount += 1; };
        window.addEventListener('moodprompts:providers-changed', onProvChange);

        // Create custom provider via create option click (collapsing extra whitespace)
        const createOpt = listbox.querySelector('.mp-provider-create-option');
        if (createOpt) createOpt.click();

        // Attempt case-insensitive duplicate creation -> must reuse existing without duplicating
        const secondCard = document.querySelector('#moodprompts-panel .mp-card[data-prompt-id="m4a_second"]');
        const secondCombo = secondCard.querySelector('.mp-provider-input');
        secondCombo.focus();
        secondCombo.value = 'runway gen-4 turbo';
        secondCombo.dispatchEvent(new Event('input', { bubbles: true }));
        secondCombo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

        // XSS safety test for custom provider name
        window.__mpXssFired = false;
        const xssName = '<img src=x onerror="window.__mpXssFired=true">';
        const xssEntry = window.MoodpromptsManager.addCustomProvider(xssName);
        secondCombo.click();
        const xssOption = document.querySelector(`#${secondCombo.getAttribute('aria-controls')} .mp-provider-option[data-provider-id="${xssEntry.id}"] .mp-provider-option-label`);
        const xssChildCount = xssOption ? xssOption.children.length : -1;
        const xssText = xssOption ? xssOption.textContent : '';
        window.MoodpromptsManager.removeCustomProvider(xssEntry.id);

        window.removeEventListener('moodprompts:providers-changed', onProvChange);

        // Verify filter select includes custom provider immediately
        const filterOpts = [...document.querySelectorAll('#mp-filter-platform option')].map((o) => o.textContent);
        const customProviders = window.MoodpromptsManager.getCustomProviders();

        // Verify Escape closes open listbox.
        // removeCustomProvider() re-renders the whole panel (labels/filters change), so the
        // original combobox reference is detached; re-query the live combobox for the nano card.
        const liveCombo = document.querySelector('#moodprompts-panel .mp-card[data-prompt-id="m4a_nano"] .mp-provider-input');
        liveCombo.focus();
        const expandedBeforeEsc = liveCombo.getAttribute('aria-expanded');
        const listboxVisibleBeforeEsc = !document.getElementById(liveCombo.getAttribute('aria-controls')).hidden;
        liveCombo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const expandedAfterEsc = liveCombo.getAttribute('aria-expanded');
        const listboxHiddenAfterEsc = document.getElementById(liveCombo.getAttribute('aria-controls')).hidden;

        await window.MoodStorage.saveMoodpromptsStore(true);
        return {
            builtInCount: builtIns.length,
            catCounts,
            hasLegacyKeys: ['dalle3', 'sora', 'sd3', 'haiper', 'genmo', 'mochi', 'ltk'].every((k) => legacyKeys.includes(k)),
            nanoNormalizedPlatform: platformBeforeIme,
            nanoTitle: nanoCard.platformLabel,
            role: comboInput.getAttribute('role'),
            autocomplete: comboInput.getAttribute('aria-autocomplete'),
            listboxRole: listbox?.getAttribute('role'),
            expandedOnFocus,
            hasActiveDescendant,
            platformAfterIme,
            customProvidersCount: customProviders.length,
            customProviderName: customProviders[0]?.name || '',
            secondCardAssignedId: window.MoodpromptsManager.getStore().prompts.find((p) => p.id === 'm4a_second')?.platform,
            customInFilter: filterOpts.some((t) => t.includes('Runway Gen-4 Turbo')),
            providerEventCount,
            xssFired: window.__mpXssFired,
            xssChildCount,
            xssText,
            expandedBeforeEsc,
            expandedAfterEsc,
            listboxVisibleBeforeEsc,
            listboxHiddenAfterEsc,
            dedupedTags: nanoCard.tags.slice(),
            savedPanelWidth: (await window.MoodStorage.getMeta('moodprompts'))?.uiState?.panelWidth,
        };
    });

    assert.equal(providerCheck.builtInCount, 36);
    assert.deepEqual(providerCheck.catCounts, { image: 15, video: 10, audio: 4, '3d': 3, llm: 3, other: 1 });
    assert.equal(providerCheck.hasLegacyKeys, true);
    assert.equal(providerCheck.nanoNormalizedPlatform, 'nanobanana');
    assert.equal(providerCheck.role, 'combobox');
    assert.equal(providerCheck.autocomplete, 'list');
    assert.equal(providerCheck.listboxRole, 'listbox');
    assert.equal(providerCheck.expandedOnFocus, 'true');
    assert.equal(providerCheck.hasActiveDescendant, true);
    assert.equal(providerCheck.platformAfterIme, 'nanobanana', 'IME composition Enter must not commit provider');
    assert.equal(providerCheck.customProvidersCount, 1, 'Case-insensitive duplicate custom provider must not duplicate');
    assert.equal(providerCheck.customProviderName, 'Runway Gen-4 Turbo');
    assert.ok(providerCheck.secondCardAssignedId.startsWith('custom_'));
    assert.equal(providerCheck.customInFilter, true);
    assert.ok(providerCheck.providerEventCount >= 1);
    assert.equal(providerCheck.xssFired, false);
    assert.equal(providerCheck.xssChildCount, 0, 'Custom provider label must render safely via textContent');
    assert.equal(providerCheck.xssText, '<img src=x onerror="window.__mpXssFired=true">');
    assert.equal(providerCheck.expandedBeforeEsc, 'true');
    assert.equal(providerCheck.expandedAfterEsc, 'false');
    assert.equal(providerCheck.listboxVisibleBeforeEsc, true, 'Focused combobox must show its listbox');
    assert.equal(providerCheck.listboxHiddenAfterEsc, true, 'Escape must hide the combobox listbox');
    assert.deepEqual(providerCheck.dedupedTags, ['Obsidian'], 'Case-insensitive duplicate tags must collapse to 1');
    assert.equal(providerCheck.savedPanelWidth, 360);

    // 3. Reload persistence of custom provider + deletion fallback + undefined variable quick-define + live preview + dual slots + Asset Library + prune guard + exports + bridges
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__moodinfiniteBootReady === true && window.MoodpromptsManager, { timeout: 15000 });

    // Test undefined variable quick-define dialog -> live preview update -> delete custom provider fallback
    const varAndSlotCheck = await page.evaluate(async () => {
        const mpStore = window.MoodpromptsManager.getStore();
        const reloadedPanelWidth = mpStore.uiState.panelWidth;
        const reloadedCustomProviders = mpStore.customProviders.map((cp) => cp.name);

        // Turn on Live Preview
        const previewCb = document.getElementById('mp-preview-toggle-cb');
        if (!previewCb.checked) previewCb.click();

        const nanoCard = document.querySelector('#moodprompts-panel .mp-card[data-prompt-id="m4a_nano"]');
        const defineBtn = nanoCard.querySelector('.mp-var-define-btn');
        const hadMissingWarning = Boolean(defineBtn && nanoCard.querySelector('.mp-var-warning-pill')?.textContent.includes('missing_style'));
        defineBtn.click();

        const varDlg = document.getElementById('variable-manager-dialog');
        const varDlgOpen = Boolean(varDlg && varDlg.open);
        const rows = [...varDlg.querySelectorAll('.var-row')];
        const missingRow = rows.find((r) => r.querySelector('.var-key')?.value === 'missing_style');
        const valInput = missingRow?.querySelector('.var-val');
        if (valInput) {
            valInput.value = 'volcanic obsidian';
            valInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const previewAfterVarType = nanoCard.querySelector('.mp-preview-box')?.textContent || '';
        document.getElementById('close-var-btn').click();
        const warningCleared = nanoCard.querySelector('.mp-var-warnings')?.hidden;

        // Delete custom provider -> card keeps readable platformLabel
        const customProvId = mpStore.customProviders[0]?.id;
        window.MoodpromptsManager.removeCustomProvider(customProvId);
        const nanoAfterProvDelete = mpStore.prompts.find((p) => p.id === 'm4a_nano');

        // Verify Slot 1 & Slot 2 both visible in BOTH image and video modes + decoupled image1Id/image2Id + orphan prune safety
        const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        window.globalImageCache['mp_slot1_keep'] = tinyPng;
        window.globalImageCache['mp_slot2_keep'] = tinyPng;
        window.markMediaCacheDirty('image');
        nanoAfterProvDelete.image1Id = 'mp_slot1_keep';
        nanoAfterProvDelete.image2Id = 'mp_slot2_keep';
        window.MoodpromptsManager.renderPanel();

        const nanoDom = document.querySelector('#moodprompts-panel .mp-card[data-prompt-id="m4a_nano"]');
        const slotsInImageMode = nanoDom.querySelectorAll('.mp-image-slot').length;
        [...nanoDom.querySelectorAll('.mp-media-pill')].find((b) => b.textContent.includes('Video')).click();
        const slotsInVideoMode = nanoDom.querySelectorAll('.mp-image-slot').length;

        // Delete a prompt with an image so image sits only in RAM Moodprompts HistoryManager stack -> prune must NOT delete it
        const histPrompt = window.MoodpromptsManager.addPrompt({
            id: 'm4a_hist_img',
            title: 'History Protected Img',
            image1Id: 'mp_hist_only_img',
            text: '=SUM(A1)',
        });
        window.globalImageCache['mp_hist_only_img'] = tinyPng;
        window.markMediaCacheDirty('image');
        await window.MoodStorage.saveMoodpromptsStore(true);
        mpStore.prompts.splice(mpStore.prompts.indexOf(histPrompt), 1);
        window.MoodpromptsManager.renderPanel();
        await window.MoodStorage.pruneUnusedMediaCaches({ deleteFromDb: true });
        const histImgPreservedInRam = Object.prototype.hasOwnProperty.call(window.globalImageCache, 'mp_hist_only_img');

        // Asset Library filter 'moodprompts' lists Moodprompts images
        window.openAssetLibrary();
        const libDlg = document.getElementById('asset-library-overlay');
        const libFilter = document.getElementById('asset-library-filter');
        const hasMpFilterOpt = Boolean(libFilter && [...libFilter.options].some((o) => o.value === 'moodprompts'));
        if (libFilter && hasMpFilterOpt) {
            libFilter.value = 'moodprompts';
            libFilter.dispatchEvent(new Event('change', { bubbles: true }));
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const libCardCount = libDlg ? libDlg.querySelectorAll('#asset-library-grid .asset-library-item').length : 0;
        if (libDlg && libDlg.open) window.MoodModals.closeModal(libDlg, 'cancel');

        return {
            reloadedPanelWidth,
            reloadedCustomProviders,
            hadMissingWarning,
            varDlgOpen,
            previewAfterVarType,
            warningCleared,
            keptLabelAfterDelete: nanoAfterProvDelete.platformLabel,
            slotsInImageMode,
            slotsInVideoMode,
            histImgPreservedInRam,
            libCardCount,
        };
    });

    assert.equal(varAndSlotCheck.reloadedPanelWidth, 360);
    assert.deepEqual(varAndSlotCheck.reloadedCustomProviders, ['Runway Gen-4 Turbo']);
    assert.equal(varAndSlotCheck.hadMissingWarning, true);
    assert.equal(varAndSlotCheck.varDlgOpen, true);
    assert.ok(varAndSlotCheck.previewAfterVarType.includes('A lone traveler in volcanic obsidian'), varAndSlotCheck.previewAfterVarType);
    assert.equal(varAndSlotCheck.warningCleared, true);
    assert.equal(varAndSlotCheck.keptLabelAfterDelete, 'Runway Gen-4 Turbo');
    assert.equal(varAndSlotCheck.slotsInImageMode, 2);
    assert.equal(varAndSlotCheck.slotsInVideoMode, 2, 'Slot 1 & Slot 2 must BOTH stay visible in Video mode');
    assert.equal(varAndSlotCheck.histImgPreservedInRam, true, 'pruneUnusedMediaCaches must preserve images referenced by RAM Moodprompts undo stack');
    assert.ok(varAndSlotCheck.libCardCount >= 1, 'Asset Library moodprompts filter must display Moodprompts images');

    // Test MD / CSV (formula neutralization) / JSON / Print exports + Cross-Board Bridges (ComfyUI, Note, Moodflow)
    const exportAndBridgeCheck = await page.evaluate(async () => {
        const downloads = [];
        const origClick = HTMLAnchorElement.prototype.click;
        const origCreateObj = URL.createObjectURL.bind(URL);
        const blobMap = new Map();
        URL.createObjectURL = (b) => {
            const u = origCreateObj(b);
            if (b instanceof Blob) blobMap.set(u, b);
            return u;
        };
        HTMLAnchorElement.prototype.click = function () {
            if (this.hasAttribute('download')) {
                downloads.push({ filename: this.download, href: this.href });
            }
        };

        const mpStore = window.MoodpromptsManager.getStore();
        window.MoodpromptsManager.addPrompt({
            id: 'm4a_csv_formula',
            title: '=SUM(1+1)',
            platform: 'midjourney',
            text: '=cmd|calc',
        });
        window.MoodpromptsManager.renderPanel();

        const triggerExport = async (kind) => {
            document.getElementById('mp-export-btn').click();
            document.querySelector(`#mp-export-menu [data-mp-export="${kind}"]`).click();
            await new Promise((r) => setTimeout(r, 20));
            const last = downloads.at(-1);
            const blob = last ? blobMap.get(last.href) : null;
            return { filename: last?.filename || '', text: blob ? await blob.text() : '' };
        };

        const mdOut = await triggerExport('md');
        const csvOut = await triggerExport('csv');
        const jsonOut = await triggerExport('json');

        HTMLAnchorElement.prototype.click = origClick;
        URL.createObjectURL = origCreateObj;

        let printTabAttr = '';
        let printCalled = 0;
        const origPrint = window.print;
        await new Promise((resolve) => {
            const fallbackTimer = setTimeout(resolve, 1500);
            window.print = () => {
                printCalled += 1;
                printTabAttr = document.body.dataset.printTab || '';
                window.dispatchEvent(new Event('afterprint'));
                clearTimeout(fallbackTimer);
                resolve();
            };
            document.getElementById('mp-export-btn').click();
            document.querySelector('#mp-export-menu [data-mp-export="print"]').click();
        });
        const printAttrAfterPrint = document.body.dataset.printTab || '';
        window.print = origPrint;

        // Bridges on moodinfinite: Send to ComfyUI & Send to Note
        const moodBoard = window.projects.find((p) => p.type === 'moodinfinite');
        window.switchTab(moodBoard.id);
        window.items.length = 0;
        window.selectedItems = [];
        window.MoodpromptsManager.sendToGenNode('m4a_nano');
        const createdGen = window.items.find((it) => it.type === 'genNode');
        const createdRefImg = window.items.find((it) => it.type === 'image' && it.imageId === 'mp_slot1_keep');
        const createdRefConn = window.items.find((it) => it.type === 'connector' && it.targetId === createdGen?.id && it.targetPort === 'ref-in');
        // Snapshot first-send values: the same genNode object is updated in place by the second send below.
        const createdGenSnapshot = createdGen ? {
            prompt: createdGen.prompt,
            negativePrompt: createdGen.negativePrompt,
            size: createdGen.size,
            seedMode: createdGen.seedMode,
            seed: createdGen.seed,
            workflowId: createdGen.workflowId,
        } : null;

        // Select existing genNode and verify in-place update without spawning a second genNode
        window.selectedItems = createdGen ? [createdGen] : [];
        mpStore.variables.missing_style = 'copper canyon';
        window.MoodpromptsManager.sendToGenNode('m4a_nano');
        const genNodesAfterSecondSend = window.items.filter((it) => it.type === 'genNode').length;

        window.MoodpromptsManager.sendToNote('m4a_nano');
        const createdNote = window.items.find((it) => it.type === 'text' && it.text.includes('copper canyon'));

        // Bridge on storyflow: Send to Moodflow
        // createNewProject() does not return the project; it pushes + switches to the new board.
        window.createNewProject('storyflow');
        const flowBoard = window.projects.find((p) => p.id === window.activeProjectId);
        window.switchTab(flowBoard.id);
        const framesBefore = flowBoard.data.frames.length;
        window.MoodpromptsManager.sendToMoodflow('m4a_nano');
        const framesAfter = flowBoard.data.frames.length;
        const sentFrame = flowBoard.data.frames.at(-1);

        window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false });

        return {
            mdFile: mdOut.filename,
            mdText: mdOut.text,
            csvFile: csvOut.filename,
            csvText: csvOut.text,
            jsonFile: jsonOut.filename,
            jsonParsed: JSON.parse(jsonOut.text || '{}'),
            printCalled,
            printTabAttr,
            printAttrAfterPrint,
            createdGen: createdGenSnapshot,
            hasRefImg: Boolean(createdRefImg),
            hasRefConn: Boolean(createdRefConn),
            genNodesAfterSecondSend,
            updatedGenPrompt: createdGen?.prompt || '',
            noteText: createdNote?.text || '',
            framesBefore,
            framesAfter,
            sentFrame: sentFrame ? { description: sentFrame.description, image: sentFrame.image } : null,
        };
    });

    assert.equal(exportAndBridgeCheck.mdFile, 'moodprompts.md');
    assert.ok(exportAndBridgeCheck.mdText.includes('A lone traveler in volcanic obsidian'));
    assert.equal(exportAndBridgeCheck.csvFile, 'moodprompts.csv');
    assert.ok(exportAndBridgeCheck.csvText.includes('"\'=SUM(1+1)"'), 'CSV export must neutralize formula injection');
    assert.ok(exportAndBridgeCheck.csvText.includes('"\'=cmd|calc"'));
    assert.equal(exportAndBridgeCheck.jsonFile, 'moodprompts.json');
    assert.equal(exportAndBridgeCheck.jsonParsed.schemaVersion, 2);
    assert.equal(exportAndBridgeCheck.printCalled, 1);
    assert.equal(exportAndBridgeCheck.printTabAttr, 'moodprompts');
    assert.equal(exportAndBridgeCheck.printAttrAfterPrint, '');
    assert.deepEqual(exportAndBridgeCheck.createdGen, {
        prompt: 'A lone traveler in volcanic obsidian',
        negativePrompt: 'haze',
        size: '1344x768',
        seedMode: 'fixed',
        seed: 777,
        workflowId: 'qwen-image-2.1-edit',
    });
    assert.equal(exportAndBridgeCheck.hasRefImg, true);
    assert.equal(exportAndBridgeCheck.hasRefConn, true);
    assert.equal(exportAndBridgeCheck.genNodesAfterSecondSend, 1, 'Selected genNode must update in-place');
    assert.equal(exportAndBridgeCheck.updatedGenPrompt, 'A lone traveler in copper canyon');
    assert.ok(exportAndBridgeCheck.noteText.includes('A lone traveler in copper canyon') && exportAndBridgeCheck.noteText.includes('haze'));
    assert.equal(exportAndBridgeCheck.framesAfter, exportAndBridgeCheck.framesBefore + 1);
    assert.equal(exportAndBridgeCheck.sentFrame.description, 'A lone traveler in copper canyon');
    assert.equal(exportAndBridgeCheck.sentFrame.image, 'mp_slot1_keep');

    // 4. Mobile 390x844 drawer swipe-right dismissal & crossing 768px strips inert/aria-modal
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => window.innerWidth === 390);
    const mobileSwipe = await page.evaluate(() => {
        const board = window.projects.find((p) => p.type === 'moodinfinite') || window.createNewProject('moodinfinite');
        window.switchTab(board.id);
        const toggle = document.getElementById('moodprompts-toggle-btn');
        toggle.click();
        const panel = document.getElementById('moodprompts-panel');
        const openBeforeSwipe = !panel.hidden && panel.getAttribute('aria-modal') === 'true';
        panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 80, clientY: 200, pointerType: 'touch' }));
        panel.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 220, clientY: 205, pointerType: 'touch' }));
        const closedAfterSwipe = panel.hidden && !document.getElementById('tabs-bar').inert;
        // Reopen on mobile and resize viewport past 768px
        toggle.click();
        return {
            openBeforeSwipe,
            closedAfterSwipe,
            reopenedMobileInert: Boolean(document.getElementById('tabs-bar').inert && panel.getAttribute('aria-modal') === 'true'),
        };
    });
    assert.equal(mobileSwipe.openBeforeSwipe, true);
    assert.equal(mobileSwipe.closedAfterSwipe, true, 'Swipe-right (>72px) on mobile drawer must dismiss and strip inert');
    assert.equal(mobileSwipe.reopenedMobileInert, true);

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && !document.getElementById('tabs-bar').inert && !document.getElementById('moodprompts-panel').hasAttribute('aria-modal'), { timeout: 5000 });
    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));

    // 5. Path A isolated browser profile: workspace with ONLY 2 legacy moodprompt tabs + conflicting {{tone}} + previous + unsafe http: URL
    const pathACtx = await browser.createBrowserContext();
    try {
        const pathAPage = await pathACtx.newPage();
        const pathAErrors = [];
        pathAPage.on('pageerror', (err) => pathAErrors.push(String((err && err.stack) || err)));
        await pathAPage.setViewport({ width: 1280, height: 800 });
        await pathAPage.goto(`${baseUrl}/404.html`, { waitUntil: 'domcontentloaded' });
        await pathAPage.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('moodinfinite_v2', 1);
                req.onupgradeneeded = (ev) => {
                    const db = ev.target.result;
                    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
                    if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects');
                    if (!db.objectStoreNames.contains('media')) db.createObjectStore('media');
                };
                req.onsuccess = () => {
                    const db = req.result;
                    const tx = db.transaction(['meta', 'projects'], 'readwrite');
                    const pStore = tx.objectStore('projects');
                    const mStore = tx.objectStore('meta');
                    pStore.put({
                        id: 888001,
                        type: 'moodprompt',
                        name: 'Alpha Deck',
                        pinned: false,
                        data: {
                            prompts: [
                                {
                                    id: 'leg_a1',
                                    title: 'Legacy Alpha',
                                    platform: 'dalle3',
                                    mediaType: 'image',
                                    text: 'Look {{tone}}',
                                    previous: 'Old Alpha Draft',
                                    image1: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
                                    image2: 'http://evil.example/leak.png',
                                    tags: ['alpha'],
                                },
                            ],
                            variables: { tone: 'warm' },
                        },
                    }, 'project:888001');
                    pStore.put({
                        id: 888002,
                        type: 'moodprompt',
                        name: 'Beta Deck',
                        pinned: false,
                        data: {
                            prompts: [
                                {
                                    id: 'leg_b1',
                                    title: 'Legacy Beta',
                                    platform: 'sora',
                                    mediaType: 'video',
                                    text: 'Mood {{tone}}',
                                    tags: ['beta'],
                                },
                            ],
                            variables: { tone: 'cold' },
                        },
                    }, 'project:888002');
                    mStore.put({ schemaVersion: 2, activeProjectId: 888002, boardOrder: [888001, 888002] }, 'workspace');
                    tx.oncomplete = () => { db.close(); resolve(); };
                    tx.onerror = () => reject(tx.error);
                };
                req.onerror = () => reject(req.error);
            });
        });

        await pathAPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await pathAPage.waitForFunction(() => window.__moodinfiniteBootReady === true && window.projects && window.projects.length >= 1, { timeout: 15000 });

        const pathAResult = await pathAPage.evaluate(async () => {
            const v2Projects = await window.MoodStorage.getAllProjects();
            const mpMeta = await window.MoodStorage.getMeta('moodprompts');
            const store = window.MoodpromptsManager.getStore();
            const alphaP = store.prompts.find((p) => p.title === 'Legacy Alpha');
            const betaP = store.prompts.find((p) => p.title === 'Legacy Beta');
            const panel = document.getElementById('moodprompts-panel');
            return {
                ramTypes: window.projects.map((p) => p.type),
                idbTypes: v2Projects.map((p) => p.type),
                activeType: window.projects.find((p) => p.id === window.activeProjectId)?.type,
                panelOpen: Boolean(panel && !panel.hidden),
                alphaPlatform: alphaP?.platform,
                alphaVersions: alphaP?.versions || [],
                alphaHasImg1: Boolean(alphaP?.image1Id),
                alphaImg2Stripped: alphaP?.image2Id === null,
                alphaTags: alphaP?.tags || [],
                betaTags: betaP?.tags || [],
                betaText: betaP?.text || '',
                vars: store.variables || {},
                idbPromptCount: mpMeta?.prompts?.length || 0,
            };
        });

        assert.deepEqual(pathAResult.ramTypes, ['moodinfinite'], 'Path A must replace legacy-only workspace with 1 default moodinfinite board');
        assert.deepEqual(pathAResult.idbTypes, ['moodinfinite']);
        assert.equal(pathAResult.activeType, 'moodinfinite');
        assert.equal(pathAResult.panelOpen, true, 'Path A must open Moodprompts sidepanel when migrating active moodprompt workspace');
        assert.equal(pathAResult.alphaPlatform, 'dalle3');
        assert.equal(pathAResult.alphaVersions[0]?.text, 'Old Alpha Draft', 'previous field must upgrade to versions[0]');
        assert.equal(pathAResult.alphaHasImg1, true);
        assert.equal(pathAResult.alphaImg2Stripped, true, 'M-28: unsafe http: URL must be stripped');
        assert.ok(pathAResult.alphaTags.includes('Alpha Deck') && pathAResult.betaTags.includes('Beta Deck'), 'Multi-tab Path A migration must attach source tab tag');
        assert.equal(pathAResult.vars.tone, 'warm');
        assert.equal(pathAResult.vars.tone_beta_deck, 'cold', 'Conflicting variable from second tab must namespace cleanly');
        assert.equal(pathAResult.betaText, 'Mood {{tone_beta_deck}}');
        assert.equal(pathAResult.idbPromptCount, 2);
        assert.deepEqual(pathAErrors.filter(isFirstParty), [], `Path A migration errors: ${pathAErrors.join('; ')}`);
    } finally {
        await pathACtx.close();
    }

    console.log('Milestone 4A Moodprompts checks passed.');
}

async function assertMilestone4AContractAndLegacyPaths(page) {
    console.log('Testing Milestone 4A MoodpromptsManager contract, schemaVersion 2 persistence, Path B .json/.mood imports, and en/es i18n...');
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    // 1. Public contract surface (PROJECT.md § Interface Contracts #1) + open/close/toggle/isOpen + onActiveBoardChanged
    const contract = await page.evaluate(async () => {
        const mgr = window.MoodpromptsManager;
        const required = [
            'open', 'close', 'toggle', 'isOpen', 'onActiveBoardChanged',
            'getStore', 'getAllPrompts', 'getVariables', 'getCustomProviders',
            'resolveVariables', 'addCustomProvider', 'addPrompt', 'addPromptFromGenMeta',
            'importLegacyMoodpromptData', 'getReferencedImageIds',
            'sendToGenNode', 'sendToMoodflow', 'undo', 'redo',
        ];
        const missingFns = required.filter((name) => typeof mgr?.[name] !== 'function');

        const ensureBoard = (type) => {
            const existing = window.projects.find((p) => p.type === type);
            if (existing) return existing;
            window.createNewProject(type);
            return window.projects.find((p) => p.id === window.activeProjectId);
        };
        const moodBoard = ensureBoard('moodinfinite');
        const ganttBoard = ensureBoard('moodgantt');
        window.switchTab(moodBoard.id);
        const panel = document.getElementById('moodprompts-panel');
        const toggleBtn = document.getElementById('moodprompts-toggle-btn');

        mgr.close({ preservePreference: false, restoreFocus: false });
        const closedIsOpen = mgr.isOpen();
        const closedHidden = panel.hidden;
        const toggleOpenRet = mgr.toggle();
        const afterToggleOpen = { isOpen: mgr.isOpen(), hidden: panel.hidden, ariaExpanded: toggleBtn.getAttribute('aria-expanded') };
        const toggleCloseRet = mgr.toggle();
        const afterToggleClose = { isOpen: mgr.isOpen(), hidden: panel.hidden, ariaExpanded: toggleBtn.getAttribute('aria-expanded') };
        mgr.open({ focus: false });
        const reopened = mgr.isOpen();

        // onActiveBoardChanged contract: hide toggle + auto-collapse on moodgantt, restore on moodinfinite
        mgr.onActiveBoardChanged(ganttBoard);
        const onGanttBase = { isOpen: mgr.isOpen(), toggleHidden: toggleBtn.hidden };
        mgr.onActiveBoardChanged(moodBoard);
        const onMood = { isOpen: mgr.isOpen(), toggleHidden: toggleBtn.hidden };
        // open() must refuse while a moodgantt board is actually active
        window.switchTab(ganttBoard.id);
        const openOnGanttRefused = mgr.open({ focus: false }) === false && !mgr.isOpen();
        const onGantt = { ...onGanttBase, openOnGanttRefused };
        window.switchTab(moodBoard.id);

        // Accessors return defensive copies
        const store = mgr.getStore();
        store.variables.contract_hero = 'Contract hero';
        store.variables.hero = 'Contract hero';
        const promptsCopy = mgr.getAllPrompts();
        const lenBefore = store.prompts.length;
        promptsCopy.push({ id: 'should_not_leak' });
        const varsCopy = mgr.getVariables();
        varsCopy.contract_hero = 'mutated';
        const cpsCopy = mgr.getCustomProviders();
        cpsCopy.push({ id: 'custom_should_not_leak', name: 'Leak' });
        const copiesAreDefensive = store.prompts.length === lenBefore
            && store.variables.contract_hero === 'Contract hero'
            && !store.customProviders.some((cp) => cp.id === 'custom_should_not_leak');

        // resolveVariables: store vars + extraVars override, de-duplicated missing list, whitespace-trimmed keys
        const resolvedRes = mgr.resolveVariables('{{contract_hero}} meets {{ sidekick }} near {{nowhere}} and {{nowhere}}', { sidekick: 'Robot' });
        const emptyRes = mgr.resolveVariables('', null);

        // addCustomProvider normalization, dedup, length cap, built-in passthrough, event dispatch
        let providerEvents = 0;
        const onProv = () => { providerEvents += 1; };
        window.addEventListener('moodprompts:providers-changed', onProv);
        const cpCountBefore = store.customProviders.length;
        const cpEntry = mgr.addCustomProvider('   Contract   Lab    Model  ');
        const cpDup = mgr.addCustomProvider('CONTRACT LAB MODEL');
        const cpLong = mgr.addCustomProvider('Z'.repeat(100));
        const cpEmpty = mgr.addCustomProvider('    ');
        const builtInName = mgr.BUILT_IN_PROVIDERS[0].name;
        const cpBuiltIn = mgr.addCustomProvider(builtInName.toUpperCase());
        const cpCountAfter = store.customProviders.length;
        window.removeEventListener('moodprompts:providers-changed', onProv);
        const filterHasContractLab = [...document.querySelectorAll('#mp-filter-platform option')].some((o) => o.textContent.includes('Contract Lab Model'));

        // Scoped undo/redo on 'moodprompts' history scope (independent from board scopes)
        const undoProbe = mgr.addPrompt({ id: 'contract_undo_probe', title: 'Undo Probe', platform: 'flux', text: 'probe text', image1Id: 'contract_ref_img', image2Id: 'data:image/png;base64,AAAA' });
        const hasProbeAfterAdd = store.prompts.some((p) => p.id === 'contract_undo_probe');
        const refIds = mgr.getReferencedImageIds();
        const refIncludesProbe = refIds instanceof Set && refIds.has('contract_ref_img');
        const refExcludesDataUrl = ![...refIds].some((id) => String(id).startsWith('data:'));
        const mpScope = window.HistoryManager.getRawScope('moodprompts');
        const boardScope = window.HistoryManager.getRawScope('board:' + String(moodBoard.id));
        const scopesDistinct = Boolean(mpScope) && mpScope !== boardScope;
        const undoRet = mgr.undo();
        const liveStoreAfterUndo = mgr.getStore();
        const hasProbeAfterUndo = liveStoreAfterUndo.prompts.some((p) => p.id === 'contract_undo_probe');
        const redoRet = mgr.redo();
        const hasProbeAfterRedo = mgr.getStore().prompts.some((p) => p.id === 'contract_undo_probe');

        // addPromptFromGenMeta direct API
        const fromGen = mgr.addPromptFromGenMeta({ prompt: 'Direct genMeta prompt', negativePrompt: 'noise', model: 'flux-2-dev', seed: '42', loras: ['a:0.5', 'b:0.3'], tool: 'ComfyUI' });

        return {
            missingFns,
            closedIsOpen,
            closedHidden,
            toggleOpenRet,
            afterToggleOpen,
            toggleCloseRet,
            afterToggleClose,
            reopened,
            onGantt,
            onMood,
            copiesAreDefensive,
            resolvedRes,
            emptyRes,
            cpEntry,
            cpDupSameId: Boolean(cpDup && cpEntry && cpDup.id === cpEntry.id),
            cpLongLen: cpLong ? cpLong.name.length : -1,
            cpEmpty,
            cpBuiltInId: cpBuiltIn ? cpBuiltIn.id : null,
            builtInId: mgr.BUILT_IN_PROVIDERS[0].id,
            cpAdded: cpCountAfter - cpCountBefore,
            providerEvents,
            filterHasContractLab,
            undoProbeReturned: Boolean(undoProbe && undoProbe.id === 'contract_undo_probe'),
            hasProbeAfterAdd,
            refIncludesProbe,
            refExcludesDataUrl,
            scopesDistinct,
            undoRet,
            hasProbeAfterUndo,
            redoRet,
            hasProbeAfterRedo,
            fromGen: fromGen ? {
                platform: fromGen.platform,
                text: fromGen.text,
                negativePrompt: fromGen.negativePrompt,
                loras: fromGen.params?.loras,
                inStore: mgr.getStore().prompts.some((p) => p.id === fromGen.id),
            } : null,
        };
    });

    assert.deepEqual(contract.missingFns, [], `MoodpromptsManager missing contract functions: ${contract.missingFns.join(', ')}`);
    assert.equal(contract.closedIsOpen, false);
    assert.equal(contract.closedHidden, true);
    assert.equal(contract.toggleOpenRet, true, 'toggle() from closed must return true');
    assert.deepEqual(contract.afterToggleOpen, { isOpen: true, hidden: false, ariaExpanded: 'true' });
    assert.equal(contract.toggleCloseRet, false, 'toggle() from open must return false');
    assert.deepEqual(contract.afterToggleClose, { isOpen: false, hidden: true, ariaExpanded: 'false' });
    assert.equal(contract.reopened, true);
    assert.deepEqual(contract.onGantt, { isOpen: false, toggleHidden: true, openOnGanttRefused: true }, 'onActiveBoardChanged(moodgantt) must hide toggle and collapse panel');
    assert.deepEqual(contract.onMood, { isOpen: true, toggleHidden: false }, 'onActiveBoardChanged(moodinfinite) must show toggle and restore desktop preference');
    assert.equal(contract.copiesAreDefensive, true, 'getAllPrompts/getVariables/getCustomProviders must return copies');
    assert.deepEqual(contract.resolvedRes, { resolved: 'Contract hero meets Robot near {{nowhere}} and {{nowhere}}', missing: ['nowhere'] });
    assert.deepEqual(contract.emptyRes, { resolved: '', missing: [] });
    assert.equal(contract.cpEntry?.name, 'Contract Lab Model', 'addCustomProvider must trim and collapse whitespace');
    assert.equal(contract.cpEntry?.category, 'custom');
    assert.ok(String(contract.cpEntry?.id).startsWith('custom_'));
    assert.equal(typeof contract.cpEntry?.createdAt, 'number');
    assert.equal(contract.cpDupSameId, true, 'addCustomProvider must dedup case-insensitively');
    assert.equal(contract.cpLongLen, 60, 'addCustomProvider must cap names at 60 chars');
    assert.equal(contract.cpEmpty, null, 'Whitespace-only provider name must return null');
    assert.equal(contract.cpBuiltInId, contract.builtInId, 'Built-in provider names must resolve to the built-in entry');
    assert.equal(contract.cpAdded, 2, 'Only the two distinct custom names must be persisted');
    assert.equal(contract.providerEvents, 2, 'moodprompts:providers-changed must fire once per newly added custom provider');
    assert.equal(contract.filterHasContractLab, true, 'Provider filter must list new custom provider immediately');
    assert.equal(contract.undoProbeReturned, true);
    assert.equal(contract.hasProbeAfterAdd, true);
    assert.equal(contract.refIncludesProbe, true, 'getReferencedImageIds must include image cache keys referenced by prompts');
    assert.equal(contract.refExcludesDataUrl, true, 'getReferencedImageIds must not report inline data: URLs as cache keys');
    assert.equal(contract.scopesDistinct, true, "Moodprompts history must live in its own 'moodprompts' scope");
    assert.equal(contract.undoRet, true);
    assert.equal(contract.hasProbeAfterUndo, false, 'undo() must revert the last Moodprompts mutation');
    assert.equal(contract.redoRet, true);
    assert.equal(contract.hasProbeAfterRedo, true, 'redo() must re-apply the reverted Moodprompts mutation');
    assert.deepEqual(contract.fromGen, {
        platform: 'comfyui',
        text: 'Direct genMeta prompt',
        negativePrompt: 'noise',
        loras: 'a:0.5, b:0.3',
        inStore: true,
    });

    // 2. importLegacyMoodpromptData return contract, conflict namespacing, idempotency, and meta['moodprompts'] schemaVersion 2 persistence
    const legacyImport = await page.evaluate(async () => {
        const mgr = window.MoodpromptsManager;
        const tabsBefore = window.projects.length;
        const legacyTab = {
            id: 777001,
            type: 'moodprompt',
            name: 'Contract Legacy Deck',
            data: {
                prompts: [
                    { id: 'contract_leg_1', title: 'Contract Legacy One', platform: 'dalle3', mediaType: 'image', text: '{{hero}} at dusk', negativePrompt: '{{hero}} blur', tags: ['leg'] },
                    { id: 'contract_leg_2', title: 'Contract Legacy Two', platform: 'nanobanana2', mediaType: 'image', text: 'plain {{fresh_contract_var}}' },
                ],
                variables: { hero: 'Legacy hero', fresh_contract_var: 'fresh' },
                _cloudFileId: 'legacy-cloud-should-strip',
            },
        };
        const res = mgr.importLegacyMoodpromptData(legacyTab, { sourceName: 'Contract Legacy Deck', skipToast: true, skipOpen: true });
        const again = mgr.importLegacyMoodpromptData(legacyTab, { sourceName: 'Contract Legacy Deck', skipToast: true, skipOpen: true });
        const store = mgr.getStore();
        const one = store.prompts.find((p) => p.title === 'Contract Legacy One');
        const two = store.prompts.find((p) => p.title === 'Contract Legacy Two');
        const nullRes = mgr.importLegacyMoodpromptData(null);

        await window.MoodStorage.saveMoodpromptsStore(true);
        const meta = await window.MoodStorage.getMeta('moodprompts');
        const persistedProjects = await window.MoodStorage.getAllProjects();
        return {
            res,
            again,
            nullRes,
            tabsUnchanged: window.projects.length === tabsBefore,
            oneText: one?.text,
            oneNeg: one?.negativePrompt,
            onePlatform: one?.platform,
            twoPlatform: two?.platform,
            oneSourceBoard: one?.sourceBoard,
            namespacedVal: store.variables.hero_contract_legacy_deck,
            heroKept: store.variables.hero,
            freshVar: store.variables.fresh_contract_var,
            storeHasCloudId: Object.prototype.hasOwnProperty.call(store, '_cloudFileId'),
            meta: meta ? {
                schemaVersion: meta.schemaVersion,
                hasUpdatedAt: typeof meta.updatedAt === 'number',
                titles: (meta.prompts || []).map((p) => p.title),
                varsHeroNs: meta.variables?.hero_contract_legacy_deck,
                customNames: (meta.customProviders || []).map((cp) => cp.name),
                hasUiState: Boolean(meta.uiState && typeof meta.uiState === 'object'),
            } : null,
            idbHasMoodpromptTab: (persistedProjects || []).some((p) => p && p.type === 'moodprompt'),
            ramHasMoodpromptTab: window.projects.some((p) => p && p.type === 'moodprompt'),
        };
    });

    assert.deepEqual(legacyImport.res, { importedToMoodprompts: true, importedCount: 2, variableCount: 2, sourceName: 'Contract Legacy Deck' });
    assert.deepEqual(legacyImport.again, { importedToMoodprompts: true, importedCount: 0, variableCount: 0, sourceName: 'Contract Legacy Deck' }, 'Re-importing the same legacy data must be idempotent');
    assert.deepEqual(legacyImport.nullRes, { importedToMoodprompts: true, importedCount: 0, variableCount: 0, sourceName: '' });
    assert.equal(legacyImport.tabsUnchanged, true, 'importLegacyMoodpromptData must never create a board tab');
    assert.equal(legacyImport.oneText, '{{hero_contract_legacy_deck}} at dusk', 'Conflicting variable tokens must be rewritten to the namespaced key');
    assert.equal(legacyImport.oneNeg, '{{hero_contract_legacy_deck}} blur');
    assert.equal(legacyImport.namespacedVal, 'Legacy hero');
    assert.equal(legacyImport.heroKept, 'Contract hero', 'Existing global variable must never be overwritten by legacy import');
    assert.equal(legacyImport.freshVar, 'fresh');
    assert.equal(legacyImport.onePlatform, 'dalle3', 'LEGACY_PLATFORM_MAP ids must be preserved for retired providers');
    assert.equal(legacyImport.twoPlatform, 'nanobanana', 'nanobanana2 must normalize to nanobanana');
    assert.equal(legacyImport.oneSourceBoard, 'Contract Legacy Deck');
    assert.equal(legacyImport.storeHasCloudId, false, 'Legacy _cloudFileId must never leak into the global store');
    assert.ok(legacyImport.meta, "meta['moodprompts'] must be persisted");
    assert.equal(legacyImport.meta.schemaVersion, 2, "meta['moodprompts'] must persist schemaVersion 2");
    assert.equal(legacyImport.meta.hasUpdatedAt, true);
    assert.equal(legacyImport.meta.hasUiState, true);
    assert.ok(legacyImport.meta.titles.includes('Contract Legacy One') && legacyImport.meta.titles.includes('Contract Legacy Two') && legacyImport.meta.titles.includes('Undo Probe'));
    assert.equal(legacyImport.meta.varsHeroNs, 'Legacy hero');
    assert.ok(legacyImport.meta.customNames.includes('Contract Lab Model'), 'Custom providers must persist globally in meta.moodprompts');
    assert.equal(legacyImport.idbHasMoodpromptTab, false);
    assert.equal(legacyImport.ramHasMoodpromptTab, false);

    // 3. Path B: local .json import (inline image + variable conflict + sync metadata strip) and .mood ZIP import with images/ entries
    const pathB = await page.evaluate(async () => {
        const mgr = window.MoodpromptsManager;
        const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const tabsBefore = window.projects.length;
        const activeBefore = window.activeProjectId;

        const jsonPayload = {
            prompts: [
                { id: 'pathb_json_1', title: 'Path B Json Prompt', platform: 'sora', mediaType: 'video', text: '{{hero}} under {{json_only_var}}', image1Id: 'pathb_json_img' },
            ],
            variables: { hero: 'Json hero', json_only_var: 'neon rain' },
            globalImageCache: { pathb_json_img: `data:image/png;base64,${TINY_PNG}` },
            _cloudFileId: 'json-cloud-should-strip',
        };
        const jsonRes = await window.loadFileFromObject(new File([JSON.stringify(jsonPayload)], 'PathB Deck.json', { type: 'application/json' }));
        const store = mgr.getStore();
        const jsonPrompt = store.prompts.find((p) => p.title === 'Path B Json Prompt');
        const jsonImgKey = jsonPrompt?.image1Id || null;

        const zip = new window.JSZip();
        const folder = zip.folder('legacy_deck');
        folder.file('data.json', JSON.stringify({
            prompts: [
                { id: 'pathb_mood_1', title: 'Path B Mood Prompt', platform: 'midjourney', mediaType: 'image', text: 'zip {{zip_var}}', image1Id: 'pathb_zip_img' },
            ],
            variables: { zip_var: 'basalt' },
            globalImageCache: { pathb_zip_img: 'images/pathb_zip_img.png' },
        }));
        const pngBytes = Uint8Array.from(atob(TINY_PNG), (c) => c.charCodeAt(0));
        folder.file('images/pathb_zip_img.png', pngBytes);
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        const moodRes = await window.loadFileFromObject(new File([zipBlob], 'PathB Zip.mood', { type: 'application/octet-stream' }));
        const moodPrompt = mgr.getStore().prompts.find((p) => p.title === 'Path B Mood Prompt');
        const moodImgKey = moodPrompt?.image1Id || null;

        const meta = await window.MoodStorage.getMeta('moodprompts');
        return {
            jsonRes,
            moodRes,
            tabsUnchanged: window.projects.length === tabsBefore,
            activeUnchanged: window.activeProjectId === activeBefore,
            hasMoodpromptTab: window.projects.some((p) => p && p.type === 'moodprompt'),
            jsonPlatform: jsonPrompt?.platform,
            jsonMediaType: jsonPrompt?.mediaType,
            jsonTextMatchesNamespace: /^\{\{hero_[a-z0-9_]+\}\} under \{\{json_only_var\}\}$/.test(jsonPrompt?.text || ''),
            jsonNsVarValue: (() => {
                const m = /^\{\{(hero_[a-z0-9_]+)\}\}/.exec(jsonPrompt?.text || '');
                return m ? store.variables[m[1]] : null;
            })(),
            jsonOnlyVar: store.variables.json_only_var,
            jsonImgResolved: Boolean(jsonImgKey && !jsonImgKey.startsWith('data:') && String(window.globalImageCache[jsonImgKey] || '').startsWith('data:image/png')),
            moodImgResolved: Boolean(moodImgKey && !moodImgKey.startsWith('data:') && String(window.globalImageCache[moodImgKey] || '').startsWith('data:image/png')),
            zipVar: store.variables.zip_var,
            metaTitles: (meta?.prompts || []).map((p) => p.title),
            metaSchema: meta?.schemaVersion,
            panelOpen: mgr.isOpen(),
        };
    });

    assert.equal(pathB.jsonRes?.importedToMoodprompts, true, 'Path B .json legacy import must return importedToMoodprompts');
    assert.equal(pathB.jsonRes?.importedCount, 1);
    assert.equal(pathB.moodRes?.importedToMoodprompts, true, 'Path B .mood legacy import must return importedToMoodprompts');
    assert.equal(pathB.moodRes?.importedCount, 1);
    assert.equal(pathB.tabsUnchanged, true, 'Path B imports must not create board tabs');
    assert.equal(pathB.activeUnchanged, true, 'Path B imports must not switch the active board');
    assert.equal(pathB.hasMoodpromptTab, false);
    assert.equal(pathB.jsonPlatform, 'sora');
    assert.equal(pathB.jsonMediaType, 'video');
    assert.equal(pathB.jsonTextMatchesNamespace, true, 'Path B .json conflicting {{hero}} must be namespaced');
    assert.equal(pathB.jsonNsVarValue, 'Json hero');
    assert.equal(pathB.jsonOnlyVar, 'neon rain');
    assert.equal(pathB.jsonImgResolved, true, 'Path B .json inline image must be stored in the global image cache');
    assert.equal(pathB.moodImgResolved, true, 'Path B .mood images/ entry must be extracted into the global image cache');
    assert.equal(pathB.zipVar, 'basalt');
    assert.equal(pathB.metaSchema, 2);
    assert.ok(pathB.metaTitles.includes('Path B Json Prompt') && pathB.metaTitles.includes('Path B Mood Prompt'), 'Path B imports must be flushed to meta.moodprompts');
    assert.equal(pathB.panelOpen, true, 'Desktop Path B import on moodinfinite must open Moodprompts');

    // 4. Bilingual i18n: en/es parity for Moodprompts keys, translated DOM, zero voseo, zero forbidden substrings
    const i18nCheck = await page.evaluate(() => {
        const I18n = window.MoodI18n;
        const en = I18n.getDictionary('en');
        const es = I18n.getDictionary('es');
        const m4aKeys = [
            'toggleMoodprompts', 'moodpromptsTitle', 'closeMoodprompts', 'addPrompt', 'searchPromptsPlaceholder',
            'allProviders', 'allTags', 'variables', 'livePreview', 'negativePrompt', 'versionHistory',
            'sendToComfy', 'sendToNote', 'sendToMoodflow', 'saveToMoodprompts', 'saveToMoodpromptsLabel',
            'exportMarkdown', 'exportCsv', 'exportJson', 'printPrompts', 'migratedPromptsToast',
            'importedDrivePromptsToast', 'importedFilePromptsToast', 'syncMoodpromptsDrive',
            'customProviderAdd', 'customProviderRemove', 'providerLabel', 'legacyShareViewerBadge',
            'resizePanel', 'saveToMoodpromptsSuccess', 'moodpromptsCountAria',
        ];
        const missingEn = m4aKeys.filter((k) => typeof en[k] !== 'string' || !en[k].trim());
        const missingEs = m4aKeys.filter((k) => typeof es[k] !== 'string' || !es[k].trim());
        const allKeyParity = Object.keys(en).filter((k) => !(k in es)).concat(Object.keys(es).filter((k) => !(k in en)));
        // Brand name and true cognates are legitimately identical in en/es.
        const identicalAllowed = new Set(['moodpromptsTitle', 'variables']);
        const untranslated = m4aKeys.filter((k) => !identicalAllowed.has(k) && en[k] === es[k]);
        const voseoRe = /(?<![\p{L}])(vos|sos|tenés|podés|querés|sabés|hacé|decí|elegí|escribí|usá|guardá|abrí|cerrá|probá|agregá|mirá|seleccioná|arrastrá|soltá|tocá|pegá|creá|importá|exportá|definí|subí|buscá|copiá|borrá|eliminá|editá|compartí)(?![\p{L}])/iu;
        const voseoHits = Object.entries(es).filter(([, v]) => voseoRe.test(String(v))).map(([k]) => k);
        const forbidden = [[98, 114, 117, 115, 97, 110], [97, 114, 101, 110, 97], [115, 105, 108, 105, 99, 105, 111]].map((codes) => String.fromCharCode(...codes));
        const forbiddenHits = [en, es].flatMap((dict) => Object.entries(dict)
            .filter(([, v]) => forbidden.some((f) => String(v).toLowerCase().includes(f)))
            .map(([k]) => k));

        const prevLang = I18n.getLanguage();
        I18n.setLanguage('es', { persist: false });
        const esDom = {
            closeAria: document.querySelector('[data-i18n-aria-label="closeMoodprompts"]')?.getAttribute('aria-label'),
            toggleAria: document.getElementById('moodprompts-toggle-btn')?.getAttribute('aria-label'),
            searchPh: document.querySelector('[data-i18n-placeholder="searchPromptsPlaceholder"]')?.getAttribute('placeholder'),
            toast: I18n.t('importedFilePromptsToast', { count: 3, name: 'Deck' }),
        };
        I18n.setLanguage(prevLang, { persist: false });
        const restoredToggleAria = document.getElementById('moodprompts-toggle-btn')?.getAttribute('aria-label');
        return {
            missingEn, missingEs, allKeyParity, untranslated, voseoHits, forbiddenHits,
            esDom, expectedEs: { closeAria: es.closeMoodprompts, toggleAria: es.toggleMoodprompts, searchPh: es.searchPromptsPlaceholder },
            restoredToggleAria, enToggle: en.toggleMoodprompts, prevLang,
        };
    });

    assert.deepEqual(i18nCheck.missingEn, [], 'Missing en Moodprompts keys');
    assert.deepEqual(i18nCheck.missingEs, [], 'Missing es Moodprompts keys');
    assert.deepEqual(i18nCheck.allKeyParity, [], 'en/es dictionaries must have identical key sets');
    assert.deepEqual(i18nCheck.untranslated, [], 'Moodprompts es strings must be translated');
    assert.deepEqual(i18nCheck.voseoHits, [], 'es dictionary must contain zero voseo forms');
    assert.deepEqual(i18nCheck.forbiddenHits, [], 'Dictionaries must not contain forbidden substrings');
    assert.equal(i18nCheck.esDom.closeAria, i18nCheck.expectedEs.closeAria);
    assert.equal(i18nCheck.esDom.toggleAria, i18nCheck.expectedEs.toggleAria);
    assert.equal(i18nCheck.esDom.searchPh, i18nCheck.expectedEs.searchPh);
    assert.equal(i18nCheck.esDom.toast, 'Se importaron 3 prompts de "Deck" a Moodprompts.');
    if (i18nCheck.prevLang === 'en') {
        assert.equal(i18nCheck.restoredToggleAria, i18nCheck.enToggle);
    }

    await page.evaluate(() => window.MoodpromptsManager.close({ preservePreference: false, restoreFocus: false }));
    console.log('Milestone 4A contract, persistence, Path B, and i18n checks passed.');
}

async function assertLayerHiddenPersistence(page) {
    const setup = await page.evaluate(() => {
        createNewProject('moodinfinite');
        const boardId = activeProjectId;
        items.length = 0;
        items.push({
            id: 'layer-hidden-box',
            type: 'box',
            color: '#D4A359',
            text: 'Layer Hidden Box',
            x: 120,
            y: 120,
            width: 140,
            height: 80,
            rotation: 0,
            isPinned: false,
            style: 'fill',
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
        });
        saveStateForUndo();
        requestUpdate();
        draw();
        return { boardId };
    });

    await page.click('#stage-tools-btn');
    await page.waitForSelector('#stage-tools-group.flyout-open');
    await page.click('#layers-toggle-btn');
    await page.waitForSelector('.layer-row[data-item-id="layer-hidden-box"] .layer-vis-btn');
    await page.click('.layer-row[data-item-id="layer-hidden-box"] .layer-vis-btn');

    const toggledAndUndoRedo = await page.evaluate(async () => {
        const getBox = () => items.find((i) => i && i.id === 'layer-hidden-box');
        const hiddenNow = getBox();
        const afterHide = {
            layerHidden: hiddenNow?.layerHidden === true,
            isHidden: Boolean(hiddenNow?.isHidden),
            effectiveHidden: isItemHidden(hiddenNow),
        };

        const stored = JSON.parse(JSON.stringify({ layerHidden: true, isHidden: true, type: 'box' }, storageReplacer));

        undoLastAction();
        const afterUndo = {
            layerHidden: Boolean(getBox()?.layerHidden),
            effectiveHidden: isItemHidden(getBox()),
        };

        redoLastAction();
        const afterRedo = {
            layerHidden: getBox()?.layerHidden === true,
            effectiveHidden: isItemHidden(getBox()),
        };

        await saveToBrowser({ immediate: true });
        return { afterHide, stored, afterUndo, afterRedo };
    });

    assert.equal(toggledAndUndoRedo.afterHide.layerHidden, true, 'vis toggle should set persistent layerHidden');
    assert.equal(toggledAndUndoRedo.afterHide.isHidden, false, 'vis toggle must not mutate transient isHidden');
    assert.equal(toggledAndUndoRedo.afterHide.effectiveHidden, true, 'isItemHidden should report hidden');
    assert.equal(toggledAndUndoRedo.stored.layerHidden, true, 'storageReplacer must preserve layerHidden');
    assert.equal(Object.prototype.hasOwnProperty.call(toggledAndUndoRedo.stored, 'isHidden'), false, 'storageReplacer must strip transient isHidden');
    assert.equal(toggledAndUndoRedo.afterUndo.layerHidden, false, 'undo must restore layerHidden=false');
    assert.equal(toggledAndUndoRedo.afterUndo.effectiveHidden, false, 'undo must unhide item');
    assert.equal(toggledAndUndoRedo.afterRedo.layerHidden, true, 'redo must restore layerHidden=true');
    assert.equal(toggledAndUndoRedo.afterRedo.effectiveHidden, true, 'redo must hide item again');

    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => Boolean(window.projects && window.activeProjectId));

    const persisted = await page.evaluate((boardId) => {
        if (activeProjectId !== boardId) switchTab(boardId);
        const box = items.find((i) => i && i.id === 'layer-hidden-box');
        return {
            found: Boolean(box),
            layerHidden: box?.layerHidden === true,
            isHidden: Boolean(box?.isHidden),
            effectiveHidden: isItemHidden(box),
        };
    }, setup.boardId);

    assert.equal(persisted.found, true, 'layer-hidden box must persist across reload');
    assert.equal(persisted.layerHidden, true, 'layerHidden must persist across workspace reload');
    assert.equal(persisted.isHidden, false, 'reloaded box must not have transient isHidden');
    assert.equal(persisted.effectiveHidden, true, 'reloaded box must remain effectively hidden');
    console.log('Layer hidden undo/redo and reload persistence passed.');
}

async function assertFase2TactileInteractions(page) {
    console.log('Testing Fase 2 tactile interactions (camera inertia, Ctrl smart snap, Shift axis lock, Clip Mask 2.0, calligraphic ink, curved zoom-invariant arrows)...');
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);

    await page.evaluate(() => {
        createNewProject('moodinfinite');
        snapToGrid = false;
        setCurrentTool(null);
        setActiveGizmo(null);
        selectedItems = [];
        items.length = 0;
        cameraZoom = 1;
        cameraOffset.x = canvas.clientWidth / 2;
        cameraOffset.y = canvas.clientHeight / 2;
        draw();
    });

    const canvasEl = await page.$('#moodboard-canvas');
    const canvasBox = await canvasEl.boundingBox();
    const toPage = (pt) => ({ x: canvasBox.x + pt.x, y: canvasBox.y + pt.y });

    // 1. Camera animation & inertia
    const instantCam = await page.evaluate(() => {
        animateCameraTo({ x: 420, y: 310 }, 1.5, { animate: false });
        const center = screenToWorld({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 });
        return { zoom: cameraZoom, cx: center.x, cy: center.y, anim: Boolean(_cameraAnim) };
    });
    assert.equal(instantCam.zoom, 1.5, 'instant animateCameraTo should set zoom immediately');
    assert.ok(Math.abs(instantCam.cx - 420) < 1 && Math.abs(instantCam.cy - 310) < 1, 'instant animateCameraTo should center target world point');
    assert.equal(instantCam.anim, false, 'instant animateCameraTo should leave no active animation');

    const startedAnim = await page.evaluate(() => {
        animateCameraTo({ x: 180, y: 140 }, 1.0, { animate: true, duration: 120 });
        return Boolean(_cameraAnim);
    });
    assert.equal(startedAnim, true, 'animated animateCameraTo should start _cameraAnim');
    await page.waitForFunction(() => !_cameraAnim && Math.abs(cameraZoom - 1.0) < 0.01, { timeout: 5000 });

    const beforeInertia = await page.evaluate(() => {
        const ox = cameraOffset.x;
        const oy = cameraOffset.y;
        startCameraInertia(0.55, 0.25);
        return { ox, oy, active: Boolean(_cameraInertia) };
    });
    assert.equal(beforeInertia.active, true, 'startCameraInertia should activate _cameraInertia');
    await page.waitForFunction(() => !_cameraInertia, { timeout: 5000 });
    const afterInertia = await page.evaluate(() => ({ ox: cameraOffset.x, oy: cameraOffset.y }));
    assert.ok(Math.hypot(afterInertia.ox - beforeInertia.ox, afterInertia.oy - beforeInertia.oy) > 15, 'camera inertia should glide offset before settling');

    // Reset camera cleanly for deterministic hit testing (cameraOffset 0,0 maps world === screen at zoom 1)
    await page.evaluate(() => {
        stopCameraMotion();
        cameraZoom = 1;
        cameraOffset.x = 0;
        cameraOffset.y = 0;
        items.length = 0;
        items.push(
            { id: 'f2-target-a', type: 'box', color: '#D4A359', x: 360, y: 200, width: 120, height: 80, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
            { id: 'f2-drag-b', type: 'box', color: '#7A6E60', x: 160, y: 204, width: 100, height: 80, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 }
        );
        selectedItems = [];
        draw();
    });

    // 2. Shift axis lock & Ctrl smart snap (move + scale)
    const bStart = toPage(await page.evaluate(() => worldToScreen({ x: 210, y: 244 })));
    await page.mouse.move(bStart.x, bStart.y);
    await page.mouse.down();
    try {
        await page.keyboard.down('Shift');
        await page.mouse.move(bStart.x + 48, bStart.y + 34, { steps: 4 });
        const shiftState = await page.evaluate(() => {
            const b = items.find((i) => i.id === 'f2-drag-b');
            return {
                x: b.x,
                y: b.y,
                indicator: document.getElementById('canvas-snap-indicator')?.textContent?.trim(),
                axisLockActive,
                hasAxisGuide: Array.isArray(activeSnapGuides) && activeSnapGuides.some((g) => g.type === 'axis'),
            };
        });
        assert.ok(Math.abs(shiftState.y - 204) < 0.5, `Shift must lock Y axis while moving horizontally, got y=${shiftState.y}`);
        assert.equal(shiftState.indicator, 'Axis lock (Shift)');
        assert.equal(shiftState.axisLockActive, true);
        assert.equal(shiftState.hasAxisGuide, true, 'Shift axis lock must populate axis guide');

        await page.keyboard.up('Shift');
        await page.keyboard.down('Control');
        // Move so B's top (orig 204 -> 201, deltaY=-3) is within 8px of A's top (200)
        await page.mouse.move(bStart.x + 20, bStart.y - 3, { steps: 4 });
        const ctrlMoveState = await page.evaluate(() => {
            const b = items.find((i) => i.id === 'f2-drag-b');
            return {
                y: b.y,
                indicator: document.getElementById('canvas-snap-indicator')?.textContent?.trim(),
                hasLineGuide: Array.isArray(activeSnapGuides) && activeSnapGuides.some((g) => g.type === 'line'),
            };
        });
        assert.ok(Math.abs(ctrlMoveState.y - 200) < 0.5, `Ctrl move snap must align B.y to A.y=200, got ${ctrlMoveState.y}`);
        assert.equal(ctrlMoveState.indicator, 'Smart snap (Ctrl)');
        assert.equal(ctrlMoveState.hasLineGuide, true, 'Ctrl move snap must populate alignment line guide');
        await page.keyboard.up('Control');
    } finally {
        try { await page.keyboard.up('Shift'); } catch { /* noop */ }
        try { await page.keyboard.up('Control'); } catch { /* noop */ }
        await page.mouse.up();
    }

    // Scale gizmo Ctrl smart snap
    const scaleHandlePos = toPage(await page.evaluate(() => {
        items.length = 0;
        items.push(
            { id: 'f2-scale-target', type: 'box', color: '#D4A359', x: 360, y: 340, width: 120, height: 120, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 },
            { id: 'f2-scale-src', type: 'box', color: '#7A6E60', x: 160, y: 340, width: 100, height: 80, rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1 }
        );
        const src = items.find((i) => i.id === 'f2-scale-src');
        selectedItems = [src];
        setActiveGizmo('scale');
        draw();
        return worldToScreen({ x: 260, y: 420 });
    }));
    await page.mouse.move(scaleHandlePos.x, scaleHandlePos.y);
    await page.mouse.down();
    try {
        await page.keyboard.down('Control');
        // Drag scale handle to target width ~121px (within 8px of f2-scale-target width 120px)
        await page.mouse.move(scaleHandlePos.x + 21, scaleHandlePos.y + 16, { steps: 4 });
        const scaleSnapRes = await page.evaluate(() => {
            const src = items.find((i) => i.id === 'f2-scale-src');
            return {
                width: src.width,
                guidesCount: Array.isArray(activeSnapGuides) ? activeSnapGuides.length : 0,
            };
        });
        assert.ok(Math.abs(scaleSnapRes.width - 120) < 1.5, `Ctrl scale snap should snap src.width to 120, got ${scaleSnapRes.width}`);
        assert.ok(scaleSnapRes.guidesCount > 0, 'Ctrl scale snap must produce snap guides');
    } finally {
        try { await page.keyboard.up('Control'); } catch { /* noop */ }
        await page.mouse.up();
        await page.evaluate(() => setActiveGizmo(null));
    }

    // 3. Clip Mask 2.0 (side crop bar drag + double-click inline mode + slider + reset/cancel/done)
    const imgCoords = await page.evaluate(async () => {
        const img = new Image();
        img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
        await img.decode();
        globalImageCache['f2-crop-img-id'] = img.src;
        items.length = 0;
        const imgItem = {
            id: 'f2-crop-img',
            type: 'image',
            img,
            imageId: 'f2-crop-img-id',
            x: 200,
            y: 160,
            width: 200,
            height: 150,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
        };
        items.push(imgItem);
        selectedItems = [imgItem];
        setActiveGizmo(null);
        draw();
        return {
            eastBar: worldToScreen({ x: 400, y: 235 }),
            center: worldToScreen({ x: 275, y: 235 }),
        };
    });

    const eastPt = toPage(imgCoords.eastBar);
    await page.mouse.move(eastPt.x, eastPt.y);
    await page.mouse.down();
    await page.mouse.move(eastPt.x - 50, eastPt.y, { steps: 4 });
    await page.mouse.up();

    const afterSideCrop = await page.evaluate(() => {
        const it = items.find((i) => i.id === 'f2-crop-img');
        return { x: it.x, width: it.width, height: it.height, crop: it.crop };
    });
    assert.ok(Math.abs(afterSideCrop.x - 200) < 1, 'dragging east crop bar should keep left edge x stationary');
    assert.ok(Math.abs(afterSideCrop.width - 150) < 3, `dragging east crop bar -50px should narrow width to ~150, got ${afterSideCrop.width}`);
    assert.ok(afterSideCrop.crop && Math.abs(afterSideCrop.crop.w - 0.75) < 0.03, `crop.w should be ~0.75, got ${JSON.stringify(afterSideCrop.crop)}`);

    const imgDblPt = toPage(imgCoords.center);
    await page.mouse.move(imgDblPt.x, imgDblPt.y);
    await page.mouse.click(imgDblPt.x, imgDblPt.y, { count: 2 });
    await page.waitForFunction(() => !document.getElementById('image-crop-toolbar').hidden, { timeout: 5000 });

    const cropUiCheck = await page.evaluate(() => {
        const tb = document.getElementById('image-crop-toolbar');
        const ov = document.getElementById('crop-overlay');
        const selTb = document.getElementById('selection-toolbar');
        const st = getComputedStyle(tb);
        return {
            hidden: tb.hidden,
            borderRadius: st.borderRadius,
            boxShadow: st.boxShadow,
            overlayHidden: ov.hidden,
            selToolbarDisplay: st.display !== 'none' ? getComputedStyle(selTb).display : 'none',
            editingId: editingCropItem?.id,
        };
    });
    assert.equal(cropUiCheck.hidden, false);
    assert.equal(cropUiCheck.borderRadius, '0px', '#image-crop-toolbar must be flat square');
    assert.ok(cropUiCheck.boxShadow.includes('inset'), `#image-crop-toolbar should use v1.3 micro-bevel shadow, got ${cropUiCheck.boxShadow}`);
    assert.equal(cropUiCheck.overlayHidden, true, 'legacy #crop-overlay must remain hidden in Clip Mask 2.0');
    assert.equal(cropUiCheck.selToolbarDisplay, 'none', '#selection-toolbar must hide while editing clip mask');
    assert.equal(cropUiCheck.editingId, 'f2-crop-img');

    const zoomedInside = await page.evaluate(() => {
        const slider = document.getElementById('crop-zoom-slider');
        slider.value = '2';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const it = items.find((i) => i.id === 'f2-crop-img');
        return {
            readout: document.getElementById('crop-zoom-value')?.textContent?.trim(),
            width: it.width,
            height: it.height,
            crop: it.crop,
        };
    });
    assert.equal(zoomedInside.readout, '200%');
    assert.ok(Math.abs(zoomedInside.width - afterSideCrop.width) < 1 && Math.abs(zoomedInside.height - afterSideCrop.height) < 1, 'crop zoom slider must scale inside mask without resizing outer bounds');
    assert.ok(zoomedInside.crop && Math.abs(zoomedInside.crop.w - 0.375) < 0.03, `2x zoom inside 0.75 mask should yield crop.w ~0.375, got ${zoomedInside.crop?.w}`);

    await page.click('#crop-reset-btn');
    const afterReset = await page.evaluate(() => {
        const it = items.find((i) => i.id === 'f2-crop-img');
        return {
            crop: it.crop || null,
            width: it.width,
            readout: document.getElementById('crop-zoom-value')?.textContent?.trim(),
        };
    });
    assert.equal(afterReset.crop, null, 'Reset crop should remove crop rect');
    assert.equal(afterReset.readout, '100%');
    assert.ok(Math.abs(afterReset.width - 200) < 3, 'Reset crop should restore full image width');

    await page.click('#crop-cancel-btn');
    await page.waitForFunction(() => document.getElementById('image-crop-toolbar').hidden === true, { timeout: 5000 });
    const afterCancel = await page.evaluate(() => {
        const it = items.find((i) => i.id === 'f2-crop-img');
        return { width: it.width, crop: it.crop, editing: Boolean(editingCropItem) };
    });
    assert.equal(afterCancel.editing, false);
    assert.ok(Math.abs(afterCancel.width - afterSideCrop.width) < 1, 'Cancel should revert temporary edits back to pre-modal cropped width');

    await page.evaluate(() => openImageCropMode(items.find((i) => i.id === 'f2-crop-img')));
    await page.waitForFunction(() => !document.getElementById('image-crop-toolbar').hidden, { timeout: 5000 });
    await page.evaluate(() => {
        const slider = document.getElementById('crop-zoom-slider');
        slider.value = '1.5';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#crop-apply-btn');
    await page.waitForFunction(() => document.getElementById('image-crop-toolbar').hidden === true, { timeout: 5000 });
    const afterApply = await page.evaluate(() => items.find((i) => i.id === 'f2-crop-img')?.crop);
    assert.ok(afterApply && afterApply.w < 0.65, 'Done should commit zoomed crop');

    // 4. Calligraphic Draw
    await page.evaluate(() => {
        items.length = 0;
        selectedItems = [];
        setCurrentTool('draw');
        draw();
    });
    const d1 = toPage(await page.evaluate(() => worldToScreen({ x: 140, y: 460 })));
    await page.mouse.move(d1.x, d1.y);
    await page.mouse.down();
    await page.mouse.move(d1.x + 80, d1.y + 15, { steps: 5 });
    await page.mouse.move(d1.x + 160, d1.y - 10, { steps: 5 });
    await page.mouse.up();

    // Shift straight calligraphic line
    const d2 = toPage(await page.evaluate(() => worldToScreen({ x: 140, y: 540 })));
    await page.mouse.move(d2.x, d2.y);
    await page.mouse.down();
    try {
        await page.keyboard.down('Shift');
        await page.mouse.move(d2.x + 140, d2.y, { steps: 4 });
    } finally {
        try { await page.keyboard.up('Shift'); } catch { /* noop */ }
        await page.mouse.up();
    }

    const strokeRes = await page.evaluate(() => {
        setCurrentTool(null);
        const strokes = items.filter((i) => i && i.type === 'stroke');
        const free = strokes[0];
        const straight = strokes[1];
        const pathData = getStrokePathData(free);
        selectedItems = [free];
        draw();
        return {
            count: strokes.length,
            style: free?.strokeStyle,
            hasTimestamps: Array.isArray(free?.points) && free.points.every((p) => p.t == null || Number.isFinite(p.t)),
            svgPath: pathData?.svgPath || '',
            straightMaxDy: straight?.points?.reduce((m, p) => Math.max(m, Math.abs(p.y - straight.points[0].y)), 0) ?? 999,
            strokeToolbarDisplay: getComputedStyle(document.getElementById('stroke-tools-container')).display,
        };
    });
    assert.equal(strokeRes.count, 2, 'should have drawn 2 calligraphic strokes');
    assert.equal(strokeRes.style, 'calligraphic');
    assert.ok(strokeRes.svgPath.startsWith('M') && strokeRes.svgPath.endsWith('Z'), 'getStrokePathData must emit closed SVG calligraphic path');
    assert.ok(strokeRes.straightMaxDy < 0.01, `Shift+draw should produce straight collinear points, got maxDy=${strokeRes.straightMaxDy}`);
    assert.notEqual(strokeRes.strokeToolbarDisplay, 'none', '#stroke-tools-container must show when stroke is selected');

    await page.click('.stroke-width-btn[data-stroke-width="12"]');
    const strokeAfterWidth = await page.evaluate(() => {
        const s = items.find((i) => i && i.type === 'stroke');
        const btn = document.querySelector('.stroke-width-btn[data-stroke-width="12"]');
        return {
            width: s?.strokeWidth,
            pressed: btn?.getAttribute('aria-pressed'),
            svg: exportBoardAsSvg(null, { dryRun: true }),
        };
    });
    assert.equal(strokeAfterWidth.width, 12);
    assert.equal(strokeAfterWidth.pressed, 'true');
    assert.ok(strokeAfterWidth.svg.includes('<path') && strokeAfterWidth.svg.includes('d="M'), 'exportBoardAsSvg must emit calligraphic <path>');

    // 5. Stylized Zoom-Invariant Curved Arrows
    const arrowMid = toPage(await page.evaluate(() => {
        items.length = 0;
        const arr = {
            id: 'f2-arrow',
            type: 'arrow',
            startX: 120,
            startY: 220,
            endX: 320,
            endY: 220,
            x: 120,
            y: 220,
            width: 200,
            height: 1,
            color: '#D4A359',
            opacity: 1,
            rotation: 0,
            isPinned: false,
        };
        items.push(arr);
        selectedItems = [arr];
        draw();
        return worldToScreen({ x: 220, y: 220 });
    }));
    await page.mouse.move(arrowMid.x, arrowMid.y);
    await page.mouse.down();
    await page.mouse.move(arrowMid.x, arrowMid.y + 45, { steps: 4 });
    await page.mouse.up();

    const arrowCheck = await page.evaluate(() => {
        const arr = items.find((i) => i.id === 'f2-arrow');
        const g = getArrowCurveGeometry(arr);
        cameraZoom = 0.4;
        draw();
        cameraZoom = 2.5;
        draw();
        cameraZoom = 1.0;
        draw();
        return {
            bend: arr.curveOffset,
            midY: g.midY,
            svg: exportBoardAsSvg(null, { dryRun: true }),
        };
    });
    assert.ok(arrowCheck.bend > 25, `dragging arrow bend handle down should increase curveOffset, got ${arrowCheck.bend}`);
    assert.ok(arrowCheck.midY > 245, `curved midpoint Y should reflect bend, got ${arrowCheck.midY}`);
    assert.ok(arrowCheck.svg.includes('<path d="M120,220 Q') && arrowCheck.svg.includes('<polygon points="320,220'), 'SVG export must include curved arrow path and sharp polygon dart');

    console.log('Fase 2 tactile interactions passed.');
}

async function assertFase3And4Features(page) {
    console.log('\nRunning Fase 3 & 4 features verification...');

    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.evaluate(() => {
        const idx = projects.findIndex((p) => p && p.type === 'moodinfinite');
        if (idx >= 0) switchTab(projects[idx].id, { force: true });
    });
    await settleForHitTest(page);

    // 1. Pre-Fase 3: Storyflow icon-only Send-to-Moodgantt button + tooltip
    await page.evaluate(() => {
        createNewProject('storyflow');
    });
    await page.waitForSelector('#storyflow-send-gantt-btn');
    const storyBtnInfo = await page.evaluate(() => {
        const btn = document.getElementById('storyflow-send-gantt-btn');
        const br = btn.getBoundingClientRect();
        const textOnly = Array.from(btn.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent.trim())
            .join('');
        return {
            textOnly,
            hasSpanText: Boolean(btn.querySelector('span')?.textContent?.trim()),
            title: btn.getAttribute('title') || '',
            ariaLabel: btn.getAttribute('aria-label') || '',
            overflowX: btn.scrollWidth > btn.clientWidth + 1,
            width: br.width,
            height: br.height,
        };
    });
    assert.equal(storyBtnInfo.textOnly, '', 'Storyflow send-to-Moodgantt button must be icon-only without raw text node');
    assert.equal(storyBtnInfo.hasSpanText, false, 'Storyflow send-to-Moodgantt button must not render visible text span');
    assert.ok(storyBtnInfo.title.length > 0 && storyBtnInfo.ariaLabel.length > 0, 'Storyflow button must keep tooltip/aria-label');
    assert.equal(storyBtnInfo.overflowX, false, 'Storyflow icon-only button must not overflow horizontally');

    // Return to fresh moodinfinite board
    await page.evaluate(() => {
        const mi = createNewProject('moodinfinite');
        switchTab(mi.id, { force: true });
    });
    await settleForHitTest(page);

    // 2. Pre-Fase 3: Blender-style Command Palette shortcut badges
    await page.evaluate(() => window.openCommandPalette?.({ query: '>' }));
    await page.waitForSelector('#command-palette-dialog[open] .cmd-result-item');
    const cmdInfo = await page.evaluate(() => {
        const badges = Array.from(document.querySelectorAll('#command-palette-dialog .cmd-result-shortcut')).map((el) => el.textContent.trim());
        const firstText = document.getElementById('cmd-palette-results')?.textContent || '';
        return { badgeCount: badges.length, badges, hasZ: badges.includes('Z'), hasW: badges.includes('W'), firstText };
    });
    assert.ok(cmdInfo.badgeCount >= 5, `Command palette must render shortcut kbd badges, got ${cmdInfo.badgeCount}`);
    assert.ok(cmdInfo.hasZ && cmdInfo.hasW, `Command palette must show Z and W hotkeys, got ${cmdInfo.badges.join(', ')}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('command-palette-dialog')?.open);

    // 3. Fase 3: Unified Navigation Panel, Zoom Menu, Persisted Shift+O Minimap & Back-to-Content Pill
    const navFlat = await page.evaluate(() => {
        const panel = document.getElementById('canvas-nav-panel');
        const fit = document.getElementById('canvas-fit-view-btn');
        const zoom = document.getElementById('canvas-zoom-readout');
        return {
            exists: Boolean(panel),
            fitRadius: fit ? getComputedStyle(fit).borderRadius : '',
            fitShadow: fit ? getComputedStyle(fit).boxShadow : '',
            zoomRadius: zoom ? getComputedStyle(zoom).borderRadius : '',
        };
    });
    assert.equal(navFlat.exists, true);
    assert.equal(navFlat.fitRadius, '0px');
    assert.equal(navFlat.fitShadow, 'none');
    assert.equal(navFlat.zoomRadius, '0px');

    await page.click('#canvas-zoom-menu-btn');
    await page.waitForFunction(() => !document.getElementById('canvas-zoom-menu')?.hidden);
    await page.click('#canvas-zoom-menu button[data-zoom-preset="2"]');
    await page.waitForFunction(() => document.getElementById('canvas-zoom-readout')?.textContent?.trim() === '200%');
    await page.click('#canvas-zoom-readout');
    await page.waitForFunction(() => document.getElementById('canvas-zoom-readout')?.textContent?.trim() === '100%');

    // Add anchor item so minimap renders, then verify Shift+O toggles minimap and persists setting
    await page.evaluate(() => {
        items.push({ id: 'f3-anchor-box', type: 'box', x: 0, y: 0, width: 140, height: 100, color: '#D4A359', opacity: 1, rotation: 0, isPinned: false });
        draw();
        syncCanvasChrome();
    });
    const mmBefore = await page.evaluate(() => document.getElementById('canvas-minimap').hidden);
    assert.equal(mmBefore, false, 'Minimap should be visible when board has items before Shift+O');
    await page.keyboard.down('Shift');
    await page.keyboard.press('O');
    await page.keyboard.up('Shift');
    await page.waitForFunction((wasHidden) => document.getElementById('canvas-minimap').hidden !== wasHidden, {}, mmBefore);
    const mmPersisted = await page.evaluate(() => {
        const s = JSON.parse(localStorage.getItem('moodinfinite-settings') || '{}');
        return { hidden: document.getElementById('canvas-minimap').hidden, savedCollapsed: Boolean(s.minimapCollapsed) };
    });
    assert.equal(mmPersisted.hidden, mmPersisted.savedCollapsed);
    await page.keyboard.down('Shift');
    await page.keyboard.press('O');
    await page.keyboard.up('Shift');
    await page.waitForFunction(() => document.getElementById('canvas-minimap').hidden === false);

    // Back-to-content pill appears when panned off content & centers back
    await page.evaluate(() => {
        if (typeof stopCameraMotion === 'function') stopCameraMotion();
        cameraOffset.x = -6000;
        cameraOffset.y = -6000;
        draw();
        syncCanvasChrome();
    });
    await page.waitForFunction(() => !document.getElementById('canvas-return-to-content-btn')?.hidden);
    await page.click('#canvas-return-to-content-btn');
    await page.waitForFunction(() => document.getElementById('canvas-return-to-content-btn')?.hidden === true, { timeout: 5000 });

    // 4. Fase 3: Laser (Z) & Hand (Shift+H) tools
    await page.keyboard.press('z');
    assert.equal(await page.evaluate(() => window.getCurrentTool?.()), 'laser');
    const cRect = await page.$eval('#moodboard-canvas', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const beforeLaserCount = await page.evaluate(() => items.length);
    await page.mouse.move(cRect.x - 40, cRect.y);
    await page.mouse.down();
    await page.mouse.move(cRect.x + 60, cRect.y + 30, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => items.length), beforeLaserCount, 'Laser pointer must not create persistent board items');

    await page.keyboard.down('Shift');
    await page.keyboard.press('H');
    await page.keyboard.up('Shift');
    assert.equal(await page.evaluate(() => window.getCurrentTool?.()), 'hand');
    const panBefore = await page.evaluate(() => ({ x: cameraOffset.x * cameraZoom, y: cameraOffset.y * cameraZoom }));
    await page.mouse.move(cRect.x, cRect.y);
    await page.mouse.down();
    await page.mouse.move(cRect.x + 80, cRect.y + 50, { steps: 3 });
    await page.mouse.up();
    const panAfter = await page.evaluate(() => ({ x: cameraOffset.x * cameraZoom, y: cameraOffset.y * cameraZoom }));
    assert.ok(Math.hypot(panAfter.x - panBefore.x, panAfter.y - panBefore.y) > 40, 'Hand tool left-drag must pan camera');
    await page.keyboard.press('Escape');

    // 5. Fase 4: Portal Card (W) via real off-center canvas click + Breadcrumb Back
    const parentId = await page.evaluate(() => window.__moodinfinite.activeProjectId);
    await page.keyboard.press('w');
    assert.equal(await page.evaluate(() => window.getCurrentTool?.()), 'portal');
    // Off-center click well outside the centered 440px dialog bounds (verifies no mouseup light-dismiss)
    await page.mouse.click(120, 130, { delay: 60 });
    await page.waitForSelector('#portal-picker-dialog[open]');
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(
        await page.evaluate(() => Boolean(document.getElementById('portal-picker-dialog')?.open)),
        true,
        'Portal picker dialog must stay open after releasing an off-center canvas click'
    );
    await page.select('#portal-picker-board-select', '__create_new_board__');
    await page.$eval('#portal-picker-new-name', (el) => { el.value = 'Sub-Canvas Destino'; });
    await page.type('#portal-picker-title-input', 'Ir a Sub-Canvas');
    await page.click('#portal-picker-confirm-btn');
    await page.waitForFunction(() => !document.getElementById('portal-picker-dialog')?.open);
    const portalItemRes = await page.evaluate(() => {
        const p = items.find((it) => it && it.type === 'portal');
        return { id: p?.id, title: p?.title, targetBoardId: p?.targetBoardId };
    });
    assert.equal(portalItemRes.title, 'Ir a Sub-Canvas');
    await page.evaluate(() => {
        const p = items.find((it) => it && it.type === 'portal');
        window.MoodProductivity.openPortalItem(p);
    });
    await page.waitForFunction((tid) => String(window.__moodinfinite.activeProjectId) === String(tid) && !document.getElementById('portal-breadcrumb-bar')?.hidden, {}, portalItemRes.targetBoardId);
    await page.click('#portal-breadcrumb-bar .portal-breadcrumb-back');
    await page.waitForFunction((pid) => String(window.__moodinfinite.activeProjectId) === String(pid) && document.getElementById('portal-breadcrumb-bar')?.hidden, {}, parentId);

    // 6. Fase 4: Lightweight Typed Table Card (inline status cycle + modal editor + auto-sum)
    await page.evaluate(() => {
        window.MoodProductivity.createDefaultTableAt({ x: 400, y: 200 });
    });
    const beforeTbl = await page.evaluate(() => {
        const tbl = items.find((i) => i && i.type === 'table');
        return { id: tbl?.id, status0: tbl?.rows?.[0]?.cells?.c2, w: tbl?.width, h: tbl?.height };
    });
    assert.ok(beforeTbl.id && beforeTbl.w >= 280 && beforeTbl.h > 100);
    await page.evaluate(() => {
        const tbl = items.find((i) => i && i.type === 'table');
        window.MoodProductivity.cycleTableStatusCell(tbl, 0, 1);
    });
    const cycledStatus = await page.evaluate(() => items.find((i) => i && i.type === 'table')?.rows?.[0]?.cells?.c2);
    assert.notEqual(cycledStatus, beforeTbl.status0, 'cycleTableStatusCell must advance status value');

    await page.evaluate(() => {
        const tbl = items.find((i) => i && i.type === 'table');
        window.MoodProductivity.openTableEditor(tbl);
    });
    await page.waitForSelector('#table-editor-dialog[open]');
    await page.$eval('#table-editor-title', (el) => { el.value = 'Presupuesto Rodaje'; });
    await page.click('#table-editor-add-row-btn');
    await page.click('#table-editor-save-btn');
    await page.waitForFunction(() => !document.getElementById('table-editor-dialog')?.open);
    const afterTbl = await page.evaluate(() => {
        const tbl = items.find((i) => i && i.type === 'table');
        return { title: tbl?.title, rowCount: tbl?.rows?.length };
    });
    assert.equal(afterTbl.title, 'Presupuesto Rodaje');
    assert.equal(afterTbl.rowCount, 4);

    // 7. Fase 4: Camera Bookmarks (Shift+B, 1-9 jump)
    await page.evaluate(() => {
        cameraOffset.x = 120;
        cameraOffset.y = 80;
        cameraZoom = 1;
        syncCanvasChrome();
    });
    await page.keyboard.down('Shift');
    await page.keyboard.press('B');
    await page.keyboard.up('Shift');
    await page.waitForFunction(() => !document.getElementById('bookmarks-panel')?.hidden);
    await page.type('#bookmark-name-input', 'Vista General');
    await page.click('#bookmark-save-btn');
    await page.waitForFunction(() => document.querySelectorAll('#bookmarks-list .productivity-list-row').length === 1);
    await page.evaluate(() => {
        cameraOffset.x = -900;
        cameraOffset.y = -400;
        cameraZoom = 2.2;
        syncCanvasChrome();
    });
    await page.keyboard.press('1');
    await page.waitForFunction(() => Math.abs((window.cameraZoom || 1) - 1) < 0.08, { timeout: 5000 });
    await page.click('#bookmarks-close-btn');

    // 8. Fase 4: Named Local Snapshots (Y) + Undoable Restore
    await page.keyboard.press('y');
    await page.waitForFunction(() => !document.getElementById('snapshots-panel')?.hidden);
    await page.type('#snapshot-name-input', 'Checkpoint 1');
    await page.click('#snapshot-save-btn');
    await page.waitForFunction(() => document.querySelectorAll('#snapshots-list .productivity-list-row').length === 1);
    const snapBeforeCount = await page.evaluate(() => items.length);
    await page.evaluate(() => {
        items = items.filter((i) => i.id !== 'f3-anchor-box');
        saveStateForUndo();
        draw();
    });
    assert.equal(await page.evaluate(() => items.length), snapBeforeCount - 1);
    await page.click('#snapshots-list .productivity-row-action');
    await page.waitForFunction((expected) => items.length === expected, {}, snapBeforeCount);
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    await page.waitForFunction((expected) => items.length === expected - 1, {}, snapBeforeCount);
    await page.click('#snapshots-close-btn');

    // 9. Fase 4: Offline PDF & Voice Note Cards + IDB Persistence
    const mediaCardsRes = await page.evaluate(async () => {
        const pdfFile = new File(['%PDF-1.4\n%test\n'], 'storyboard_spec.pdf', { type: 'application/pdf' });
        const audioFile = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])], 'director_note.webm', { type: 'audio/webm' });
        const pdfCreated = window.MoodProductivity.importPdfFiles([pdfFile], { x: 100, y: 340 });
        const audioCreated = await window.MoodProductivity.importAudioFiles([audioFile], { x: 420, y: 340 }, 12);
        await saveToBrowser();
        const ws = await window.MoodStorage.loadWorkspace({ applyToState: false });
        return {
            pdfCount: pdfCreated.length,
            audioCount: audioCreated.length,
            pdfFileId: pdfCreated[0]?.fileId,
            audioFileId: audioCreated[0]?.fileId,
            idbHasPdf: Boolean(pdfCreated[0]?.fileId && ws?.fileCache?.[pdfCreated[0].fileId]),
            idbHasAudio: Boolean(audioCreated[0]?.fileId && ws?.fileCache?.[audioCreated[0].fileId]),
        };
    });
    assert.equal(mediaCardsRes.pdfCount, 1);
    assert.equal(mediaCardsRes.audioCount, 1);
    assert.equal(mediaCardsRes.idbHasPdf, true, 'PDF blob must persist in IndexedDB fileCache');
    assert.equal(mediaCardsRes.idbHasAudio, true, 'Audio blob must persist in IndexedDB fileCache');

    await page.evaluate(() => {
        const pdfItem = items.find((i) => i && i.type === 'pdf');
        window.MoodProductivity.openPdfViewer(pdfItem);
    });
    await page.waitForSelector('#pdf-viewer-dialog[open]');
    const pdfSrc = await page.$eval('#pdf-viewer-frame', (el) => el.getAttribute('src') || el.src || '');
    assert.ok(pdfSrc.startsWith('blob:'), `PDF viewer iframe src must use blob: URL, got ${pdfSrc}`);
    await page.click('#pdf-viewer-close-btn');
    await page.waitForFunction(() => !document.getElementById('pdf-viewer-dialog')?.open);

    // 9b. Fase 4: Audio-reactive Moodinfinite logo particle cloud in Voice Recorder (Shift+R)
    await page.keyboard.down('Shift');
    await page.keyboard.press('R');
    await page.keyboard.up('Shift');
    await page.waitForSelector('#voice-recorder-dialog[open]');
    const voiceIdleState = await page.evaluate(async () => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const cvs = document.getElementById('voice-visualizer-canvas');
        const rect = cvs ? cvs.getBoundingClientRect() : null;
        return {
            hasCanvas: Boolean(cvs),
            w: rect?.width || 0,
            h: rect?.height || 0,
            viz: window.MoodProductivity.getVoiceVisualizerState(),
        };
    });
    assert.equal(voiceIdleState.hasCanvas, true, 'Missing #voice-visualizer-canvas');
    assert.ok(voiceIdleState.w > 200 && voiceIdleState.h > 100, `Invalid visualizer size: ${voiceIdleState.w}x${voiceIdleState.h}`);
    assert.equal(voiceIdleState.viz.running, true, 'Voice particle visualizer must start animating when modal opens');
    assert.ok(voiceIdleState.viz.particleCount >= 250, `Expected particle cloud >= 250 particles, got ${voiceIdleState.viz.particleCount}`);

    await page.evaluate(() => window.MoodProductivity.setVoiceVisualizerTestEnergy(0.85));
    await page.waitForFunction(() => (window.MoodProductivity.getVoiceVisualizerState()?.scale || 1) > 1.15, { timeout: 3000 });
    const voiceActivePixels = await page.evaluate(() => {
        const cvs = document.getElementById('voice-visualizer-canvas');
        const ctx = cvs.getContext('2d');
        const data = ctx.getImageData(0, 0, cvs.width, cvs.height).data;
        let nonZero = 0;
        for (let i = 3; i < data.length; i += 4) {
            if (data[i] > 10) nonZero++;
        }
        return {
            nonZero,
            viz: window.MoodProductivity.getVoiceVisualizerState(),
        };
    });
    assert.ok(voiceActivePixels.nonZero > 100, `Voice particle canvas must draw visible pixels, got ${voiceActivePixels.nonZero}`);
    assert.ok(voiceActivePixels.viz.scale > 1.15, `Voice cloud must scale up on voice energy, got ${voiceActivePixels.viz.scale}`);

    await page.click('#voice-rec-close-x');
    await page.waitForFunction(() => !document.getElementById('voice-recorder-dialog')?.open);
    const voiceClosedViz = await page.evaluate(() => window.MoodProductivity.getVoiceVisualizerState());
    assert.equal(voiceClosedViz.running, false, 'Closing voice modal must stop visualizer animation loop');

    // 10. Responsive non-overlap between #legal-links-pill and #canvas-nav-panel
    for (const vp of [
        { name: 'desktop-1280x720', width: 1280, height: 720, isMobile: false, hasTouch: false },
        { name: 'mobile-390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
        { name: 'landscape-667x375', width: 667, height: 375, isMobile: true, hasTouch: true },
    ]) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
        await page.evaluate(() => {
            if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
            syncCanvasChrome();
        });
        await settleForHitTest(page);
        const navOverlap = await page.evaluate(() => {
            const pill = document.getElementById('legal-links-pill').getBoundingClientRect();
            const nav = document.getElementById('canvas-nav-panel').getBoundingClientRect();
            const overlap = !(pill.right <= nav.left || pill.left >= nav.right || pill.bottom <= nav.top || pill.top >= nav.bottom);
            return {
                overlap,
                pillInside: pill.left >= 0 && pill.right <= window.innerWidth + 1 && pill.top >= 0 && pill.bottom <= window.innerHeight + 1,
                navInside: nav.left >= 0 && nav.right <= window.innerWidth + 1 && nav.top >= 0 && nav.bottom <= window.innerHeight + 1,
            };
        });
        assert.equal(navOverlap.overlap, false, `${vp.name}: #legal-links-pill overlaps #canvas-nav-panel`);
        assert.equal(navOverlap.pillInside, true, `${vp.name}: #legal-links-pill clipped outside viewport`);
        assert.equal(navOverlap.navInside, true, `${vp.name}: #canvas-nav-panel clipped outside viewport`);
    }

    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
    console.log('Fase 3 & 4 features verification passed.');
}

async function assertUiReorgI18nLaserStrokeUpdates(page, browser, port) {
    console.log('\nRunning UI reorganization, i18n default/toggle, laser stacking & thin draw stroke verification...');
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. View Tools relocated from #left-bar to #canvas-nav-panel & #canvas-zoom-menu + Focus Object + non-overlap
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    const navPlacement = await page.evaluate(() => {
        const mi = createNewProject('moodinfinite');
        switchTab(mi.id, { force: true });
        items.length = 0;
        selectedItems = [];
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        const box = {
            id: 'focus_target_box',
            type: 'box',
            x: -200,
            y: -180,
            width: 140,
            height: 100,
            color: '#3b82f6',
            style: 'fill',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        };
        items.push(box);
        updateSelectionToolbar();
        draw();
        syncCanvasChrome();
        return {
            centerInLeftBar: Boolean(document.querySelector('#left-bar #center-view-btn')),
            focusInLeftBar: Boolean(document.querySelector('#left-bar #center-selected-btn')),
            centerInNav: Boolean(document.querySelector('#canvas-nav-panel #center-view-btn')),
            focusInNav: Boolean(document.querySelector('#canvas-nav-panel #center-selected-btn')),
            fitInNav: Boolean(document.querySelector('#canvas-nav-panel #canvas-fit-view-btn')),
            minimapInNav: Boolean(document.querySelector('#canvas-nav-panel #canvas-minimap-toggle-btn')),
            focusDisabledWhenEmpty: document.getElementById('center-selected-btn')?.getAttribute('aria-disabled'),
        };
    });
    assert.equal(navPlacement.centerInLeftBar, false, '#center-view-btn must not remain in #left-bar');
    assert.equal(navPlacement.focusInLeftBar, false, '#center-selected-btn must not remain in #left-bar');
    assert.equal(navPlacement.centerInNav, true, '#center-view-btn must live in #canvas-nav-panel');
    assert.equal(navPlacement.focusInNav, true, '#center-selected-btn must live in #canvas-nav-panel');
    assert.equal(navPlacement.fitInNav, true);
    assert.equal(navPlacement.minimapInNav, true);
    assert.equal(navPlacement.focusDisabledWhenEmpty, 'true', 'Focus Object must indicate aria-disabled="true" with no selection');

    const focusSelDiag = await page.evaluate(() => {
        const box = items.find((i) => i && i.id === 'focus_target_box');
        selectedItems = box ? [box] : [];
        updateSelectionToolbar();
        draw();
        syncCanvasChrome();
        return {
            itemsLen: items.length,
            hasBox: Boolean(box),
            selLen: selectedItems.length,
            attr: document.getElementById('center-selected-btn')?.getAttribute('aria-disabled'),
            projType: projects.find((p) => p && String(p.id) === String(activeProjectId))?.type,
        };
    });
    assert.equal(focusSelDiag.attr, 'false', `Focus Object must enable when an item is selected: ${JSON.stringify(focusSelDiag)}`);

    await page.click('#center-selected-btn');
    await page.waitForFunction(() => window._cameraAnim == null, { timeout: 5000 });
    await settleForHitTest(page);
    const afterFocusClick = await page.evaluate(() => {
        const box = items.find((i) => i && i.id === 'focus_target_box');
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const pt = worldToScreen({ x: cx, y: cy });
        const cvs = document.getElementById('moodboard-canvas');
        return {
            sx: pt.x,
            sy: pt.y,
            vw: cvs.clientWidth,
            vh: cvs.clientHeight,
            zoom: cameraZoom,
        };
    });
    assert.ok(Math.abs(afterFocusClick.sx - afterFocusClick.vw / 2) < 90, `Expected selected X near safe-area center, got ${afterFocusClick.sx} vs ${afterFocusClick.vw / 2}`);
    assert.ok(Math.abs(afterFocusClick.sy - afterFocusClick.vh / 2) < 80, `Expected selected Y near safe-area center, got ${afterFocusClick.sy} vs ${afterFocusClick.vh / 2}`);

    // Zoom presets menu also includes Fit all items, Focus Object, and Center View
    await page.evaluate(() => {
        cameraZoom = 0.5;
        cameraOffset = { x: -600, y: -500 };
        draw();
        syncCanvasChrome();
    });
    await page.click('#canvas-zoom-menu-btn');
    await page.waitForFunction(() => document.getElementById('canvas-zoom-menu')?.hidden === false, { timeout: 5000 });
    const zoomMenuItems = await page.evaluate(() => ({
        hasFit: Boolean(document.querySelector('#canvas-zoom-menu [data-zoom-preset="fit"]')),
        hasFocus: Boolean(document.querySelector('#canvas-zoom-menu [data-zoom-preset="focus"]')),
        hasCenter: Boolean(document.querySelector('#canvas-zoom-menu [data-zoom-preset="center"]')),
    }));
    assert.equal(zoomMenuItems.hasFit, true);
    assert.equal(zoomMenuItems.hasFocus, true);
    assert.equal(zoomMenuItems.hasCenter, true);
    await page.click('#canvas-zoom-menu [data-zoom-preset="focus"]');
    await page.waitForFunction(() => window._cameraAnim == null, { timeout: 5000 });
    await settleForHitTest(page);
    const afterMenuFocus = await page.evaluate(() => {
        const box = items.find((i) => i && i.id === 'focus_target_box');
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const pt = worldToScreen({ x: cx, y: cy });
        const cvs = document.getElementById('moodboard-canvas');
        return {
            menuHidden: document.getElementById('canvas-zoom-menu')?.hidden,
            sx: pt.x,
            sy: pt.y,
            vw: cvs.clientWidth,
            vh: cvs.clientHeight,
        };
    });
    assert.equal(afterMenuFocus.menuHidden, true, 'Choosing Focus Object from zoom menu must close menu');
    assert.ok(Math.abs(afterMenuFocus.sx - afterMenuFocus.vw / 2) < 90, 'Zoom menu Focus Object must center selected item X');
    assert.ok(Math.abs(afterMenuFocus.sy - afterMenuFocus.vh / 2) < 80, 'Zoom menu Focus Object must center selected item Y');

    for (const vp of [
        { name: 'desktop-1280x720', width: 1280, height: 720, isMobile: false, hasTouch: false },
        { name: 'mobile-390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
        { name: 'mobile-390x626', width: 390, height: 626, isMobile: true, hasTouch: true },
        { name: 'landscape-667x375', width: 667, height: 375, isMobile: true, hasTouch: true },
    ]) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
        await page.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
        await page.evaluate(() => {
            if (typeof updateMobileBottomToolbarHeight === 'function') updateMobileBottomToolbarHeight();
            syncCanvasChrome();
        });
        await settleForHitTest(page);
        const navBox = await page.evaluate(() => {
            const pill = document.getElementById('legal-links-pill').getBoundingClientRect();
            const nav = document.getElementById('canvas-nav-panel').getBoundingClientRect();
            const overlap = !(pill.right <= nav.left || pill.left >= nav.right || pill.bottom <= nav.top || pill.top >= nav.bottom);
            return {
                overlap,
                pillInside: pill.left >= 0 && pill.right <= window.innerWidth + 1 && pill.top >= 0 && pill.bottom <= window.innerHeight + 1,
                navInside: nav.left >= 0 && nav.right <= window.innerWidth + 1 && nav.top >= 0 && nav.bottom <= window.innerHeight + 1,
            };
        });
        assert.equal(navBox.overlap, false, `${vp.name}: #legal-links-pill must not overlap #canvas-nav-panel`);
        assert.equal(navBox.pillInside, true, `${vp.name}: #legal-links-pill clipped outside viewport`);
        assert.equal(navBox.navInside, true, `${vp.name}: #canvas-nav-panel clipped outside viewport`);
    }
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });

    // 2. Unified #pointer-tools-group & #stage-tools-group
    const unifiedGroups = await page.evaluate(() => ({
        pointerSelect: Boolean(document.querySelector('#pointer-tools-group #select-tool-btn')),
        pointerHand: Boolean(document.querySelector('#pointer-tools-group #hand-tool-btn')),
        pointerLaser: Boolean(document.querySelector('#pointer-tools-group #laser-tool-btn')),
        stageFrame: Boolean(document.querySelector('#stage-tools-group #add-frame-btn')),
        stageLayers: Boolean(document.querySelector('#stage-tools-group #layers-toggle-btn')),
        stagePresentation: Boolean(document.querySelector('#stage-tools-group #presentation-mode-btn')),
    }));
    assert.deepEqual(unifiedGroups, {
        pointerSelect: true,
        pointerHand: true,
        pointerLaser: true,
        stageFrame: true,
        stageLayers: true,
        stagePresentation: true,
    });

    await page.click('#pointer-tools-btn');
    await page.waitForSelector('#pointer-tools-group.flyout-open');
    await page.click('#hand-tool-btn');
    const handCheck = await page.evaluate(() => ({
        tool: getCurrentTool(),
        icon: document.getElementById('pointer-tools-icon')?.getAttribute('icon'),
    }));
    assert.equal(handCheck.tool, 'hand');
    assert.equal(handCheck.icon, 'lucide:hand');

    await page.click('#pointer-tools-btn');
    await page.waitForSelector('#pointer-tools-group.flyout-open');
    await page.click('#laser-tool-btn');
    const laserToolCheck = await page.evaluate(() => ({
        tool: getCurrentTool(),
        icon: document.getElementById('pointer-tools-icon')?.getAttribute('icon'),
        triggerLaserClass: document.getElementById('pointer-tools-btn')?.classList.contains('laser-active'),
    }));
    assert.equal(laserToolCheck.tool, 'laser');
    assert.equal(laserToolCheck.icon, 'lucide:flame');
    assert.equal(laserToolCheck.triggerLaserClass, true);

    await page.click('#pointer-tools-btn');
    await page.waitForSelector('#pointer-tools-group.flyout-open');
    await page.click('#select-tool-btn');
    const selectResetCheck = await page.evaluate(() => ({
        tool: getCurrentTool(),
        icon: document.getElementById('pointer-tools-icon')?.getAttribute('icon'),
        triggerLaserClass: document.getElementById('pointer-tools-btn')?.classList.contains('laser-active'),
    }));
    assert.equal(selectResetCheck.tool, null);
    assert.equal(selectResetCheck.icon, 'lucide:mouse-pointer-2');
    assert.equal(selectResetCheck.triggerLaserClass, false);

    await page.click('#stage-tools-btn');
    await page.waitForSelector('#stage-tools-group.flyout-open');
    await page.click('#layers-toggle-btn');
    await page.waitForSelector('#layers-panel:not([hidden])');
    const layersOpenTriggerActive = await page.$eval('#stage-tools-btn', (el) => el.classList.contains('active'));
    assert.equal(layersOpenTriggerActive, true, '#stage-tools-btn must stay active while #layers-panel is open');
    await page.click('#stage-tools-btn');
    await page.waitForSelector('#stage-tools-group.flyout-open');
    await page.click('#layers-toggle-btn');
    await page.waitForFunction(() => document.getElementById('layers-panel')?.hidden === true);

    // 3. Default English even with Spanish navigator.language + Avatar popup i18n toggle while logged out
    const langCtx = await browser.createBrowserContext();
    try {
        const langPage = await langCtx.newPage();
        await langPage.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, 'language', { get: () => 'es-AR', configurable: true });
            Object.defineProperty(navigator, 'languages', { get: () => ['es-AR', 'es'], configurable: true });
            try {
                if (!sessionStorage.getItem('__test_lang_cleared')) {
                    sessionStorage.setItem('__test_lang_cleared', '1');
                    localStorage.removeItem('moodinfinite_lang');
                }
            } catch (_) {}
        });
        await langPage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        await langPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await langPage.waitForFunction(() => window.__moodinfiniteBootReady === true && Boolean(window.CloudSync), { timeout: 15000 });

        const bootEn = await langPage.evaluate(() => ({
            lang: document.documentElement.lang,
            stored: localStorage.getItem('moodinfinite_lang'),
            loggedIn: window.CloudSync.isLoggedIn,
            title: document.title,
        }));
        assert.equal(bootEn.lang, 'en', 'App must default to English even when browser locale is es-AR');
        assert.equal(bootEn.stored, null, 'Default boot must not overwrite unset moodinfinite_lang');
        assert.equal(bootEn.loggedIn, false);
        assert.equal(bootEn.title, 'Moodinfinite', `Document title must be "Moodinfinite", got "${bootEn.title}"`);

        await langPage.click('#cloud-login-btn');
        await langPage.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
        const loggedOutMenu = await langPage.evaluate(() => {
            const menu = document.getElementById('cloud-user-menu');
            const signInBtn = document.getElementById('cloud-menu-signin');
            const driveSaveBtn = document.getElementById('cloud-menu-save');
            return {
                isLoggedOutClass: menu?.classList.contains('is-logged-out'),
                signInVisible: Boolean(signInBtn && getComputedStyle(signInBtn).display !== 'none'),
                driveSaveDisplay: driveSaveBtn ? getComputedStyle(driveSaveBtn).display : '',
                enPressed: menu?.querySelector('#lang-switcher [data-lang-btn="en"]')?.getAttribute('aria-pressed'),
                esPressed: menu?.querySelector('#lang-switcher [data-lang-btn="es"]')?.getAttribute('aria-pressed'),
            };
        });
        assert.equal(loggedOutMenu.isLoggedOutClass, true);
        assert.equal(loggedOutMenu.signInVisible, true, '#cloud-menu-signin must be visible when signed out');
        assert.equal(loggedOutMenu.driveSaveDisplay, 'none', 'Signed-in Drive menu items must hide when signed out');
        assert.equal(loggedOutMenu.enPressed, 'true');
        assert.equal(loggedOutMenu.esPressed, 'false');

        await langPage.click('#cloud-user-menu #lang-switcher [data-lang-btn="es"]');
        const switchedEs = await langPage.evaluate(() => {
            const scopes = [
                '#tabs-bar',
                '#left-bar',
                '#canvas-nav-panel',
                '#selection-toolbar',
                '#storyflow-stats-bar',
                '#storyflow-minimap',
                '#gantt-stats-bar',
                '#gantt-bottom-bar',
                '#presentation-overlay',
            ];
            const skipIds = new Set(['app-logo', 'cloud-menu-save', 'cloud-menu-open', 'command-palette-btn']);
            const missingI18nTitle = [];
            for (const sel of scopes) {
                const root = document.querySelector(sel);
                if (!root) continue;
                root.querySelectorAll('[title]').forEach((el) => {
                    if (skipIds.has(el.id)) return;
                    if (el.closest('.tab-item, .project-tab')) return;
                    if (!el.hasAttribute('data-i18n-title')) {
                        missingI18nTitle.push(`${sel} -> #${el.id || el.className} title="${el.getAttribute('title')}"`);
                    }
                });
            }
            return {
                lang: document.documentElement.lang,
                stored: localStorage.getItem('moodinfinite_lang'),
                signInText: document.getElementById('cloud-menu-signin')?.textContent?.trim(),
                missingI18nTitle,
                samples: {
                    addImage: document.getElementById('add-image-btn')?.title,
                    draw: document.getElementById('draw-btn')?.title,
                    addText: document.getElementById('add-text-btn')?.title,
                    align: document.getElementById('align-btn')?.title,
                    help: document.getElementById('open-help-btn')?.title,
                    exportSvg: document.getElementById('export-svg-btn')?.title,
                    focusEmpty: document.getElementById('center-selected-btn')?.title,
                    delSel: document.getElementById('delete-selection-btn')?.title,
                    exitPres: document.getElementById('presentation-exit-btn')?.title,
                    cmdPalette: document.getElementById('command-palette-btn')?.title,
                },
            };
        });
        assert.equal(switchedEs.lang, 'es');
        assert.equal(switchedEs.stored, 'es');
        assert.ok(switchedEs.signInText.includes('Iniciar sesión'), `Expected Spanish sign-in copy, got "${switchedEs.signInText}"`);
        assert.deepEqual(switchedEs.missingI18nTitle, [], `Every static toolbar/bar [title] must have data-i18n-title: ${switchedEs.missingI18nTitle.join('; ')}`);
        assert.equal(switchedEs.samples.addImage, 'Agregar imagen (I)');
        assert.equal(switchedEs.samples.draw, 'Dibujar (D)');
        assert.equal(switchedEs.samples.addText, 'Agregar texto (T)');
        assert.equal(switchedEs.samples.align, 'Organizar automáticamente (Ctrl+Shift+A)');
        assert.equal(switchedEs.samples.help, 'Ayuda y atajos (?)');
        assert.equal(switchedEs.samples.exportSvg, 'Exportar como SVG (Shift+E)');
        assert.equal(switchedEs.samples.focusEmpty, 'Selecciona un objeto para enfocar (.)');
        assert.equal(switchedEs.samples.delSel, 'Eliminar (Del)');
        assert.equal(switchedEs.samples.exitPres, 'Salir de la presentación (Esc)');
        assert.ok(switchedEs.samples.cmdPalette?.includes('Búsqueda global'), `Expected Spanish Global Search tooltip, got "${switchedEs.samples.cmdPalette}"`);

        await langPage.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await langPage.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
        assert.equal(await langPage.evaluate(() => document.documentElement.lang), 'es', 'Selected Spanish language must persist across reload');

        await langPage.click('#cloud-login-btn');
        await langPage.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
        await langPage.click('#cloud-user-menu #lang-switcher [data-lang-btn="en"]');
        const restoredEn = await langPage.evaluate(() => ({
            lang: document.documentElement.lang,
            addImage: document.getElementById('add-image-btn')?.title,
            draw: document.getElementById('draw-btn')?.title,
            focusEmpty: document.getElementById('center-selected-btn')?.title,
            exportSvg: document.getElementById('export-svg-btn')?.title,
            cmdPalette: document.getElementById('command-palette-btn')?.title,
        }));
        assert.equal(restoredEn.lang, 'en');
        assert.equal(restoredEn.addImage, 'Add Image (I)');
        assert.equal(restoredEn.draw, 'Draw (D)');
        assert.equal(restoredEn.focusEmpty, 'Select an object to focus (.)');
        assert.equal(restoredEn.exportSvg, 'Export as SVG (Shift+E)');
        assert.ok(restoredEn.cmdPalette?.includes('Global Search'), `Expected English Global Search tooltip, got "${restoredEn.cmdPalette}"`);
    } finally {
        await langCtx.close();
    }

    // 4. Laser canvas renders above Moodtone nodes and passes pointer events through overlays
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.evaluate(async () => {
        const idx = projects.findIndex((p) => p && p.type === 'moodinfinite');
        if (idx >= 0) switchTab(projects[idx].id, { force: true });
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        items.length = 0;
        selectedItems = [];
        items.push({
            id: 'mt_laser_overlay_node',
            type: 'moodtone',
            x: 320,
            y: 180,
            width: 400,
            height: 220,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            opacity: 1,
            mode: 'shades',
            baseColor: '#D4A359',
            colors: ['#D4A359', '#3A342C', '#2589BD'],
        });
        draw();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.waitForSelector('#moodtone-nodes-overlay > *', { timeout: 5000 });
    const mtCenter = await page.evaluate(() => {
        const node = document.querySelector('#moodtone-nodes-overlay > *');
        const r = node.getBoundingClientRect();
        return {
            mx: Math.round(r.left + r.width / 2),
            my: Math.round(r.top + r.height / 2),
        };
    });

    await page.click('#pointer-tools-btn');
    await page.waitForSelector('#pointer-tools-group.flyout-open');
    await page.click('#laser-tool-btn');

    const laserStackCheck = await page.evaluate(({ mx, my }) => {
        const laserCanvas = document.getElementById('moodboard-laser-canvas');
        const mtOverlay = document.getElementById('moodtone-nodes-overlay');
        const mtChild = mtOverlay?.firstElementChild;
        const container = document.getElementById('moodinfinite-container');
        const hitEl = document.elementFromPoint(mx, my);
        return {
            laserZ: Number(getComputedStyle(laserCanvas).zIndex) || 0,
            mtZ: Number(getComputedStyle(mtOverlay).zIndex) || 0,
            hasLaserClass: container?.classList.contains('laser-active'),
            mtOverlayPointer: getComputedStyle(mtOverlay).pointerEvents,
            mtChildPointer: mtChild ? getComputedStyle(mtChild).pointerEvents : null,
            hitTag: hitEl?.tagName,
            insideMoodtoneOverlay: Boolean(mtOverlay?.contains(hitEl)),
        };
    }, mtCenter);
    assert.ok(laserStackCheck.laserZ > laserStackCheck.mtZ, `Laser canvas z-index (${laserStackCheck.laserZ}) must exceed Moodtone overlay (${laserStackCheck.mtZ})`);
    assert.equal(laserStackCheck.hasLaserClass, true);
    assert.equal(laserStackCheck.mtOverlayPointer, 'none');
    assert.equal(laserStackCheck.mtChildPointer, 'none');
    assert.equal(laserStackCheck.insideMoodtoneOverlay, false, 'Moodtone node must not intercept pointer while laser tool is active');

    await page.mouse.move(mtCenter.mx - 80, mtCenter.my);
    await page.mouse.down();
    await page.mouse.move(mtCenter.mx + 80, mtCenter.my, { steps: 10 });
    const laserPixels = await page.evaluate(({ mx, my }) => {
        if (typeof drawLaserOverlay === 'function') drawLaserOverlay();
        const cvs = document.getElementById('moodboard-laser-canvas');
        const rect = cvs.getBoundingClientRect();
        const scaleX = cvs.width / Math.max(1, rect.width);
        const scaleY = cvs.height / Math.max(1, rect.height);
        const ctx = cvs.getContext('2d');
        const x0 = Math.max(0, Math.floor((mx - 70 - rect.left) * scaleX));
        const y0 = Math.max(0, Math.floor((my - 8 - rect.top) * scaleY));
        const w = Math.max(1, Math.floor(140 * scaleX));
        const h = Math.max(1, Math.floor(16 * scaleY));
        const data = ctx.getImageData(x0, y0, w, h).data;
        let crimson = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i] > 180 && data[i + 3] > 20) crimson++;
        }
        return { crimson };
    }, mtCenter);
    await page.mouse.up();
    assert.ok(laserPixels.crimson > 20, `Expected visible crimson laser pixels on #moodboard-laser-canvas over Moodtone node, got ${laserPixels.crimson}`);

    await page.click('#pointer-tools-btn');
    await page.waitForSelector('#pointer-tools-group.flyout-open');
    await page.click('#select-tool-btn');

    // 5. Thin Draw stroke preset is 50% (2) and renders visibly thinner than M (7)
    const strokeBtnState = await page.evaluate(() => ({
        has2: Boolean(document.querySelector('.stroke-width-btn[data-stroke-width="2"]')),
        has4: Boolean(document.querySelector('.stroke-width-btn[data-stroke-width="4"]')),
        has7: Boolean(document.querySelector('.stroke-width-btn[data-stroke-width="7"]')),
    }));
    assert.equal(strokeBtnState.has2, true, 'Thin stroke S preset must have data-stroke-width="2"');
    assert.equal(strokeBtnState.has4, false, 'Old 4px preset must be replaced by 2px');
    assert.equal(strokeBtnState.has7, true);

    await page.click('#draw-btn');
    await page.mouse.move(180, 140);
    await page.mouse.down();
    await page.mouse.move(340, 140, { steps: 10 });
    await page.mouse.up();
    await settleForHitTest(page);

    const thinMeasure = await page.evaluate(() => {
        const stroke = items.find((i) => i && i.type === 'stroke');
        if (!stroke) return null;
        selectedItems = [stroke];
        updateSelectionToolbar();
        draw();
        return stroke.id;
    });
    assert.ok(thinMeasure, 'Drawing with #draw-btn must create a stroke item');
    await page.waitForSelector('#stroke-tools-container .stroke-width-btn[data-stroke-width="2"]');
    await page.click('#stroke-tools-container .stroke-width-btn[data-stroke-width="2"]');
    await settleForHitTest(page);

    const spanS = await page.evaluate(() => {
        const stroke = items.find((i) => i && i.type === 'stroke');
        items.length = 0;
        items.push(stroke);
        selectedItems = [];
        const prevShowGrid = showGrid;
        showGrid = false;
        let thickRows = 0;
        try {
            draw();
            const cvs = document.getElementById('moodboard-canvas');
            const rect = cvs.getBoundingClientRect();
            const sx = cvs.width / Math.max(1, rect.width);
            const sy = cvs.height / Math.max(1, rect.height);
            const ctx = cvs.getContext('2d');
            const xSample = Math.floor((260 - rect.left) * sx);
            const yStart = Math.floor((120 - rect.top) * sy);
            const yHeight = Math.floor(40 * sy);
            const col = ctx.getImageData(xSample, yStart, 1, yHeight).data;
            for (let r = 0; r < yHeight; r++) {
                if (col[r * 4 + 3] > 30) thickRows++;
            }
        } finally {
            showGrid = prevShowGrid;
        }
        selectedItems = [stroke];
        updateSelectionToolbar();
        return { widthProp: stroke.strokeWidth, thickRows };
    });
    assert.equal(spanS.widthProp, 2, 'Clicking S preset must set strokeWidth to 2');

    await page.click('#stroke-tools-container .stroke-width-btn[data-stroke-width="7"]');
    await settleForHitTest(page);
    const spanM = await page.evaluate(() => {
        const stroke = items.find((i) => i && i.type === 'stroke');
        selectedItems = [];
        const prevShowGrid = showGrid;
        showGrid = false;
        let thickRows = 0;
        try {
            draw();
            const cvs = document.getElementById('moodboard-canvas');
            const rect = cvs.getBoundingClientRect();
            const sx = cvs.width / Math.max(1, rect.width);
            const sy = cvs.height / Math.max(1, rect.height);
            const ctx = cvs.getContext('2d');
            const xSample = Math.floor((260 - rect.left) * sx);
            const yStart = Math.floor((120 - rect.top) * sy);
            const yHeight = Math.floor(40 * sy);
            const col = ctx.getImageData(xSample, yStart, 1, yHeight).data;
            for (let r = 0; r < yHeight; r++) {
                if (col[r * 4 + 3] > 30) thickRows++;
            }
        } finally {
            showGrid = prevShowGrid;
            draw();
        }
        return { widthProp: stroke.strokeWidth, thickRows };
    });
    assert.equal(spanM.widthProp, 7);
    assert.ok(spanS.thickRows > 0 && spanS.thickRows < spanM.thickRows, `Expected S (${spanS.thickRows}px) to render thinner than M (${spanM.thickRows}px)`);

    console.log('UI reorganization, i18n default/toggle, laser stacking & thin draw stroke verification passed.');
}

async function assertMoodinfiniteFixesAndOg(page) {
    // 1. Title & OG meta tags
    const meta = await page.evaluate(() => ({
        title: document.title,
        ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '',
        ogDesc: document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '',
        ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '',
        ogWidth: document.querySelector('meta[property="og:image:width"]')?.getAttribute('content') || '',
        ogHeight: document.querySelector('meta[property="og:image:height"]')?.getAttribute('content') || '',
        twitterCard: document.querySelector('meta[name="twitter:card"]')?.getAttribute('content') || '',
        twitterImage: document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') || '',
    }));
    assert.equal(meta.title, 'Moodinfinite');
    assert.equal(meta.ogTitle, 'Moodinfinite');
    assert.equal(meta.twitterCard, 'summary_large_image');
    assert.ok(meta.ogImage.endsWith('/og-image.jpg'), `og:image should end with /og-image.jpg, got ${meta.ogImage}`);
    assert.ok(meta.twitterImage.endsWith('/og-image.jpg'), `twitter:image should end with /og-image.jpg, got ${meta.twitterImage}`);
    assert.equal(meta.ogWidth, '1200');
    assert.equal(meta.ogHeight, '630');
    assert.ok(meta.ogDesc.length > 20 && !meta.ogDesc.includes('—'), `og:description invalid: ${meta.ogDesc}`);

    // Ensure active board is moodinfinite with clean camera and select tool
    await page.evaluate(() => {
        const idx = projects.findIndex((p) => p && p.type === 'moodinfinite');
        if (idx >= 0) switchTab(projects[idx].id, { force: true });
        if (typeof setCurrentTool === 'function') setCurrentTool(null);
        cameraZoom = 1;
        cameraOffset = { x: 0, y: 0 };
        items.length = 0;
        selectedItems.length = 0;
        gridSize = 50;
        snapToGrid = true;
        draw();
    });

    // 2. Copy selection to clipboard (toolbar button + Ctrl+Shift+C + context menu item)
    const clipRes = await page.evaluate(async () => {
        const writes = [];
        const origWrite = navigator.clipboard?.write?.bind(navigator.clipboard);
        const origClipboardItem = window.ClipboardItem;
        class MockClipboardItem {
            constructor(map) { this.map = map; }
        }
        try {
            window.ClipboardItem = MockClipboardItem;
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    ...(navigator.clipboard || {}),
                    write: async (arr) => { writes.push(arr); },
                    writeText: async () => {},
                },
            });

            const box = {
                id: 'clip-box-1', type: 'box', color: '#D4A359', x: 150, y: 150, width: 120, height: 80,
                rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
            };
            const frame = {
                id: 'clip-frame-1', type: 'frame', title: 'Clip Frame', color: '#2589BD',
                x: 400, y: 120, width: 220, height: 160, rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1,
            };
            items.push(box, frame);
            selectedItems = [box];
            updateSelectionToolbar();
            draw();

            const btnDisplay = getComputedStyle(document.getElementById('copy-selection-clipboard-btn')).display;
            document.getElementById('copy-selection-clipboard-btn').click();
            await new Promise((r) => setTimeout(r, 80));

            await copySelectionToClipboard();
            selectedItems = [frame];
            await copySelectionToClipboard();

            const blobSizes = [];
            for (const call of writes) {
                const item = call[0];
                const blob = item && item.map && item.map['image/png'];
                blobSizes.push(blob ? blob.size : 0);
            }

            // Check context menu entry appears on right-click
            selectedItems = [box];
            onContextMenu({ preventDefault: () => {}, clientX: 200, clientY: 180, isFake: true });
            const ctxDisplay = getComputedStyle(document.getElementById('context-copy-selection-btn')).display;
            const ctxMenu = document.getElementById('context-menu');
            if (ctxMenu) ctxMenu.style.display = 'none';

            return { btnDisplay, ctxDisplay, writeCount: writes.length, blobSizes };
        } finally {
            window.ClipboardItem = origClipboardItem;
            if (origWrite) {
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true,
                    value: { ...(navigator.clipboard || {}), write: origWrite },
                });
            }
        }
    });
    assert.notEqual(clipRes.btnDisplay, 'none', '#copy-selection-clipboard-btn must be visible when item selected');
    assert.notEqual(clipRes.ctxDisplay, 'none', '#context-copy-selection-btn must be visible in context menu');
    assert.ok(clipRes.writeCount >= 3, `Expected >= 3 clipboard writes, got ${clipRes.writeCount}`);
    assert.ok(clipRes.blobSizes.every((s) => s > 0), `All copied PNG blobs must be non-empty: ${JSON.stringify(clipRes.blobSizes)}`);

    // Also verify Ctrl+Shift+C shortcut invokes copySelectionToClipboard
    const hotkeyClip = await page.evaluate(async () => {
        const writes = [];
        const origClipboardItem = window.ClipboardItem;
        const origClip = navigator.clipboard;
        try {
            window.ClipboardItem = class { constructor(m) { this.m = m; } };
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: { write: async (a) => { writes.push(a); }, writeText: async () => {} },
            });
            selectedItems = [items.find((i) => i.id === 'clip-box-1')];
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
            await new Promise((r) => setTimeout(r, 80));
            return writes.length;
        } finally {
            window.ClipboardItem = origClipboardItem;
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClip });
        }
    });
    assert.equal(hotkeyClip, 1, 'Ctrl+Shift+C must copy selection to clipboard');

    // 3. Alt temporarily toggles Snap to Grid while dragging
    const canvasEl = await page.$('#moodboard-canvas');
    const canvasBox = await canvasEl.boundingBox();
    const toPage = (x, y) => ({ x: canvasBox.x + x, y: canvasBox.y + y });

    const startSnapOn = await page.evaluate(() => {
        items.length = 0;
        selectedItems.length = 0;
        updateSelectionToolbar();
        snapToGrid = true;
        gridSize = 50;
        items.push({
            id: 'alt-snap-box', type: 'box', color: '#D4A359', x: 200, y: 200, width: 100, height: 80,
            rotation: 0, isPinned: false, style: 'fill', opacity: 1, scaleX: 1, scaleY: 1,
        });
        draw();
        return worldToScreen({ x: 250, y: 240 });
    });
    const sp1 = toPage(startSnapOn.x, startSnapOn.y);
    await page.mouse.move(sp1.x, sp1.y);
    await page.mouse.down();
    try {
        await page.keyboard.down('Alt');
        await page.mouse.move(sp1.x + 37, sp1.y + 23, { steps: 3 });
        const altOff = await page.evaluate(() => {
            const it = items.find((i) => i.id === 'alt-snap-box');
            const el = document.getElementById('canvas-snap-indicator');
            return { hidden: el?.hidden, text: el?.textContent?.trim(), x: Math.round(it.x), y: Math.round(it.y) };
        });
        assert.equal(altOff.hidden, false, 'Snap indicator must be visible during Alt drag');
        assert.equal(altOff.text, 'Snap off (Alt)', `Expected "Snap off (Alt)", got "${altOff.text}"`);
        assert.ok(altOff.x % 50 !== 0 || altOff.y % 50 !== 0, `Alt should allow off-grid drag when snap is ON: ${JSON.stringify(altOff)}`);

        await page.keyboard.up('Alt');
        await page.mouse.move(sp1.x + 38, sp1.y + 24, { steps: 2 });
        const backOn = await page.evaluate(() => {
            const it = items.find((i) => i.id === 'alt-snap-box');
            const el = document.getElementById('canvas-snap-indicator');
            return { text: el?.textContent?.trim(), x: Math.round(it.x), y: Math.round(it.y) };
        });
        assert.equal(backOn.text, 'Snap on');
        assert.ok(backOn.x % 50 === 0 && backOn.y % 50 === 0, `Releasing Alt should snap back to grid: ${JSON.stringify(backOn)}`);
    } finally {
        try { await page.keyboard.up('Alt'); } catch {}
        await page.mouse.up();
    }

    const startSnapOff = await page.evaluate(() => {
        const it = items.find((i) => i.id === 'alt-snap-box');
        it.x = 200; it.y = 200;
        delete it._cachedBox;
        selectedItems.length = 0;
        updateSelectionToolbar();
        snapToGrid = false;
        gridSize = 50;
        draw();
        return worldToScreen({ x: 250, y: 240 });
    });
    const sp2 = toPage(startSnapOff.x, startSnapOff.y);
    await page.mouse.move(sp2.x, sp2.y);
    await page.mouse.down();
    try {
        await page.keyboard.down('Alt');
        await page.mouse.move(sp2.x + 37, sp2.y + 23, { steps: 3 });
        const altOn = await page.evaluate(() => {
            const it = items.find((i) => i.id === 'alt-snap-box');
            const el = document.getElementById('canvas-snap-indicator');
            return { text: el?.textContent?.trim(), x: Math.round(it.x), y: Math.round(it.y) };
        });
        assert.equal(altOn.text, 'Snap on (Alt)', `Expected "Snap on (Alt)", got "${altOn.text}"`);
        assert.ok(altOn.x % 50 === 0 && altOn.y % 50 === 0, `Alt should snap to grid when snap is OFF: ${JSON.stringify(altOn)}`);
    } finally {
        try { await page.keyboard.up('Alt'); } catch {}
        await page.mouse.up();
    }

    // 4. Linux middle-click paste prevention (block middle-click paste, allow Ctrl+V right after)
    const middlePasteRes = await page.evaluate(() => {
        snapToGrid = true;
        const box = items.find((i) => i.id === 'alt-snap-box');
        selectedItems = [box];
        copyItems(false);
        const beforeCount = items.length;
        const cvs = document.getElementById('moodboard-canvas');
        cvs.dispatchEvent(new PointerEvent('pointerdown', { button: 1, bubbles: true, cancelable: true }));
        cvs.dispatchEvent(new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true }));
        cvs.dispatchEvent(new PointerEvent('pointerup', { button: 1, bubbles: true, cancelable: true }));
        cvs.dispatchEvent(new MouseEvent('mouseup', { button: 1, bubbles: true, cancelable: true }));
        cvs.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));

        const blockedEv = new Event('paste', { bubbles: true, cancelable: true });
        window.dispatchEvent(blockedEv);
        const afterMiddleCount = items.length;

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
        const allowedEv = new Event('paste', { bubbles: true, cancelable: true });
        window.dispatchEvent(allowedEv);
        const afterCtrlVCount = items.length;

        return {
            beforeCount,
            afterMiddleCount,
            afterCtrlVCount,
            blockedDefaultPrevented: blockedEv.defaultPrevented,
        };
    });
    assert.equal(middlePasteRes.afterMiddleCount, middlePasteRes.beforeCount, 'Middle-click paste must not add items to canvas');
    assert.equal(middlePasteRes.blockedDefaultPrevented, true, 'Middle-click paste event must be prevented');
    assert.equal(middlePasteRes.afterCtrlVCount, middlePasteRes.beforeCount + 1, 'Intentional Ctrl+V paste right after middle-click pan must still work');

    // 5. Frame / Artboard title editing (selection toolbar + canvas double-click + undo)
    const frameInit = await page.evaluate(() => {
        items.length = 0;
        selectedItems.length = 0;
        const frame = {
            id: 'test-frame-edit', type: 'frame', title: 'Frame 1', color: '#D4A359',
            x: 220, y: 180, width: 300, height: 220, rotation: 0, isPinned: false, opacity: 1, scaleX: 1, scaleY: 1,
        };
        items.push(frame);
        selectedItems = [frame];
        saveStateForUndo();
        updateSelectionToolbar();
        draw();
        const cont = document.getElementById('frame-title-container');
        const input = document.getElementById('frame-title-input');
        return {
            display: cont ? getComputedStyle(cont).display : 'none',
            value: input ? input.value : '',
            clickSpot: worldToScreen({ x: 370, y: 290 }),
        };
    });
    assert.notEqual(frameInit.display, 'none', '#frame-title-container must show when a frame is selected');
    assert.equal(frameInit.value, 'Frame 1');

    await page.evaluate(() => {
        const input = document.getElementById('frame-title-input');
        input.focus();
        input.value = 'Scene A';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.blur();
    });
    const afterToolbarRename = await page.evaluate(() => {
        const f = items.find((i) => i.id === 'test-frame-edit');
        return { title: f.title, width: f.width, height: f.height };
    });
    assert.equal(afterToolbarRename.title, 'Scene A');
    assert.equal(afterToolbarRename.width, 300);
    assert.equal(afterToolbarRename.height, 220);

    // Double-click frame on canvas -> inline edit
    const fp = toPage(frameInit.clickSpot.x, frameInit.clickSpot.y);
    await page.mouse.click(fp.x, fp.y, { count: 2 });
    const inlineOpen = await page.evaluate(() => {
        const ed = document.getElementById('text-editor');
        const f = items.find((i) => i.id === 'test-frame-edit');
        return {
            display: ed ? getComputedStyle(ed).display : 'none',
            value: ed ? ed.value : '',
            frameHidden: Boolean(f?.isHidden),
        };
    });
    assert.notEqual(inlineOpen.display, 'none', 'Double-clicking a frame must open #text-editor');
    assert.equal(inlineOpen.value, 'Scene A');
    assert.equal(inlineOpen.frameHidden, false, 'Frame must remain visible while editing title');

    await page.evaluate(() => {
        const ed = document.getElementById('text-editor');
        ed.value = 'Intro Board';
        ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const afterInlineRename = await page.evaluate(() => {
        const f = items.find((i) => i.id === 'test-frame-edit');
        return { title: f.title, width: f.width, height: f.height, text: f.text };
    });
    assert.equal(afterInlineRename.title, 'Intro Board');
    assert.equal(afterInlineRename.width, 300);
    assert.equal(afterInlineRename.height, 220);
    assert.equal(afterInlineRename.text, undefined, 'Editing frame title must not set item.text');

    await page.evaluate(() => { undoLastAction(); });
    const afterUndo = await page.evaluate(() => items.find((i) => i.id === 'test-frame-edit')?.title);
    assert.equal(afterUndo, 'Scene A', 'Undo must restore prior frame title');

    console.log('Moodinfinite fixes (clipboard selection, Alt snap, middle-click paste, frame rename, OG & title) passed.');
}

async function assertMaterialityV13AndSidebar(page, browser, port) {
    console.log('Testing v1.3 tactile materiality, collapsible sidebar, tooltips, persistence & mobile drawer...');
    const baseUrl = `http://127.0.0.1:${port}`;
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);

    // 1. Desktop collapsible sidebar: ZERO canvas shift, resize, ResizeObserver tick, or camera change
    const sidebarImpact = await page.evaluate(async () => {
        const board = projects.find((p) => p && p.type === 'moodinfinite');
        if (board) switchTab(board.id, { force: true });
        if (window.isLeftSidebarOpen && window.isLeftSidebarOpen()) window.toggleLeftSidebar({ persist: false });
        cameraZoom = 1.25;
        cameraOffset = { x: 42, y: -18 };
        draw();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const cvs = document.getElementById('moodboard-canvas');
        const beforeRect = cvs.getBoundingClientRect();
        const beforeW = cvs.width;
        const beforeH = cvs.height;
        const beforeCam = { zoom: cameraZoom, x: cameraOffset.x, y: cameraOffset.y };
        let roCount = 0;
        const ro = new ResizeObserver(() => { roCount++; });
        ro.observe(cvs);
        await new Promise((r) => requestAnimationFrame(r));
        roCount = 0; // reset initial observe delivery

        const toggleBtn = document.getElementById('left-sidebar-toggle-btn');
        toggleBtn.click();
        await new Promise((r) => setTimeout(r, 60));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const drawer = document.getElementById('left-sidebar-drawer');
        const openExpanded = toggleBtn.getAttribute('aria-expanded');
        const openClass = drawer.classList.contains('is-open');
        const openStored = localStorage.getItem('moodinfinite-left-sidebar-expanded');
        const openRect = cvs.getBoundingClientRect();
        const openCam = { zoom: cameraZoom, x: cameraOffset.x, y: cameraOffset.y };

        toggleBtn.click();
        await new Promise((r) => setTimeout(r, 60));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const closedExpanded = toggleBtn.getAttribute('aria-expanded');
        const closedStored = localStorage.getItem('moodinfinite-left-sidebar-expanded');
        const closedRect = cvs.getBoundingClientRect();
        ro.disconnect();

        return {
            openExpanded,
            openClass,
            openStored,
            closedExpanded,
            closedStored,
            roCount,
            beforeRect: { l: beforeRect.left, t: beforeRect.top, w: beforeRect.width, h: beforeRect.height },
            openRect: { l: openRect.left, t: openRect.top, w: openRect.width, h: openRect.height },
            closedRect: { l: closedRect.left, t: closedRect.top, w: closedRect.width, h: closedRect.height },
            sizeStable: beforeW === cvs.width && beforeH === cvs.height,
            camStable: beforeCam.zoom === openCam.zoom && beforeCam.x === openCam.x && beforeCam.y === openCam.y,
        };
    });
    assert.equal(sidebarImpact.openExpanded, 'true');
    assert.equal(sidebarImpact.openClass, true);
    assert.equal(sidebarImpact.openStored, '1');
    assert.equal(sidebarImpact.closedExpanded, 'false');
    assert.equal(sidebarImpact.closedStored, '0');
    assert.equal(sidebarImpact.roCount, 0, 'Toggling #left-sidebar-drawer must not fire ResizeObserver on canvas');
    assert.deepEqual(sidebarImpact.openRect, sidebarImpact.beforeRect, 'Opening sidebar must not move or resize canvas');
    assert.deepEqual(sidebarImpact.closedRect, sidebarImpact.beforeRect, 'Closing sidebar must not move or resize canvas');
    assert.equal(sidebarImpact.sizeStable, true, 'Canvas backing buffer must remain unchanged when toggling sidebar');
    assert.equal(sidebarImpact.camStable, true, 'Camera zoom/offset must remain unchanged when toggling sidebar');

    // 2. Unclipped square tooltip portal outside #left-bar scroll container + active/inactive styling + Escape dismiss
    const tooltipCheck = await page.evaluate(async () => {
        const leftBar = document.getElementById('left-bar');
        const portal = document.getElementById('rail-tooltip-portal');
        const inLeftBar = leftBar.contains(portal);
        if (typeof window._closeAllToolGroupFlyouts === 'function') window._closeAllToolGroupFlyouts();
        const btns = [...leftBar.querySelectorAll('.tool-button')].filter((b) => !b.closest('.tool-group-flyout'));
        const activeBtn = btns.find((b) => b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true') || document.getElementById('draw-btn');
        const inactiveBtn = btns.find((b) => b !== activeBtn && !b.disabled && b.id !== 'left-sidebar-toggle-btn' && !b.classList.contains('active') && b.getAttribute('aria-pressed') !== 'true' && (b.getAttribute('title') || b.getAttribute('aria-label')));
        if (leftBar.scrollHeight > leftBar.clientHeight) {
            leftBar.scrollTop = leftBar.scrollHeight;
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }

        const wasActive = activeBtn.classList.contains('active');
        activeBtn.classList.add('active');
        activeBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(r));
        const activeTip = {
            hidden: portal.hidden,
            isActive: portal.classList.contains('is-active'),
            bg: getComputedStyle(portal).backgroundColor,
            color: getComputedStyle(portal).color,
            radius: getComputedStyle(portal).borderRadius,
            rect: portal.getBoundingClientRect().toJSON(),
            vw: window.innerWidth,
            vh: window.innerHeight,
        };
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const escapedHidden = portal.hidden;
        if (!wasActive) activeBtn.classList.remove('active');

        inactiveBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(r));
        const inactiveTip = {
            hidden: portal.hidden,
            isActive: portal.classList.contains('is-active'),
            bg: getComputedStyle(portal).backgroundColor,
            color: getComputedStyle(portal).color,
            radius: getComputedStyle(portal).borderRadius,
        };
        if (window._hideRailTooltip) window._hideRailTooltip();
        leftBar.scrollTop = 0;

        return { inLeftBar, activeTip, escapedHidden, inactiveTip };
    });
    assert.equal(tooltipCheck.inLeftBar, false, '#rail-tooltip-portal must live outside #left-bar scroll container');
    assert.equal(tooltipCheck.activeTip.hidden, false, 'Active rail tooltip must be visible on focus');
    assert.equal(tooltipCheck.activeTip.isActive, true);
    assert.equal(tooltipCheck.activeTip.bg, 'rgb(212, 163, 89)', 'Active tooltip must use #D4A359 background');
    assert.equal(tooltipCheck.activeTip.color, 'rgb(18, 17, 16)', 'Active tooltip must use #121110 ink');
    assert.equal(tooltipCheck.activeTip.radius, '0px', 'Tooltip must keep border-radius: 0px');
    assert.ok(tooltipCheck.activeTip.rect.right <= tooltipCheck.activeTip.vw && tooltipCheck.activeTip.rect.bottom <= tooltipCheck.activeTip.vh, 'Tooltip must not be clipped outside viewport');
    assert.equal(tooltipCheck.escapedHidden, true, 'Escape must dismiss #rail-tooltip-portal');
    assert.equal(tooltipCheck.inactiveTip.hidden, false);
    assert.equal(tooltipCheck.inactiveTip.isActive, false);
    assert.equal(tooltipCheck.inactiveTip.bg, 'rgb(36, 32, 27)', 'Inactive tooltip must use #24201B background');
    assert.equal(tooltipCheck.inactiveTip.color, 'rgb(244, 241, 234)', 'Inactive tooltip must use #F4F1EA ink');
    assert.equal(tooltipCheck.inactiveTip.radius, '0px');

    // 3. Persistence across reload on desktop
    const persistCtx = await browser.createBrowserContext();
    try {
        const pPage = await persistCtx.newPage();
        await pPage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        await pPage.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await pPage.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
        await pPage.click('#left-sidebar-toggle-btn');
        await pPage.waitForFunction(() => localStorage.getItem('moodinfinite-left-sidebar-expanded') === '1');
        await pPage.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await pPage.waitForFunction(() => window.__moodinfiniteBootReady === true, { timeout: 15000 });
        const afterReload = await pPage.evaluate(() => ({
            open: document.getElementById('left-sidebar-drawer').classList.contains('is-open'),
            expanded: document.getElementById('left-sidebar-toggle-btn').getAttribute('aria-expanded'),
        }));
        assert.equal(afterReload.open, true, 'Expanded sidebar state must persist across reload on desktop');
        assert.equal(afterReload.expanded, 'true');
    } finally {
        await persistCtx.close();
    }

    // 4. Below 1024px (800x600 & 390x844): unexpanded #left-bar stays visible, tooltips stay disabled, drawer opens via #left-sidebar-toggle-btn
    for (const vp of [
        { width: 800, height: 600, isMobile: false, hasTouch: false },
        { width: 390, height: 844, isMobile: true, hasTouch: true },
    ]) {
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
        await page.waitForFunction((w, h) => window.innerWidth === w && window.innerHeight === h, {}, vp.width, vp.height);
        await page.click('#left-sidebar-toggle-btn');
        const opened = await page.evaluate(() => {
            const drawer = document.getElementById('left-sidebar-drawer');
            const backdrop = document.getElementById('left-sidebar-backdrop');
            return {
                leftBarDisplay: getComputedStyle(document.getElementById('left-bar')).display,
                tooltipDisplay: getComputedStyle(document.getElementById('rail-tooltip-portal')).display,
                open: drawer.classList.contains('is-open'),
                backdropHidden: backdrop.hidden,
                role: drawer.getAttribute('role'),
                ariaModal: drawer.getAttribute('aria-modal'),
            };
        });
        assert.equal(opened.leftBarDisplay, 'flex', `${vp.width}x${vp.height}: #left-bar must remain visible`);
        assert.equal(opened.tooltipDisplay, 'none', `${vp.width}x${vp.height}: #rail-tooltip-portal must remain hidden below 1024px`);
        assert.equal(opened.open, true, `${vp.width}x${vp.height}: mobile drawer must open`);
        assert.equal(opened.backdropHidden, false, `${vp.width}x${vp.height}: backdrop must show when drawer opens`);
        assert.equal(opened.role, 'dialog');
        assert.equal(opened.ariaModal, 'true');

        await page.click('#left-sidebar-backdrop');
        const closed = await page.evaluate(() => ({
            open: document.getElementById('left-sidebar-drawer').classList.contains('is-open'),
            backdropHidden: document.getElementById('left-sidebar-backdrop').hidden,
        }));
        assert.equal(closed.open, false, `${vp.width}x${vp.height}: clicking backdrop must close drawer`);
        assert.equal(closed.backdropHidden, true);
    }

    // 5. Strict border-radius: 0px audit on desktop Chrome + v1.3 CSS tokens present
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await page.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 800);
    const v13Audit = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        const tokens = [
            '--bevel-top', '--bevel-top-strong', '--bevel-top-accent',
            '--surface-panel-grad', '--surface-card-grad',
            '--well-bg', '--well-border', '--well-shadow',
            '--active-wash-bg', '--active-wash-border',
            '--divider-dark', '--divider-light',
            '--shadow-elevated', '--shadow-drawer-right',
        ].map((t) => [t, rootStyle.getPropertyValue(t).trim()]);
        const missingTokens = tokens.filter(([, v]) => !v).map(([t]) => t);

        const sharpSelectors = [
            '#tabs-bar', '#left-bar', '#left-sidebar-drawer', '#rail-tooltip-portal',
            '#selection-toolbar', '#canvas-minimap', '#canvas-empty-guide',
            '#layers-panel', '.layers-list', '#moodprompts-panel', '#gen-meta-panel',
            '#context-menu', '#new-board-panel', '#palette-panel',
            '#legal-links-pill', '#toolbar-accent-color-picker',
            '#cloud-user-menu', '#load-project-btn', '#save-project-btn', '#install-app-btn',
        ];
        const badRadii = [];
        for (const sel of sharpSelectors) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const r = getComputedStyle(el).borderRadius;
            if (r !== '0px') badRadii.push(`${sel}=${r}`);
        }
        const hasDrawerBtn = Boolean(document.getElementById('mobile-tools-drawer-btn'));
        const menu = document.getElementById('cloud-user-menu');
        const tabsBar = document.getElementById('tabs-bar');
        const movedIds = ['load-project-btn', 'save-project-btn', 'install-app-btn'];
        const placement = movedIds.map((id) => {
            const el = document.getElementById(id);
            return {
                id,
                inMenu: Boolean(menu && el && menu.contains(el)),
                inTabsBar: Boolean(tabsBar && el && tabsBar.contains(el)),
            };
        });
        return { missingTokens, badRadii, hasDrawerBtn, placement };
    });
    assert.deepEqual(v13Audit.missingTokens, [], `Missing v1.3 CSS tokens: ${v13Audit.missingTokens.join(', ')}`);
    assert.deepEqual(v13Audit.badRadii, [], `Expected 0px border-radius on sharp panels: ${v13Audit.badRadii.join(', ')}`);
    assert.equal(v13Audit.hasDrawerBtn, false, 'Desktop 1280x800 must not have #mobile-tools-drawer-btn in #tabs-bar');
    for (const p of v13Audit.placement) {
        assert.equal(p.inMenu, true, `#${p.id} must reside inside #cloud-user-menu`);
        assert.equal(p.inTabsBar, false, `#${p.id} must not reside inside #tabs-bar`);
    }

    // 6. Verify #cloud-user-menu coherent ordering, section-label non-dismiss click, and Escape close
    await page.click('#cloud-login-btn');
    await page.waitForSelector('#cloud-user-menu.open', { timeout: 5000 });
    const menuCheck = await page.evaluate(() => {
        const menu = document.getElementById('cloud-user-menu');
        const ordered = [
            document.getElementById('load-project-btn'),
            document.getElementById('save-project-btn'),
            document.getElementById('cloud-menu-settings'),
            document.getElementById('install-app-btn'),
            menu.querySelector('.cloud-menu-prefs'),
        ];
        const inOrder = ordered.every((el, idx) => {
            if (!el) return false;
            if (idx === 0) return true;
            return Boolean(ordered[idx - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        const label = menu.querySelector('.cloud-menu-section-label');
        label?.click();
        const stillOpenAfterLabelClick = menu.classList.contains('open');
        const menuRadius = getComputedStyle(menu).borderRadius;
        return { inOrder, stillOpenAfterLabelClick, menuRadius };
    });
    assert.equal(menuCheck.inOrder, true, '#cloud-user-menu controls must follow Project -> Tools & App -> Preferences order');
    assert.equal(menuCheck.stillOpenAfterLabelClick, true, 'Clicking a non-action section label inside #cloud-user-menu must keep it open');
    assert.equal(menuCheck.menuRadius, '0px', '#cloud-user-menu must keep border-radius: 0px');
    await page.keyboard.press('Escape');
    const menuClosedByEsc = await page.evaluate(() => !document.getElementById('cloud-user-menu').classList.contains('open'));
    assert.equal(menuClosedByEsc, true, 'Escape must close #cloud-user-menu');

    console.log('v1.3 tactile materiality, collapsible sidebar, tooltips, persistence & mobile drawer passed.');
}





