// Layer 3 (Rank R35): Global Search & Command Palette (F3 / Ctrl+K / Cmd+K)
// Imports strictly <= R21 (i18n, state, ui-modals, projects, moodprompts). Zero sibling canvas-*/flow/gantt imports.

import { getLanguage, t } from './i18n.js';
import {
    formatShortcutForPlatform,
    MOODINFINITE_SHORTCUTS,
    PALETTE_TOOL_COMMANDS,
} from './hotkeys.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
} from './state.js';
import {
    setupDialogDismiss,
    showToast,
} from './ui-modals.js';
import {
    createNewProject,
    openNewProjectGroupDialog,
    switchTab,
    toggleProjectGroupCollapsed,
    getProjectGroup,
    getBoardsInGroup,
    closeTab,
} from './projects.js';
import {
    MoodpromptsManager,
    getProviderMeta,
    toggleMoodprompts,
    closeMoodprompts,
    focusPromptById,
} from './moodprompts.js';

const MAX_RECENT_ITEMS = 8;
const MAX_RENDERED_RESULTS = 60;
const SCOPE_ORDER = ['all', 'canvas', 'prompts', 'flow', 'gantt', 'boards', 'commands'];

let _listenersBound = false;
let _dialogDismissCleanup = null;
let _returnFocusEl = null;
let _activeScope = 'all';
let _activeIndex = 0;
let _currentResults = [];
let _isComposing = false;

const _recentSelections = []; // [{ key, title, ts }]
const _customProviders = [];
const _customCommands = [];

function _isMacPlatform() {
    if (typeof navigator === 'undefined') return false;
    const plat = navigator.platform || navigator.userAgent || '';
    return /Mac|iPhone|iPad|iPod/i.test(plat);
}

