/**
 * Standalone MoodFlow Picker (MoodFlow Connect v1 — Pull Mode)
 * Reads local Moodflow boards directly from IndexedDB (`moodinfinite_v2`)
 * and hands off images + metadata to `window.opener` via `postMessage`.
 */

import { openDb, getAllProjects, getMeta, getAllMediaMap } from './storage.js';
import {
    MOODFLOW_CONNECT_PROTOCOL,
    buildMoodflowConnectPayload,
    formatMoodflowDurationLabel,
    parseDurationSeconds,
    validateConnectorUrl,
} from './moodflow-connect.js';

const targetLabelEl = document.getElementById('picker-target-label');
const searchInput = document.getElementById('picker-search');
const includeSketchesInput = document.getElementById('picker-include-sketches');
const onlyImagesInput = document.getElementById('picker-only-images');
const statusEl = document.getElementById('picker-status');
const gridEl = document.getElementById('picker-grid');
const emptyEl = document.getElementById('picker-empty');
const fileInput = document.getElementById('picker-file-input');

const params = new URLSearchParams(window.location.search);
const rawOrigin = params.get('origin') || '';
const checkedOrigin = rawOrigin ? validateConnectorUrl(rawOrigin) : { ok: false };
const targetOrigin = checkedOrigin.ok ? checkedOrigin.origin : '';

if (targetOrigin && targetLabelEl) {
    targetLabelEl.textContent = `Sending selected board to ${targetOrigin}`;
}

let allBoards = [];
let imageMap = {};
let groupNameById = new Map();

function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

function getBoardFrameSrc(frame) {
    const raw = (frame && typeof frame.image === 'string' && frame.image.trim())
        || (frame && typeof frame.imageId === 'string' && frame.imageId.trim())
        || '';
    if (!raw) return '';
    if (Object.prototype.hasOwnProperty.call(imageMap, raw) && imageMap[raw]) {
        return imageMap[raw];
    }
    if (raw.startsWith('data:image/')) return raw;
    return '';
}

function deliverPayload(payload, triggerBtn) {
    if (!window.opener || !targetOrigin) {
        setStatus('No opener window detected. Launch this picker from your storyboard tool (e.g. BRUSAN or Estudio Ánimo).');
        if (triggerBtn) triggerBtn.disabled = false;
        return;
    }

    let closed = false;
    const onAck = (event) => {
        if (event.origin !== targetOrigin || event.source !== window.opener) return;
        const msg = event.data;
        if (msg && msg.type === 'moodflow:ack' && msg.protocol === MOODFLOW_CONNECT_PROTOCOL) {
            closed = true;
            window.removeEventListener('message', onAck);
            setStatus(`Sent ${payload.frames.length} frame(s). Closing…`);
            setTimeout(() => window.close(), 200);
        }
    };
    window.addEventListener('message', onAck);

    window.opener.postMessage(
        { type: 'moodflow:export', protocol: MOODFLOW_CONNECT_PROTOCOL, payload },
        targetOrigin
    );
    setStatus(`Delivered ${payload.frames.length} frame(s) to ${targetOrigin}.`);

    setTimeout(() => {
        window.removeEventListener('message', onAck);
        if (!closed && triggerBtn) triggerBtn.disabled = false;
    }, 1500);
}

