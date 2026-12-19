// Layer 3 (Rank R34) — Nolënor-Inspired Productivity & Collaboration Workflows
// Portals (W), Camera Bookmarks (Shift+B, 1–9), Named Local Snapshots (Y),
// Typed Tables (Shift+T), Offline PDF Cards (U), Local Voice Notes (Shift+R),
// and Anchored (x, y) Share Comments (Shift+K).

import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
    getActiveProject,
} from './state.js';
import {
    openModal,
    closeModal,
    showToast,
} from './ui-modals.js';
import {
    storageReplacer,
    serializeItems,
    restoreImages,
    registerFileBlob,
    getFileBlob,
    getFileObjectUrl,
    markBoardDirty,
    markMediaCacheDirty,
    markMetaDirty,
    scheduleAutoSave,
} from './storage.js';
import {
    HistoryManager,
    saveStateForUndo,
    serializeBoardForHistory,
} from './history.js';
import {
    nextProjectId,
    renderTabs,
    switchTab,
} from './projects.js';
import {
    computeTableDimensions,
    TABLE_STATUS_CYCLE,
    getNextTableStatus,
    _getTableCellRawValue,
    _setTableCellRawValue,
} from './canvas-widgets.js';
import {
    getCanvasViewSize,
    animateCameraTo,
    addItemToLayeredItems,
    requestUpdate,
    syncCanvasChrome,
    syncActiveMoodboard,
    updateLeftBarState,
    worldToScreen,
} from './canvas-core.js';

let _listenersBound = false;
let _pendingPortalPos = { x: 0, y: 0 };
let _pendingVoicePos = null;
let _editingTableItem = null;
let _draftTableCols = [];
let _draftTableRows = [];
let _pendingCommentWorldPos = { x: 0, y: 0 };

let _sharedAudio = null;
let _playingAudioItem = null;
let _mediaRecorder = null;
let _recordingStream = null;
let _recordingChunks = [];
let _recordingTimer = null;
let _recordingStartedAt = 0;
let _recordingAborted = false;

function _uid(prefix = 'id') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function _getCenterWorldPos() {
    const view = getCanvasViewSize(dom.canvas);
    const zoom = Math.max(0.1, Number(state.cameraZoom) || 1);
    const cx = view.width / 2 - (Number(state.cameraOffset?.x) || 0);
    const cy = view.height / 2 - (Number(state.cameraOffset?.y) || 0);
    return { x: cx, y: cy, zoom };
}