function _normalizeText(val) {
    if (val == null) return '';
    return String(val)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function _recordRecent(key, title) {
    if (!key) return;
    const idx = _recentSelections.findIndex((r) => r.key === key);
    if (idx >= 0) _recentSelections.splice(idx, 1);
    _recentSelections.unshift({ key, title: title || '', ts: Date.now() });
    if (_recentSelections.length > MAX_RECENT_ITEMS) _recentSelections.length = MAX_RECENT_ITEMS;
}

function _recentBoost(key) {
    const idx = _recentSelections.findIndex((r) => r.key === key);
    if (idx < 0) return 0;
    return Math.max(10, 80 - idx * 8);
}

function _getDialogEl() {
    return dom.commandPaletteDialog || (typeof document !== 'undefined' ? document.getElementById('command-palette-dialog') : null);
}

function _getInputEl() {
    return typeof document !== 'undefined' ? document.getElementById('cmd-palette-input') : null;
}

function _getResultsEl() {
    return typeof document !== 'undefined' ? document.getElementById('cmd-palette-results') : null;
}

function _hasBlockingOtherDialog() {
    if (typeof document === 'undefined') return false;
    return Boolean(document.querySelector('dialog[open]:not(#command-palette-dialog), .modal-overlay.open'));
}

function _syncShortcutBadges() {
    if (typeof document === 'undefined') return;
    const isMac = _isMacPlatform();
    const kbdEl = document.getElementById('command-palette-kbd');
    const triggerBtn = dom.commandPaletteBtn || document.getElementById('command-palette-btn');
    const badgeText = isMac ? '⌘K / F3' : 'F3 / Ctrl+K';
    if (kbdEl) kbdEl.textContent = badgeText;
    if (triggerBtn) {
        const rawBase = t('searchEverything') || 'Global Search';
        const cleanBase = rawBase.replace(/\s*\([^()]*\)\s*/g, ' ').trim();
        const label = `${cleanBase} (${badgeText})`;
        triggerBtn.title = label;
        triggerBtn.setAttribute('aria-label', label);
    }
}

function _syncScopeTabsUI() {
    if (typeof document === 'undefined') return;
    const tabs = document.querySelectorAll('#command-palette-dialog .cmd-scope-tab[data-scope]');
    tabs.forEach((btn) => {
        const match = btn.dataset.scope === _activeScope;
        btn.setAttribute('aria-selected', match ? 'true' : 'false');
        btn.classList.toggle('is-active', match);
    });
}

function _parseQuery(raw) {
    const trimmed = String(raw || '').trim();
    let forcedScope = null;
    let body = trimmed;
    if (trimmed.startsWith('>')) {
        forcedScope = 'commands';
        body = trimmed.slice(1).trim();
    } else if (trimmed.startsWith('@')) {
        forcedScope = 'boards';
        body = trimmed.slice(1).trim();
    } else if (trimmed.startsWith('#')) {
        forcedScope = 'prompts';
        body = trimmed.slice(1).trim();
    }
    const norm = _normalizeText(body);
    const tokens = norm ? norm.split(/\s+/).filter(Boolean) : [];
    return { raw: trimmed, forcedScope, body, norm, tokens };
}

function _scoreCandidate(item, parsed) {
    if (!parsed.tokens.length) {
        return (item.basePriority || 0) + _recentBoost(item.id);
    }
    const titleNorm = _normalizeText(item.title);
    const hayNorm = _normalizeText(`${item.searchText || `${item.title || ''} ${item.subtitle || ''}`} ${item.shortcut || ''}`);
    for (const tok of parsed.tokens) {
        if (!hayNorm.includes(tok)) return -1;
    }
    let score = item.basePriority || 0;
    if (titleNorm === parsed.norm) score += 200;
    else if (titleNorm.startsWith(parsed.norm)) score += 120;
    else if (titleNorm.includes(parsed.norm)) score += 70;
    else if (parsed.tokens.every((tok) => titleNorm.includes(tok))) score += 45;
    score += _recentBoost(item.id);
    return score;
}

function _centerCameraOnCanvasItem(item) {
    if (!item || typeof window === 'undefined') return;
    const canvas = dom.canvas || document.getElementById('canvas');
    const vw = (canvas && canvas.clientWidth) ? canvas.clientWidth : window.innerWidth;
    const vh = (canvas && canvas.clientHeight) ? canvas.clientHeight : window.innerHeight;
    let wx = Number(item.x) || 0;
    let wy = Number(item.y) || 0;
    if (Number.isFinite(Number(item.width))) wx += Number(item.width) / 2;
    if (Number.isFinite(Number(item.height))) wy += Number(item.height) / 2;
    if (item.type === 'connector' || item.type === 'measure') {
        const x2 = Number(item.endX ?? item.x2 ?? wx);
        const y2 = Number(item.endY ?? item.y2 ?? wy);
        wx = (wx + x2) / 2;
        wy = (wy + y2) / 2;
    }
    const zoom = Number(state.cameraZoom) || 1;
    state.cameraOffset = {
        x: (vw / 2) - wx * zoom,
        y: (vh / 2) - wy * zoom,
    };
}

function _collectCanvasResults() {
    const results = [];
    const boards = Array.isArray(state.projects) ? state.projects : [];

    const visitItems = (board, arr, isActiveBoard) => {
        if (!Array.isArray(arr)) return;
        for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            const itemId = item.id != null ? String(item.id) : '';
            if (item.type === 'group' && Array.isArray(item.items)) {
                if (item.title) {
                    results.push({
                        id: `canvas:${board.id}:${itemId}`,
                        scope: 'canvas',
                        scopeLabel: t('scopeCanvas') || 'Canvas',
                        icon: 'lucide:folder',
                        title: item.title,
                        subtitle: `${board.name} · Group`,
                        searchText: `${item.title} ${board.name} group`,
                        basePriority: 30,
                        run: () => _jumpToCanvasItem(board, item.id),
                    });
                }
                visitItems(board, item.items, isActiveBoard);
                continue;
            }

            if (item.type === 'text' || item.type === 'comment' || item.type === 'box' || item.type === 'circle' || item.type === 'frame') {
                const title = item.title || item.text || item.ganttLink?.cachedTitle || `${item.type}`;
                const sub = item.title && item.text ? item.text : `${board.name} · ${item.type}`;
                const searchParts = [item.title, item.text, item.ganttLink?.cachedTitle, item.ganttLink?.cachedText, board.name, item.type];
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: item.type === 'comment' ? 'lucide:message-square' : 'lucide:sticky-note',
                    title: String(title).slice(0, 120),
                    subtitle: String(sub).replace(/\s+/g, ' ').slice(0, 140),
                    searchText: searchParts.filter(Boolean).join(' '),
                    basePriority: 35,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'textList') {
                const rows = Array.isArray(item.items)
                    ? item.items.map((r) => (typeof r === 'string' ? r : (r && r.text) || '')).filter(Boolean)
                    : [];
                const title = item.title || rows[0] || 'Checklist';
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:list-todo',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · ${rows.join(', ')}`.slice(0, 140),
                    searchText: [item.title, ...rows, board.name, 'checklist'].filter(Boolean).join(' '),
                    basePriority: 35,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'link') {
                const title = item.title || item.url || 'Link';
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:link',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · ${item.url || ''}`.slice(0, 140),
                    searchText: [item.title, item.url, item.text, board.name].filter(Boolean).join(' '),
                    basePriority: 35,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'portal') {
                const targetBoard = boards.find((x) => x && String(x.id) === String(item.targetBoardId));
                const title = item.label || targetBoard?.name || 'Portal';
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:folder-symlink',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · Portal${targetBoard ? ' → ' + targetBoard.name : ''}`.slice(0, 140),
                    searchText: [item.label, targetBoard?.name, board.name, 'portal subcanvas'].filter(Boolean).join(' '),
                    basePriority: 36,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'table') {
                const title = item.title || 'Table';
                const cellWords = Array.isArray(item.rows)
                    ? item.rows.flatMap((r) => (r && Array.isArray(r.cells) ? r.cells : [])).filter(Boolean)
                    : [];
                const colWords = Array.isArray(item.columns) ? item.columns.map((c) => c?.title).filter(Boolean) : [];
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:table-2',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · Table (${Array.isArray(item.rows) ? item.rows.length : 0} rows)`.slice(0, 140),
                    searchText: [item.title, ...colWords, ...cellWords, board.name, 'table tabla'].filter(Boolean).join(' '),
                    basePriority: 36,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'pdf') {
                const title = item.name || item.title || 'PDF Document';
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:file-text',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · PDF Document`.slice(0, 140),
                    searchText: [item.name, item.title, board.name, 'pdf document'].filter(Boolean).join(' '),
                    basePriority: 34,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'audio') {
                const title = item.title || 'Voice Note';
                results.push({
                    id: `canvas:${board.id}:${itemId}`,
                    scope: 'canvas',
                    scopeLabel: t('scopeCanvas') || 'Canvas',
                    icon: 'lucide:mic',
                    title: String(title).slice(0, 120),
                    subtitle: `${board.name} · Voice Note`.slice(0, 140),
                    searchText: [item.title, board.name, 'audio voice note nota voz'].filter(Boolean).join(' '),
                    basePriority: 34,
                    run: () => _jumpToCanvasItem(board, item.id),
                });
            } else if (item.type === 'image') {
                const gm = (item.genMeta && typeof item.genMeta === 'object') ? item.genMeta : null;
                const lorasText = gm && Array.isArray(gm.loras) ? gm.loras.join(' ') : (gm?.loras || '');
                const gmParts = gm
                    ? [gm.prompt, gm.negativePrompt, gm.model, gm.seed, lorasText, gm.tool, gm.date, gm.notes]
                    : [];
                const hasSearchableText = Boolean(item.caption || gmParts.some(Boolean));
                if (hasSearchableText) {
                    const title = item.caption || gm?.prompt || gm?.model || 'Image';
                    const metaSummary = [gm?.tool, gm?.model, gm?.prompt].filter(Boolean).join(' · ');
                    results.push({
                        id: `canvas:${board.id}:${itemId}`,
                        scope: 'canvas',
                        scopeLabel: gm ? 'GenMeta' : (t('scopeCanvas') || 'Canvas'),
                        icon: gm ? 'lucide:sparkles' : 'lucide:image',
                        title: String(title).slice(0, 120),
                        subtitle: `${board.name}${metaSummary ? ' · ' + metaSummary : ''}`.slice(0, 150),
                        searchText: [item.caption, board.name, ...gmParts].filter(Boolean).join(' '),
                        basePriority: gm ? 38 : 28,
                        run: () => _jumpToCanvasItem(board, item.id),
                    });
                }
            }
        }
    };

    boards.forEach((b) => {
        if (!b || b.type !== 'moodinfinite') return;
        const isActive = String(b.id) === String(state.activeProjectId);
        const list = isActive ? state.items : (b.data?.items || []);
        visitItems(b, list, isActive);
        const bookmarks = Array.isArray(b.data?.bookmarks) ? b.data.bookmarks : [];
        bookmarks.forEach((bm, idx) => {
            if (!bm) return;
            const bmName = bm.name || `Bookmark ${idx + 1}`;
            results.push({
                id: `bookmark:${b.id}:${bm.id || idx}`,
                scope: 'canvas',
                scopeLabel: t('bookmarkLabel') || 'Bookmark',
                icon: 'lucide:bookmark',
                shortcut: idx < 9 ? String(idx + 1) : '',
                title: String(bmName).slice(0, 120),
                subtitle: `${b.name} · Camera Bookmark (${Math.round((Number(bm.zoom) || 1) * 100)}%)`,
                searchText: `${bmName} ${b.name} bookmark marcador camara`,
                basePriority: 37,
                run: () => {
                    if (b.groupId) toggleProjectGroupCollapsed(b.groupId, false);
                    if (String(state.activeProjectId) !== String(b.id)) switchTab(b.id, { force: true });
                    callHook('jumpToCameraBookmark', idx);
                },
            });
        });
    });
    return results;
}

