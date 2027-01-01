import test from 'node:test';
import assert from 'node:assert/strict';

import {
    getItemPorts,
    getGlobalPortPos,
    connectorPortDirection,
    connectorItemBounds,
    buildConnectorRoute,
} from '../modules/canvas-core.js';

function segmentHitsInterior(a, b, box) {
    const x0 = box.x + 1;
    const x1 = box.x + box.width - 1;
    const y0 = box.y + 1;
    const y1 = box.y + box.height - 1;
    if (Math.abs(a.y - b.y) < 0.1) {
        const y = a.y;
        if (y <= y0 || y >= y1) return false;
        const lo = Math.min(a.x, b.x);
        const hi = Math.max(a.x, b.x);
        return hi > x0 && lo < x1;
    }
    if (Math.abs(a.x - b.x) < 0.1) {
        const x = a.x;
        if (x <= x0 || x >= x1) return false;
        const lo = Math.min(a.y, b.y);
        const hi = Math.max(a.y, b.y);
        return hi > y0 && lo < y1;
    }
    return false;
}

function assertNoInteriorIntersection(route, box, label) {
    for (let i = 1; i < route.length; i++) {
        assert.equal(
            segmentHitsInterior(route[i - 1], route[i], box),
            false,
            `${label}: segment ${JSON.stringify(route[i - 1])} -> ${JSON.stringify(route[i])} intersects ${JSON.stringify(box)}`
        );
    }
}

test('getItemPorts keeps visual side positions and outward normals when flipped', () => {
    const flipStates = [
        { scaleX: 1, scaleY: 1, name: 'normal' },
        { scaleX: -1, scaleY: 1, name: 'flipH' },
        { scaleX: 1, scaleY: -1, name: 'flipV' },
        { scaleX: -1, scaleY: -1, name: 'flipHV' },
    ];
    const rotations = [0, Math.PI / 6]; // 0° and 30°
    const types = ['box', 'image', 'text'];

    for (const type of types) {
        for (const rot of rotations) {
            for (const fs of flipStates) {
                const item = {
                    id: `${type}-${fs.name}-${rot}`,
                    type,
                    x: 200,
                    y: 120,
                    width: 160,
                    height: 100,
                    text: type === 'text' ? 'Note' : '',
                    fontSize: 16,
                    rotation: rot,
                    scaleX: fs.scaleX,
                    scaleY: fs.scaleY,
                };
                const ports = getItemPorts(item);
                const bySide = Object.fromEntries(ports.map((p) => [p.side, p]));
                const cx = (bySide.left.x + bySide.right.x) / 2;
                const cy = (bySide.top.y + bySide.bottom.y) / 2;

                if (rot === 0) {
                    assert.ok(bySide.left.x < bySide.right.x, `${type} ${fs.name}: left must remain left of right`);
                    assert.ok(bySide.top.y < bySide.bottom.y, `${type} ${fs.name}: top must remain above bottom`);
                }

                for (const side of ['left', 'right', 'top', 'bottom']) {
                    const p = bySide[side];
                    const dir = connectorPortDirection(side, item, null);
                    const dot = (p.x - cx) * dir.x + (p.y - cy) * dir.y;
                    assert.ok(dot > 0, `${type} ${fs.name} rot=${rot} side=${side}: expected outward normal (dot=${dot})`);
                }
            }
        }
    }
});