function renderBoards() {
    if (!gridEl || !emptyEl) return;
    const q = String(searchInput?.value || '').trim().toLowerCase();
    const filtered = allBoards.filter((board) => {
        if (!q) return true;
        const gName = groupNameById.get(String(board.groupId || '')) || '';
        return (
            String(board.name || '').toLowerCase().includes(q) ||
            gName.toLowerCase().includes(q)
        );
    });

    gridEl.textContent = '';
    if (filtered.length === 0) {
        emptyEl.hidden = allBoards.length > 0;
        if (allBoards.length > 0) {
            setStatus(`No boards match "${q}".`);
        }
        return;
    }
    emptyEl.hidden = true;
    setStatus(`${filtered.length} Moodflow board(s) available on this browser.`);

    filtered.forEach((board) => {
        const frames = Array.isArray(board.data?.frames) ? board.data.frames : [];
        const totalSec = frames.reduce((s, f) => s + parseDurationSeconds(f?.meta?.duration), 0);
        const durLabel = formatMoodflowDurationLabel(totalSec);
        const withImg = frames.filter((f) => Boolean(getBoardFrameSrc(f)));
        const gName = groupNameById.get(String(board.groupId || '')) || '';

        const card = document.createElement('article');
        card.className = 'mf-picker-card';

        const thumbs = document.createElement('div');
        thumbs.className = 'mf-picker-thumbs';
        const previewItems = withImg.slice(0, 6);
        if (previewItems.length === 0) {
            const none = document.createElement('div');
            none.className = 'mf-picker-thumbs-empty';
            none.textContent = 'No frame images yet';
            thumbs.appendChild(none);
        } else {
            previewItems.forEach((fr) => {
                const img = document.createElement('img');
                img.src = getBoardFrameSrc(fr);
                img.alt = fr.title || 'Frame preview';
                img.loading = 'lazy';
                img.decoding = 'async';
                thumbs.appendChild(img);
            });
        }

        const head = document.createElement('div');
        head.className = 'mf-picker-card-head';
        if (gName) {
            const badge = document.createElement('span');
            badge.className = 'mf-picker-group-badge';
            badge.textContent = gName;
            head.appendChild(badge);
        }
        const h2 = document.createElement('h2');
        h2.textContent = board.name || 'Moodflow Storyboard';
        head.appendChild(h2);

        const hasTempBlob = frames.some((f) => typeof f?.image === 'string' && f.image.trim().startsWith('blob:'));
        const meta = document.createElement('p');
        meta.className = 'mf-picker-meta';
        meta.textContent = [
            `${frames.length} frame(s)`,
            `${withImg.length} with image`,
            durLabel || '',
            hasTempBlob ? 'some frames use old temporary links — re-attach in Moodinfinite' : '',
        ].filter(Boolean).join(' · ');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mf-picker-btn mf-picker-btn--primary';
        btn.textContent = 'Import storyboard';
        btn.disabled = onlyImagesInput?.checked && withImg.length === 0;
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            btn.textContent = 'Preparing frames…';
            setStatus(`Packaging "${board.name || 'Moodflow'}"…`);
            try {
                const payload = await buildMoodflowConnectPayload(board, {
                    imageMap,
                    groupName: gName,
                    includeSketches: includeSketchesInput?.checked !== false,
                    onlyWithImages: onlyImagesInput?.checked !== false,
                    sourceUrl: (window.location.hostname === 'moodinfinite.pages.dev' || window.location.hostname.endsWith('.moodinfinite.pages.dev'))
                        ? 'https://brusan.ar/moodinfinite/'
                        : new URL('./', window.location.href).toString(),
                });
                if (payload.frames.length === 0) {
                    setStatus('This board has no frames with images to import.');
                    btn.disabled = false;
                    btn.textContent = 'Import storyboard';
                    return;
                }
                deliverPayload(payload, btn);
            } catch (err) {
                setStatus(err instanceof Error ? err.message : 'Failed to prepare board.');
                btn.disabled = false;
                btn.textContent = 'Import storyboard';
            }
        });

        card.append(thumbs, head, meta, btn);
        gridEl.appendChild(card);
    });
}

