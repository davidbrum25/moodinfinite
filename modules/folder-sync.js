// Layer 3 (Rank R34): Local Project Folder Sync (Plain-Text Diffable JSON/JSONL via File System Access API)
// Pure serializeWorkspaceToFolderFiles / deserializeFolderFilesToWorkspace work directly in Node unit tests.

import { state, normalizeProjectGroup, normalizeMoodpromptsStore, callHook } from './state.js';
import {
    storageReplacer,
    getMediaBlob,
    getFileBlob,
    getFileMeta,
    registerImageBlob,
    registerFileBlob,
    markBoardDirty,
    scheduleAutoSave,
    saveToBrowser,
} from './storage.js';
import { HistoryManager } from './history.js';
import { showToast } from './ui-modals.js';
import { t } from './i18n.js';
import { getBoardMoodtonePalettes } from './design-tokens.js';

const FOLDER_SCHEMA_VERSION = 1;
let _linkedDirHandle = null;
let _linkedFolderName = '';
let _folderListenersBound = false;

export function isFolderSyncSupported() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export function getLinkedFolderName() {
    return _linkedFolderName;
}

export function unlinkProjectFolder() {
    _linkedDirHandle = null;
    _linkedFolderName = '';
    _syncFolderMenuLabel();
}

function _slug(raw, fallback = 'board') {
    const s = String(raw || '').toLowerCase().normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    return s || fallback;
}

function _extFromMime(mime, fallback = 'bin') {
    const m = String(mime || '').toLowerCase();
    if (m.includes('png')) return 'png';
    if (m.includes('webp')) return 'webp';
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
    if (m.includes('gif')) return 'gif';
    if (m.includes('svg')) return 'svg';
    if (m.includes('mp4')) return 'mp4';
    if (m.includes('webm')) return 'webm';
    if (m.includes('pdf')) return 'pdf';
    if (m.includes('ogg')) return 'ogg';
    if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
    if (m.includes('wav')) return 'wav';
    if (m.includes('woff2')) return 'woff2';
    if (m.includes('woff')) return 'woff';
    if (m.includes('ttf')) return 'ttf';
    if (m.includes('otf')) return 'otf';
    return fallback;
}

function _mimeFromExt(ext) {
    const e = String(ext || '').toLowerCase();
    const map = {
        png: 'image/png',
        webp: 'image/webp',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        svg: 'image/svg+xml',
        mp4: 'video/mp4',
        webm: 'video/webm',
        pdf: 'application/pdf',
        ogg: 'audio/ogg',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        woff2: 'font/woff2',
        woff: 'font/woff',
        ttf: 'font/ttf',
        otf: 'font/otf',
    };
    return map[e] || 'application/octet-stream';
}

function _jsonClone(val) {
    return JSON.parse(JSON.stringify(val, storageReplacer));
}

/**
 * Pure serializer producing plain-text diffable project files + binary assets map.
 * Layout:
 *   moodinfinite.project.json
 *   tokens.json
 *   moodprompts.json
 *   boards/<NN>_<slug>_<id>.json
 *   boards/<NN>_<slug>_<id>.items.jsonl
 *   assets/<kind>/<id>.<ext>
 */
