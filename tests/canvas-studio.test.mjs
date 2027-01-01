import test from 'node:test';
import assert from 'node:assert/strict';

import {
    BLEND_MODES,
    normalizeBlendMode,
    mapBlendModeToCanvasOp,
    MASK_SHAPES,
    normalizeMaskShape,
    DEFAULT_IMAGE_FX,
    normalizeImageFx,
    hasActiveImageFx,
    rgbToOklab,
    oklabToRgb,
    computeOklabStatsFromRgba,
    DUOTONE_PRESETS,
    LUT_PRESETS,
    parseCubeLut,
    buildSvgClipMaskGeometry,
    SHADER_PRESETS,
    normalizeShaderFill,
} from '../modules/image-fx.js';
import {
    normalizeFrameAutoLayout,
    findEnclosingAutoLayoutFrame,
    getAutoLayoutChildren,
    applyFrameAutoLayout,
    reorderAutoLayoutChild,
    FRAME_HEADER_HEIGHT,
} from '../modules/auto-layout.js';
import {
    getBoardMoodtonePalettes,
    resolveTokenColor,
    bindItemColorToken,
    unbindItemColorToken,
    getTokenBindingLabel,
    syncBoundTokenColors,
} from '../modules/design-tokens.js';
import { searchFontsByVibe, FONT_VIBE_CATALOG } from '../modules/font-studio.js';
import {
    serializeWorkspaceToFolderFiles,
    deserializeFolderFilesToWorkspace,
} from '../modules/folder-sync.js';
import { runClassicCutout } from '../modules/bg-remove-local.js';

test('image-fx: blend modes & canvas composite op mapping', () => {
    assert.equal(BLEND_MODES.length, 16);
    assert.equal(normalizeBlendMode('MULTIPLY'), 'multiply');
    assert.equal(normalizeBlendMode('invalid-mode'), 'normal');
    assert.equal(mapBlendModeToCanvasOp('normal'), 'source-over');
    assert.equal(mapBlendModeToCanvasOp('screen'), 'screen');
});

test('image-fx: non-destructive defaults, LUTs, duotones, and .cube parser', () => {
    assert.equal(LUT_PRESETS.length, 12);
    assert.equal(DUOTONE_PRESETS.length, 10);
    assert.equal(hasActiveImageFx({}), false);
    assert.equal(hasActiveImageFx({ fx: { ...DEFAULT_IMAGE_FX } }), false);
    const fx = normalizeImageFx({ exposure: 3.0, blur: -4, lutPreset: 'cinema_slate' });
    assert.equal(fx.exposure, 2);
    assert.equal(fx.blur, 0);
    assert.equal(fx.lutPreset, 'cinema_slate');
    assert.equal(hasActiveImageFx({ fx }), true);

    // Build a minimal 2x2x2 .cube LUT
    const lines = ['TITLE "Test Cube"', 'LUT_3D_SIZE 2'];
    for (let b = 0; b <= 1; b++) {
        for (let g = 0; g <= 1; g++) {
            for (let r = 0; r <= 1; r++) {
                lines.push(`${r} ${g} ${b}`);
            }
        }
    }
    const parsed = parseCubeLut(lines.join('\n'), 'fallback.cube');
    assert.ok(parsed);
    assert.equal(parsed.name, 'Test Cube');
    assert.equal(parsed.size, 2);
    assert.ok(typeof parsed.dataB64 === 'string' && parsed.dataB64.length > 0);
});

test('image-fx: OKLab round-trip & Match Color stats', () => {
    const [L, A, B] = rgbToOklab(0.8, 0.4, 0.2);
    const [r, g, b] = oklabToRgb(L, A, B);
    assert.ok(Math.abs(r - 0.8) < 0.01);
    assert.ok(Math.abs(g - 0.4) < 0.01);
    assert.ok(Math.abs(b - 0.2) < 0.01);

    const rgba = new Uint8ClampedArray([
        200, 100, 50, 255,
        210, 110, 60, 255,
        190, 90, 40, 255,
        0, 0, 0, 0, // transparent pixel ignored
    ]);
    const stats = computeOklabStatsFromRgba(rgba, 2, 2);
    assert.ok(stats);
    assert.equal(stats.mean.length, 3);
    assert.equal(stats.std.length, 3);
});