test('buildConnectorRoute produces clean non-intersecting routes after horizontal and vertical flips', () => {
    const a = { id: 'a', type: 'box', x: 360, y: 200, width: 120, height: 80, rotation: 0, scaleX: -1, scaleY: -1 };
    const b = { id: 'b', type: 'box', x: 100, y: 200, width: 120, height: 80, rotation: 0, scaleX: 1, scaleY: 1 };
    const c = { id: 'c', type: 'box', x: 360, y: 40, width: 120, height: 80, rotation: 0, scaleX: 1, scaleY: 1 };

    const aLeft = getGlobalPortPos(a, 'left', null);
    const bRight = getGlobalPortPos(b, 'right', null);
    assert.equal(aLeft.x, a.x);
    const routeH = buildConnectorRoute(
        aLeft,
        connectorPortDirection('left', a, null),
        bRight,
        connectorPortDirection('right', b, null),
        a,
        b
    );
    assertNoInteriorIntersection(routeH, a, 'flipH A');
    assertNoInteriorIntersection(routeH, b, 'flipH B');

    const aTop = getGlobalPortPos(a, 'top', null);
    const cBottom = getGlobalPortPos(c, 'bottom', null);
    assert.equal(aTop.y, a.y);
    const routeV = buildConnectorRoute(
        aTop,
        connectorPortDirection('top', a, null),
        cBottom,
        connectorPortDirection('bottom', c, null),
        a,
        c
    );
    assertNoInteriorIntersection(routeV, a, 'flipV A');
    assertNoInteriorIntersection(routeV, c, 'flipV C');
});

test('group children preserve visual left/top ports and outward routes when parent group flips', () => {
    const child = { id: 'ch', type: 'box', x: 20, y: 10, width: 100, height: 60, rotation: 0, scaleX: 1, scaleY: 1 };
    const rotChild = { id: 'rch', type: 'box', x: 20, y: 10, width: 100, height: 60, rotation: Math.PI / 6, scaleX: 1, scaleY: 1 };

    for (const grpFlip of [
        { scaleX: -1, scaleY: 1, name: 'groupFlipH' },
        { scaleX: 1, scaleY: -1, name: 'groupFlipV' },
        { scaleX: -1, scaleY: -1, name: 'groupFlipHV' },
    ]) {
        const group = {
            id: 'grp',
            type: 'group',
            x: 300,
            y: 200,
            width: 240,
            height: 160,
            rotation: 0,
            scaleX: grpFlip.scaleX,
            scaleY: grpFlip.scaleY,
            items: [child],
        };
        const bounds = connectorItemBounds(child, group);
        const leftPort = getGlobalPortPos(child, 'left', group);
        const topPort = getGlobalPortPos(child, 'top', group);

        assert.ok(Math.abs(leftPort.x - bounds.x) < 1e-6, `${grpFlip.name}: expected leftPort.x=${leftPort.x} to match bounds.x=${bounds.x}`);
        assert.ok(Math.abs(topPort.y - bounds.y) < 1e-6, `${grpFlip.name}: expected topPort.y=${topPort.y} to match bounds.y=${bounds.y}`);
        assert.equal(leftPort.side, 'left');
        assert.equal(topPort.side, 'top');

        const externalLeft = { id: 'extL', type: 'box', x: bounds.x - 200, y: bounds.y, width: 80, height: 60, rotation: 0, scaleX: 1, scaleY: 1 };
        const extRight = getGlobalPortPos(externalLeft, 'right', null);
        const route = buildConnectorRoute(
            leftPort,
            connectorPortDirection('left', child, group),
            extRight,
            connectorPortDirection('right', externalLeft, null),
            bounds,
            externalLeft
        );
        assertNoInteriorIntersection(route, bounds, `${grpFlip.name} child`);
        assertNoInteriorIntersection(route, externalLeft, `${grpFlip.name} external`);

        // Rotated child inside flipped group maintains outward normal
        const rBounds = connectorItemBounds(rotChild, group);
        const rCx = rBounds.x + rBounds.width / 2;
        const rCy = rBounds.y + rBounds.height / 2;
        for (const side of ['left', 'right', 'top', 'bottom']) {
            const p = getGlobalPortPos(rotChild, side, group);
            const d = connectorPortDirection(side, rotChild, group);
            const dot = (p.x - rCx) * d.x + (p.y - rCy) * d.y;
            assert.ok(dot > 0, `${grpFlip.name} rotated child side=${side}: expected outward normal (dot=${dot})`);
        }
    }
});