async function importFromArchive(file) {
    if (!file || typeof window.JSZip !== 'function') {
        setStatus('Archive reader unavailable.');
        return;
    }
    setStatus(`Reading ${file.name}…`);
    try {
        const zip = await window.JSZip.loadAsync(file);
        const entries = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
        const bundleKey = entries.find((k) => k === 'bundle.json' || k.endsWith('/bundle.json'));
        const loadedBoards = [];
        const loadedImages = {};

        const readImageEntry = async (relPath) => {
            if (!relPath) return null;
            const norm = relPath.replace(/^\.?\//, '');
            const foundKey = entries.find((k) => k === norm || k.endsWith('/' + norm));
            if (!foundKey) return null;
            const blob = await zip.file(foundKey).async('blob');
            const ext = foundKey.split('.').pop()?.toLowerCase() || '';
            const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/webp';
            return await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(String(reader.result));
                reader.readAsDataURL(blob.type ? blob : new Blob([blob], { type: mime }));
            });
        };

        if (bundleKey) {
            const rootDir = bundleKey.slice(0, bundleKey.length - 'bundle.json'.length);
            const manifest = JSON.parse(await zip.file(bundleKey).async('string'));
            const imgManifest = manifest.media?.images || {};
            for (const [key, pathVal] of Object.entries(imgManifest)) {
                const dataUrl = await readImageEntry(rootDir + String(pathVal));
                if (dataUrl) loadedImages[key] = dataUrl;
            }
            for (const entry of manifest.boards || []) {
                if (!entry || entry.type !== 'storyflow') continue;
                const bPath = rootDir + (entry.path || `boards/${entry.id}/data.json`);
                const bKey = entries.find((k) => k === bPath || k.endsWith('/' + bPath));
                if (!bKey) continue;
                const data = JSON.parse(await zip.file(bKey).async('string'));
                loadedBoards.push({
                    id: String(entry.id || Math.random()),
                    name: String(entry.name || manifest.projectGroup?.name || manifest.group?.name || file.name),
                    groupId: 'archive',
                    type: 'storyflow',
                    data,
                });
                const bundleGroupName = manifest.projectGroup?.name || manifest.group?.name || '';
                if (bundleGroupName) {
                    groupNameById.set('archive', String(bundleGroupName));
                }
            }
        } else {
            const dataKey = entries.find((k) => k === 'data.json' || k.endsWith('/data.json'));
            if (!dataKey) throw new Error('No data.json or bundle.json found in archive.');
            const rootDir = dataKey.slice(0, dataKey.length - 'data.json'.length);
            const data = JSON.parse(await zip.file(dataKey).async('string'));
            if (data.globalImageCache && typeof data.globalImageCache === 'object') {
                for (const [k, v] of Object.entries(data.globalImageCache)) {
                    if (typeof v === 'string' && v.startsWith('data:image/')) {
                        loadedImages[k] = v;
                    } else if (typeof v === 'string') {
                        const dataUrl = await readImageEntry(rootDir + v);
                        if (dataUrl) loadedImages[k] = dataUrl;
                    }
                }
            }
            loadedBoards.push({
                id: 'archive_single',
                name: file.name.replace(/\.(mood|moodbundle|zip)$/i, ''),
                groupId: '',
                type: 'storyflow',
                data,
            });
        }

        if (loadedBoards.length === 0) {
            setStatus('No Moodflow storyboard found in this archive.');
            return;
        }
        imageMap = { ...imageMap, ...loadedImages };
        allBoards = [...loadedBoards, ...allBoards];
        renderBoards();
        setStatus(`Loaded ${loadedBoards.length} storyboard(s) from ${file.name}.`);
    } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Failed to open archive.');
    }
}

async function initPicker() {
    if (window.opener && targetOrigin) {
        window.opener.postMessage(
            { type: 'moodflow:picker-ready', protocol: MOODFLOW_CONNECT_PROTOCOL },
            targetOrigin
        );
    }

    try {
        await openDb();
        const [projects, groups, media] = await Promise.all([
            getAllProjects(),
            getMeta('project_groups').catch(() => []),
            getAllMediaMap('image').catch(() => ({})),
        ]);
        if (Array.isArray(groups)) {
            groups.forEach((g) => {
                if (g && g.id != null) {
                    groupNameById.set(String(g.id), String(g.name || ''));
                }
            });
        }
        imageMap = media || {};
        allBoards = (Array.isArray(projects) ? projects : []).filter(
            (p) => p && p.type === 'storyflow'
        );
    } catch {
        allBoards = [];
    }

    if (allBoards.length === 0) {
        setStatus('');
        if (emptyEl) emptyEl.hidden = false;
    } else {
        renderBoards();
    }
}

searchInput?.addEventListener('input', renderBoards);
onlyImagesInput?.addEventListener('change', renderBoards);
fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void importFromArchive(file);
    fileInput.value = '';
});

void initPicker();