test('image-fx: shape clipping mask SVG geometry & shader presets', () => {
    assert.equal(MASK_SHAPES.length, 8);
    assert.equal(normalizeMaskShape('star'), 'star');
    assert.equal(normalizeMaskShape('unknown'), 'rect');
    for (const shape of MASK_SHAPES) {
        const geom = buildSvgClipMaskGeometry(0, 0, 200, 120, shape, 24);
        assert.ok(geom.startsWith('<') && geom.endsWith('/>'), `Invalid SVG geometry for ${shape}: ${geom}`);
    }
    assert.equal(SHADER_PRESETS.length, 11);
    for (const preset of SHADER_PRESETS) {
        const norm = normalizeShaderFill({ ...preset, preset: preset.id });
        assert.ok(norm);
        assert.equal(norm.preset, preset.id);
    }
    assert.equal(normalizeShaderFill({ preset: 'nope' }), null);
});

test('auto-layout: horizontal, vertical, wrap, hug, and reorder', () => {
    const makeFrame = (mode = 'horizontal', width = 500) => ({
        id: 'fr1',
        type: 'frame',
        x: 100,
        y: 100,
        width,
        height: 220,
        autoLayout: normalizeFrameAutoLayout({ enabled: true, mode, gap: 16, padding: 20, align: 'start', hug: true }),
    });
    const makeChildren = () => [
        { id: 'c1', type: 'box', x: 130, y: 150, width: 100, height: 60 },
        { id: 'c2', type: 'box', x: 250, y: 150, width: 80, height: 80 },
        { id: 'c3', type: 'box', x: 350, y: 150, width: 120, height: 50 },
    ];

    // Horizontal + hug
    const fh = makeFrame('horizontal', 500);
    const ch = makeChildren();
    const itemsH = [fh, ...ch];
    assert.equal(findEnclosingAutoLayoutFrame(ch[0], itemsH)?.id, 'fr1');
    assert.equal(getAutoLayoutChildren(fh, itemsH).length, 3);
    assert.equal(applyFrameAutoLayout(fh, itemsH).changed, true);
    assert.equal(ch[0].x, 120);
    assert.equal(ch[1].x, 236);
    assert.equal(ch[2].x, 332);
    assert.equal(fh.width, 20 + 100 + 16 + 80 + 16 + 120 + 20);
    assert.equal(fh.height, FRAME_HEADER_HEIGHT + 20 + 80 + 20);

    // Reorder child 0 -> right (+1)
    assert.equal(reorderAutoLayoutChild(fh, ch[0], 1, itemsH).changed, true);
    assert.equal(ch[1].x, 120);
    assert.equal(ch[0].x, 216);

    // Vertical
    const fv = makeFrame('vertical', 500);
    const cv = makeChildren();
    const itemsV = [fv, ...cv];
    applyFrameAutoLayout(fv, itemsV);
    assert.equal(cv[0].y, 100 + FRAME_HEADER_HEIGHT + 20);
    assert.equal(cv[1].y, cv[0].y + 60 + 16);
    assert.equal(cv[2].y, cv[1].y + 80 + 16);

    // Wrap (wide enough initially to enclose all 3 centers, narrow enough to wrap c3 onto row 2)
    const fw = { ...makeFrame('wrap', 440), autoLayout: normalizeFrameAutoLayout({ enabled: true, mode: 'wrap', gap: 16, padding: 20, align: 'start', hug: true }) };
    const cw = [
        { id: 'c1', type: 'box', x: 130, y: 150, width: 140, height: 60 },
        { id: 'c2', type: 'box', x: 250, y: 150, width: 140, height: 80 },
        { id: 'c3', type: 'box', x: 380, y: 150, width: 140, height: 50 },
    ];
    applyFrameAutoLayout(fw, [fw, ...cw]);
    assert.ok(cw[2].y > cw[0].y, 'Wrap mode should wrap third box to next row');
});