export function serializeWorkspaceToFolderFiles({
    projects = state.projects,
    projectGroups = state.projectGroups,
    activeProjectId = state.activeProjectId,
    moodpromptsStore = state.moodpromptsStore,
    customFonts = state.customFonts,
    globalImageCache = state.globalImageCache,
    globalVideoCache = state.globalVideoCache,
    globalFileCache = state.globalFileCache,
    getMediaBlobFn = getMediaBlob,
    getFileBlobFn = getFileBlob,
    getFileMetaFn = getFileMeta,
} = {}) {
    const textFiles = new Map();
    const binaryFiles = new Map();
    const boardIndex = [];
    const tokensExport = { schemaVersion: FOLDER_SCHEMA_VERSION, palettes: [] };

    const safeProjects = Array.isArray(projects) ? projects.filter(Boolean) : [];
    const assetManifest = { images: {}, videos: {}, files: {} };

    safeProjects.forEach((proj, idx) => {
        const nn = String(idx + 1).padStart(2, '0');
        const slug = _slug(proj.name, proj.type || 'board');
        const safeId = _slug(String(proj.id || nn), nn);
        const base = `boards/${nn}_${slug}_${safeId}`;
        const metaPath = `${base}.json`;
        const itemsPath = `${base}.items.jsonl`;

        const cloned = _jsonClone(proj);
        const lines = [];

        if (proj.type === 'moodinfinite') {
            const items = Array.isArray(cloned.data?.items) ? cloned.data.items : [];
            items.forEach((it) => lines.push(JSON.stringify(it)));
            getBoardMoodtonePalettes(items).forEach((pal) => {
                tokensExport.palettes.push({
                    boardId: String(proj.id),
                    boardName: String(proj.name || ''),
                    ...pal,
                });
            });
            if (cloned.data && typeof cloned.data === 'object') {
                cloned.data = { ...cloned.data };
                delete cloned.data.items;
            }
        } else if (proj.type === 'storyflow') {
            const frames = Array.isArray(cloned.data?.frames) ? cloned.data.frames : [];
            frames.forEach((fr) => lines.push(JSON.stringify(fr)));
            if (cloned.data && typeof cloned.data === 'object') {
                cloned.data = { ...cloned.data };
                delete cloned.data.frames;
            }
        } else if (proj.type === 'moodgantt') {
            const groups = Array.isArray(cloned.data?.groups) ? cloned.data.groups : [];
            groups.forEach((g) => lines.push(JSON.stringify(g)));
            if (cloned.data && typeof cloned.data === 'object') {
                cloned.data = { ...cloned.data };
                delete cloned.data.groups;
            }
        }

        const boardMeta = {
            schemaVersion: FOLDER_SCHEMA_VERSION,
            itemsPath,
            itemCount: lines.length,
            project: cloned,
        };
        textFiles.set(metaPath, JSON.stringify(boardMeta, null, 2) + '\n');
        textFiles.set(itemsPath, lines.join('\n') + (lines.length > 0 ? '\n' : ''));
        boardIndex.push({
            id: String(proj.id),
            name: String(proj.name || 'Untitled'),
            type: String(proj.type || 'moodinfinite'),
            metaPath,
            itemsPath,
        });
    });

    // Collect binary media blobs (images, videos, files)
    const isBlobLike = (v) => v && typeof v === 'object' && (typeof Blob !== 'undefined' && v instanceof Blob || v instanceof Uint8Array || typeof v.arrayBuffer === 'function');

    Object.keys(globalImageCache || {}).forEach((id) => {
        const blob = typeof getMediaBlobFn === 'function' ? getMediaBlobFn(id) : null;
        if (!isBlobLike(blob)) return;
        const ext = _extFromMime(blob.type, 'webp');
        const rel = `assets/images/${encodeURIComponent(id)}.${ext}`;
        binaryFiles.set(rel, blob);
        assetManifest.images[id] = { path: rel, mime: blob.type || _mimeFromExt(ext) };
    });

    Object.keys(globalVideoCache || {}).forEach((id) => {
        const raw = globalVideoCache[id];
        if (!isBlobLike(raw)) return;
        const ext = _extFromMime(raw.type, 'mp4');
        const rel = `assets/videos/${encodeURIComponent(id)}.${ext}`;
        binaryFiles.set(rel, raw);
        assetManifest.videos[id] = { path: rel, mime: raw.type || _mimeFromExt(ext) };
    });

    Object.keys(globalFileCache || {}).forEach((id) => {
        const blob = typeof getFileBlobFn === 'function' ? getFileBlobFn(id) : null;
        if (!isBlobLike(blob)) return;
        const meta = typeof getFileMetaFn === 'function' ? getFileMetaFn(id) : null;
        const nameExt = meta?.name && /\.[a-z0-9]{1,8}$/i.test(meta.name)
            ? meta.name.split('.').pop().toLowerCase()
            : '';
        const ext = nameExt || _extFromMime(meta?.mime || blob.type, 'bin');
        const rel = `assets/files/${encodeURIComponent(id)}.${ext}`;
        binaryFiles.set(rel, blob);
        assetManifest.files[id] = {
            path: rel,
            name: meta?.name || `${id}.${ext}`,
            mime: meta?.mime || blob.type || _mimeFromExt(ext),
            size: meta?.size || blob.size || 0,
        };
    });

    const projectManifest = {
        schemaVersion: FOLDER_SCHEMA_VERSION,
        app: 'moodinfinite',
        updatedAt: new Date().toISOString(),
        activeProjectId: activeProjectId != null ? String(activeProjectId) : null,
        projectGroups: Array.isArray(projectGroups) ? projectGroups.map((g) => _jsonClone(g)) : [],
        customFonts: Array.isArray(customFonts) ? customFonts.map((f) => _jsonClone(f)) : [],
        boards: boardIndex,
        assets: assetManifest,
    };

    textFiles.set('moodinfinite.project.json', JSON.stringify(projectManifest, null, 2) + '\n');
    textFiles.set('tokens.json', JSON.stringify(tokensExport, null, 2) + '\n');
    textFiles.set('moodprompts.json', JSON.stringify(normalizeMoodpromptsStore(moodpromptsStore), null, 2) + '\n');

    return { textFiles, binaryFiles };
}

