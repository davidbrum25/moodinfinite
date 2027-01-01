import test from 'node:test';
import assert from 'node:assert/strict';

import {
    isItemTransformable,
    isItemScalable,
    isItemRotatable,
    shouldShowTransformEdgeHandles,
    worldToFrameLocal,
    frameLocalToWorld,
    getTransformHandles,
    hitTestTransformGizmo,
    getTransformCursor,
} from '../modules/transform-gizmo.js';

function makeFrame(overrides = {}) {
    const width = overrides.width ?? 200;
    const height = overrides.height ?? 120;
    const left = overrides.left ?? -width / 2;
    const top = overrides.top ?? -height / 2;
    const right = overrides.right ?? left + width;
    const bottom = overrides.bottom ?? top + height;
    return {
        cx: overrides.cx ?? 300,
        cy: overrides.cy ?? 200,
        rot: overrides.rot ?? 0,
        left,
        top,
        right,
        bottom,
        width,
        height,
    };
}

test('isItemTransformable excludes pinned and non-transformable types', () => {
    const excluded = ['arrow', 'measure', 'stroke', 'reroute', 'connector', 'moodtone', 'genNode', 'textList'];
    for (const type of excluded) {
        assert.equal(isItemTransformable({ type, isPinned: false }), false, `expected ${type} not transformable`);
    }
    assert.equal(isItemTransformable({ type: 'box', isPinned: true }), false);
    assert.equal(isItemTransformable(null), false);

    const included = ['box', 'image', 'video', 'group', 'text', 'frame', 'comment', 'link'];
    for (const type of included) {
        assert.equal(isItemTransformable({ type, isPinned: false }), true, `expected ${type} transformable`);
    }
});

test('isItemScalable and isItemRotatable enforce per-type capability rules', () => {
    assert.equal(isItemScalable({ type: 'comment' }), false);
    assert.equal(isItemScalable({ type: 'link' }), false);
    assert.equal(isItemScalable({ type: 'textList' }), false);
    assert.equal(isItemScalable({ type: 'box' }), true);
    assert.equal(isItemScalable({ type: 'image' }), true);
    assert.equal(isItemScalable({ type: 'video' }), true);

    assert.equal(isItemRotatable({ type: 'video' }), false);
    assert.equal(isItemRotatable({ type: 'box' }), true);
    assert.equal(isItemRotatable({ type: 'image' }), true);
    assert.equal(isItemRotatable({ type: 'comment' }), true);
    assert.equal(isItemRotatable({ type: 'link' }), true);
    assert.equal(isItemRotatable({ type: 'textList' }), false);
});

test('shouldShowTransformEdgeHandles respects image crop mode and rotate mode', () => {
    const img = { type: 'image' };
    const box = { type: 'box' };

    assert.equal(shouldShowTransformEdgeHandles(img, null, false, null), false);
    assert.equal(shouldShowTransformEdgeHandles(img, 'scale', false, null), true);
    assert.equal(shouldShowTransformEdgeHandles(img, null, true, null), true);
    assert.equal(shouldShowTransformEdgeHandles(img, 'rotate', true, null), false);
    assert.equal(shouldShowTransformEdgeHandles(img, 'scale', true, img), false);

    assert.equal(shouldShowTransformEdgeHandles(box, null, false, null), true);
    assert.equal(shouldShowTransformEdgeHandles(box, 'scale', false, null), true);
    assert.equal(shouldShowTransformEdgeHandles(box, 'rotate', false, null), false);
    assert.equal(shouldShowTransformEdgeHandles({ type: 'comment' }, null, false, null), false);
    assert.equal(shouldShowTransformEdgeHandles({ type: 'link' }, null, false, null), false);
});

test('getTransformHandles builds expected corners, edges, rotate knobs, and uncluttering', () => {
    const frame = makeFrame({ width: 200, height: 120 });

    const boxHandles = getTransformHandles({ type: 'box' }, frame, 1);
    assert.equal(boxHandles.corners.length, 4);
    assert.equal(boxHandles.edges.length, 4);
    assert.equal(boxHandles.rotateTop?.handle, 'rotate-top');
    assert.equal(boxHandles.rotateZones.length, 4);
    assert.equal(boxHandles.legacyRotate, null);

    const rotHandles = getTransformHandles({ type: 'box' }, frame, 1, { activeGizmo: 'rotate' });
    assert.equal(rotHandles.corners.length, 0);
    assert.equal(rotHandles.edges.length, 0);
    assert.equal(rotHandles.rotateTop?.handle, 'rotate-top');
    assert.equal(rotHandles.legacyRotate?.handle, 'rotate-legacy');
    assert.equal(rotHandles.legacyRotate?.x, frame.right);
    assert.equal(rotHandles.legacyRotate?.y, frame.top - 20);

    const smallHandles = getTransformHandles({ type: 'box' }, makeFrame({ width: 32, height: 32 }), 1);
    assert.equal(smallHandles.corners.length, 4);
    assert.equal(smallHandles.edges.length, 0);

    const videoHandles = getTransformHandles({ type: 'video' }, frame, 1);
    assert.equal(videoHandles.corners.length, 4);
    assert.equal(videoHandles.edges.length, 4);
    assert.equal(videoHandles.rotateTop, null);
    assert.equal(videoHandles.rotateZones.length, 0);

    const commentHandles = getTransformHandles({ type: 'comment' }, frame, 1);
    assert.equal(commentHandles.corners.length, 0);
    assert.equal(commentHandles.edges.length, 0);
    assert.equal(commentHandles.rotateTop?.handle, 'rotate-top');

    const linkHandles = getTransformHandles({ type: 'link' }, frame, 1);
    assert.equal(linkHandles.corners.length, 0);
    assert.equal(linkHandles.edges.length, 0);
    assert.equal(linkHandles.rotateTop?.handle, 'rotate-top');
});

