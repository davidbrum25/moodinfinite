import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildDist } from '../scripts/build.mjs';
import {
    normalizeSearchText,
    classifyOrientation,
    formatAspectLabel,
    parseAssetTimestamp,
    buildAssetLibraryIndex,
    filterAssetLibraryItems,
} from '../modules/asset-library-index.js';

test('normalizeSearchText strips accents, lowers case, and collapses whitespace', () => {
    assert.equal(normalizeSearchText('  Cámara   Árbol  ESCENA 01 '), 'camara arbol escena 01');
    assert.equal(normalizeSearchText(null), '');
});

test('classifyOrientation classifies landscape, portrait, square, and unknown', () => {
    assert.equal(classifyOrientation(1920, 1080), 'landscape');
    assert.equal(classifyOrientation(1080, 1920), 'portrait');
    assert.equal(classifyOrientation(1024, 1024), 'square');
    assert.equal(classifyOrientation(1000, 1050), 'square');
    assert.equal(classifyOrientation(0, 0), 'unknown');
    assert.equal(classifyOrientation(null, 500), 'unknown');
});

test('formatAspectLabel snaps common aspect ratios and falls back cleanly', () => {
    assert.equal(formatAspectLabel(1600, 900), '16:9');
    assert.equal(formatAspectLabel(900, 1600), '9:16');
    assert.equal(formatAspectLabel(1080, 1350), '4:5');
    assert.equal(formatAspectLabel(1000, 1000), '1:1');
    assert.equal(formatAspectLabel(2390, 1000), '2.39:1');
    assert.equal(formatAspectLabel(1234, 777), '1.59:1');
    assert.equal(formatAspectLabel(0, 100), '');
});

test('parseAssetTimestamp parses img_<ms>_ keys', () => {
    assert.equal(parseAssetTimestamp('img_1735430000123_abc'), 1735430000123);
    assert.equal(parseAssetTimestamp('legacy_key'), 0);
});