/** Pure deserializer rebuilding workspace data from read folder entries. */
export function deserializeFolderFilesToWorkspace({ textFiles = new Map(), binaryFiles = new Map() } = {}) {
    const manifestRaw = textFiles.get('moodinfinite.project.json');
    if (!manifestRaw) {
        throw new Error('Missing moodinfinite.project.json');
    }
    const manifest = JSON.parse(manifestRaw);
    if (!manifest || !Array.isArray(manifest.boards)) {
        throw new Error('Invalid project manifest');
    }

    const projects = [];
    for (const ref of manifest.boards) {
        const metaRaw = textFiles.get(ref.metaPath);
        if (!metaRaw) continue;
        const meta = JSON.parse(metaRaw);
        const proj = meta.project || {};
        const itemsRaw = textFiles.get(ref.itemsPath || meta.itemsPath || '') || '';
        const rows = itemsRaw
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => JSON.parse(l));

        proj.data = (proj.data && typeof proj.data === 'object') ? proj.data : {};
        if (proj.type === 'moodinfinite') {
            proj.data.items = rows;
        } else if (proj.type === 'storyflow') {
            proj.data.frames = rows;
        } else if (proj.type === 'moodgantt') {
            proj.data.groups = rows;
        }
        projects.push(proj);
    }

    const moodpromptsRaw = textFiles.get('moodprompts.json');
    const moodpromptsStore = moodpromptsRaw ? normalizeMoodpromptsStore(JSON.parse(moodpromptsRaw)) : null;
    const projectGroups = Array.isArray(manifest.projectGroups)
        ? manifest.projectGroups.map(normalizeProjectGroup)
        : [];
    const customFonts = Array.isArray(manifest.customFonts) ? manifest.customFonts : [];

    const media = { images: {}, videos: {}, files: {} };
    const assets = manifest.assets || {};
    for (const [id, info] of Object.entries(assets.images || {})) {
        const bin = binaryFiles.get(info.path);
        if (bin) media.images[id] = { data: bin, mime: info.mime || 'image/webp' };
    }
    for (const [id, info] of Object.entries(assets.videos || {})) {
        const bin = binaryFiles.get(info.path);
        if (bin) media.videos[id] = { data: bin, mime: info.mime || 'video/mp4' };
    }
    for (const [id, info] of Object.entries(assets.files || {})) {
        const bin = binaryFiles.get(info.path);
        if (bin) media.files[id] = { data: bin, name: info.name || id, mime: info.mime || 'application/octet-stream', size: info.size || 0 };
    }

    return {
        projects,
        projectGroups,
        activeProjectId: manifest.activeProjectId || (projects[0]?.id ?? null),
        moodpromptsStore,
        customFonts,
        media,
    };
}

async function _getOrCreateSubdir(rootHandle, relDir) {
    const parts = relDir.split('/').filter(Boolean);
    let cur = rootHandle;
    for (const p of parts) {
        cur = await cur.getDirectoryHandle(p, { create: true });
    }
    return cur;
}

async function _writeFileAt(rootHandle, relPath, content, { skipIfSameSize = false } = {}) {
    const parts = relPath.split('/').filter(Boolean);
    const filename = parts.pop();
    const dir = await _getOrCreateSubdir(rootHandle, parts.join('/'));
    const fh = await dir.getFileHandle(filename, { create: true });
    if (skipIfSameSize && content && typeof content.size === 'number') {
        try {
            const existing = await fh.getFile();
            if (existing.size === content.size) return;
        } catch (_) {}
    }
    const writable = await fh.createWritable();
    await writable.write(content);
    await writable.close();
}

async function _readFolderTree(dirHandle, prefix = '', textFiles = new Map(), binaryFiles = new Map()) {
    for await (const [name, handle] of dirHandle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
            if (name === '.git' || name === 'node_modules') continue;
            await _readFolderTree(handle, rel, textFiles, binaryFiles);
        } else if (handle.kind === 'file') {
            const file = await handle.getFile();
            if (/\.(json|jsonl|txt|md)$/i.test(name)) {
                textFiles.set(rel, await file.text());
            } else {
                binaryFiles.set(rel, file);
            }
        }
    }
    return { textFiles, binaryFiles };
}