test('design-tokens: bind, resolve, sync reactive Moodtone changes, and unbind', () => {
    const palette = { id: 'pal1', type: 'moodtone', title: 'Mineral', colors: ['#112233', '#D4A359', '#F4F1EA'] };
    const box = { id: 'b1', type: 'box', color: '#000000', shaderFill: normalizeShaderFill({ ...SHADER_PRESETS[0], preset: SHADER_PRESETS[0].id }) };
    const note = { id: 'n1', type: 'text', color: '#FFFFFF', bgColor: '#222222' };
    const items = [palette, box, note];

    const pals = getBoardMoodtonePalettes(items);
    assert.equal(pals.length, 1);
    assert.equal(pals[0].label, 'Mineral');

    assert.equal(bindItemColorToken(box, 'pal1', 1, 'color', items), '#D4A359');
    assert.equal(box.color, '#D4A359');
    assert.equal(getTokenBindingLabel(box.colorToken, items), 'S2');

    assert.equal(bindItemColorToken(box, 'pal1', 2, 'colorA', items), '#F4F1EA');
    assert.equal(bindItemColorToken(note, 'pal1', 0, 'bgColor', items), '#112233');
    assert.equal(resolveTokenColor(box.colorToken, items), '#D4A359');

    // Mutate palette swatch and verify reactive sync
    palette.colors[1] = '#AA4422';
    palette.colors[0] = '#090909';
    const updated = syncBoundTokenColors(items, 'pal1');
    assert.equal(updated, 2);
    assert.equal(box.color, '#AA4422');
    assert.equal(note.bgColor, '#090909');

    unbindItemColorToken(box, 'color');
    unbindItemColorToken(box, 'colorA');
    assert.equal(box.colorToken, undefined);
    assert.equal(box.shaderFill.colorTokens, undefined);
});

test('font-studio: vibe catalog search and custom fonts', () => {
    assert.ok(FONT_VIBE_CATALOG.length >= 60);
    const mono = searchFontsByVibe('', { vibe: 'mono' });
    assert.ok(mono.length >= 5);
    assert.ok(mono.every((f) => f.category === 'mono' || f.vibes.includes('mono')));

    const custom = searchFontsByVibe('brand', { vibe: 'custom', customFonts: [{ family: 'BrandSans' }] });
    assert.equal(custom.length, 1);
    assert.equal(custom[0].family, 'BrandSans');
    assert.equal(custom[0].isCustom, true);
});

test('folder-sync: plain-text JSON/JSONL workspace round-trip', () => {
    const sampleImgBytes = new Uint8Array([1, 2, 3, 4]);
    const imgBlob = new Blob([sampleImgBytes], { type: 'image/png' });
    const workspace = {
        projects: [
            {
                id: 'b1',
                type: 'moodinfinite',
                name: 'Hero Moodboard',
                data: {
                    items: [
                        { id: 'img1', type: 'image', imageId: 'im_1', x: 0, y: 0, width: 200, height: 150 },
                        { id: 'mt1', type: 'moodtone', title: 'Warm', colors: ['#121110', '#D4A359'] },
                    ],
                },
            },
        ],
        projectGroups: [{ id: 'g1', name: 'Campaign', color: '#D4A359' }],
        activeProjectId: 'b1',
        moodpromptsStore: { prompts: [], variables: [], customProviders: [] },
        customFonts: [{ family: 'MyFont', fileId: 'f_1' }],
        globalImageCache: { im_1: 'blob:im_1' },
        globalVideoCache: {},
        globalFileCache: {},
        getMediaBlobFn: (id) => (id === 'im_1' ? imgBlob : null),
    };
    const { textFiles, binaryFiles } = serializeWorkspaceToFolderFiles(workspace);
    assert.ok(textFiles.has('moodinfinite.project.json'));
    assert.ok(textFiles.has('tokens.json'));
    assert.ok(textFiles.has('moodprompts.json'));
    const jsonlKey = [...textFiles.keys()].find((k) => k.endsWith('.items.jsonl'));
    assert.ok(jsonlKey, 'Expected boards/*.items.jsonl file');
    assert.equal(binaryFiles.size, 1);

    const restored = deserializeFolderFilesToWorkspace({ textFiles, binaryFiles });
    assert.equal(restored.projects.length, 1);
    assert.equal(restored.projects[0].data.items.length, 2);
    assert.equal(restored.customFonts[0].family, 'MyFont');
    assert.ok(restored.media.images.im_1);
});

test('bg-remove-local: runClassicCutout removes solid outer border background', () => {
    const w = 12, h = 12;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = (y * w + x) * 4;
            const isCenter = x >= 4 && x <= 7 && y >= 4 && y <= 7;
            rgba[p] = isCenter ? 210 : 250;
            rgba[p + 1] = isCenter ? 40 : 250;
            rgba[p + 2] = isCenter ? 40 : 250;
            rgba[p + 3] = 255;
        }
    }
    const res = runClassicCutout(rgba, w, h);
    assert.ok(res && res.mask);
    assert.equal(res.maskW, w);
    assert.equal(res.maskH, h);
    assert.equal(res.mask[0], 0);
    assert.ok(res.mask[6 * w + 6] > 200);
});