test('buildAssetLibraryIndex merges metadata across boards, prompts, gantt, and orphan session entries', () => {
    const cache = {
        img_1700000001000_board: 'blob:http://localhost/board-hero',
        img_1700000002000_grid: 'blob:http://localhost/grid-shot',
        img_1700000003000_nested: 'blob:http://localhost/nested-shot',
        img_1700000004000_flow: 'blob:http://localhost/flow-frame',
        img_1700000005000_prompt: 'blob:http://localhost/prompt-ref',
        img_1700000006000_gantt: 'blob:http://localhost/gantt-att',
        img_1700000007000_orphan: 'blob:http://localhost/orphan-img',
    };

    const projectGroups = [
        { id: 'grp_client', name: 'Cliente Ánimo', boardIds: ['b_canvas', 'b_flow'] },
    ];

    const projects = [
        {
            id: 'b_canvas',
            name: 'Moodboard Campaña',
            type: 'moodinfinite',
            data: { items: [] },
        },
        {
            id: 'b_flow',
            name: 'Storyboard Comercial',
            type: 'storyflow',
            data: {
                frames: [
                    {
                        id: 'f1',
                        title: 'Plano Detalle Café',
                        scene: 'Escena 2',
                        description: 'Cámara lenta sobre vapor',
                        image: 'img_1700000004000_flow',
                        meta: { camera: 'Dolly In', artist: 'David', status: 'approved', duration: '3s' },
                    },
                    {
                        id: 'f2',
                        title: 'Reuso Hero',
                        imageId: 'img_1700000001000_board',
                    },
                ],
            },
        },
        {
            id: 'b_gantt',
            name: 'Cronograma',
            type: 'moodgantt',
            data: {
                groups: [
                    {
                        name: 'Postproducción',
                        tasks: [
                            { name: 'Color Grading', attachment: 'img_1700000006000_gantt', assignee: 'Ana' },
                        ],
                    },
                ],
            },
        },
    ];

    const activeItems = [
        {
            type: 'image',
            imageId: 'img_1700000001000_board',
            caption: 'Hero Luz Cálida',
            originalWidth: 1600,
            originalHeight: 900,
            genMeta: { prompt: 'warm golden hour studio', model: 'Flux Pro', loras: ['cinematic_v2'] },
        },
        {
            type: 'grid',
            caption: 'Grilla Texturas',
            cells: {
                '0,0': { imageId: 'img_1700000002000_grid', img: { naturalWidth: 900, naturalHeight: 1600 } },
            },
        },
        {
            type: 'group',
            items: [
                {
                    type: 'image',
                    imageId: 'img_1700000003000_nested',
                    title: 'Objeto Agrupado',
                    width: 1000,
                    height: 1000,
                },
            ],
        },
    ];

    const moodpromptsStore = {
        prompts: [
            {
                id: 'p1',
                title: 'Estudio Minimalista',
                prompt: 'concrete pedestal shadows',
                platform: 'midjourney',
                tags: ['arquitectura', 'luz'],
                projectGroupId: 'grp_client',
                image1Id: 'img_1700000005000_prompt',
                image2: 'blob:http://localhost/flow-frame',
            },
        ],
    };

    const { entries, sourceCounts, scopeCounts } = buildAssetLibraryIndex({
        globalImageCache: cache,
        projects,
        activeProjectId: 'b_canvas',
        activeItems,
        projectGroups,
        moodpromptsStore,
    });

    assert.equal(entries.length, 7);
    assert.equal(sourceCounts.all, 7);
    assert.equal(sourceCounts.moodinfinite, 3);
    assert.equal(sourceCounts.storyflow, 2);
    assert.equal(sourceCounts.moodprompts, 2);
    assert.equal(sourceCounts.moodgantt, 1);
    assert.equal(sourceCounts.session, 1);
    assert.equal(sourceCounts.ai, 1);

    assert.equal(scopeCounts.all, 7);
    assert.equal(scopeCounts['project:grp_client'], 5);
    assert.equal(scopeCounts.b_canvas, 3);
    assert.equal(scopeCounts.b_flow, 2);
    assert.equal(scopeCounts.moodprompts, 2);

    const hero = entries.find((e) => e.cacheKey === 'img_1700000001000_board');
    assert.ok(hero);
    assert.deepEqual(hero.sources, ['moodinfinite', 'storyflow']);
    assert.equal(hero.hasGenMeta, true);
    assert.equal(hero.orientation, 'landscape');
    assert.equal(hero.aspectLabel, '16:9');
    assert.ok(hero.searchText.includes('flux pro'));
    assert.ok(hero.searchText.includes('calida'));
    assert.ok(hero.searchText.includes('reuso hero'));

    const flow = entries.find((e) => e.cacheKey === 'img_1700000004000_flow');
    assert.ok(flow);
    assert.deepEqual(flow.sources, ['storyflow', 'moodprompts']);
    assert.ok(flow.searchText.includes('camara lenta'));
    assert.ok(flow.searchText.includes('arquitectura'));

    // Filter tests
    assert.equal(filterAssetLibraryItems(entries, { query: 'calida flux' }).length, 1);
    assert.equal(filterAssetLibraryItems(entries, { query: 'camara dolly' }).length, 1);
    assert.equal(filterAssetLibraryItems(entries, { source: 'ai' }).length, 1);
    assert.equal(filterAssetLibraryItems(entries, { source: 'storyflow' }).length, 2);
    assert.equal(filterAssetLibraryItems(entries, { scope: 'project:grp_client' }).length, 5);
    assert.equal(filterAssetLibraryItems(entries, { scope: 'b_canvas' }).length, 3);
    assert.equal(filterAssetLibraryItems(entries, { scope: 'moodprompts' }).length, 2);
    assert.equal(filterAssetLibraryItems(entries, { orientation: 'landscape' }).length, 1);
    assert.equal(filterAssetLibraryItems(entries, { orientation: 'portrait' }).length, 1);
    assert.equal(filterAssetLibraryItems(entries, { orientation: 'square' }).length, 1);

    const byNewest = filterAssetLibraryItems(entries, { sort: 'newest' });
    assert.equal(byNewest[0].cacheKey, 'img_1700000007000_orphan');

    const byOldest = filterAssetLibraryItems(entries, { sort: 'oldest' });
    assert.equal(byOldest[0].cacheKey, 'img_1700000001000_board');

    const byName = filterAssetLibraryItems(entries, { scope: 'b_canvas', sort: 'name' });
    assert.deepEqual(
        byName.map((e) => e.primaryLabel),
        ['Grilla Texturas', 'Hero Luz Cálida', 'Objeto Agrupado']
    );
});

test('buildDist stamps identical 8-char hex buildHash across HTML and ES module imports', () => {
    const res = buildDist();
    assert.match(res.buildHash, /^[0-9a-f]{8}$/);

    const indexHtml = fs.readFileSync(path.join(res.distDir, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes(`styles/modals.css?v=${res.buildHash}`));
    assert.ok(indexHtml.includes(`modules/app-boot.js?v=${res.buildHash}`));
    assert.ok(indexHtml.includes(`cloud.js?v=${res.buildHash}`));

    const pickerHtml = fs.readFileSync(path.join(res.distDir, 'picker.html'), 'utf8');
    assert.ok(pickerHtml.includes(`./styles/picker.css?v=${res.buildHash}`));
    assert.ok(pickerHtml.includes(`./modules/moodflow-picker.js?v=${res.buildHash}`));

    const projectsJs = fs.readFileSync(path.join(res.distDir, 'modules', 'projects.js'), 'utf8');
    assert.ok(projectsJs.includes(`./asset-library-index.js?v=${res.buildHash}`));
    assert.ok(projectsJs.includes(`./i18n.js?v=${res.buildHash}`));
});