function _syncFolderMenuLabel() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('save-folder-project-btn');
    if (!btn) return;
    const label = btn.querySelector('span');
    if (label) {
        label.textContent = _linkedFolderName
            ? t('saveFolderLinkedLabel', { name: _linkedFolderName })
            : t('saveFolderProjectLabel');
    }
}

export async function saveProjectToFolder({ pickNew = false } = {}) {
    if (!isFolderSyncSupported()) {
        showToast(t('folderSyncUnsupported'), 'error');
        return { ok: false, error: 'unsupported' };
    }
    try {
        callHook('syncActiveMoodboard');
        let handle = (!pickNew && _linkedDirHandle) ? _linkedDirHandle : null;
        if (!handle) {
            handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        }
        const { textFiles, binaryFiles } = serializeWorkspaceToFolderFiles();
        for (const [rel, txt] of textFiles.entries()) {
            await _writeFileAt(handle, rel, txt);
        }
        for (const [rel, blob] of binaryFiles.entries()) {
            await _writeFileAt(handle, rel, blob, { skipIfSameSize: true });
        }
        _linkedDirHandle = handle;
        _linkedFolderName = handle.name || 'folder';
        _syncFolderMenuLabel();
        showToast(t('folderSaveSuccess', { name: _linkedFolderName }));
        return { ok: true, name: _linkedFolderName };
    } catch (err) {
        if (err && err.name === 'AbortError') return { ok: false, aborted: true };
        showToast(t('folderSaveFailed'), 'error');
        return { ok: false, error: err?.message || 'write-failed' };
    }
}

export async function openProjectFromFolder() {
    if (!isFolderSyncSupported()) {
        showToast(t('folderSyncUnsupported'), 'error');
        return { ok: false, error: 'unsupported' };
    }
    try {
        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        const { textFiles, binaryFiles } = await _readFolderTree(handle);
        const parsed = deserializeFolderFilesToWorkspace({ textFiles, binaryFiles });
        if (!parsed.projects || parsed.projects.length === 0) {
            showToast(t('folderOpenEmpty'), 'error');
            return { ok: false, error: 'empty-folder' };
        }

        // Hydrate media into caches
        for (const [id, entry] of Object.entries(parsed.media.images || {})) {
            const blob = entry.data instanceof Blob ? entry.data : new Blob([entry.data], { type: entry.mime });
            registerImageBlob(id, blob);
        }
        for (const [id, entry] of Object.entries(parsed.media.videos || {})) {
            const blob = entry.data instanceof Blob ? entry.data : new Blob([entry.data], { type: entry.mime });
            state.globalVideoCache[id] = blob;
        }
        for (const [id, entry] of Object.entries(parsed.media.files || {})) {
            const blob = entry.data instanceof Blob ? entry.data : new Blob([entry.data], { type: entry.mime });
            registerFileBlob(id, blob, { name: entry.name, mime: entry.mime, size: entry.size || blob.size });
        }

        state.projectGroups = parsed.projectGroups;
        state.projects = parsed.projects;
        state.customFonts = parsed.customFonts;
        if (parsed.moodpromptsStore) {
            state.moodpromptsStore = parsed.moodpromptsStore;
        }
        parsed.projects.forEach((p) => markBoardDirty(p.id));
        HistoryManager.resetAll();

        _linkedDirHandle = handle;
        _linkedFolderName = handle.name || 'folder';
        _syncFolderMenuLabel();

        const targetId = parsed.projects.some((p) => String(p.id) === String(parsed.activeProjectId))
            ? parsed.activeProjectId
            : parsed.projects[0].id;
        callHook('hydrateCustomFonts');
        callHook('renderTabs');
        callHook('switchTab', targetId, { skipSync: true });
        await saveToBrowser();
        scheduleAutoSave();
        showToast(t('folderOpenSuccess', { name: _linkedFolderName }));
        return { ok: true, name: _linkedFolderName, boardCount: parsed.projects.length };
    } catch (err) {
        if (err && err.name === 'AbortError') return { ok: false, aborted: true };
        showToast(t('folderOpenFailed'), 'error');
        return { ok: false, error: err?.message || 'read-failed' };
    }
}

export function setupFolderSyncListeners() {
    if (_folderListenersBound || typeof document === 'undefined') return;
    _folderListenersBound = true;
    const openBtn = document.getElementById('open-folder-project-btn');
    const saveBtn = document.getElementById('save-folder-project-btn');
    if (openBtn) openBtn.addEventListener('click', () => { void openProjectFromFolder(); });
    if (saveBtn) saveBtn.addEventListener('click', () => { void saveProjectToFolder(); });
    _syncFolderMenuLabel();
}
