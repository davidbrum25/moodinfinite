import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NODE_MODULE_PATH = path.resolve(__dirname, '../modules/moodtone-node.js');

function loadMoodtoneManager() {
    const added = [];
    const toasts = [];
    const win = {
        accentColor: '#d4a359',
        items: added,
        selectedItems: [],
        addItemToLayeredItems(item) { added.push(item); },
        saveStateForUndo() {},
        syncActiveMoodboard() {},
        syncCanvasChrome() {},
        requestUpdate() {},
        showToast(msg) { toasts.push(msg); },
        isShareReadOnly() { return false; },
        addEventListener() {},
        screenToWorld(pt) { return { x: pt.x, y: pt.y }; },
        getCanvasViewSize() { return { width: 1200, height: 800 }; },
        canvas: { width: 1200, height: 800 },
        location: { hostname: 'brusan.ar', origin: 'https://brusan.ar' },
        open(url) { win._lastOpenedUrl = url; },
    };
    const sandbox = {
        window: win,
        document: { getElementById: () => win.canvas },
        TextEncoder,
        TextDecoder,
        btoa,
        atob,
        URL,
        console,
        Date,
        Math,
        Set,
        Array,
        Object,
        Number,
        String,
        Boolean,
        JSON,
    };
    vm.runInNewContext(fs.readFileSync(NODE_MODULE_PATH, 'utf8'), sandbox, { filename: 'moodtone-node.js' });
    return { mgr: win.MoodtoneNodeManager, win, added, toasts };
}

test('moodtone-bridge: sanitizeExternalPalette validates hex, mode, length, and locks', () => {
    const { mgr } = loadMoodtoneManager();
    assert.equal(mgr.sanitizeExternalPalette(null), null);
    assert.equal(mgr.sanitizeExternalPalette({ colors: ['#121110'] }), null);

    const clean = mgr.sanitizeExternalPalette({
        mode: 'invalid-mode',
        baseColor: '#abc',
        colors: ['#121110', '#d4a359', 'bad-hex', '#2589bd'],
        lockedColors: [null, '#d4a359', 'invalid'],
    });
    assert.equal(clean.mode, 'shades');
    assert.equal(clean.baseColor, '#AABBCC');
    assert.deepEqual(clean.colors, ['#121110', '#D4A359', '#2589BD']);
    assert.deepEqual(clean.lockedColors, [null, '#D4A359', null]);
});

test('moodtone-bridge: decodePaletteParam round-trips base64url payloads and rejects invalid input', () => {
    const { mgr, win } = loadMoodtoneManager();
    const sample = {
        id: 'mt_1',
        type: 'moodtone',
        mode: 'triadic',
        baseColor: '#D4A359',
        colors: ['#121110', '#24201B', '#D4A359', '#2589BD', '#F4F1EA'],
        lockedColors: [null, null, '#D4A359', null, null],
    };
    mgr.openInStudio(sample);
    assert.ok(win._lastOpenedUrl.startsWith('https://brusan.ar/moodtone/#palette='));
    const encoded = decodeURIComponent(win._lastOpenedUrl.split('#palette=')[1]);
    const decoded = mgr.decodePaletteParam(encoded);
    assert.equal(decoded.mode, 'triadic');
    assert.equal(decoded.baseColor, '#D4A359');
    assert.deepEqual(decoded.colors, sample.colors);
    assert.deepEqual(decoded.lockedColors, sample.lockedColors);

    assert.equal(mgr.decodePaletteParam(''), null);
    assert.equal(mgr.decodePaletteParam('!!!invalid!!!'), null);
    assert.equal(mgr.decodePaletteParam('a'.repeat(5000)), null);
});

test('moodtone-bridge: importExternalPalette supports node and swatches modes', () => {
    const { mgr, added, toasts } = loadMoodtoneManager();
    const payload = {
        mode: 'complementary',
        baseColor: '#D4A359',
        colors: ['#121110', '#D4A359', '#2589BD'],
    };

    const node = mgr.importExternalPalette(payload, { x: 400, y: 300, as: 'node' });
    assert.equal(node.type, 'moodtone');
    assert.equal(node.mode, 'complementary');
    assert.deepEqual(node.colors, payload.colors);
    assert.equal(node.x, Math.round(400 - 660 / 2));
    assert.equal(node.y, Math.round(300 - 360 / 2));
    assert.equal(added.length, 1);

    const boxes = mgr.importExternalPalette(payload, { x: 100, y: 200, as: 'swatches' });
    assert.equal(boxes.length, 3);
    boxes.forEach((b, idx) => {
        assert.equal(b.type, 'box');
        assert.equal(b.style, 'fill');
        assert.equal(b.fromPalette, true);
        assert.equal(b.color, payload.colors[idx]);
    });
    assert.equal(toasts.length, 2);
});