function _jumpToCanvasItem(board, itemId) {
    if (!board) return false;
    if (board.groupId) {
        toggleProjectGroupCollapsed(board.groupId, false);
    }
    if (String(state.activeProjectId) !== String(board.id)) {
        switchTab(board.id, { force: true });
    }
    const findItem = (arr) => {
        if (!Array.isArray(arr)) return null;
        for (const it of arr) {
            if (!it) continue;
            if (String(it.id) === String(itemId)) return it;
            if (Array.isArray(it.items)) {
                const nested = findItem(it.items);
                if (nested) return nested;
            }
        }
        return null;
    };
    const liveItem = findItem(state.items);
    if (!liveItem) return false;
    state.selectedItems = [liveItem];
    _centerCameraOnCanvasItem(liveItem);
    callHook('updateSelectionToolbar');
    callHook('updateLeftBarState');
    callHook('requestUpdate');
    return true;
}

function _collectPromptResults() {
    const prompts = MoodpromptsManager?.getAllPrompts?.() || [];
    return prompts.filter(Boolean).map((p) => {
        const provMeta = getProviderMeta(p.platform, p.platformLabel);
        const tagsStr = Array.isArray(p.tags) ? p.tags.join(' ') : '';
        return {
            id: `prompt:${p.id}`,
            scope: 'prompts',
            scopeLabel: t('scopePrompts') || 'Prompts',
            icon: 'lucide:sparkles',
            title: (p.title || 'Untitled Prompt').slice(0, 120),
            subtitle: `${provMeta.name} · ${(p.text || '').replace(/\s+/g, ' ')}`.slice(0, 140),
            searchText: [p.title, p.text, p.negativePrompt, tagsStr, p.platform, p.platformLabel, provMeta.name].filter(Boolean).join(' '),
            basePriority: 34,
            run: () => {
                const cur = state.projects.find((pr) => pr && String(pr.id) === String(state.activeProjectId));
                if (!cur || (cur.type !== 'moodinfinite' && cur.type !== 'storyflow')) {
                    const target = state.projects.find((pr) => pr && (pr.type === 'moodinfinite' || pr.type === 'storyflow'));
                    if (target) {
                        if (target.groupId) toggleProjectGroupCollapsed(target.groupId, false);
                        switchTab(target.id);
                    }
                }
                return focusPromptById(p.id);
            },
        };
    });
}