test('hitTestTransformGizmo supports rotated frames, touch radii, and handle priority', () => {
    const rot = Math.PI / 4; // 45 deg
    const frame = makeFrame({ cx: 400, cy: 300, width: 200, height: 120, rot });
    const box = { type: 'box' };

    const handles = getTransformHandles(box, frame, 1);
    const nwWorld = frameLocalToWorld({ x: frame.left, y: frame.top }, frame);
    const eWorld = frameLocalToWorld({ x: frame.right, y: 0 }, frame);
    const rotTopWorld = frameLocalToWorld({ x: handles.rotateTop.x, y: handles.rotateTop.y }, frame);

    const backLocal = worldToFrameLocal(nwWorld, frame);
    assert.ok(Math.abs(backLocal.x - frame.left) < 1e-6);
    assert.ok(Math.abs(backLocal.y - frame.top) < 1e-6);

    assert.equal(hitTestTransformGizmo(nwWorld, box, frame, 1)?.handle, 'nw');
    assert.equal(hitTestTransformGizmo(eWorld, box, frame, 1)?.handle, 'e');
    assert.equal(hitTestTransformGizmo(rotTopWorld, box, frame, 1)?.handle, 'rotate-top');

    // Touch hit radius (24px) catches offset where desktop (13px) misses
    const offsetPoint = frameLocalToWorld({ x: frame.right + 19, y: frame.bottom }, frame);
    assert.equal(hitTestTransformGizmo(offsetPoint, box, frame, 1, { isTouch: false })?.kind, 'rotate'); // exterior rotate zone
    const justOutsideTouchCorner = frameLocalToWorld({ x: frame.right + 19, y: frame.bottom }, frame);
    assert.equal(hitTestTransformGizmo(justOutsideTouchCorner, box, frame, 1, { isTouch: true })?.handle, 'se');

    const missDesktopCorner = frameLocalToWorld({ x: frame.right - 18, y: frame.bottom }, frame);
    assert.equal(hitTestTransformGizmo(missDesktopCorner, box, frame, 1, { isTouch: false }), null);
    assert.equal(hitTestTransformGizmo(missDesktopCorner, box, frame, 1, { isTouch: true })?.handle, 'se');

    // Exterior corner rotation zone strictly outside frame
    const extNe = frameLocalToWorld({ x: frame.right + 20, y: frame.top - 20 }, frame);
    const extHit = hitTestTransformGizmo(extNe, box, frame, 1, { isTouch: false });
    assert.equal(extHit?.kind, 'rotate');
    assert.equal(extHit?.handle, 'rotate-ne');

    // Legacy rotate hotspot takes priority in explicit rotate mode
    const rotFrame = makeFrame({ cx: 100, cy: 100, width: 120, height: 80, rot: 0 });
    const legacyWorld = frameLocalToWorld({ x: rotFrame.right, y: rotFrame.top - 20 }, rotFrame);
    assert.equal(hitTestTransformGizmo(legacyWorld, box, rotFrame, 1, { activeGizmo: 'rotate' })?.handle, 'rotate-legacy');

    // Priority: rotateTop > corner even on very compact frames
    const tinyFrame = makeFrame({ cx: 0, cy: 0, width: 20, height: 10, rot: 0 });
    const tinyHandles = getTransformHandles(box, tinyFrame, 1);
    const tinyRotWorld = frameLocalToWorld({ x: tinyHandles.rotateTop.x, y: tinyHandles.rotateTop.y }, tinyFrame);
    assert.equal(hitTestTransformGizmo(tinyRotWorld, box, tinyFrame, 1)?.handle, 'rotate-top');
});

test('getTransformCursor returns rotated SVG data URI cursors and caches quantized angles', () => {
    const c0 = getTransformCursor({ kind: 'scale', cursorAngleDeg: 0 }, 0, 1, 1);
    const cNear0 = getTransformCursor({ kind: 'scale', cursorAngleDeg: 0 }, (2 * Math.PI) / 180, 1, 1);
    const c45 = getTransformCursor({ kind: 'scale', cursorAngleDeg: 0 }, Math.PI / 4, 1, 1);
    const r0 = getTransformCursor({ kind: 'rotate', cursorAngleDeg: 0 }, 0, 1, 1);

    assert.match(c0, /^url\('data:image\/svg\+xml;utf8,/);
    assert.match(c0, /ns-resize$/);
    assert.equal(c0, cNear0);
    assert.notEqual(c0, c45);
    assert.match(c45, /nesw-resize$/);
    assert.match(r0, /^url\('data:image\/svg\+xml;utf8,/);
    assert.match(r0, /grab$/);
});