function _deterministicWaveform(seedStr = '', count = 18) {
    let h = 2166136261;
    for (let i = 0; i < seedStr.length; i++) {
        h ^= seedStr.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    const out = [];
    for (let i = 0; i < count; i++) {
        h ^= (h << 13);
        h ^= (h >>> 17);
        h ^= (h << 5);
        const val = 0.22 + ((Math.abs(h) % 75) / 100);
        out.push(Number(val.toFixed(2)));
    }
    return out;
}

function _formatShortDate(ts) {
    try {
        const d = new Date(ts || Date.now());
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
        return '';
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. Portals (Cross-board navigation + Breadcrumb)
// ═════════════════════════════════════════════════════════════════════════════

export function renderPortalBreadcrumb() {
    const bar = document.getElementById('portal-breadcrumb-bar');
    if (!bar) return;
    const trail = Array.isArray(state.portalTrail) ? state.portalTrail : [];
    const active = getActiveProject();
    if (!trail.length || !active || active.type !== 'moodinfinite' && active.type !== 'storyflow' && active.type !== 'moodgantt') {
        bar.hidden = true;
        bar.replaceChildren();
        return;
    }

    bar.hidden = false;
    bar.replaceChildren();

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'portal-breadcrumb-back';
    const backIcon = document.createElement('iconify-icon');
    backIcon.setAttribute('icon', 'lucide:arrow-left');
    backIcon.setAttribute('width', '13');
    backIcon.setAttribute('height', '13');
    backBtn.appendChild(backIcon);
    const backLabel = document.createElement('span');
    backLabel.textContent = t('portalBack') || 'Back';
    backBtn.appendChild(backLabel);
    backBtn.addEventListener('click', () => {
        if (!Array.isArray(state.portalTrail) || state.portalTrail.length === 0) return;
        let targetEntry = null;
        while (state.portalTrail.length > 0) {
            const candidate = state.portalTrail.pop();
            if (candidate && (state.projects || []).some((p) => p && String(p.id) === String(candidate.id))) {
                targetEntry = candidate;
                break;
            }
        }
        if (targetEntry) {
            switchTab(targetEntry.id);
        }
        renderPortalBreadcrumb();
    });
    bar.appendChild(backBtn);

    trail.forEach((crumb, idx) => {
        if (!crumb) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'portal-breadcrumb-crumb';
        btn.textContent = crumb.name || 'Board';
        btn.addEventListener('click', () => {
            const exists = (state.projects || []).some((p) => p && String(p.id) === String(crumb.id));
            state.portalTrail = state.portalTrail.slice(0, idx);
            if (exists) {
                switchTab(crumb.id);
            }
            renderPortalBreadcrumb();
        });
        bar.appendChild(btn);

        const sep = document.createElement('span');
        sep.className = 'portal-breadcrumb-sep';
        sep.textContent = '/';
        bar.appendChild(sep);
    });

    const curEl = document.createElement('span');
    curEl.className = 'portal-breadcrumb-current';
    curEl.textContent = active.name || 'Current';
    bar.appendChild(curEl);
}

export function openPortalPickerAt(worldPos = null) {
    if (isShareReadOnly()) return;
    const dialog = document.getElementById('portal-picker-dialog');
    const select = document.getElementById('portal-picker-board-select');
    const titleInput = document.getElementById('portal-picker-title-input');
    const newRow = document.getElementById('portal-picker-new-row');
    const newNameInput = document.getElementById('portal-picker-new-name');
    if (!dialog || !select) return;

    const pos = worldPos && Number.isFinite(worldPos.x) ? worldPos : _getCenterWorldPos();
    _pendingPortalPos = { x: pos.x, y: pos.y };

    const active = getActiveProject();
    select.replaceChildren();

    const otherBoards = (state.projects || []).filter((p) => p && (!active || String(p.id) !== String(active.id)));
    otherBoards.forEach((proj) => {
        const opt = document.createElement('option');
        opt.value = String(proj.id);
        const typeSuffix = proj.type === 'storyflow' ? ' (StoryFlow)' : proj.type === 'moodgantt' ? ' (MoodGantt)' : '';
        opt.textContent = `${proj.name || 'Untitled'}${typeSuffix}`;
        select.appendChild(opt);
    });

    if (active) {
        const selfOpt = document.createElement('option');
        selfOpt.value = String(active.id);
        selfOpt.textContent = `${active.name || 'Current board'} (${t('currentBoard') || 'Current'})`;
        select.appendChild(selfOpt);
    }

    const newOpt = document.createElement('option');
    newOpt.value = '__create_new_board__';
    newOpt.textContent = `+ ${t('portalCreateSubBoard') || 'Create new sub-board...'}`;
    select.appendChild(newOpt);

    if (otherBoards.length > 0) {
        select.value = String(otherBoards[0].id);
        if (newRow) newRow.hidden = true;
    } else {
        select.value = '__create_new_board__';
        if (newRow) newRow.hidden = false;
    }
    if (titleInput) titleInput.value = '';
    if (newNameInput) newNameInput.value = `Sub-board ${(state.projects?.length || 0) + 1}`;

    openModal(dialog, { initialFocus: titleInput || select });
}

export function openPortalItem(item) {
    if (!item || item.type !== 'portal') return false;
    const targetBoard = (state.projects || []).find((p) => p && String(p.id) === String(item.targetBoardId));
    if (!targetBoard) {
        showToast(t('portalTargetMissing') || 'Target board was closed or not found.', 'error');
        return false;
    }
    const cur = getActiveProject();
    if (cur && String(cur.id) !== String(targetBoard.id)) {
        if (!Array.isArray(state.portalTrail)) state.portalTrail = [];
        const last = state.portalTrail[state.portalTrail.length - 1];
        if (!last || String(last.id) !== String(cur.id)) {
            state.portalTrail.push({ id: cur.id, name: cur.name || 'Board' });
        }
        switchTab(targetBoard.id);
    } else {
        showToast(t('portalAlreadyHere') || 'Already on this board.');
    }
    renderPortalBreadcrumb();
    return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. Camera Bookmarks (Shift+B, 1–9 jump)
// ═════════════════════════════════════════════════════════════════════════════

function _getBoardBookmarks(proj = getActiveProject()) {
    if (!proj || !proj.data) return [];
    if (!Array.isArray(proj.data.bookmarks)) proj.data.bookmarks = [];
    return proj.data.bookmarks;
}

export function renderBookmarksPanel() {
    const panel = document.getElementById('bookmarks-panel');
    const list = document.getElementById('bookmarks-list');
    const addForm = document.getElementById('bookmark-add-form');
    if (!panel || !list) return;

    const proj = getActiveProject();
    const readOnly = isShareReadOnly();
    if (addForm) addForm.hidden = readOnly;

    list.replaceChildren();
    if (!proj || proj.type !== 'moodinfinite') {
        const empty = document.createElement('p');
        empty.className = 'productivity-empty';
        empty.textContent = t('bookmarksBoardOnly') || 'Available on Moodinfinite boards.';
        list.appendChild(empty);
        return;
    }

    const bookmarks = _getBoardBookmarks(proj);
    if (bookmarks.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'productivity-empty';
        empty.textContent = t('noBookmarksYet') || 'No camera bookmarks saved yet.';
        list.appendChild(empty);
        return;
    }

    bookmarks.forEach((bm, idx) => {
        if (!bm) return;
        const row = document.createElement('div');
        row.className = 'productivity-list-row';

        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'productivity-row-main';
        jumpBtn.addEventListener('click', () => jumpToCameraBookmark(bm.id));

        const idxBadge = document.createElement('kbd');
        idxBadge.className = 'productivity-key-badge';
        idxBadge.textContent = idx < 9 ? String(idx + 1) : '•';
        jumpBtn.appendChild(idxBadge);

        const copy = document.createElement('span');
        copy.className = 'productivity-row-title';
        copy.textContent = bm.name || `View ${idx + 1}`;
        jumpBtn.appendChild(copy);

        const meta = document.createElement('span');
        meta.className = 'productivity-row-meta';
        meta.textContent = `${Math.round((Number(bm.zoom) || 1) * 100)}%`;
        jumpBtn.appendChild(meta);
        row.appendChild(jumpBtn);

        if (!readOnly) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'productivity-row-del';
            delBtn.title = t('deleteBookmark') || 'Delete bookmark';
            delBtn.setAttribute('aria-label', t('deleteBookmark') || 'Delete bookmark');
            const ic = document.createElement('iconify-icon');
            ic.setAttribute('icon', 'lucide:trash-2');
            ic.setAttribute('width', '13');
            ic.setAttribute('height', '13');
            delBtn.appendChild(ic);
            delBtn.addEventListener('click', () => deleteCameraBookmark(bm.id));
            row.appendChild(delBtn);
        }

        list.appendChild(row);
    });
}

export function toggleBookmarksPanel(forceState = null) {
    const panel = document.getElementById('bookmarks-panel');
    const snapPanel = document.getElementById('snapshots-panel');
    if (!panel) return;
    const willOpen = typeof forceState === 'boolean' ? forceState : panel.hidden;
    if (willOpen && snapPanel) snapPanel.hidden = true;
    panel.hidden = !willOpen;
    if (willOpen) {
        renderBookmarksPanel();
        const input = document.getElementById('bookmark-name-input');
        if (input && !isShareReadOnly()) input.focus();
    }
}

export function addCameraBookmark(customName = '') {
    if (isShareReadOnly()) return null;
    const proj = getActiveProject();
    if (!proj || proj.type !== 'moodinfinite' || !proj.data) {
        showToast(t('bookmarksBoardOnly') || 'Open a Moodinfinite board to save bookmarks.', 'error');
        return null;
    }
    const bookmarks = _getBoardBookmarks(proj);
    const view = getCanvasViewSize(dom.canvas);
    const zoom = Number(state.cameraZoom) || 1;
    const offX = Number(state.cameraOffset?.x) || 0;
    const offY = Number(state.cameraOffset?.y) || 0;
    const cleanName = String(customName || '').trim() || `View ${bookmarks.length + 1}`;
    const entry = {
        id: _uid('bm'),
        name: cleanName.slice(0, 60),
        x: offX,
        y: offY,
        centerX: view.width / 2 - offX,
        centerY: view.height / 2 - offY,
        zoom,
        createdAt: Date.now(),
    };
    bookmarks.push(entry);
    markBoardDirty(proj.id);
    scheduleAutoSave();
    renderBookmarksPanel();
    showToast(`${t('bookmarkSaved') || 'Bookmark saved'}: ${entry.name}`);
    return entry;
}

export function jumpToCameraBookmark(indexOrId) {
    const proj = getActiveProject();
    if (!proj || proj.type !== 'moodinfinite') return false;
    const bookmarks = _getBoardBookmarks(proj);
    const bm = typeof indexOrId === 'number'
        ? bookmarks[indexOrId]
        : bookmarks.find((b) => b && String(b.id) === String(indexOrId));
    if (!bm) return false;
    const view = getCanvasViewSize(dom.canvas);
    const cx = Number.isFinite(Number(bm.centerX)) ? Number(bm.centerX) : (view.width / 2 - (Number(bm.x) || 0));
    const cy = Number.isFinite(Number(bm.centerY)) ? Number(bm.centerY) : (view.height / 2 - (Number(bm.y) || 0));
    animateCameraTo({ x: cx, y: cy }, Number(bm.zoom) || 1, { duration: 240, animate: true });
    showToast(bm.name || 'Bookmark');
    return true;
}

export function deleteCameraBookmark(id) {
    if (isShareReadOnly()) return false;
    const proj = getActiveProject();
    if (!proj || !proj.data || !Array.isArray(proj.data.bookmarks)) return false;
    const next = proj.data.bookmarks.filter((b) => b && String(b.id) !== String(id));
    if (next.length === proj.data.bookmarks.length) return false;
    proj.data.bookmarks = next;
    markBoardDirty(proj.id);
    scheduleAutoSave();
    renderBookmarksPanel();
    return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. Named Local Snapshots (Y) — Undoable Restore
// ═════════════════════════════════════════════════════════════════════════════

function _getBoardSnapshots(proj = getActiveProject()) {
    if (!proj || !proj.data) return [];
    if (!Array.isArray(proj.data.snapshots)) proj.data.snapshots = [];
    return proj.data.snapshots;
}

export function renderSnapshotsPanel() {
    const panel = document.getElementById('snapshots-panel');
    const list = document.getElementById('snapshots-list');
    if (!panel || !list) return;
    list.replaceChildren();
    const proj = getActiveProject();
    if (!proj || proj.type !== 'moodinfinite') {
        const empty = document.createElement('p');
        empty.className = 'productivity-empty';
        empty.textContent = t('snapshotsBoardOnly') || 'Available on Moodinfinite boards.';
        list.appendChild(empty);
        return;
    }

    const snapshots = _getBoardSnapshots(proj);
    if (snapshots.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'productivity-empty';
        empty.textContent = t('noSnapshotsYet') || 'No local snapshots yet.';
        list.appendChild(empty);
        return;
    }

    snapshots.slice().reverse().forEach((snap) => {
        if (!snap) return;
        const row = document.createElement('div');
        row.className = 'productivity-list-row';

        const info = document.createElement('div');
        info.className = 'productivity-row-main productivity-row-main--static';
        const titleEl = document.createElement('span');
        titleEl.className = 'productivity-row-title';
        titleEl.textContent = snap.name || 'Snapshot';
        info.appendChild(titleEl);
        const metaEl = document.createElement('span');
        metaEl.className = 'productivity-row-meta';
        metaEl.textContent = `${snap.itemCount ?? (snap.items?.length || 0)} · ${_formatShortDate(snap.createdAt)}`;
        info.appendChild(metaEl);
        row.appendChild(info);

        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'productivity-row-action';
        restoreBtn.textContent = t('restore') || 'Restore';
        restoreBtn.addEventListener('click', () => restoreBoardSnapshot(snap.id));
        row.appendChild(restoreBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'productivity-row-del';
        delBtn.title = t('deleteSnapshot') || 'Delete snapshot';
        delBtn.setAttribute('aria-label', t('deleteSnapshot') || 'Delete snapshot');
        const ic = document.createElement('iconify-icon');
        ic.setAttribute('icon', 'lucide:trash-2');
        ic.setAttribute('width', '13');
        ic.setAttribute('height', '13');
        delBtn.appendChild(ic);
        delBtn.addEventListener('click', () => deleteBoardSnapshot(snap.id));
        row.appendChild(delBtn);

        list.appendChild(row);
    });
}

export function toggleSnapshotsPanel(forceState = null) {
    if (isShareReadOnly()) {
        showToast(t('snapshotsEditorOnly') || 'Snapshots are only available while editing.');
        return;
    }
    const panel = document.getElementById('snapshots-panel');
    const bmPanel = document.getElementById('bookmarks-panel');
    if (!panel) return;
    const willOpen = typeof forceState === 'boolean' ? forceState : panel.hidden;
    if (willOpen && bmPanel) bmPanel.hidden = true;
    panel.hidden = !willOpen;
    if (willOpen) {
        renderSnapshotsPanel();
        const input = document.getElementById('snapshot-name-input');
        if (input) input.focus();
    }
}

export function createBoardSnapshot(customName = '') {
    if (isShareReadOnly()) return null;
    const proj = getActiveProject();
    if (!proj || proj.type !== 'moodinfinite' || !proj.data) return null;
    const snapshots = _getBoardSnapshots(proj);
    const serialized = JSON.parse(JSON.stringify(serializeItems(state.items), storageReplacer));
    const cleanName = String(customName || '').trim() || `Snapshot ${snapshots.length + 1}`;
    const snap = {
        id: _uid('snap'),
        name: cleanName.slice(0, 60),
        createdAt: Date.now(),
        itemCount: serialized.length,
        items: serialized,
        cameraOffset: { x: Number(state.cameraOffset?.x) || 0, y: Number(state.cameraOffset?.y) || 0 },
        cameraZoom: Number(state.cameraZoom) || 1,
    };
    snapshots.push(snap);
    if (snapshots.length > 12) {
        snapshots.splice(0, snapshots.length - 12);
    }
    markBoardDirty(proj.id);
    scheduleAutoSave();
    renderSnapshotsPanel();
    showToast(`${t('snapshotSaved') || 'Snapshot saved'}: ${snap.name}`);
    return snap;
}

export function restoreBoardSnapshot(id) {
    if (isShareReadOnly()) return false;
    const proj = getActiveProject();
    if (!proj || proj.type !== 'moodinfinite' || !proj.data) return false;
    const snapshots = _getBoardSnapshots(proj);
    const snap = snapshots.find((s) => s && String(s.id) === String(id));
    if (!snap) return false;

    // Ensure current board state is at top of Undo stack before restoring
    saveStateForUndo();

    const clonedItems = JSON.parse(JSON.stringify(Array.isArray(snap.items) ? snap.items : [], storageReplacer));
    restoreImages(clonedItems);
    state.items = clonedItems;
    proj.data.items = clonedItems;
    state.selectedItems = [];
    if (snap.cameraOffset && typeof snap.cameraOffset === 'object') {
        state.cameraOffset = {
            x: Number(snap.cameraOffset.x) || 0,
            y: Number(snap.cameraOffset.y) || 0,
        };
        proj.data.cameraOffset = { ...state.cameraOffset };
    }
    if (Number.isFinite(Number(snap.cameraZoom)) && Number(snap.cameraZoom) > 0) {
        state.cameraZoom = Number(snap.cameraZoom);
        proj.data.cameraZoom = state.cameraZoom;
    }

    syncActiveMoodboard();
    syncCanvasChrome();
    callHook('updateSelectionToolbar');
    updateLeftBarState();
    saveStateForUndo();
    requestUpdate();
    markBoardDirty(proj.id);
    scheduleAutoSave();
    showToast(`${t('snapshotRestored') || 'Snapshot restored'}: ${snap.name}`);
    return true;
}

export function deleteBoardSnapshot(id) {
    if (isShareReadOnly()) return false;
    const proj = getActiveProject();
    if (!proj || !proj.data || !Array.isArray(proj.data.snapshots)) return false;
    const next = proj.data.snapshots.filter((s) => s && String(s.id) !== String(id));
    if (next.length === proj.data.snapshots.length) return false;
    proj.data.snapshots = next;
    markBoardDirty(proj.id);
    scheduleAutoSave();
    renderSnapshotsPanel();
    return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. Lightweight Typed Table Card (Shift+T, double-click edit, status cycle)
// ═════════════════════════════════════════════════════════════════════════════

export function createDefaultTableAt(worldPos = null) {
    if (isShareReadOnly()) return null;
    const pos = worldPos && Number.isFinite(worldPos.x) ? worldPos : _getCenterWorldPos();
    const item = {
        id: _uid('tbl'),
        type: 'table',
        title: t('defaultTableTitle') || 'Project Table',
        x: Math.round(pos.x - 179),
        y: Math.round(pos.y - 98),
        columns: [
            { id: 'c1', name: t('tableColTask') || 'Item', type: 'text', width: 150 },
            { id: 'c2', name: t('tableColStatus') || 'Status', type: 'status', width: 112 },
            { id: 'c3', name: t('tableColCost') || 'Budget', type: 'number', width: 96 },
        ],
        rows: [
            { id: 'r1', cells: { c1: 'Concept frames', c2: 'Done', c3: 450 } },
            { id: 'r2', cells: { c1: 'Motion pass', c2: 'In progress', c3: 800 } },
            { id: 'r3', cells: { c1: 'Final color', c2: 'To do', c3: 350 } },
        ],
        showSum: true,
        color: state.accentColor,
        rotation: 0,
        isPinned: false,
        opacity: 1,
        scaleX: 1,
        scaleY: 1,
    };
    computeTableDimensions(item);
    addItemToLayeredItems(item);
    state.selectedItems = [item];
    callHook('updateSelectionToolbar');
    updateLeftBarState();
    saveStateForUndo();
    requestUpdate();
    return item;
}

export function cycleTableStatusCell(item, rowIndex, colIndex) {
    if (isShareReadOnly() || !item || item.type !== 'table') return false;
    const col = item.columns?.[colIndex];
    const row = item.rows?.[rowIndex];
    if (!col || col.type !== 'status' || !row) return false;
    const cur = _getTableCellRawValue(row, col, colIndex);
    const next = getNextTableStatus(cur);
    _setTableCellRawValue(row, col, colIndex, next);
    item._isDirty = true;
    delete item._cachedBox;
    saveStateForUndo();
    requestUpdate();
    return true;
}

function _renderTableEditorGrid() {
    const gridWrap = document.getElementById('table-editor-grid-wrap');
    if (!gridWrap) return;
    gridWrap.replaceChildren();

    const table = document.createElement('table');
    table.className = 'table-editor-table';

    const thead = document.createElement('thead');
    const hdrRow = document.createElement('tr');
    _draftTableCols.forEach((col, cIdx) => {
        const th = document.createElement('th');
        const colCtrl = document.createElement('div');
        colCtrl.className = 'table-editor-col-hdr';

        const nameInp = document.createElement('input');
        nameInp.type = 'text';
        nameInp.className = 'table-editor-col-name';
        nameInp.value = col.name || '';
        nameInp.maxLength = 40;
        nameInp.setAttribute('aria-label', t('tableColNameAria', { index: cIdx + 1 }));
        nameInp.addEventListener('input', () => { col.name = nameInp.value; });
        colCtrl.appendChild(nameInp);

        const typeSel = document.createElement('select');
        typeSel.className = 'table-editor-col-type';
        typeSel.setAttribute('aria-label', t('tableColTypeAria', { index: cIdx + 1 }));
        [
            { value: 'text', label: 'Text' },
            { value: 'status', label: 'Status' },
            { value: 'number', label: 'Number' },
        ].forEach((optDef) => {
            const opt = document.createElement('option');
            opt.value = optDef.value;
            opt.textContent = optDef.label;
            typeSel.appendChild(opt);
        });
        typeSel.value = col.type || 'text';
        typeSel.addEventListener('change', () => {
            col.type = typeSel.value;
            _renderTableEditorGrid();
        });
        colCtrl.appendChild(typeSel);

        if (_draftTableCols.length > 1) {
            const rmCol = document.createElement('button');
            rmCol.type = 'button';
            rmCol.className = 'table-editor-mini-del';
            rmCol.textContent = '×';
            rmCol.title = t('tableRemoveCol');
            rmCol.addEventListener('click', () => {
                _draftTableCols.splice(cIdx, 1);
                _renderTableEditorGrid();
            });
            colCtrl.appendChild(rmCol);
        }

        th.appendChild(colCtrl);
        hdrRow.appendChild(th);
    });
    const actTh = document.createElement('th');
    actTh.className = 'table-editor-row-act-hdr';
    hdrRow.appendChild(actTh);
    thead.appendChild(hdrRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    _draftTableRows.forEach((row, rIdx) => {
        const tr = document.createElement('tr');
        _draftTableCols.forEach((col, cIdx) => {
            const td = document.createElement('td');
            const curVal = _getTableCellRawValue(row, col, cIdx);
            if (col.type === 'status') {
                const sel = document.createElement('select');
                sel.className = 'table-editor-cell-input';
                TABLE_STATUS_CYCLE.forEach((st) => {
                    const o = document.createElement('option');
                    o.value = st;
                    o.textContent = st;
                    sel.appendChild(o);
                });
                if (curVal && !TABLE_STATUS_CYCLE.some((s) => s.toLowerCase() === String(curVal).toLowerCase())) {
                    const extra = document.createElement('option');
                    extra.value = String(curVal);
                    extra.textContent = String(curVal);
                    sel.appendChild(extra);
                }
                const match = TABLE_STATUS_CYCLE.find((s) => s.toLowerCase() === String(curVal || '').toLowerCase());
                sel.value = match || String(curVal || TABLE_STATUS_CYCLE[0]);
                sel.addEventListener('change', () => _setTableCellRawValue(row, col, cIdx, sel.value));
                td.appendChild(sel);
            } else {
                const inp = document.createElement('input');
                inp.type = col.type === 'number' ? 'number' : 'text';
                inp.step = 'any';
                inp.className = 'table-editor-cell-input';
                inp.value = curVal == null ? '' : String(curVal);
                inp.addEventListener('input', () => {
                    const val = col.type === 'number' && inp.value !== '' ? Number(inp.value) : inp.value;
                    _setTableCellRawValue(row, col, cIdx, val);
                });
                td.appendChild(inp);
            }
            tr.appendChild(td);
        });

        const delTd = document.createElement('td');
        const rmRow = document.createElement('button');
        rmRow.type = 'button';
        rmRow.className = 'table-editor-mini-del';
        rmRow.textContent = '×';
        rmRow.title = t('tableRemoveRow');
        rmRow.addEventListener('click', () => {
            _draftTableRows.splice(rIdx, 1);
            _renderTableEditorGrid();
        });
        delTd.appendChild(rmRow);
        tr.appendChild(delTd);
        tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    gridWrap.appendChild(table);
}

export function openTableEditor(item) {
    if (isShareReadOnly() || !item || item.type !== 'table') return;
    const dialog = document.getElementById('table-editor-dialog');
    const titleInp = document.getElementById('table-editor-title');
    const sumChk = document.getElementById('table-editor-show-sum');
    if (!dialog) return;

    _editingTableItem = item;
    computeTableDimensions(item);
    _draftTableCols = item.columns.map((c) => ({ ...c }));
    _draftTableRows = item.rows.map((r, i) => ({
        id: r.id || `r_${i}`,
        cells: r.cells && typeof r.cells === 'object' ? { ...r.cells } : {},
    }));

    if (titleInp) titleInp.value = item.title || 'Project Table';
    if (sumChk) sumChk.checked = item.showSum !== false;
    _renderTableEditorGrid();
    openModal(dialog, { initialFocus: titleInp });
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. Offline PDF Cards (U / drop .pdf) & Blob Viewer
// ═════════════════════════════════════════════════════════════════════════════

export function importPdfFiles(files, worldPos = null) {
    if (isShareReadOnly()) return [];
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return [];
    const base = worldPos && Number.isFinite(worldPos.x) ? worldPos : _getCenterWorldPos();
    const created = [];

    list.forEach((file, idx) => {
        const fileId = _uid('pdf_file');
        registerFileBlob(fileId, file, {
            name: file.name || 'Document.pdf',
            mime: 'application/pdf',
            size: Number(file.size) || 0,
        });
        markMediaCacheDirty('file');
        const cleanTitle = String(file.name || 'Document.pdf').replace(/\.pdf$/i, '') || 'Document';
        const item = {
            id: _uid('pdf'),
            type: 'pdf',
            fileId,
            fileName: file.name || 'Document.pdf',
            fileSize: Number(file.size) || 0,
            title: cleanTitle.slice(0, 80),
            x: Math.round(base.x - 130 + idx * 24),
            y: Math.round(base.y - 55 + idx * 24),
            width: 260,
            height: 110,
            color: state.accentColor,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
        };
        addItemToLayeredItems(item);
        created.push(item);
    });

    if (created.length > 0) {
        state.selectedItems = [created[created.length - 1]];
        callHook('updateSelectionToolbar');
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
    }
    return created;
}

export async function openPdfViewer(item) {
    if (!item || item.type !== 'pdf') return false;
    const dialog = document.getElementById('pdf-viewer-dialog');
    const frame = document.getElementById('pdf-viewer-frame');
    const titleEl = document.getElementById('pdf-viewer-title');
    const dlLink = document.getElementById('pdf-viewer-download');
    if (!dialog || !frame) return false;

    let url = item.fileId ? getFileObjectUrl(item.fileId) : '';
    if (!url && item.fileId) {
        const blob = getFileBlob(item.fileId);
        if (blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            url = URL.createObjectURL(blob);
        }
    }
    if (!url) {
        showToast(t('pdfMissingBlob') || 'PDF file data not found locally.', 'error');
        return false;
    }

    if (titleEl) titleEl.textContent = item.fileName || item.title || 'PDF';
    frame.src = url;
    if (dlLink) {
        dlLink.href = url;
        dlLink.download = item.fileName || 'document.pdf';
    }
    openModal(dialog, {
        onCancel: () => {
            frame.src = 'about:blank';
        },
    });
    return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. Local Voice Notes (Shift+R / drop audio/*) + Playback
// ═════════════════════════════════════════════════════════════════════════════

function _readAudioDuration(blob) {
    return new Promise((resolve) => {
        if (!blob || typeof Audio === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
            resolve(0);
            return;
        }
        const url = URL.createObjectURL(blob);
        const audio = new Audio();
        let done = false;
        const finish = (secs) => {
            if (done) return;
            done = true;
            try { URL.revokeObjectURL(url); } catch (_) {}
            resolve(Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0);
        };
        const timer = setTimeout(() => finish(0), 1200);
        audio.onloadedmetadata = () => {
            clearTimeout(timer);
            finish(audio.duration);
        };
        audio.onerror = () => {
            clearTimeout(timer);
            finish(0);
        };
        audio.src = url;
    });
}

export function stopActiveAudioPlayback() {
    if (_sharedAudio) {
        try {
            _sharedAudio.pause();
            _sharedAudio.currentTime = 0;
        } catch (_) {}
    }
    if (_playingAudioItem) {
        _playingAudioItem._isPlaying = false;
        _playingAudioItem._playProgress = 0;
        _playingAudioItem = null;
        requestUpdate();
    }
}

export async function importAudioFiles(files, worldPos = null, durationOverride = null) {
    if (isShareReadOnly()) return [];
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return [];
    const base = worldPos && Number.isFinite(worldPos.x) ? worldPos : _getCenterWorldPos();
    const created = [];

    for (let idx = 0; idx < list.length; idx++) {
        const file = list[idx];
        const fileId = _uid('aud_file');
        const mime = file.type || 'audio/webm';
        registerFileBlob(fileId, file, {
            name: file.name || 'voice-note.webm',
            mime,
            size: Number(file.size) || 0,
        });
        markMediaCacheDirty('file');
        const measured = durationOverride != null ? durationOverride : await _readAudioDuration(file);
        const cleanTitle = String(file.name || 'Voice Note').replace(/\.[^.]+$/, '') || 'Voice Note';
        const item = {
            id: _uid('aud'),
            type: 'audio',
            fileId,
            fileName: file.name || 'voice-note.webm',
            fileSize: Number(file.size) || 0,
            title: cleanTitle.slice(0, 80),
            durationSec: measured,
            waveform: _deterministicWaveform(fileId + cleanTitle, 18),
            x: Math.round(base.x - 135 + idx * 24),
            y: Math.round(base.y - 46 + idx * 24),
            width: 270,
            height: 92,
            color: state.accentColor,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
        };
        addItemToLayeredItems(item);
        created.push(item);
    }

    if (created.length > 0) {
        state.selectedItems = [created[created.length - 1]];
        callHook('updateSelectionToolbar');
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
    }
    return created;
}

export function toggleAudioPlayback(item) {
    if (!item || item.type !== 'audio') return false;
    if (_playingAudioItem === item && item._isPlaying) {
        stopActiveAudioPlayback();
        return true;
    }
    stopActiveAudioPlayback();
    const url = item.fileId ? getFileObjectUrl(item.fileId) : '';
    if (!url || typeof Audio === 'undefined') {
        showToast(t('audioMissingBlob') || 'Audio file data unavailable.', 'error');
        return false;
    }
    if (!_sharedAudio) {
        _sharedAudio = new Audio();
        _sharedAudio.addEventListener('timeupdate', () => {
            if (_playingAudioItem && Number.isFinite(_sharedAudio.duration) && _sharedAudio.duration > 0) {
                _playingAudioItem._playProgress = Math.min(1, _sharedAudio.currentTime / _sharedAudio.duration);
                requestUpdate();
            }
        });
        _sharedAudio.addEventListener('ended', () => {
            stopActiveAudioPlayback();
        });
        _sharedAudio.addEventListener('error', () => {
            stopActiveAudioPlayback();
        });
    }
    _playingAudioItem = item;
    item._isPlaying = true;
    item._playProgress = 0;
    _sharedAudio.src = url;
    _sharedAudio.play().catch(() => {
        // Fallback when synthetic audio blob cannot decode in headless browser
        item._isPlaying = false;
        requestUpdate();
    });
    requestUpdate();
    return true;
}

class VoiceLogoParticleVisualizer {
    constructor() {
        this._particles = this._buildParticles();
        this._rafId = 0;
        this._running = false;
        this._recording = false;
        this._audioCtx = null;
        this._source = null;
        this._analyser = null;
        this._timeData = null;
        this._freqData = null;
        this._energy = 0;
        this._smoothEnergy = 0;
        this._scale = 1;
        this._testEnergyOverride = null;
        this._lastHudUpdateAt = 0;
        this._startAt = 0;
    }

    _buildParticles() {
        const particles = [];
        const total = 360;
        const coreCount = 270;
        const tilt = -0.17;
        const cosTilt = Math.cos(tilt);
        const sinTilt = Math.sin(tilt);
        const dt = 0.0025;

        const lemniscate = (t) => {
            const s = Math.sin(t);
            const c = Math.cos(t);
            const d = 1 + s * s;
            return { x: c / d, y: (1.16 * s * c) / d };
        };

        // Deterministic PRNG so cloud shape is balanced across renders
        let seed = 133742;
        const rand = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };

        for (let i = 0; i < total; i++) {
            const isHalo = i >= coreCount;
            const uIdx = isHalo ? (i - coreCount) / (total - coreCount) : i / coreCount;
            const t = (uIdx * Math.PI * 2) + (rand() - 0.5) * 0.04;
            const p0 = lemniscate(t);
            const p1 = lemniscate(t + dt);
            const dx = p1.x - p0.x;
            const dy = p1.y - p0.y;
            const len = Math.hypot(dx, dy) || 1;
            const tx = dx / len;
            const ty = dy / len;
            const nx0 = -ty;
            const ny0 = tx;

            // Subtle crossover gap matching the Moodinfinite ∞ ribbon under-pass
            const isUnderCross = Math.abs(p0.x) < 0.14 && Math.sin(t) < 0;
            let ribbonOffset;
            if (!isHalo) {
                const bell = ((rand() + rand()) * 0.5 - 0.5) * 2;
                ribbonOffset = bell * 0.145;
            } else {
                const side = rand() < 0.5 ? -1 : 1;
                ribbonOffset = side * (0.16 + rand() * 0.24);
            }

            const jitterT = (rand() - 0.5) * 0.035;
            const rawX = p0.x + nx0 * ribbonOffset + tx * jitterT;
            const rawY = p0.y + ny0 * ribbonOffset + ty * jitterT;

            const bx = rawX * cosTilt - rawY * sinTilt;
            const by = rawX * sinTilt + rawY * cosTilt;
            const nx = nx0 * cosTilt - ny0 * sinTilt;
            const ny = nx0 * sinTilt + ny0 * cosTilt;
            const rLen = Math.hypot(bx, by) || 1;

            particles.push({
                bx,
                by,
                nx,
                ny,
                rx: bx / rLen,
                ry: by / rLen,
                isHalo,
                underAlpha: isUnderCross ? 0.26 : 1,
                phase: rand() * Math.PI * 2,
                speed: 0.7 + rand() * 1.15,
                baseRadius: isHalo ? (1.05 + rand() * 1.15) : (1.55 + rand() * 1.65),
                freqBin: 2 + Math.floor((Math.abs(Math.cos(t)) * 0.65 + rand() * 0.35) * 44),
            });
        }
        return particles;
    }

    attachStream(stream) {
        this.detachStream();
        if (typeof window === 'undefined' || !stream) return;
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        try {
            const ctx = new AudioCtx();
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.72;
            const source = ctx.createMediaStreamSource(stream);
            source.connect(analyser);
            this._audioCtx = ctx;
            this._analyser = analyser;
            this._source = source;
            this._timeData = new Uint8Array(analyser.fftSize);
            this._freqData = new Uint8Array(analyser.frequencyBinCount);
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
                ctx.resume().catch(() => {});
            }
        } catch (_) {
            this.detachStream();
        }
    }

    detachStream() {
        if (this._source) {
            try { this._source.disconnect(); } catch (_) {}
        }
        if (this._analyser) {
            try { this._analyser.disconnect(); } catch (_) {}
        }
        if (this._audioCtx && typeof this._audioCtx.close === 'function') {
            try { this._audioCtx.close(); } catch (_) {}
        }
        this._source = null;
        this._analyser = null;
        this._audioCtx = null;
        this._timeData = null;
        this._freqData = null;
        this._recording = false;
    }

    setRecording(active) {
        this._recording = Boolean(active);
    }

    setTestEnergy(val) {
        if (val == null || !Number.isFinite(Number(val))) {
            this._testEnergyOverride = null;
        } else {
            this._testEnergyOverride = Math.max(0, Math.min(1, Number(val)));
        }
    }

    start() {
        if (this._running) {
            this.renderFrame();
            return;
        }
        this._running = true;
        this._startAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.renderFrame();
        const tick = () => {
            if (!this._running) return;
            this.renderFrame();
            if (typeof requestAnimationFrame === 'function') {
                this._rafId = requestAnimationFrame(tick);
            }
        };
        if (typeof requestAnimationFrame === 'function') {
            this._rafId = requestAnimationFrame(tick);
        }
    }

    stop() {
        this._running = false;
        if (this._rafId && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this._rafId);
        }
        this._rafId = 0;
        this._energy = 0;
        this._smoothEnergy = 0;
        this._scale = 1;
        this._testEnergyOverride = null;
    }

    _sampleEnergy() {
        if (this._testEnergyOverride != null) {
            return this._testEnergyOverride;
        }
        if (this._analyser && this._timeData && this._freqData) {
            this._analyser.getByteTimeDomainData(this._timeData);
            this._analyser.getByteFrequencyData(this._freqData);
            let sumSq = 0;
            const n = this._timeData.length || 1;
            for (let i = 0; i < n; i++) {
                const norm = (this._timeData[i] - 128) / 128;
                sumSq += norm * norm;
            }
            const rms = Math.sqrt(sumSq / n);
            return Math.max(0, Math.min(1, (rms - 0.012) * 5.8));
        }
        return 0;
    }

    _getBandEnergy(p, smoothEnergy, nowSec) {
        if (this._testEnergyOverride != null) {
            return Math.max(0, Math.min(1, smoothEnergy * (0.65 + 0.35 * Math.sin(nowSec * 9 + p.freqBin * 0.4))));
        }
        if (this._freqData && p.freqBin < this._freqData.length) {
            return this._freqData[p.freqBin] / 255;
        }
        return 0;
    }

    renderFrame() {
        if (typeof document === 'undefined') return;
        const canvas = document.getElementById('voice-visualizer-canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return;

        const w = canvas.clientWidth || Number(canvas.getAttribute('width')) || 440;
        const h = canvas.clientHeight || Number(canvas.getAttribute('height')) || 210;
        const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
        const targetW = Math.max(1, Math.round(w * dpr));
        const targetH = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const nowSec = (nowMs - this._startAt) / 1000;
        const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        const targetEnergy = this._sampleEnergy();
        this._energy = targetEnergy;
        const rate = targetEnergy > this._smoothEnergy ? 0.42 : 0.14;
        this._smoothEnergy += (targetEnergy - this._smoothEnergy) * rate;
        const energy = this._smoothEnergy;

        const breathe = reducedMotion ? 1 : (1 + Math.sin(nowSec * 1.45) * 0.025);
        const scale = breathe + energy * (reducedMotion ? 0.18 : 0.34);
        this._scale = scale;

        const cx = w * 0.5;
        const cy = h * 0.45;
        const baseSpan = Math.min(w * 0.31, h * 0.43);

        // Ambient center glow reacting to voice loudness
        const glowRadius = baseSpan * (1.1 + scale * 0.45);
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, glowRadius);
        const glowAlpha = Math.min(0.32, (this._recording ? 0.1 : 0.05) + energy * 0.24);
        grad.addColorStop(0, `rgba(212, 163, 89, ${glowAlpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(201, 90, 64, ${(glowAlpha * 0.35).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(14, 13, 12, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        const particles = this._particles;
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            const band = this._getBandEnergy(p, energy, nowSec);
            let ox = 0;
            let oy = 0;
            if (!reducedMotion) {
                const driftAmp = p.isHalo ? 2.4 : 1.1;
                const driftX = Math.sin(nowSec * (0.9 * p.speed) + p.phase) * driftAmp;
                const driftY = Math.cos(nowSec * (0.8 * p.speed) + p.phase * 1.3) * driftAmp;
                const tremorAmp = (p.isHalo ? 10 : 6) * energy + band * (p.isHalo ? 13 : 7);
                const radialBurst = band * energy * (p.isHalo ? 20 : 8);
                ox = driftX
                    + p.nx * Math.sin(nowSec * (12 + p.speed * 7) + p.phase) * tremorAmp
                    + p.rx * radialBurst;
                oy = driftY
                    + p.ny * Math.cos(nowSec * (11 + p.speed * 6.5) + p.phase * 1.41) * tremorAmp
                    + p.ry * radialBurst;
            }

            const px = cx + p.bx * baseSpan * scale + ox;
            const py = cy + p.by * baseSpan * scale + oy;
            const radius = p.baseRadius * (1 + energy * 0.55 + band * 0.45);

            // Mineral palette shift: #D4A359 gold -> #F4F1EA cream -> ember coral accent on loud speech
            const hot = Math.min(1, energy * 0.75 + band * 0.55);
            const r = Math.round(212 + (this._recording ? 36 : 32) * hot);
            const g = Math.round(163 + (this._recording && band > 0.55 ? -28 * (band - 0.55) : 78 * hot));
            const b = Math.round(89 + (this._recording && band > 0.55 ? 25 : 145 * hot));
            const baseAlpha = p.isHalo ? (0.28 + hot * 0.52) : (0.52 + hot * 0.46);
            const alpha = Math.max(0.08, Math.min(0.98, baseAlpha * p.underAlpha));

            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(px, py, radius, 0, Math.PI * 2);
            ctx.fill();
        }

        if (nowMs - this._lastHudUpdateAt >= 120) {
            this._lastHudUpdateAt = nowMs;
            const lvlEl = document.getElementById('voice-rec-level-readout');
            if (lvlEl) {
                if (this._recording || this._testEnergyOverride != null || energy > 0.015) {
                    const db = Math.round(Math.max(-54, Math.min(0, 20 * Math.log10(Math.max(0.002, energy)))));
                    lvlEl.textContent = `${db} dB`;
                } else {
                    lvlEl.textContent = '-∞ dB';
                }
            }
        }
    }

    getState() {
        return {
            running: this._running,
            particleCount: this._particles.length,
            recording: this._recording,
            energy: this._energy,
            smoothEnergy: this._smoothEnergy,
            scale: this._scale,
        };
    }
}

const _voiceVisualizer = new VoiceLogoParticleVisualizer();

function _stopVoiceRecorderTracks() {
    if (_recordingTimer) {
        clearInterval(_recordingTimer);
        _recordingTimer = null;
    }
    _voiceVisualizer.detachStream();
    if (_recordingStream) {
        try {
            _recordingStream.getTracks().forEach((tr) => tr.stop());
        } catch (_) {}
        _recordingStream = null;
    }
    _mediaRecorder = null;
}

function _syncVoiceRecorderUi(recording, statusText = '') {
    _voiceVisualizer.setRecording(recording);
    const recBtn = document.getElementById('voice-rec-toggle-btn');
    const recLabel = document.getElementById('voice-rec-toggle-label');
    const recIcon = document.getElementById('voice-rec-toggle-icon');
    const timerEl = document.getElementById('voice-rec-timer');
    const statusEl = document.getElementById('voice-rec-status');
    const badge = document.getElementById('voice-rec-state-badge');
    const badgeLabel = document.getElementById('voice-rec-state-label');
    const stage = document.getElementById('voice-visualizer-stage');
    const hintEl = document.getElementById('voice-rec-hint');

    if (recBtn) {
        recBtn.classList.toggle('is-recording', recording);
        recBtn.setAttribute('aria-pressed', recording ? 'true' : 'false');
    }
    if (recLabel) {
        recLabel.textContent = recording ? (t('voiceStopRecord') || 'Stop & Save') : (t('voiceStartRecord') || 'Start Recording');
    } else if (recBtn) {
        recBtn.textContent = recording ? (t('voiceStopRecord') || 'Stop & Save') : (t('voiceStartRecord') || 'Start Recording');
    }
    if (recIcon) {
        recIcon.setAttribute('icon', recording ? 'lucide:square' : 'lucide:mic');
    }
    if (badge) badge.classList.toggle('is-recording', recording);
    if (badgeLabel) {
        badgeLabel.textContent = recording ? (t('voiceListening') || 'Listening') : (t('voiceStandby') || 'Ready');
    }
    if (stage) stage.classList.toggle('is-recording', recording);
    if (hintEl) {
        hintEl.textContent = recording
            ? (t('voiceHintRecording') || 'Speak into your microphone — click stop when finished')
            : (t('voiceHintIdle') || 'Press record to capture a local voice note');
    }
    if (timerEl && !recording) timerEl.textContent = '00:00';
    if (statusEl && statusText !== undefined) {
        statusEl.textContent = statusText;
    }
}

export function openVoiceRecorderDialog(worldPos = null) {
    if (isShareReadOnly()) return;
    const dialog = document.getElementById('voice-recorder-dialog');
    const titleInp = document.getElementById('voice-note-title-input');
    if (!dialog) return;
    _recordingAborted = false;
    _pendingVoicePos = worldPos && Number.isFinite(worldPos.x) ? { x: worldPos.x, y: worldPos.y } : null;
    if (titleInp) titleInp.value = '';
    _syncVoiceRecorderUi(false, '');
    const cleanupSession = () => {
        _recordingAborted = true;
        if (_mediaRecorder && _mediaRecorder.state !== 'inactive') {
            try { _mediaRecorder.stop(); } catch (_) {}
        }
        _stopVoiceRecorderTracks();
        _voiceVisualizer.stop();
        _syncVoiceRecorderUi(false, '');
    };
    openModal(dialog, {
        initialFocus: document.getElementById('voice-rec-toggle-btn') || titleInp,
        onCancel: cleanupSession,
        onClose: cleanupSession,
    });
    _voiceVisualizer.start();
}

// ═════════════════════════════════════════════════════════════════════════════
// 7. Anchored (x, y) Share Comments (Shift+K)
// ═════════════════════════════════════════════════════════════════════════════

async function _getShareCtx({ needOwnerToken = false } = {}) {
    const api = typeof window !== 'undefined' ? window.MoodShare : null;
    const ctx = api && typeof api.getActiveShareContext === 'function' ? api.getActiveShareContext() : null;
    if (!ctx || !ctx.shareId) return null;
    let ownerToken = null;
    if ((needOwnerToken || !ctx.isViewer) && typeof ctx.getOwnerToken === 'function') {
        ownerToken = await ctx.getOwnerToken();
    }
    return { ...ctx, ownerToken };
}

function _closeCommentPopoversInternal() {
    let closed = false;
    const comp = document.getElementById('share-comment-composer');
    const thread = document.getElementById('share-comment-thread');
    if (comp && !comp.hidden) {
        comp.hidden = true;
        closed = true;
    }
    if (thread && !thread.hidden) {
        thread.hidden = true;
        closed = true;
    }
    state.activeCommentPinId = null;
    return closed;
}

export function closeShareCommentPopovers() {
    return _closeCommentPopoversInternal();
}

export function renderShareCommentPins() {
    const layer = document.getElementById('canvas-comment-pins-layer');
    if (!layer) return;
    layer.replaceChildren();

    const active = getActiveProject();
    if (!active || active.type !== 'moodinfinite') return;
    if (!isShareReadOnly() && !state.showOwnerShareComments && state.currentTool !== 'shareComment') {
        return;
    }

    const comments = Array.isArray(state.shareComments) ? state.shareComments : [];
    const activeIdStr = state.activeCommentPinId != null ? String(state.activeCommentPinId) : '';
    const curBoardIdStr = String(active.id || '');

    comments.forEach((c, idx) => {
        if (!c) return;
        if (c.boardId && String(c.boardId) !== curBoardIdStr && state._sharedBundleMeta) return;
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'share-comment-pin';
        if (c.resolved) pin.classList.add('is-resolved');
        if (String(c.id) === activeIdStr) pin.classList.add('is-active');
        pin.style.left = `${Number(c.x) || 0}px`;
        pin.style.top = `${Number(c.y) || 0}px`;
        pin.textContent = String(idx + 1);
        const authorLabel = c.authorName || t('guestAuthor');
        pin.title = `${authorLabel}: ${c.body || ''}`;
        pin.setAttribute('aria-label', t('commentPinAria', { index: idx + 1, author: authorLabel }));
        pin.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        pin.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openShareCommentThread(c);
        });
        layer.appendChild(pin);
    });
}

function _positionPopoverAtWorldPoint(el, worldX, worldY) {
    if (!el) return;
    const scr = worldToScreen({ x: worldX, y: worldY });
    const maxW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const maxH = typeof window !== 'undefined' ? window.innerHeight : 720;
    const left = Math.max(12, Math.min(maxW - 300, Math.round(scr.x + 14)));
    const top = Math.max(56, Math.min(maxH - 220, Math.round(scr.y - 16)));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
}

export function openShareCommentThread(comment) {
    if (!comment) return;
    const composer = document.getElementById('share-comment-composer');
    const thread = document.getElementById('share-comment-thread');
    if (composer) composer.hidden = true;
    if (!thread) return;

    state.activeCommentPinId = comment.id;
    renderShareCommentPins();

    thread.replaceChildren();
    const hdr = document.createElement('div');
    hdr.className = 'share-comment-thread-hdr';

    const author = document.createElement('strong');
    author.textContent = comment.authorName || 'Reviewer';
    hdr.appendChild(author);

    const badge = document.createElement('span');
    badge.className = `share-comment-state-badge ${comment.resolved ? 'is-resolved' : ''}`;
    badge.textContent = comment.resolved ? (t('commentResolved') || 'Resolved') : (t('commentOpen') || 'Open');
    hdr.appendChild(badge);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'share-comment-close-x';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', t('close') || 'Close');
    closeBtn.addEventListener('click', () => _closeCommentPopoversInternal());
    hdr.appendChild(closeBtn);
    thread.appendChild(hdr);

    const body = document.createElement('p');
    body.className = 'share-comment-thread-body';
    body.textContent = comment.body || '';
    thread.appendChild(body);

    const meta = document.createElement('div');
    meta.className = 'share-comment-thread-meta';
    meta.textContent = _formatShortDate(comment.createdAt);
    thread.appendChild(meta);

    if (!isShareReadOnly()) {
        const actions = document.createElement('div');
        actions.className = 'share-comment-thread-actions';

        const resolveBtn = document.createElement('button');
        resolveBtn.type = 'button';
        resolveBtn.className = 'share-comment-action-btn';
        resolveBtn.textContent = comment.resolved ? (t('reopenComment') || 'Reopen') : (t('resolveComment') || 'Resolve');
        resolveBtn.addEventListener('click', () => _moderateShareComment(comment.id, { resolved: !comment.resolved }));
        actions.appendChild(resolveBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'share-comment-action-btn share-comment-action-btn--danger';
        delBtn.textContent = t('delete') || 'Delete';
        delBtn.addEventListener('click', () => _deleteShareComment(comment.id));
        actions.appendChild(delBtn);

        thread.appendChild(actions);
    }

    _positionPopoverAtWorldPoint(thread, comment.x, comment.y);
    thread.hidden = false;
}

async function _moderateShareComment(commentId, patch) {
    const ctx = await _getShareCtx({ needOwnerToken: true });
    if (!ctx || !ctx.ownerToken) {
        showToast(t('shareSignInRequired') || 'Sign in as the owner to manage comments.', 'error');
        return;
    }
    const apiUrl = (p) => (typeof ctx.resolveApiUrl === 'function' ? ctx.resolveApiUrl(p) : p);
    const res = await fetch(apiUrl(`/api/share/${encodeURIComponent(ctx.shareId)}/comments/${encodeURIComponent(commentId)}`), {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ctx.ownerToken}`,
        },
        body: JSON.stringify(patch),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.comment) {
        showToast(payload?.error || 'Could not update comment.', 'error');
        return;
    }
    const idx = (state.shareComments || []).findIndex((c) => String(c.id) === String(commentId));
    if (idx > -1) state.shareComments[idx] = payload.comment;
    renderShareCommentPins();
    openShareCommentThread(payload.comment);
}

async function _deleteShareComment(commentId) {
    const ctx = await _getShareCtx({ needOwnerToken: true });
    if (!ctx || !ctx.ownerToken) {
        showToast(t('shareSignInRequired') || 'Sign in as the owner to delete comments.', 'error');
        return;
    }
    const apiUrl = (p) => (typeof ctx.resolveApiUrl === 'function' ? ctx.resolveApiUrl(p) : p);
    const res = await fetch(apiUrl(`/api/share/${encodeURIComponent(ctx.shareId)}/comments/${encodeURIComponent(commentId)}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ctx.ownerToken}` },
    });
    if (!res.ok) {
        showToast('Could not delete comment.', 'error');
        return;
    }
    state.shareComments = (state.shareComments || []).filter((c) => String(c.id) !== String(commentId));
    _closeCommentPopoversInternal();
    renderShareCommentPins();
}

export async function refreshShareComments() {
    const ctx = await _getShareCtx();
    if (!ctx) {
        state.shareComments = [];
        renderShareCommentPins();
        return [];
    }
    const active = getActiveProject();
    const isBundleShare = Boolean(state._sharedBundleMeta || ctx.share?.boardType === 'moodbundle');
    const qs = (isBundleShare && active && active.id != null)
        ? `?boardId=${encodeURIComponent(String(active.id))}`
        : '';
    const apiUrl = (p) => (typeof ctx.resolveApiUrl === 'function' ? ctx.resolveApiUrl(p) : p);
    const headers = {};
    if (ctx.unlockToken) headers['X-Share-Token'] = ctx.unlockToken;
    else if (ctx.ownerToken) headers['Authorization'] = `Bearer ${ctx.ownerToken}`;
    try {
        const res = await fetch(apiUrl(`/api/share/${encodeURIComponent(ctx.shareId)}/comments${qs}`), {
            headers,
            cache: 'no-store',
        });
        if (!res.ok) return state.shareComments || [];
        const payload = await res.json().catch(() => null);
        state.shareComments = Array.isArray(payload?.comments) ? payload.comments : [];
        if (state.shareComments.length > 0 && !isShareReadOnly()) {
            state.showOwnerShareComments = true;
        }
        renderShareCommentPins();
        return state.shareComments;
    } catch (_) {
        return state.shareComments || [];
    }
}

export async function openShareCommentComposerAt(worldPos) {
    const ctx = await _getShareCtx();
    if (!ctx) {
        showToast(t('shareFirstForComments') || 'Share this board first to add anchored comments.');
        callHook('setCurrentTool', null);
        return false;
    }
    const composer = document.getElementById('share-comment-composer');
    const thread = document.getElementById('share-comment-thread');
    const authorInp = document.getElementById('share-comment-author-input');
    const bodyInp = document.getElementById('share-comment-body-input');
    if (!composer) return false;
    if (thread) thread.hidden = true;

    _pendingCommentWorldPos = {
        x: Number(worldPos?.x) || 0,
        y: Number(worldPos?.y) || 0,
    };
    if (authorInp) {
        try {
            const savedAuthor = localStorage.getItem('moodinfinite_comment_author');
            if (savedAuthor && !authorInp.value) authorInp.value = savedAuthor;
        } catch (_) {}
    }
    if (bodyInp) bodyInp.value = '';
    _positionPopoverAtWorldPoint(composer, _pendingCommentWorldPos.x, _pendingCommentWorldPos.y);
    composer.hidden = false;
    if (authorInp && !authorInp.value.trim()) authorInp.focus();
    else if (bodyInp) bodyInp.focus();
    return true;
}

export async function toggleShareCommentTool() {
    const ctx = await _getShareCtx();
    if (!ctx) {
        showToast(t('shareFirstForComments') || 'Share this board first to add anchored comments.');
        return;
    }
    state.showOwnerShareComments = true;
    const nextTool = state.currentTool === 'shareComment' ? null : 'shareComment';
    callHook('setCurrentTool', nextTool);
    await refreshShareComments();
}

export function onProductivityBoardChanged() {
    stopActiveAudioPlayback();
    _closeCommentPopoversInternal();
    renderPortalBreadcrumb();
    const bmPanel = document.getElementById('bookmarks-panel');
    if (bmPanel && !bmPanel.hidden) renderBookmarksPanel();
    const snapPanel = document.getElementById('snapshots-panel');
    if (snapPanel && !snapPanel.hidden) renderSnapshotsPanel();
    void refreshShareComments();
}

// ═════════════════════════════════════════════════════════════════════════════
// 8. Listeners Setup
// ═════════════════════════════════════════════════════════════════════════════

export function setupBoardProductivityListeners() {
    if (_listenersBound || typeof document === 'undefined') return;
    _listenersBound = true;

    // Portal picker dialog
    const portalForm = document.getElementById('portal-picker-form');
    const portalSelect = document.getElementById('portal-picker-board-select');
    const portalNewRow = document.getElementById('portal-picker-new-row');
    const portalDialog = document.getElementById('portal-picker-dialog');
    portalSelect?.addEventListener('change', () => {
        if (portalNewRow) portalNewRow.hidden = portalSelect.value !== '__create_new_board__';
    });
    document.getElementById('portal-picker-cancel-btn')?.addEventListener('click', () => {
        closeModal(portalDialog, 'cancel');
    });
    portalForm?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (isShareReadOnly()) return;
        const active = getActiveProject();
        let targetId = portalSelect?.value || '';
        let targetName = '';
        let targetType = 'moodinfinite';

        if (targetId === '__create_new_board__') {
            const newNameInp = document.getElementById('portal-picker-new-name');
            const newName = String(newNameInp?.value || '').trim() || `Sub-board ${(state.projects?.length || 0) + 1}`;
            const createdId = nextProjectId();
            const createdBoard = {
                id: createdId,
                type: 'moodinfinite',
                name: newName,
                pinned: false,
                groupId: active?.groupId || null,
                data: {
                    items: [],
                    bookmarks: [],
                    snapshots: [],
                    cameraOffset: { x: 400, y: 300 },
                    cameraZoom: 1,
                    canvasBackgroundColor: state.canvasBackgroundColor,
                    accentColor: state.accentColor,
                    gridColor: state.gridColor,
                },
            };
            state.projects.push(createdBoard);
            HistoryManager.ensureScope('board:' + String(createdId), serializeBoardForHistory(createdBoard));
            markBoardDirty(createdId);
            markMetaDirty('workspace');
            renderTabs();
            scheduleAutoSave();
            targetId = createdId;
            targetName = newName;
            targetType = 'moodinfinite';
        } else {
            const found = (state.projects || []).find((p) => p && String(p.id) === String(targetId));
            targetName = found?.name || 'Board';
            targetType = found?.type || 'moodinfinite';
        }

        const customTitle = String(document.getElementById('portal-picker-title-input')?.value || '').trim();
        const portalItem = {
            id: _uid('ptl'),
            type: 'portal',
            targetBoardId: targetId,
            targetBoardName: targetName,
            targetBoardType: targetType,
            title: customTitle || targetName,
            x: Math.round(_pendingPortalPos.x - 120),
            y: Math.round(_pendingPortalPos.y - 42),
            width: 240,
            height: 84,
            color: state.accentColor,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            scaleX: 1,
            scaleY: 1,
        };
        addItemToLayeredItems(portalItem);
        state.selectedItems = [portalItem];
        callHook('updateSelectionToolbar');
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
        closeModal(portalDialog, 'confirm');
    });

    // Bookmarks panel
    document.getElementById('bookmarks-close-btn')?.addEventListener('click', () => {
        const panel = document.getElementById('bookmarks-panel');
        if (panel) panel.hidden = true;
    });
    document.getElementById('bookmark-add-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const input = document.getElementById('bookmark-name-input');
        addCameraBookmark(input?.value || '');
        if (input) input.value = '';
    });

    // Snapshots panel
    document.getElementById('snapshots-close-btn')?.addEventListener('click', () => {
        const panel = document.getElementById('snapshots-panel');
        if (panel) panel.hidden = true;
    });
    document.getElementById('snapshot-add-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const input = document.getElementById('snapshot-name-input');
        createBoardSnapshot(input?.value || '');
        if (input) input.value = '';
    });

    // Table editor dialog
    const tableDialog = document.getElementById('table-editor-dialog');
    document.getElementById('table-editor-add-col-btn')?.addEventListener('click', () => {
        const id = _uid('c');
        _draftTableCols.push({ id, name: `Col ${_draftTableCols.length + 1}`, type: 'text', width: 120 });
        _renderTableEditorGrid();
    });
    document.getElementById('table-editor-add-row-btn')?.addEventListener('click', () => {
        const cells = {};
        _draftTableCols.forEach((col) => {
            cells[col.id] = col.type === 'status' ? TABLE_STATUS_CYCLE[0] : (col.type === 'number' ? 0 : '');
        });
        _draftTableRows.push({ id: _uid('r'), cells });
        _renderTableEditorGrid();
    });
    document.getElementById('table-editor-cancel-btn')?.addEventListener('click', () => {
        closeModal(tableDialog, 'cancel');
    });
    document.getElementById('table-editor-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (!_editingTableItem) return;
        const titleInp = document.getElementById('table-editor-title');
        const sumChk = document.getElementById('table-editor-show-sum');
        _editingTableItem.title = String(titleInp?.value || '').trim() || 'Table';
        _editingTableItem.showSum = sumChk ? Boolean(sumChk.checked) : true;
        _editingTableItem.columns = _draftTableCols.map((c) => ({ ...c }));
        _editingTableItem.rows = _draftTableRows.map((r) => ({ id: r.id, cells: { ...r.cells } }));
        _editingTableItem._isDirty = true;
        delete _editingTableItem._cachedBox;
        computeTableDimensions(_editingTableItem);
        saveStateForUndo();
        requestUpdate();
        closeModal(tableDialog, 'confirm');
    });

    // PDF input & viewer dialog
    const pdfInput = document.getElementById('pdf-input');
    pdfInput?.addEventListener('change', (ev) => {
        const files = ev.target?.files;
        if (files && files.length) {
            importPdfFiles(files);
        }
        pdfInput.value = '';
    });
    const pdfDialog = document.getElementById('pdf-viewer-dialog');
    document.getElementById('pdf-viewer-close-btn')?.addEventListener('click', () => {
        const frame = document.getElementById('pdf-viewer-frame');
        if (frame) frame.src = 'about:blank';
        closeModal(pdfDialog, 'cancel');
    });

    // Audio input & recorder dialog
    const audioInput = document.getElementById('audio-input');
    audioInput?.addEventListener('change', async (ev) => {
        const files = ev.target?.files;
        if (files && files.length) {
            await importAudioFiles(files, _pendingVoicePos);
            _pendingVoicePos = null;
            const vDialog = document.getElementById('voice-recorder-dialog');
            if (vDialog && vDialog.open) closeModal(vDialog, 'confirm');
        }
        audioInput.value = '';
    });
    const voiceDialog = document.getElementById('voice-recorder-dialog');
    const abortAndCloseVoiceDialog = () => {
        _recordingAborted = true;
        if (_mediaRecorder && _mediaRecorder.state !== 'inactive') {
            try { _mediaRecorder.stop(); } catch (_) {}
        }
        _stopVoiceRecorderTracks();
        _voiceVisualizer.stop();
        closeModal(voiceDialog, 'cancel');
    };
    document.getElementById('voice-rec-import-btn')?.addEventListener('click', () => {
        audioInput?.click();
    });
    document.getElementById('voice-rec-close-x')?.addEventListener('click', abortAndCloseVoiceDialog);
    document.getElementById('voice-rec-cancel-btn')?.addEventListener('click', abortAndCloseVoiceDialog);
    document.getElementById('voice-rec-toggle-btn')?.addEventListener('click', async () => {
        if (_mediaRecorder && _mediaRecorder.state === 'recording') {
            _recordingAborted = false;
            try { _mediaRecorder.stop(); } catch (_) {}
            return;
        }
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            _syncVoiceRecorderUi(false, t('voiceMicUnavailable') || 'Microphone recording is unavailable in this browser. Import an audio file instead.');
            return;
        }
        try {
            _recordingAborted = false;
            _recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            _voiceVisualizer.attachStream(_recordingStream);
            _voiceVisualizer.start();
            _recordingChunks = [];
            const recorder = new MediaRecorder(_recordingStream);
            _mediaRecorder = recorder;
            _recordingStartedAt = Date.now();
            recorder.ondataavailable = (ev) => {
                if (ev.data && ev.data.size > 0) _recordingChunks.push(ev.data);
            };
            recorder.onstop = async () => {
                const aborted = _recordingAborted;
                const dur = Math.max(1, Math.round((Date.now() - _recordingStartedAt) / 1000));
                const blob = aborted ? null : new Blob(_recordingChunks, { type: recorder.mimeType || 'audio/webm' });
                _recordingChunks = [];
                _stopVoiceRecorderTracks();
                _syncVoiceRecorderUi(false, '');
                if (!aborted && blob && blob.size > 0) {
                    const title = String(document.getElementById('voice-note-title-input')?.value || '').trim() || 'Voice Note';
                    const named = new File([blob], `${title}.webm`, { type: blob.type || 'audio/webm' });
                    await importAudioFiles([named], _pendingVoicePos, dur);
                    _pendingVoicePos = null;
                    if (voiceDialog && voiceDialog.open) closeModal(voiceDialog, 'confirm');
                }
            };
            recorder.start();
            _syncVoiceRecorderUi(true, t('voiceRecordingNow') || 'Recording…');
            const timerEl = document.getElementById('voice-rec-timer');
            _recordingTimer = setInterval(() => {
                if (!timerEl) return;
                const elapsed = Math.max(0, Math.floor((Date.now() - _recordingStartedAt) / 1000));
                const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
                const ss = String(elapsed % 60).padStart(2, '0');
                timerEl.textContent = `${mm}:${ss}`;
            }, 250);
        } catch (_) {
            _stopVoiceRecorderTracks();
            _syncVoiceRecorderUi(false, t('voiceMicDenied') || 'Microphone permission denied. Import an audio file instead.');
        }
    });

    // Anchored share comments composer
    const commentComposer = document.getElementById('share-comment-composer');
    document.getElementById('share-comment-cancel-btn')?.addEventListener('click', () => {
        _closeCommentPopoversInternal();
    });
    commentComposer?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    document.getElementById('share-comment-thread')?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    commentComposer?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const ctx = await _getShareCtx({ needOwnerToken: !isShareReadOnly() });
        if (!ctx) return;
        const authorInp = document.getElementById('share-comment-author-input');
        const bodyInp = document.getElementById('share-comment-body-input');
        const authorName = String(authorInp?.value || '').trim() || 'Guest';
        const body = String(bodyInp?.value || '').trim();
        if (!body) {
            bodyInp?.focus();
            return;
        }
        try { localStorage.setItem('moodinfinite_comment_author', authorName); } catch (_) {}
        const active = getActiveProject();
        const isBundleShare = Boolean(state._sharedBundleMeta || ctx.share?.boardType === 'moodbundle');
        const apiUrl = (p) => (typeof ctx.resolveApiUrl === 'function' ? ctx.resolveApiUrl(p) : p);
        const headers = { 'Content-Type': 'application/json' };
        if (ctx.unlockToken) headers['X-Share-Token'] = ctx.unlockToken;
        if (ctx.ownerToken) headers['Authorization'] = `Bearer ${ctx.ownerToken}`;
        const res = await fetch(apiUrl(`/api/share/${encodeURIComponent(ctx.shareId)}/comments`), {
            method: 'POST',
            headers,
            body: JSON.stringify({
                boardId: (isBundleShare && active?.id != null) ? String(active.id) : null,
                x: _pendingCommentWorldPos.x,
                y: _pendingCommentWorldPos.y,
                authorName,
                body,
            }),
        });
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.comment) {
            showToast(payload?.error || 'Could not post comment.', 'error');
            return;
        }
        if (!Array.isArray(state.shareComments)) state.shareComments = [];
        state.shareComments.push(payload.comment);
        state.showOwnerShareComments = true;
        _closeCommentPopoversInternal();
        callHook('setCurrentTool', null);
        renderShareCommentPins();
        openShareCommentThread(payload.comment);
    });

    if (typeof window !== 'undefined') {
        window.MoodProductivity = {
            openPortalPickerAt,
            openPortalItem,
            toggleBookmarksPanel,
            addCameraBookmark,
            jumpToCameraBookmark,
            toggleSnapshotsPanel,
            createBoardSnapshot,
            restoreBoardSnapshot,
            openTableEditor,
            createDefaultTableAt,
            cycleTableStatusCell,
            importPdfFiles,
            openPdfViewer,
            importAudioFiles,
            openVoiceRecorderDialog,
            toggleAudioPlayback,
            toggleShareCommentTool,
            openShareCommentComposerAt,
            refreshShareComments,
            closeShareCommentPopovers,
            onProductivityBoardChanged,
            getVoiceVisualizerState: () => _voiceVisualizer.getState(),
            setVoiceVisualizerTestEnergy: (val) => { _voiceVisualizer.setTestEnergy(val); },
        };
    }
}