function _collectFlowResults() {
    const results = [];
    (state.projects || []).forEach((b) => {
        if (!b || b.type !== 'storyflow') return;
        const frames = Array.isArray(b.data?.frames) ? b.data.frames : [];
        frames.forEach((f, idx) => {
            if (!f) return;
            const title = f.title || `Frame ${idx + 1}`;
            const metaParts = [f.scene, f.meta?.artist, f.meta?.notes, f.meta?.status];
            results.push({
                id: `flow:${b.id}:${f.id ?? idx}`,
                scope: 'flow',
                scopeLabel: t('scopeFlow') || 'Moodflow',
                icon: 'lucide:clapperboard',
                title: String(title).slice(0, 120),
                subtitle: `${b.name} · ${f.description || f.scene || f.meta?.artist || ''}`.slice(0, 140),
                searchText: [title, f.description, b.name, ...metaParts].filter(Boolean).join(' '),
                basePriority: 32,
                run: () => {
                    if (b.groupId) toggleProjectGroupCollapsed(b.groupId, false);
                    if (String(state.activeProjectId) !== String(b.id)) {
                        switchTab(b.id, { force: true });
                    }
                    state.storyflowSelectedFrameId = f.id != null ? f.id : idx;
                    callHook('renderStoryflowView', b);
                    if (typeof document !== 'undefined' && typeof CSS !== 'undefined') {
                        const fid = String(f.id != null ? f.id : idx);
                        const esc = typeof CSS.escape === 'function' ? CSS.escape(fid) : fid.replace(/"/g, '\\"');
                        const card = document.querySelector(`.story-card[data-frame-id="${esc}"]`);
                        card?.scrollIntoView?.({ behavior: 'auto', block: 'center', inline: 'center' });
                    }
                    return true;
                },
            });
        });
    });
    return results;
}

function _collectGanttResults() {
    const results = [];
    (state.projects || []).forEach((b) => {
        if (!b || b.type !== 'moodgantt') return;
        const groups = Array.isArray(b.data?.groups) ? b.data.groups : [];
        groups.forEach((g) => {
            if (!g) return;
            (g.tasks || []).forEach((task) => {
                if (!task) return;
                results.push({
                    id: `gantt:${b.id}:${g.id}:${task.id}`,
                    scope: 'gantt',
                    scopeLabel: t('scopeGantt') || 'Moodgantt',
                    icon: 'lucide:gantt-chart',
                    title: (task.name || 'Untitled Task').slice(0, 120),
                    subtitle: `${b.name} · ${g.name || ''}${task.assignee ? ' · ' + task.assignee : ''}`.slice(0, 140),
                    searchText: [task.name, g.name, task.assignee, task.notes, task.status, b.name].filter(Boolean).join(' '),
                    basePriority: 32,
                    run: () => callHook('jumpToGanttTask', { projectId: b.id, groupId: g.id, taskId: task.id }),
                });
            });
        });
    });
    return results;
}

function _collectBoardAndProjectResults() {
    const results = [];
    (state.projectGroups || []).forEach((grp) => {
        if (!grp) return;
        const boards = getBoardsInGroup(grp.id);
        results.push({
            id: `group:${grp.id}`,
            scope: 'boards',
            scopeLabel: t('projectsOptgroup') || 'Projects',
            icon: 'lucide:folder-kanban',
            title: grp.name || 'Project',
            subtitle: `${boards.length} boards${grp.sharedNotes ? ' · ' + grp.sharedNotes : ''}`.slice(0, 140),
            searchText: [grp.name, grp.sharedNotes, ...(grp.sharedWorkers || []), 'project'].filter(Boolean).join(' '),
            basePriority: 26,
            run: () => {
                toggleProjectGroupCollapsed(grp.id, false);
                if (boards[0]) switchTab(boards[0].id);
                return true;
            },
        });
    });

    (state.projects || []).forEach((b) => {
        if (!b) return;
        const grp = b.groupId ? getProjectGroup(b.groupId) : null;
        const typeAliases = b.type === 'moodinfinite'
            ? 'moodboard canvas'
            : (b.type === 'storyflow' ? 'moodflow storyboard' : 'moodgantt gantt schedule');
        results.push({
            id: `board:${b.id}`,
            scope: 'boards',
            scopeLabel: t('boardsOptgroup') || 'Boards',
            icon: b.type === 'moodgantt' ? 'lucide:gantt-chart' : (b.type === 'storyflow' ? 'lucide:clapperboard' : 'lucide:layout-grid'),
            title: b.name || 'Board',
            subtitle: `${b.type}${grp ? ' · ' + grp.name : ''}`,
            searchText: [b.name, b.type, typeAliases, grp?.name, 'tab board'].filter(Boolean).join(' '),
            basePriority: 25,
            run: () => {
                if (b.groupId) toggleProjectGroupCollapsed(b.groupId, false);
                switchTab(b.id);
                return true;
            },
        });
    });
    return results;
}

function _ensureMoodinfiniteBoardActive() {
    const cur = (state.projects || []).find((p) => p && String(p.id) === String(state.activeProjectId));
    if (cur && cur.type === 'moodinfinite') return true;
    const firstCanvas = (state.projects || []).find((p) => p && p.type === 'moodinfinite');
    if (firstCanvas) {
        if (firstCanvas.groupId) toggleProjectGroupCollapsed(firstCanvas.groupId, false);
        switchTab(firstCanvas.id, { force: true });
        return true;
    }
    showToast(getLanguage() === 'es' ? 'Abrí un tablero Moodinfinite primero.' : 'Open a Moodinfinite board first.', 'info');
    return false;
}

function _runPaletteToolCommand(cmd) {
    if (!cmd) return false;
    if (cmd.boardType === 'moodinfinite' && !_ensureMoodinfiniteBoardActive()) return false;
    if (cmd.tool !== undefined) {
        callHook('setCurrentTool', cmd.tool);
        return true;
    }
    switch (cmd.action) {
        case 'action:add-image':
            dom.imageInput?.click();
            return true;
        case 'action:add-video':
            dom.videoInput?.click();
            return true;
        case 'action:add-pdf':
            document.getElementById('pdf-input')?.click();
            return true;
        case 'action:add-audio':
            callHook('openVoiceRecorderDialog');
            return true;
        case 'action:ai-generate':
            window.ComfyGenNodeManager?.createGenNodeAtCenter?.();
            return true;
        case 'action:add-moodtone':
            document.getElementById('add-moodtone-btn')?.click();
            return true;
        case 'action:crop-image':
            callHook('cropSelectedImage');
            return true;
        case 'action:toggle-layers':
            callHook('toggleLayersPanel');
            return true;
        case 'action:toggle-bookmarks':
            callHook('toggleBookmarksPanel');
            return true;
        case 'action:toggle-snapshots':
            callHook('toggleSnapshotsPanel');
            return true;
        case 'action:presentation-mode':
            callHook('enterPresentationMode', 0);
            return true;
        case 'action:toggle-minimap':
            callHook('toggleMinimapCollapsed');
            return true;
        case 'action:toggle-grid':
            callHook('toggleGridVisibility');
            return true;
        case 'action:toggle-snap':
            callHook('toggleSnapToGrid');
            return true;
        case 'action:share-comment-pin':
            callHook('setCurrentTool', 'shareComment');
            return true;
        case 'action:zoom-in':
            document.getElementById('canvas-zoom-in-btn')?.click();
            return true;
        case 'action:zoom-out':
            document.getElementById('canvas-zoom-out-btn')?.click();
            return true;
        case 'action:zoom-100':
            callHook('resetCanvasZoom', { animate: true });
            return true;
        case 'action:export-png':
            document.getElementById('save-png-btn')?.click();
            return true;
        case 'action:export-svg':
            document.getElementById('export-svg-btn')?.click();
            return true;
        case 'action:copy-clipboard':
            document.getElementById('copy-to-clipboard-btn')?.click();
            return true;
        case 'action:copy-selection-clipboard':
            document.getElementById('copy-selection-clipboard-btn')?.click();
            return true;
        case 'action:auto-arrange':
            callHook('autoAlignSelection');
            return true;
        case 'action:group-items':
            callHook('groupSelectedItems');
            return true;
        case 'action:group-ordered':
            callHook('groupOrderedItems');
            return true;
        case 'action:ungroup-items':
            callHook('ungroupSelectedItems');
            return true;
        case 'action:flip-h':
            document.getElementById('flip-horizontal-btn')?.click();
            return true;
        case 'action:flip-v':
            document.getElementById('flip-vertical-btn')?.click();
            return true;
        case 'action:rotate':
            document.getElementById('rotate-btn')?.click();
            return true;
        case 'action:scale':
            if (typeof window !== 'undefined' && typeof window.setActiveGizmo === 'function') {
                window.setActiveGizmo('scale');
                callHook('requestUpdate');
            }
            return true;
        case 'action:reset-transform':
            document.getElementById('reset-transform-btn')?.click();
            return true;
        case 'action:pin-item':
            document.getElementById('pin-btn')?.click();
            return true;
        case 'action:undo':
            document.getElementById('undo-btn')?.click();
            return true;
        case 'action:redo':
            document.getElementById('redo-btn')?.click();
            return true;
        case 'action:save-local':
            document.getElementById('save-project-btn')?.click();
            return true;
        case 'action:open-local':
            document.getElementById('load-project-btn')?.click();
            return true;
        case 'action:open-help':
            document.getElementById('open-help-btn')?.click();
            return true;
        case 'action:local-remove-bg':
            callHook('removeBgLocalSelected');
            return true;
        case 'action:image-fx':
            callHook('openImageFxPanel');
            return true;
        case 'action:font-studio':
            callHook('openFontStudioForSelection');
            return true;
        case 'action:shader-fill':
            callHook('openShaderFillPanel');
            return true;
        case 'action:frame-autolayout':
            callHook('openFrameAutoLayoutPanel');
            return true;
        case 'action:bind-token':
            callHook('openTokenBindPopover');
            return true;
        case 'action:open-folder-project':
            callHook('openProjectFromFolder');
            return true;
        case 'action:save-folder-project':
            callHook('saveProjectToFolder');
            return true;
        default:
            return false;
    }
}

function _collectCommandResults() {
    const ro = isShareReadOnly();
    const isEs = getLanguage() === 'es';
    const builtInCommands = [
        {
            id: 'cmd:toggle-moodprompts',
            title: isEs ? 'Alternar panel Moodprompts' : 'Toggle Moodprompts Sidepanel',
            subtitle: isEs ? 'Abrir o cerrar el cajón global de Moodprompts' : 'Open or close global Moodprompts drawer',
            keywords: 'moodprompts prompts sidepanel panel',
            shortcut: MOODINFINITE_SHORTCUTS.moodprompts,
            icon: 'lucide:sparkles',
            readOnlySafe: false,
            run: () => toggleMoodprompts(),
        },
        {
            id: 'cmd:new-moodinfinite',
            title: isEs ? 'Nuevo Moodboard' : 'New Moodboard',
            subtitle: isEs ? 'Crear un nuevo tablero lienzo Moodinfinite' : 'Create a new Moodinfinite canvas board',
            keywords: 'new moodboard canvas board crear tablero',
            shortcut: MOODINFINITE_SHORTCUTS.newBoard,
            icon: 'lucide:layout-grid',
            readOnlySafe: false,
            run: () => createNewProject('moodinfinite'),
        },
        {
            id: 'cmd:new-storyflow',
            title: isEs ? 'Nuevo Moodflow' : 'New Moodflow',
            subtitle: isEs ? 'Crear una nueva pestaña de storyboard Moodflow' : 'Create a new Moodflow storyboard tab',
            keywords: 'new moodflow storyflow storyboard crear',
            icon: 'lucide:clapperboard',
            readOnlySafe: false,
            run: () => createNewProject('storyflow'),
        },
        {
            id: 'cmd:new-moodgantt',
            title: isEs ? 'Nuevo Moodgantt' : 'New Moodgantt',
            subtitle: isEs ? 'Crear un nuevo cronograma Moodgantt' : 'Create a new Moodgantt production schedule tab',
            keywords: 'new moodgantt timeline schedule gantt',
            icon: 'lucide:gantt-chart',
            readOnlySafe: false,
            run: () => createNewProject('moodgantt'),
        },
        {
            id: 'cmd:new-project-group',
            title: isEs ? 'Nuevo Grupo de Proyecto' : 'New Project Group',
            subtitle: isEs ? 'Agrupar tableros en un proyecto con color' : 'Group boards into a colored tab project',
            keywords: 'new project group folder tab group proyecto',
            icon: 'lucide:folder-plus',
            readOnlySafe: false,
            run: () => openNewProjectGroupDialog(),
        },
        {
            id: 'cmd:export-bundle',
            title: isEs ? 'Exportar Proyecto (.moodbundle)' : 'Export Project (.moodbundle)',
            subtitle: isEs ? 'Exportar el proyecto activo como paquete .moodbundle' : 'Export active project group as a .moodbundle archive',
            keywords: 'export moodbundle bundle zip project',
            icon: 'lucide:archive',
            readOnlySafe: false,
            run: () => {
                const active = state.projects.find((p) => p && String(p.id) === String(state.activeProjectId));
                if (!active?.groupId) {
                    showToast('Select a board inside a Project Group first.', 'info');
                    return false;
                }
                return callHook('exportProjectBundle', active.groupId);
            },
        },
        {
            id: 'cmd:save-drive',
            title: isEs ? 'Guardar en Google Drive' : 'Save to Drive',
            subtitle: isEs ? 'Subir tablero o paquete activo a Google Drive' : 'Upload active board or project bundle to Google Drive',
            keywords: 'save to drive cloud sync google drive',
            shortcut: MOODINFINITE_SHORTCUTS.saveDrive,
            icon: 'lucide:cloud-upload',
            readOnlySafe: false,
            run: () => {
                if (typeof window !== 'undefined' && window.CloudSync) {
                    if (typeof window.CloudSync.saveActiveTarget === 'function') {
                        return window.CloudSync.saveActiveTarget(false);
                    }
                    if (typeof window.CloudSync.saveCurrentProject === 'function') {
                        return window.CloudSync.saveCurrentProject(false);
                    }
                }
                return false;
            },
        },
        {
            id: 'cmd:delete-board',
            title: isEs ? 'Eliminar / Cerrar Tablero Activo' : 'Delete / Close Active Board',
            subtitle: isEs ? 'Cerrar la pestaña activa' : 'Close the active tab',
            keywords: 'delete close board tab remove eliminar',
            icon: 'lucide:trash-2',
            readOnlySafe: false,
            run: () => closeTab(state.activeProjectId),
        },
        {
            id: 'cmd:fit-view',
            title: isEs ? 'Encuadrar / Centrar Vista' : 'Fit / Center Canvas View',
            subtitle: isEs ? 'Ajustar todos los elementos a la pantalla' : 'Center or fit items in the active viewport',
            keywords: 'fit center zoom reset view canvas encuadrar',
            shortcut: MOODINFINITE_SHORTCUTS.focusSelection,
            icon: 'lucide:maximize-2',
            readOnlySafe: true,
            run: () => {
                if (state.items.length > 0) callHook('focusOnSelection');
                else callHook('centerView');
            },
        },
        {
            id: 'cmd:toggle-lang',
            title: isEs ? 'Cambiar Idioma (EN / ES)' : 'Toggle Language (EN / ES)',
            subtitle: isEs ? 'Alternar idioma entre inglés y español' : 'Switch interface language between English and Spanish',
            keywords: 'language idiom english spanish es en idioma',
            icon: 'lucide:languages',
            readOnlySafe: true,
            run: () => {
                if (typeof window !== 'undefined' && window.MoodI18n?.toggleLanguage) {
                    window.MoodI18n.toggleLanguage();
                } else if (typeof window !== 'undefined' && window.MoodI18n?.setLanguage) {
                    const next = isEs ? 'en' : 'es';
                    window.MoodI18n.setLanguage(next);
                }
            },
        },
    ];

    const toolCmds = PALETTE_TOOL_COMMANDS.map((cmd) => ({
        id: cmd.id,
        title: isEs && cmd.titleEs ? cmd.titleEs : cmd.title,
        subtitle: isEs && cmd.subtitleEs ? cmd.subtitleEs : cmd.subtitle,
        keywords: `${cmd.title} ${cmd.titleEs || ''} ${cmd.keywords || ''}`,
        shortcut: cmd.shortcut || '',
        icon: cmd.icon,
        readOnlySafe: cmd.readOnlySafe === true,
        basePriority: 22,
        run: () => _runPaletteToolCommand(cmd),
    }));

    const allCmds = [...toolCmds, ...builtInCommands, ..._customCommands];
    return allCmds
        .filter((cmd) => !ro || cmd.readOnlySafe === true)
        .map((cmd) => ({
            id: cmd.id,
            scope: 'commands',
            scopeLabel: t('scopeCommands') || 'Command',
            icon: cmd.icon || 'lucide:terminal',
            title: cmd.title,
            subtitle: cmd.subtitle || '',
            shortcut: cmd.shortcut || '',
            searchText: `${cmd.title} ${cmd.subtitle || ''} ${cmd.keywords || ''} ${cmd.shortcut || ''}`,
            basePriority: cmd.basePriority || 20,
            run: cmd.run,
        }));
}

export function searchCommandPalette(query, scopeOverride = null) {
    const parsed = _parseQuery(query);
    const effectiveScope = parsed.forcedScope || scopeOverride || _activeScope || 'all';

    let candidates = [];
    if (effectiveScope === 'all' || effectiveScope === 'canvas') candidates.push(..._collectCanvasResults());
    if (effectiveScope === 'all' || effectiveScope === 'prompts') candidates.push(..._collectPromptResults());
    if (effectiveScope === 'all' || effectiveScope === 'flow') candidates.push(..._collectFlowResults());
    if (effectiveScope === 'all' || effectiveScope === 'gantt') candidates.push(..._collectGanttResults());
    if (effectiveScope === 'all' || effectiveScope === 'boards') candidates.push(..._collectBoardAndProjectResults());
    if (effectiveScope === 'all' || effectiveScope === 'commands') candidates.push(..._collectCommandResults());

    for (const providerFn of _customProviders) {
        try {
            const extra = providerFn(parsed, effectiveScope);
            if (Array.isArray(extra)) candidates.push(...extra);
        } catch (err) {
            console.warn('[CommandPalette] Custom provider error:', err);
        }
    }

    const scored = [];
    for (const item of candidates) {
        if (!item) continue;
        const score = _scoreCandidate(item, parsed);
        if (score >= 0) {
            scored.push({ ...item, _score: score });
        }
    }
    scored.sort((a, b) => b._score - a._score);
    return scored.slice(0, MAX_RENDERED_RESULTS);
}

function _renderResults() {
    const listEl = _getResultsEl();
    const inputEl = _getInputEl();
    const statusEl = typeof document !== 'undefined' ? document.getElementById('cmd-palette-status') : null;
    if (!listEl) return;

    const query = inputEl ? inputEl.value : '';
    const parsed = _parseQuery(query);
    if (parsed.forcedScope && parsed.forcedScope !== _activeScope) {
        _syncScopeTabsUI();
    }

    _currentResults = searchCommandPalette(query, parsed.forcedScope || _activeScope);
    if (_activeIndex >= _currentResults.length) _activeIndex = Math.max(0, _currentResults.length - 1);

    listEl.replaceChildren();
    if (_currentResults.length === 0) {
        const emptyLi = document.createElement('li');
        emptyLi.className = 'cmd-palette-empty';
        emptyLi.setAttribute('role', 'option');
        emptyLi.setAttribute('aria-disabled', 'true');
        emptyLi.textContent = 'No matching items found.';
        listEl.appendChild(emptyLi);
        if (inputEl) inputEl.setAttribute('aria-activedescendant', '');
        if (statusEl) statusEl.textContent = '0 results';
        return;
    }

    _currentResults.forEach((item, idx) => {
        const li = document.createElement('li');
        li.id = `cmd-opt-${idx}`;
        li.className = 'cmd-result-item' + (idx === _activeIndex ? ' is-active' : '');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', idx === _activeIndex ? 'true' : 'false');

        const mainDiv = document.createElement('div');
        mainDiv.className = 'cmd-result-main';

        const iconWrap = document.createElement('span');
        iconWrap.className = 'cmd-result-icon';
        const iconEl = document.createElement('iconify-icon');
        iconEl.setAttribute('icon', item.icon || 'lucide:search');
        iconEl.setAttribute('width', '15');
        iconEl.setAttribute('height', '15');
        iconEl.setAttribute('aria-hidden', 'true');
        iconWrap.appendChild(iconEl);

        const textWrap = document.createElement('div');
        textWrap.className = 'cmd-result-text';
        const titleEl = document.createElement('span');
        titleEl.className = 'cmd-result-title';
        titleEl.textContent = item.title || '';
        textWrap.appendChild(titleEl);
        if (item.subtitle) {
            const subEl = document.createElement('span');
            subEl.className = 'cmd-result-sub';
            subEl.textContent = item.subtitle;
            textWrap.appendChild(subEl);
        }

        mainDiv.append(iconWrap, textWrap);

        const metaDiv = document.createElement('div');
        metaDiv.className = 'cmd-result-meta';
        if (item.shortcut) {
            const kbdEl = document.createElement('kbd');
            kbdEl.className = 'cmd-result-shortcut';
            kbdEl.textContent = formatShortcutForPlatform(item.shortcut);
            metaDiv.appendChild(kbdEl);
        }
        if (item.scopeLabel) {
            const badge = document.createElement('span');
            badge.className = 'cmd-result-scope';
            badge.textContent = item.scopeLabel;
            metaDiv.appendChild(badge);
        }

        li.append(mainDiv, metaDiv);
        li.addEventListener('mouseenter', () => {
            _setActiveIndex(idx, { scroll: false });
        });
        li.addEventListener('click', (e) => {
            e.preventDefault();
            _executeResult(idx);
        });
        listEl.appendChild(li);
    });

    if (inputEl) {
        inputEl.setAttribute('aria-activedescendant', `cmd-opt-${_activeIndex}`);
    }
    if (statusEl) {
        statusEl.textContent = `${_currentResults.length} results`;
    }
}

function _setActiveIndex(idx, { scroll = true } = {}) {
    if (!_currentResults.length) return;
    _activeIndex = ((idx % _currentResults.length) + _currentResults.length) % _currentResults.length;
    const listEl = _getResultsEl();
    const inputEl = _getInputEl();
    if (!listEl) return;
    const opts = listEl.querySelectorAll('[role="option"]');
    opts.forEach((opt, i) => {
        const active = i === _activeIndex;
        opt.classList.toggle('is-active', active);
        opt.setAttribute('aria-selected', active ? 'true' : 'false');
        if (active && scroll) opt.scrollIntoView?.({ block: 'nearest' });
    });
    if (inputEl) inputEl.setAttribute('aria-activedescendant', `cmd-opt-${_activeIndex}`);
}

function _executeResult(idx = _activeIndex) {
    const item = _currentResults[idx];
    if (!item || typeof item.run !== 'function') return false;
    _recordRecent(item.id, item.title);
    closeCommandPalette({ restoreFocus: false });
    if (typeof window !== 'undefined' && window.innerWidth <= 768 && item.scope !== 'prompts' && item.id !== 'cmd:toggle-moodprompts') {
        closeMoodprompts({ preservePreference: true, restoreFocus: false });
    }
    try {
        item.run();
    } catch (err) {
        console.error('[CommandPalette] Execution failed:', err);
    }
    return true;
}

export function openCommandPalette({ query = null, scope = null } = {}) {
    const dialog = _getDialogEl();
    const inputEl = _getInputEl();
    if (!dialog) return false;
    if (_hasBlockingOtherDialog()) return false;

    if (!dialog.open) {
        _returnFocusEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (typeof dialog.showModal === 'function') {
            dialog.showModal();
        } else {
            dialog.setAttribute('open', '');
        }
        if (_dialogDismissCleanup) _dialogDismissCleanup();
        _dialogDismissCleanup = setupDialogDismiss(dialog, {
            onCancel: () => closeCommandPalette({ restoreFocus: true }),
        });
    }

    _activeScope = scope && SCOPE_ORDER.includes(scope) ? scope : 'all';
    _activeIndex = 0;
    _syncScopeTabsUI();
    if (inputEl) {
        inputEl.value = typeof query === 'string' ? query : '';
        try { inputEl.focus({ preventScroll: true }); } catch (_) {}
    }
    _renderResults();
    return true;
}

export function closeCommandPalette({ restoreFocus = true } = {}) {
    const dialog = _getDialogEl();
    if (!dialog || !dialog.open) return false;
    try {
        dialog.close();
    } catch (_) {
        dialog.removeAttribute('open');
    }
    if (_dialogDismissCleanup) {
        _dialogDismissCleanup();
        _dialogDismissCleanup = null;
    }
    if (restoreFocus && _returnFocusEl && _returnFocusEl.isConnected && typeof _returnFocusEl.focus === 'function') {
        try { _returnFocusEl.focus({ preventScroll: true }); } catch (_) {}
    }
    _returnFocusEl = null;
    return true;
}

export function toggleCommandPalette() {
    const dialog = _getDialogEl();
    if (dialog && dialog.open) {
        return closeCommandPalette({ restoreFocus: true });
    }
    return openCommandPalette();
}

export function setupSearchPaletteListeners() {
    if (_listenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    _listenersBound = true;

    _syncShortcutBadges();
    window.addEventListener('moodinfinite:lang-change', () => {
        _syncShortcutBadges();
    });

    const triggerBtn = dom.commandPaletteBtn || document.getElementById('command-palette-btn');
    if (triggerBtn) {
        triggerBtn.addEventListener('click', () => {
            toggleCommandPalette();
        });
    }

    const closeBtn = document.getElementById('cmd-palette-close-btn');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => closeCommandPalette({ restoreFocus: true }));
    }

    const dialog = _getDialogEl();
    if (dialog) {
        dialog.addEventListener('close', () => {
            if (_dialogDismissCleanup) {
                _dialogDismissCleanup();
                _dialogDismissCleanup = null;
            }
        });
    }

    document.querySelectorAll('#command-palette-dialog .cmd-scope-tab[data-scope]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const sc = tabBtn.dataset.scope;
            if (!sc || !SCOPE_ORDER.includes(sc)) return;
            _activeScope = sc;
            _activeIndex = 0;
            _syncScopeTabsUI();
            _renderResults();
            _getInputEl()?.focus?.({ preventScroll: true });
        });
    });

    const inputEl = _getInputEl();
    if (inputEl) {
        inputEl.addEventListener('compositionstart', () => { _isComposing = true; });
        inputEl.addEventListener('compositionend', () => {
            _isComposing = false;
            _renderResults();
        });
        inputEl.addEventListener('input', () => {
            _activeIndex = 0;
            _renderResults();
        });
        inputEl.addEventListener('keydown', (e) => {
            if (e.isComposing || e.keyCode === 229 || _isComposing) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                }
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                _setActiveIndex(_activeIndex + 1);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                _setActiveIndex(_activeIndex - 1);
            } else if (e.key === 'Tab') {
                e.preventDefault();
                const dir = e.shiftKey ? -1 : 1;
                const curIdx = SCOPE_ORDER.indexOf(_activeScope);
                const nextIdx = (curIdx + dir + SCOPE_ORDER.length) % SCOPE_ORDER.length;
                _activeScope = SCOPE_ORDER[nextIdx];
                _activeIndex = 0;
                _syncScopeTabsUI();
                _renderResults();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                _executeResult(_activeIndex);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeCommandPalette({ restoreFocus: true });
            }
        });
    }

    // Capture-phase hotkeys: Unmodified F3 + Ctrl/Cmd+K
    window.addEventListener('keydown', (e) => {
        if (e.repeat || e.isComposing || e.keyCode === 229 || _isComposing) return;
        if (_hasBlockingOtherDialog()) return;

        const isUnmodifiedF3 = e.key === 'F3' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
        const isModK = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'k';

        if (!isUnmodifiedF3 && !isModK) return;
        e.preventDefault();
        toggleCommandPalette();
    }, true);
}

export const CommandPalette = {
    open: openCommandPalette,
    close: closeCommandPalette,
    toggle: toggleCommandPalette,
    search: searchCommandPalette,
    registerProvider: (fn) => { if (typeof fn === 'function') _customProviders.push(fn); },
    registerCommand: (cmd) => { if (cmd && cmd.id && typeof cmd.run === 'function') _customCommands.push(cmd); },
    setupListeners: setupSearchPaletteListeners,
};

if (typeof window !== 'undefined') {
    window.CommandPalette = CommandPalette;
}
