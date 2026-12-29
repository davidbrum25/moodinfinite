import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    MOODFLOW_CONNECT_PROTOCOL,
    buildAddConnectorUrl,
    buildMoodflowConnectPayload,
    composeMoodflowCaption,
    formatMoodflowDurationLabel,
    parseAddConnectorParam,
    parseDurationSeconds,
    validateConnectorUrl,
} from '../modules/moodflow-connect.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('validateConnectorUrl enforces https or localhost http only', () => {
    assert.equal(validateConnectorUrl('https://brusan.ar/admin/storyboards/').ok, true);
    assert.equal(validateConnectorUrl('http://127.0.0.1:8788/admin/storyboards/').ok, true);
    assert.equal(validateConnectorUrl('http://localhost:4321/studio-admin/storyboards/').ok, true);
    assert.equal(validateConnectorUrl('http://evil.example.com/hook').ok, false);
    assert.equal(validateConnectorUrl('javascript:alert(1)').ok, false);
    assert.equal(validateConnectorUrl('data:text/html,hi').ok, false);
    assert.equal(validateConnectorUrl('not-a-url').ok, false);
});

test('add_connector URL codec round-trips safely and strips authHeader', () => {
    const installUrl = buildAddConnectorUrl('https://brusan.ar/moodinfinite/', {
        name: 'BRUSAN Storyboards',
        url: 'https://brusan.ar/admin/storyboards/',
        type: 'window',
        includeSketches: true,
        authHeader: 'Bearer should-not-leak',
    });
    const parsedUrl = new URL(installUrl);
    assert.equal(parsedUrl.origin + parsedUrl.pathname, 'https://brusan.ar/moodinfinite/');
    const param = parsedUrl.searchParams.get('add_connector');
    assert.ok(param);

    const decoded = parseAddConnectorParam(param);
    assert.ok(decoded);
    assert.equal(decoded.name, 'BRUSAN Storyboards');
    assert.equal(decoded.url, 'https://brusan.ar/admin/storyboards/');
    assert.equal(decoded.type, 'window');
    assert.equal(decoded.includeSketches, true);
    assert.equal(decoded.authHeader, '');

    // Reject javascript: in encoded payload
    const bad = Buffer.from(JSON.stringify({ name: 'Bad', url: 'javascript:alert(1)', type: 'window' })).toString('base64url');
    assert.equal(parseAddConnectorParam(bad), null);
});

test('duration parsing, formatting, caption composition, and payload assembly', async () => {
    assert.equal(parseDurationSeconds('3.5s'), 3.5);
    assert.equal(parseDurationSeconds('1m 15s'), 75);
    assert.equal(formatMoodflowDurationLabel(0), '');
    assert.equal(formatMoodflowDurationLabel(30), '30s');
    assert.equal(formatMoodflowDurationLabel(60), '1 min');
    assert.equal(formatMoodflowDurationLabel(75), '1m 15s');

    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';
    const board = {
        id: 'mf_1',
        name: 'Campaña Verano',
        type: 'storyflow',
        data: {
            frames: [
                {
                    id: 'f1',
                    title: 'Plano 1',
                    scene: 'Escena 1',
                    description: 'Apertura general',
                    image: 'img_1',
                    meta: { duration: '4s', camera: 'Wide', audio: 'SFX mar' },
                },
                {
                    id: 'f2',
                    title: 'Sin imagen',
                    description: 'Ignorar si onlyWithImages=true',
                    image: null,
                    meta: { duration: '6s' },
                },
                {
                    id: 'f3',
                    title: 'Plano 2',
                    description: 'Cierre',
                    image: tinyPng,
                    meta: { duration: '5s' },
                },
            ],
        },
    };

    const caption = composeMoodflowCaption(board.data.frames[0]);
    assert.ok(caption.includes('Escena 1 · Plano 1'));
    assert.ok(caption.includes('Apertura general'));
    assert.ok(caption.includes('Cám: Wide'));

    const payload = await buildMoodflowConnectPayload(board, {
        imageMap: { img_1: tinyPng },
        groupName: 'Cliente X',
        onlyWithImages: true,
    });
    assert.equal(payload.protocol, MOODFLOW_CONNECT_PROTOCOL);
    assert.equal(payload.board.name, 'Campaña Verano');
    assert.equal(payload.board.groupName, 'Cliente X');
    assert.equal(payload.board.totalDurationSec, 15);
    assert.equal(payload.board.durationLabel, '15s');
    assert.equal(payload.frames.length, 2);
    assert.equal(payload.frames[0].filename, '01_plano-1.png');
    assert.equal(payload.frames[1].filename, '02_plano-2.png');
    assert.ok(payload.frames[0].blob instanceof Blob);
});

test('server.js serves /picker.html with COOP unsafe-none and noindex', async () => {
    const port = '41749';
    const child = spawn('node', ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: port },
        stdio: 'ignore',
    });
    try {
        let ready = false;
        for (let i = 0; i < 40; i += 1) {
            try {
                const r = await fetch(`http://127.0.0.1:${port}/picker.html`);
                if (r.ok) {
                    assert.equal(r.headers.get('cross-origin-opener-policy'), 'unsafe-none');
                    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
                    const html = await r.text();
                    assert.ok(html.includes('MoodFlow Picker'));
                    assert.ok(!html.includes('href="./"'), 'picker.html must not use relative href="./" for Open Moodinfinite');
                    const canonicalMatches = html.match(/href="https:\/\/brusan\.ar\/moodinfinite\/"/g) || [];
                    assert.equal(canonicalMatches.length, 2, 'both Open Moodinfinite buttons must point to https://brusan.ar/moodinfinite/');
                    ready = true;
                    break;
                }
            } catch {
                // retry
            }
            await new Promise((r) => setTimeout(r, 100));
        }
        assert.equal(ready, true, 'server.js must serve /picker.html');
    } finally {
        child.kill('SIGTERM');
    }
});
