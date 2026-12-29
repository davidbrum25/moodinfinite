// Layer 2 (Rank R20): Multi-Tab Workspace, Chrome/Firefox Project Tab-Groups (Desktop & Mobile),
// UUID Workspace Migration, ProjectContext Cross-Board Sharing, Drag-Reorder, Palettes & Asset Library
// Imports only R0 (color-utils, i18n) and R1 (state, ui-modals, storage, history). Zero upward imports.

import { contrastInk, generatePalette } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    emit,
    callHook,
    hasHook,
    isShareReadOnly,
    CANVAS_TEMPLATES,
    PROJECT_GROUP_COLORS,
    getProjectGroupColorHex,
    normalizeProjectGroup,
    _isSafeImportedImageRef,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
    ganttToday,
    ganttFormatDate,
    ganttAddMonths,
    getSharedWorkers,
    getActiveProject,
} from './state.js';
import {
    openModal,
    closeModal,
    openConfirmationModal,
    setupDialogDismiss,
    isDialogElement,
    showAndPositionMenu,
    showToast,
} from './ui-modals.js';
import {
    storageReplacer,
    historyReplacer,
    restoreImages,
    _restoreProjectItemsAndAlignHistory,
    captureVideoFrameCache,
    pauseAndReleaseVideos,
    pruneUnusedMediaCaches,
    scheduleOrphanMediaPrune,
    scheduleAutoSave,
    saveToBrowser,
    saveDefaultTheme,
    applySettingsToUI,
    ensureImageInCache,
    _stripSyncMetadata,
    markBoardDirty,
    markMetaDirty,
} from './storage.js';
import {
    HistoryManager,
    serializeBoardForHistory,
    updateUndoRedoButtonState,
} from './history.js';
import {
    buildAssetLibraryIndex,
    filterAssetLibraryItems,
    classifyOrientation,
    formatAspectLabel,
} from './asset-library-index.js';
import {
    peekAssetThumbnail,
    requestAssetThumbnail,
} from './media-lod.js';

export let isTabSwitcherOpen = false;
export let tabSwitcherSelectedIndex = -1;

export let tabDragAutoScrollTimer = null;
export let tabDragAutoScrollDir = 0;
export let tabDragLastClientX = null;
export const TAB_DRAG_EDGE_ZONE = 40;
export const TAB_DRAG_SCROLL_STEP = 10;
export const TAB_DRAG_SCROLL_INTERVAL_MS = 16;

export const colorPalettes = [
    { bg: '#121110', accent: '#D4A359', grid: '#F4F1EA' },
    { bg: '#f8f9fa', accent: '#007bff', grid: '#ced4da' },
    { bg: '#fdf6e3', accent: '#cb4b16', grid: '#93a1a1' },
    { bg: '#002b36', accent: '#268bd2', grid: '#586e75' },
    { bg: '#2e3440', accent: '#88c0d0', grid: '#4c566a' },
    { bg: '#282a36', accent: '#ff79c6', grid: '#44475a' },
    { bg: '#282828', accent: '#fabd2f', grid: '#504945' },
    { bg: '#191724', accent: '#eb6f92', grid: '#555169' },
    { bg: '#2c3d33', accent: '#a7c957', grid: '#6a7d6d' },
    { bg: '#bfbfbf', accent: '#fe345c', grid: '#000000' },
    { bg: '#121110', accent: '#2589BD', grid: '#F4F1EA' },
];

let _projectListenersBound = false;
let _activeAddMenuGroupId = null;
let _activeSettingsGroupId = null;
let _draftSettingsWorkers = [];
let _draftSettingsVariables = {};
let _newGroupDraftColor = 'amber';
let _reopenMobileTabsAfterNewGroup = false;

// ── SCROLL & SWITCHER HELPERS ──

export function updateScrollIndicators() {
    if (!dom.tabsList) return;
    const container = dom.tabsList.closest('.tabs-list-container');
    const hasOverflow = dom.tabsList.scrollWidth > dom.tabsList.clientWidth + 1;
    const scrollBuffer = 4;
    const canLeft = hasOverflow && dom.tabsList.scrollLeft > scrollBuffer;
    const canRight = hasOverflow && dom.tabsList.scrollLeft < (dom.tabsList.scrollWidth - dom.tabsList.clientWidth - scrollBuffer);
    if (dom.leftScrollIndicator) {
        dom.leftScrollIndicator.classList.toggle('visible', canLeft);
        dom.leftScrollIndicator.setAttribute('aria-hidden', canLeft ? 'false' : 'true');
    }
    if (dom.rightScrollIndicator) {
        dom.rightScrollIndicator.classList.toggle('visible', canRight);
        dom.rightScrollIndicator.setAttribute('aria-hidden', canRight ? 'false' : 'true');
    }
    if (container) {
        container.classList.toggle('can-scroll-left', canLeft);
        container.classList.toggle('can-scroll-right', canRight);
    }
}

export function scrollActiveTabIntoView() {
    if (!dom.tabsList || state.activeProjectId == null) return;
    const activeIdStr = String(state.activeProjectId);
    const activeTab = Array.from(dom.tabsList.querySelectorAll('.tab-item'))
        .find((el) => el.dataset.id === activeIdStr)
        || dom.tabsList.querySelector('.tab-item.active');
    if (!activeTab) {
        updateScrollIndicators();
        return;
    }
    const listRect = dom.tabsList.getBoundingClientRect();
    if (listRect.width <= 0) {
        updateScrollIndicators();
        return;
    }
    const tabRect = activeTab.getBoundingClientRect();
    if (tabRect.width <= 0) {
        updateScrollIndicators();
        return;
    }
    let targetLeft = tabRect.left;
    let targetRight = tabRect.right;
    const groupEl = activeTab.closest('.tab-group');
    const groupHeader = (!activeTab.previousElementSibling && groupEl)
        ? groupEl.querySelector('.tab-group-header')
        : null;
    if (groupHeader) {
        const headerRect = groupHeader.getBoundingClientRect();
        if (headerRect.width > 0) {
            targetLeft = Math.min(targetLeft, headerRect.left - 44);
        }
    }
    const groupAddBtn = groupEl?.querySelector('.tab-group-add-btn');
    if (groupAddBtn) {
        const addBtnRect = groupAddBtn.getBoundingClientRect();
        if (addBtnRect.width > 0 && (activeTab.nextElementSibling === groupAddBtn || addBtnRect.right > tabRect.right)) {
            targetRight = Math.max(targetRight, addBtnRect.right + 44);
        }
    }
    const maxScroll = Math.max(0, dom.tabsList.scrollWidth - dom.tabsList.clientWidth);
    if (!activeTab.previousElementSibling && (!groupEl || !groupEl.previousElementSibling) && targetLeft < listRect.left) {
        dom.tabsList.scrollLeft = 0;
    } else if (!activeTab.nextElementSibling && !groupAddBtn && targetRight > listRect.right) {
        dom.tabsList.scrollLeft = maxScroll;
    } else if (targetLeft < listRect.left) {
        dom.tabsList.scrollLeft = Math.max(0, dom.tabsList.scrollLeft - (listRect.left - targetLeft));
    } else if (targetRight > listRect.right) {
        dom.tabsList.scrollLeft = Math.min(maxScroll, dom.tabsList.scrollLeft + (targetRight - listRect.right));
    }
    updateScrollIndicators();
}

// ── TAB SWITCHER ──
export function showTabSwitcher() {
    isTabSwitcherOpen = true;
    const overlay = document.getElementById('tab-switcher-overlay');
    const modal = document.getElementById('tab-switcher-modal');
    if (!overlay || !modal) return;
    modal.innerHTML = '';

    if (state.projects.length === 0) return;

    const currentIdx = state.projects.findIndex((p) => String(p.id) === String(state.activeProjectId));
    tabSwitcherSelectedIndex = (currentIdx + 1) % state.projects.length;

    state.projects.forEach((proj, idx) => {
        const item = document.createElement('div');
        item.className = 'tab-switcher-item' + (idx === tabSwitcherSelectedIndex ? ' active' : '');
        item.dataset.index = idx;

        const iconDiv = document.createElement('div');
        iconDiv.className = 'tab-switcher-icon';

        let iconStr = 'lucide:layout-template';
        if (proj.type === 'moodgantt') iconStr = 'lucide:bar-chart-horizontal';
        else if (proj.type === 'storyflow') iconStr = 'lucide:layout-dashboard';
        else if (proj.type === 'doc') iconStr = 'lucide:file-text';

        iconDiv.innerHTML = `<iconify-icon icon="${iconStr}" width="18" height="18"></iconify-icon>`;

        const details = document.createElement('div');
        details.className = 'tab-switcher-details';

        const name = document.createElement('span');
        name.className = 'tab-switcher-name';
        const grp = proj.groupId ? getProjectGroup(proj.groupId) : null;
        name.textContent = grp ? `${grp.name} · ${proj.name}` : proj.name;

        const type = document.createElement('span');
        type.className = 'tab-switcher-type';
        type.textContent = proj.type === 'storyflow' ? 'Moodflow'
            : proj.type === 'moodgantt' ? 'Moodgantt'
            : proj.type;

        details.append(name, type);
        item.append(iconDiv, details);

        item.addEventListener('mouseenter', () => {
            tabSwitcherSelectedIndex = idx;
            updateTabSwitcherSelection();
        });
        item.addEventListener('click', () => {
            tabSwitcherSelectedIndex = idx;
            executeTabSwitch();
        });

        modal.appendChild(item);
    });

    overlay.style.display = 'flex';
}

export function updateTabSwitcherSelection() {
    const modal = document.getElementById('tab-switcher-modal');
    if (!modal) return;
    const itemEls = modal.querySelectorAll('.tab-switcher-item');
    itemEls.forEach((item, idx) => {
        if (idx === tabSwitcherSelectedIndex) {
            item.classList.add('active');
            item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } else {
            item.classList.remove('active');
        }
    });
}

export function cycleTabSwitcher() {
    if (!isTabSwitcherOpen || state.projects.length === 0) return;
    tabSwitcherSelectedIndex = (tabSwitcherSelectedIndex + 1) % state.projects.length;
    updateTabSwitcherSelection();
}

export function cycleTabSwitcherReverse() {
    if (!isTabSwitcherOpen || state.projects.length === 0) return;
    tabSwitcherSelectedIndex = (tabSwitcherSelectedIndex - 1 + state.projects.length) % state.projects.length;
    updateTabSwitcherSelection();
}

export function executeTabSwitch() {
    if (!isTabSwitcherOpen) return;
    const proj = state.projects[tabSwitcherSelectedIndex];
    if (proj) {
        if (proj.groupId) {
            const grp = getProjectGroup(proj.groupId);
            if (grp && grp.collapsed) {
                grp.collapsed = false;
                markMetaDirty('project_groups');
                renderTabs();
            }
        }
        switchTab(proj.id);
    }
    closeTabSwitcher();
}

export function closeTabSwitcher() {
    isTabSwitcherOpen = false;
    const overlay = document.getElementById('tab-switcher-overlay');
    if (overlay) overlay.style.display = 'none';
}

// ── UUID GENERATION & WORKSPACE MIGRATION ──

export function nextProjectId() {
    const genUuid = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? () => 'b_' + crypto.randomUUID()
        : () => `b_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    let id = genUuid();
    while (state.projects.some((p) => String(p?.id) === id)) {
        id = genUuid();
    }
    return id;
}

export function nextProjectGroupId() {
    const genUuid = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? () => 'pg_' + crypto.randomUUID()
        : () => `pg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    let id = genUuid();
    const groups = Array.isArray(state.projectGroups) ? state.projectGroups : [];
    while (groups.some((g) => String(g?.id) === id)) {
        id = genUuid();
    }
    return id;
}

function _isLegacyBoardId(rawId) {
    if (rawId == null || rawId === '') return true;
    if (typeof rawId === 'number') return true;
    return /^\d+$/.test(String(rawId).trim());
}

export function _normalizeProjectOrdering(list = state.projects) {
    if (!Array.isArray(list)) return [];
    const validGroupIds = new Set((state.projectGroups || []).map((g) => String(g.id)));
    list.forEach((p) => {
        if (!p || typeof p !== 'object') return;
        if (p.pinned) {
            p.groupId = null;
        } else if (p.groupId != null) {
            const gStr = String(p.groupId).trim();
            p.groupId = validGroupIds.has(gStr) ? gStr : null;
        } else {
            p.groupId = null;
        }
    });

    const pinned = [];
    const unpinned = [];
    list.forEach((p) => {
        if (!p || typeof p !== 'object') return;
        if (p.pinned) pinned.push(p);
        else unpinned.push(p);
    });

    const orderedUnpinned = [];
    const emittedGroups = new Set();
    unpinned.forEach((p) => {
        if (!p.groupId) {
            orderedUnpinned.push(p);
            return;
        }
        if (emittedGroups.has(p.groupId)) return;
        emittedGroups.add(p.groupId);
        unpinned.forEach((candidate) => {
            if (candidate.groupId === p.groupId) orderedUnpinned.push(candidate);
        });
    });

    list.length = 0;
    list.push(...pinned, ...orderedUnpinned);
    return list;
}

export function migrateWorkspaceIds(projectsList = state.projects, { activeProjectId = state.activeProjectId } = {}) {
    if (!Array.isArray(state.projectGroups)) {
        state.projectGroups = [];
    } else {
        state.projectGroups = state.projectGroups
            .filter((g) => g && typeof g === 'object')
            .map((g) => normalizeProjectGroup(g));
    }

    const list = Array.isArray(projectsList) ? projectsList : [];
    const idMap = new Map();
    const usedIds = new Set();

    list.forEach((p) => {
        if (!p || typeof p !== 'object') return;
        const oldStr = p.id != null ? String(p.id) : '';
        if (_isLegacyBoardId(p.id) || usedIds.has(oldStr)) {
            let newId;
            do {
                newId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
                    ? 'b_' + crypto.randomUUID()
                    : `b_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            } while (usedIds.has(newId));
            usedIds.add(newId);
            if (oldStr) idMap.set(oldStr, newId);
            p.id = newId;
            markBoardDirty(newId);
        } else {
            usedIds.add(oldStr);
        }
        if (p.pinned === undefined) p.pinned = false;
        if (p.groupId === undefined) p.groupId = null;
    });

    let nextActiveId = activeProjectId;
    if (nextActiveId != null && idMap.has(String(nextActiveId))) {
        nextActiveId = idMap.get(String(nextActiveId));
    }
    if (activeProjectId === state.activeProjectId && nextActiveId != null) {
        state.activeProjectId = nextActiveId;
    }

    if (idMap.size > 0) {
        const remapItems = (arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((item) => {
                if (!item || typeof item !== 'object') return;
                if (item.ganttLink && typeof item.ganttLink === 'object' && item.ganttLink.projectId != null) {
                    const mapped = idMap.get(String(item.ganttLink.projectId));
                    if (mapped) item.ganttLink.projectId = mapped;
                }
                if (item.type === 'group' && Array.isArray(item.items)) {
                    remapItems(item.items);
                }
            });
        };
        list.forEach((p) => {
            if (!p || !p.data) return;
            if (p.type === 'moodinfinite') {
                remapItems(p.data.items);
            } else if (p.type === 'storyflow' && Array.isArray(p.data.frames)) {
                p.data.frames.forEach((frame) => {
                    if (frame?.meta?.linkedGanttBoardId != null) {
                        const mapped = idMap.get(String(frame.meta.linkedGanttBoardId));
                        if (mapped) frame.meta.linkedGanttBoardId = mapped;
                    }
                });
            } else if (p.type === 'moodgantt' && Array.isArray(p.data.groups)) {
                p.data.groups.forEach((grp) => {
                    (grp?.tasks || []).forEach((task) => {
                        if (task && task.sourceBoardId != null) {
                            const mapped = idMap.get(String(task.sourceBoardId));
                            if (mapped) task.sourceBoardId = mapped;
                        }
                    });
                });
            }
            markBoardDirty(p.id);
        });
        markMetaDirty('workspace');
    }

    _normalizeProjectOrdering(list);

    return {
        migratedCount: idMap.size,
        activeProjectId: nextActiveId,
        idMap,
    };
}

// ── PROJECT GROUPS (CHROME/FIREFOX TAB GROUPS) & PROJECT CONTEXT ──

export function getProjectGroup(groupId) {
    if (!groupId || !Array.isArray(state.projectGroups)) return null;
    const key = String(groupId);
    return state.projectGroups.find((g) => g && String(g.id) === key) || null;
}

export function getProjectGroupForBoard(boardId = state.activeProjectId) {
    if (boardId == null || !Array.isArray(state.projects)) return null;
    const board = state.projects.find((p) => p && String(p.id) === String(boardId));
    if (!board || !board.groupId) return null;
    return getProjectGroup(board.groupId);
}

export function getBoardsInGroup(groupId) {
    if (!groupId || !Array.isArray(state.projects)) return [];
    const key = String(groupId);
    return state.projects.filter((p) => p && p.groupId != null && String(p.groupId) === key);
}

export function getEffectiveWorkers(boardId = state.activeProjectId) {
    const group = getProjectGroupForBoard(boardId);
    const seen = new Set();
    const list = [];
    const add = (raw) => {
        const clean = String(raw || '').trim();
        const low = clean.toLowerCase();
        if (!clean || seen.has(low)) return;
        seen.add(low);
        list.push(clean);
    };
    if (group && Array.isArray(group.sharedWorkers)) {
        group.sharedWorkers.forEach(add);
    }
    (getSharedWorkers() || []).forEach(add);
    return list;
}

export function getEffectiveVariables(boardId = state.activeProjectId) {
    const globalVars = (state.moodpromptsStore && state.moodpromptsStore.variables && typeof state.moodpromptsStore.variables === 'object')
        ? state.moodpromptsStore.variables
        : {};
    const group = getProjectGroupForBoard(boardId);
    const groupVars = (group && group.sharedVariables && typeof group.sharedVariables === 'object')
        ? group.sharedVariables
        : {};
    return { ...globalVars, ...groupVars };
}

export function getProjectContext(boardId = state.activeProjectId) {
    const board = (Array.isArray(state.projects) && boardId != null)
        ? state.projects.find((p) => p && String(p.id) === String(boardId)) || null
        : null;
    const group = board && board.groupId ? getProjectGroup(board.groupId) : null;
    return {
        board,
        group,
        boards: group ? getBoardsInGroup(group.id) : (board ? [board] : []),
        workers: getEffectiveWorkers(boardId),
        variables: getEffectiveVariables(boardId),
    };
}

export const ProjectContext = {
    getProjectGroup,
    getProjectGroupForBoard,
    getBoardsInGroup,
    getEffectiveWorkers,
    getEffectiveVariables,
    getProjectContext,
};

export function getDeduplicatedProjectGroupName(baseName) {
    const clean = String(baseName || '').trim() || 'Project 1';
    const existing = new Set((state.projectGroups || []).map((g) => String(g?.name || '').toLowerCase()));
    if (!existing.has(clean.toLowerCase())) return clean;
    let n = 2;
    while (existing.has(`${clean} (${n})`.toLowerCase())) n++;
    return `${clean} (${n})`;
}

export function createNewProject(type, opts = null) {
    const targetGroupId = (opts && typeof opts.groupId === 'string' && getProjectGroup(opts.groupId))
        ? opts.groupId
        : null;
    const activate = !opts || opts.activate !== false;
    const newId = nextProjectId();
    const initialWorkers = targetGroupId
        ? getEffectiveWorkersForGroup(targetGroupId)
        : getSharedWorkers().slice();
    let newProject;
    if (type === 'storyflow') {
        const projectCount = state.projects.filter((p) => p.type === 'storyflow').length;
        newProject = {
            id: newId,
            groupId: targetGroupId,
            type: 'storyflow',
            name: (opts && opts.name) ? String(opts.name) : `Story ${projectCount + 1}`,
            pinned: false,
            data: {
                frames: [],
                canvasBackgroundColor: state.defaultCanvasBg,
            },
        };
    } else if (type === 'moodgantt') {
        const gcnt = state.projects.filter((p) => p.type === 'moodgantt').length;
        const gToday = ganttFormatDate(ganttToday());
        const gEnd = ganttFormatDate(ganttAddMonths(ganttToday(), 6));
        newProject = {
            id: newId,
            groupId: targetGroupId,
            type: 'moodgantt',
            name: (opts && opts.name) ? String(opts.name) : `Plan ${gcnt + 1}`,
            pinned: false,
            data: {
                zoomLevel: 'week',
                viewStartDate: gToday,
                viewEndDate: gEnd,
                groups: [],
                workers: initialWorkers,
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
    } else {
        const projectCount = state.projects.filter((p) => p.type === 'moodinfinite').length;
        newProject = {
            id: newId,
            groupId: targetGroupId,
            type: 'moodinfinite',
            name: (opts && opts.name) ? String(opts.name) : `Board ${projectCount + 1}`,
            pinned: false,
            data: {
                items: [],
                cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
                cameraZoom: 1,
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
    }
    state.projects.push(newProject);
    if (targetGroupId) {
        _normalizeProjectOrdering();
    }
    markBoardDirty(newId);
    markMetaDirty('workspace');
    HistoryManager.ensureScope('board:' + String(newId), serializeBoardForHistory(newProject));
    renderTabs();
    if (activate) {
        switchTab(newId);
    }
    if (typeof window !== 'undefined' && window.__moodinfiniteBootReady === true) {
        window.MoodMetrics?.track?.('board_create', { boardType: newProject.type });
    }
    return newProject;
}

function getEffectiveWorkersForGroup(groupId) {
    const group = getProjectGroup(groupId);
    const seen = new Set();
    const out = [];
    const add = (raw) => {
        const clean = String(raw || '').trim();
        const low = clean.toLowerCase();
        if (!clean || seen.has(low)) return;
        seen.add(low);
        out.push(clean);
    };
    (group?.sharedWorkers || []).forEach(add);
    (getSharedWorkers() || []).forEach(add);
    return out;
}

export function createProjectGroup({
    name = '',
    color = '',
    wrapCurrent = true,
    starterPack = false,
    includeBoardIds = null,
} = {}) {
    if (isShareReadOnly()) return null;
    if (!Array.isArray(state.projectGroups)) state.projectGroups = [];
    const chosenColor = color || PROJECT_GROUP_COLORS[state.projectGroups.length % PROJECT_GROUP_COLORS.length].key;
    const rawName = String(name || '').trim() || `Project ${state.projectGroups.length + 1}`;
    const group = normalizeProjectGroup({
        id: nextProjectGroupId(),
        name: getDeduplicatedProjectGroupName(rawName),
        color: chosenColor,
        collapsed: false,
        sharedVariables: {},
        sharedWorkers: [],
        sharedNotes: '',
    });
    state.projectGroups.push(group);

    let firstGroupedBoardId = null;

    if (Array.isArray(includeBoardIds) && includeBoardIds.length > 0) {
        includeBoardIds.forEach((bId) => {
            const proj = state.projects.find((p) => p && String(p.id) === String(bId));
            if (!proj) return;
            proj.pinned = false;
            proj.groupId = group.id;
            markBoardDirty(proj.id);
            if (!firstGroupedBoardId) firstGroupedBoardId = proj.id;
        });
    } else if (wrapCurrent) {
        const active = getActiveProject();
        if (active && !active.pinned && !active.groupId) {
            active.groupId = group.id;
            markBoardDirty(active.id);
            firstGroupedBoardId = active.id;
        }
    }

    if (starterPack) {
        const existingTypes = new Set(getBoardsInGroup(group.id).map((b) => b.type));
        for (const tType of ['moodinfinite', 'storyflow', 'moodgantt']) {
            if (!existingTypes.has(tType)) {
                const created = createNewProject(tType, { groupId: group.id, activate: false });
                if (!firstGroupedBoardId) firstGroupedBoardId = created.id;
            }
        }
    }

    if (getBoardsInGroup(group.id).length === 0) {
        const created = createNewProject('moodinfinite', { groupId: group.id, activate: false });
        firstGroupedBoardId = created.id;
    }

    _normalizeProjectOrdering();
    markMetaDirty('project_groups');
    markMetaDirty('workspace');
    renderTabs();

    if (firstGroupedBoardId && String(state.activeProjectId) !== String(firstGroupedBoardId)) {
        const active = getActiveProject();
        if (!active || active.groupId !== group.id) {
            switchTab(firstGroupedBoardId);
        }
    } else {
        callHook('onMoodpromptsBoardChanged', getActiveProject());
    }

    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    emit('project-groups:changed', { action: 'create', group });
    return group;
}

export function addBoardToProjectGroup(groupId, boardType = 'moodinfinite') {
    if (isShareReadOnly()) return null;
    const group = getProjectGroup(groupId);
    if (!group) return null;
    if (group.collapsed) {
        group.collapsed = false;
        markMetaDirty('project_groups');
    }
    const created = createNewProject(boardType, { groupId: group.id, activate: true });
    group.updatedAt = Date.now();
    group._bundleDirty = true;
    markMetaDirty('project_groups');
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    emit('project-groups:changed', { action: 'add-board', group, board: created });
    return created;
}

export function assignBoardToProjectGroup(boardId, targetGroupId = null) {
    if (isShareReadOnly()) return false;
    const board = state.projects.find((p) => p && String(p.id) === String(boardId));
    if (!board) return false;
    const prevGroupId = board.groupId;
    if (prevGroupId && String(prevGroupId) !== String(targetGroupId ?? '')) {
        const prevGroup = getProjectGroup(prevGroupId);
        if (prevGroup) {
            prevGroup.updatedAt = Date.now();
            prevGroup._bundleDirty = true;
            markMetaDirty('project_groups');
        }
    }
    if (targetGroupId != null) {
        const group = getProjectGroup(targetGroupId);
        if (!group) return false;
        board.pinned = false;
        board.groupId = group.id;
        if (group.collapsed) group.collapsed = false;
        group.updatedAt = Date.now();
        group._bundleDirty = true;
        markMetaDirty('project_groups');
    } else {
        board.groupId = null;
    }
    markBoardDirty(board.id);
    markMetaDirty('workspace');
    _normalizeProjectOrdering();
    renderTabs();
    refreshWorkerSelects();
    callHook('onMoodpromptsBoardChanged', getActiveProject());
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    emit('project-groups:changed', { action: 'assign', board, groupId: targetGroupId });
    return true;
}

export function renameProjectGroup(groupId, newName) {
    if (isShareReadOnly()) return false;
    const group = getProjectGroup(groupId);
    const clean = String(newName || '').trim();
    if (!group || !clean) return false;
    group.name = clean;
    group.updatedAt = Date.now();
    group._bundleDirty = true;
    markMetaDirty('project_groups');
    renderTabs();
    callHook('onMoodpromptsBoardChanged', getActiveProject());
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    emit('project-groups:changed', { action: 'rename', group });
    return true;
}

export function setProjectGroupColor(groupId, colorKeyOrHex) {
    if (isShareReadOnly()) return false;
    const group = getProjectGroup(groupId);
    if (!group || !colorKeyOrHex) return false;
    const hexCheck = PROJECT_GROUP_COLORS.find((c) => c.key === String(colorKeyOrHex).toLowerCase() || c.hex.toLowerCase() === String(colorKeyOrHex).toLowerCase());
    group.color = hexCheck ? hexCheck.key : String(colorKeyOrHex);
    group.updatedAt = Date.now();
    group._bundleDirty = true;
    markMetaDirty('project_groups');
    renderTabs();
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    emit('project-groups:changed', { action: 'color', group });
    return true;
}

export function toggleProjectGroupCollapsed(groupId, forceState = null) {
    const group = getProjectGroup(groupId);
    if (!group) return false;
    group.collapsed = (typeof forceState === 'boolean') ? forceState : !group.collapsed;
    markMetaDirty('project_groups');
    renderTabs();
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    return group.collapsed;
}

export function ungroupProjectGroup(groupId) {
    if (isShareReadOnly()) return false;
    const idx = (state.projectGroups || []).findIndex((g) => g && String(g.id) === String(groupId));
    if (idx === -1) return false;
    state.projects.forEach((p) => {
        if (p && p.groupId === String(groupId)) {
            p.groupId = null;
            markBoardDirty(p.id);
        }
    });
    state.projectGroups.splice(idx, 1);
    markMetaDirty('project_groups');
    markMetaDirty('workspace');
    _normalizeProjectOrdering();
    renderTabs();
    refreshWorkerSelects();
    callHook('onMoodpromptsBoardChanged', getActiveProject());
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    emit('project-groups:changed', { action: 'ungroup', groupId });
    return true;
}

export function deleteProjectGroup(groupId) {
    if (isShareReadOnly()) return false;
    const idx = (state.projectGroups || []).findIndex((g) => g && String(g.id) === String(groupId));
    if (idx === -1) return false;

    let activeRemoved = false;
    const remaining = [];
    state.projects.forEach((p) => {
        if (p && p.groupId === String(groupId)) {
            if (String(p.id) === String(state.activeProjectId)) activeRemoved = true;
            if (p.type === 'moodinfinite') {
                pauseAndReleaseVideos(activeRemoved ? state.items : p.data?.items);
            }
            HistoryManager.deleteScope('board:' + String(p.id));
        } else {
            remaining.push(p);
        }
    });
    state.projects = remaining;
    state.projectGroups.splice(idx, 1);
    markMetaDirty('project_groups');
    markMetaDirty('workspace');
    pruneUnusedMediaCaches({ deleteFromDb: true });
    scheduleOrphanMediaPrune();

    if (activeRemoved || state.projects.length === 0) {
        if (state.projects.length > 0) {
            state.activeProjectId = null;
            switchTab(state.projects[0].id);
        } else {
            state.activeProjectId = null;
            createNewProject('moodinfinite');
        }
    }
    renderTabs();
    callHook('onMoodpromptsBoardChanged', getActiveProject());
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    saveToBrowser();
    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
        window.CloudSync.updateIndicator();
    }
    emit('project-groups:changed', { action: 'delete', groupId });
    return true;
}

// ── PROJECT DIALOGS & MENUS ──

function _renderNewProjectColorSwatches(selectedKey) {
    const row = document.getElementById('new-project-color-row');
    if (!row) return;
    row.innerHTML = '';
    PROJECT_GROUP_COLORS.forEach((c) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'group-color-swatch' + (c.key === selectedKey ? ' is-selected' : '');
        btn.dataset.groupColor = c.hex;
        btn.dataset.groupColorKey = c.key;
        btn.style.backgroundColor = c.hex;
        btn.title = c.label;
        btn.setAttribute('aria-label', c.label);
        btn.setAttribute('aria-pressed', c.key === selectedKey ? 'true' : 'false');
        btn.onclick = () => {
            _newGroupDraftColor = c.key;
            _renderNewProjectColorSwatches(c.key);
        };
        row.appendChild(btn);
    });
}

export function openNewProjectGroupDialog(opts = {}) {
    if (isShareReadOnly()) return;
    _reopenMobileTabsAfterNewGroup = Boolean(opts.reopenMobileTabs)
        || Boolean(dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block');
    const dialog = dom.newProjectGroupDialog || document.getElementById('new-project-group-dialog');
    if (!dialog) {
        _reopenMobileTabsAfterNewGroup = false;
        createProjectGroup(opts);
        return;
    }
    const nameInput = document.getElementById('new-project-name-input');
    const wrapCb = document.getElementById('new-project-wrap-cb');
    const starterCb = document.getElementById('new-project-starter-cb');
    const defaultName = getDeduplicatedProjectGroupName(`Project ${(state.projectGroups?.length || 0) + 1}`);
    _newGroupDraftColor = PROJECT_GROUP_COLORS[(state.projectGroups?.length || 0) % PROJECT_GROUP_COLORS.length].key;

    if (nameInput) nameInput.value = opts.defaultName || defaultName;
    if (wrapCb) {
        const active = getActiveProject();
        wrapCb.checked = opts.wrapCurrent !== undefined ? Boolean(opts.wrapCurrent) : Boolean(active && !active.pinned && !active.groupId);
        wrapCb.dataset.includeBoardId = opts.boardId != null ? String(opts.boardId) : '';
    }
    if (starterCb) starterCb.checked = Boolean(opts.starterPack);
    _renderNewProjectColorSwatches(_newGroupDraftColor);

    openModal(dialog, {
        initialFocus: nameInput || null,
        onCancel: () => {
            _reopenMobileTabsAfterNewGroup = false;
        },
    });
}

function _renderProjectSettingsWorkersAndVars() {
    const workersEl = document.getElementById('project-workers-list');
    if (workersEl) {
        workersEl.innerHTML = '';
        _draftSettingsWorkers.forEach((w, idx) => {
            const chip = document.createElement('span');
            chip.className = 'project-chip';
            const label = document.createElement('span');
            label.textContent = w;
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.setAttribute('aria-label', t('removeWorkerAria', { name: w }));
            rmBtn.textContent = '×';
            rmBtn.onclick = () => {
                _draftSettingsWorkers.splice(idx, 1);
                _renderProjectSettingsWorkersAndVars();
            };
            chip.append(label, rmBtn);
            workersEl.appendChild(chip);
        });
    }

    const varsEl = document.getElementById('project-vars-list');
    if (varsEl) {
        varsEl.innerHTML = '';
        Object.entries(_draftSettingsVariables).forEach(([k, v]) => {
            const row = document.createElement('div');
            row.className = 'project-var-row';
            const keyCode = document.createElement('code');
            keyCode.textContent = `{{${k}}}`;
            const valSpan = document.createElement('span');
            valSpan.textContent = v;
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'modal-button cancel';
            rmBtn.style.padding = '2px 6px';
            rmBtn.textContent = '×';
            rmBtn.setAttribute('aria-label', t('removeVariableAria', { name: k }));
            rmBtn.onclick = () => {
                delete _draftSettingsVariables[k];
                _renderProjectSettingsWorkersAndVars();
            };
            row.append(keyCode, valSpan, rmBtn);
            varsEl.appendChild(row);
        });
    }
}

export function openProjectSettingsDialog(groupId) {
    if (isShareReadOnly()) return;
    const group = getProjectGroup(groupId);
    const dialog = dom.projectSettingsDialog || document.getElementById('project-settings-dialog');
    if (!group || !dialog) return;

    _activeSettingsGroupId = group.id;
    _draftSettingsWorkers = Array.isArray(group.sharedWorkers) ? group.sharedWorkers.slice() : [];
    _draftSettingsVariables = { ...(group.sharedVariables || {}) };

    const nameEl = document.getElementById('project-settings-name');
    const notesEl = document.getElementById('project-shared-notes');
    const workerInp = document.getElementById('project-worker-input');
    const varKeyInp = document.getElementById('project-var-key-input');
    const varValInp = document.getElementById('project-var-val-input');

    if (nameEl) nameEl.value = group.name || '';
    if (notesEl) notesEl.value = group.sharedNotes || '';
    if (workerInp) workerInp.value = '';
    if (varKeyInp) varKeyInp.value = '';
    if (varValInp) varValInp.value = '';
    _renderProjectSettingsWorkersAndVars();

    openModal(dialog, {
        initialFocus: notesEl || nameEl || null,
        onCancel: () => {
            _activeSettingsGroupId = null;
        },
    });
}

function _closeProjectGroupMenus() {
    const groupMenu = dom.projectGroupContextMenu || document.getElementById('project-group-context-menu');
    if (groupMenu) {
        groupMenu.style.display = 'none';
        groupMenu.innerHTML = '';
    }
    const addMenu = document.getElementById('tab-group-add-menu');
    if (addMenu) addMenu.style.display = 'none';
}

function _positionFloatingMenu(menu, clientX, clientY, displayMode = 'flex') {
    if (!menu) return;
    menu.style.display = displayMode;
    const rect = menu.getBoundingClientRect();
    const w = rect.width || menu.offsetWidth || 220;
    const h = rect.height || menu.offsetHeight || 200;
    const pad = 8;
    const left = Math.max(pad, Math.min(clientX, window.innerWidth - w - pad));
    const top = Math.max(pad, Math.min(clientY, window.innerHeight - h - pad));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
}

export function openTabGroupAddMenu(groupId, anchorEl) {
    const addMenu = document.getElementById('tab-group-add-menu');
    if (!addMenu || !groupId) return;
    _closeProjectGroupMenus();
    _activeAddMenuGroupId = groupId;
    addMenu.dataset.groupId = String(groupId);
    const r = anchorEl?.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: 120, bottom: 52 };
    _positionFloatingMenu(addMenu, r.left, r.bottom + 4, 'flex');
    const firstBtn = addMenu.querySelector('[role="menuitem"]');
    if (firstBtn) firstBtn.focus({ preventScroll: true });
}

export function openProjectGroupMenu(groupId, anchorOrEvent) {
    const menu = dom.projectGroupContextMenu || document.getElementById('project-group-context-menu');
    const group = getProjectGroup(groupId);
    if (!menu || !group) return;
    _closeProjectGroupMenus();
    if (dom.tabContextMenu) dom.tabContextMenu.style.display = 'none';
    if (dom.contextMenu) dom.contextMenu.style.display = 'none';

    menu.dataset.groupId = group.id;
    menu.innerHTML = '';

    const addItemBtn = (label, action, icon, { danger = false, extraAttrs = {} } = {}) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'menu-item';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.groupAction = action;
        Object.entries(extraAttrs).forEach(([k, v]) => btn.setAttribute(k, v));
        const lbl = document.createElement('span');
        lbl.className = 'menu-label' + (danger ? ' text-red-500' : '');
        lbl.textContent = label;
        btn.appendChild(lbl);
        if (icon) {
            btn.insertAdjacentHTML('beforeend', `<iconify-icon icon="${icon}" width="15" height="15" aria-hidden="true"></iconify-icon>`);
        }
        return btn;
    };

    const renameBtn = addItemBtn(t('renameProject'), 'rename', 'lucide:pencil');
    renameBtn.dataset.action = 'rename-group';
    renameBtn.onclick = () => {
        _closeProjectGroupMenus();
        const groupEl = dom.tabsList?.querySelector(`.tab-group[data-group-id="${CSS.escape(group.id)}"]`);
        const pill = groupEl?.querySelector('.tab-group-pill');
        const nameInput = groupEl?.querySelector('.tab-group-name-input');
        if (pill && nameInput) {
            pill.style.display = 'none';
            nameInput.style.display = 'inline-block';
            nameInput.value = group.name;
            nameInput.focus();
            nameInput.select();
        } else {
            openProjectSettingsDialog(group.id);
        }
    };
    menu.appendChild(renameBtn);

    const swatchRow = document.createElement('div');
    swatchRow.className = 'group-color-swatch-row';
    swatchRow.setAttribute('role', 'group');
    swatchRow.setAttribute('aria-label', t('changeColor'));
    PROJECT_GROUP_COLORS.forEach((c) => {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'group-color-swatch' + (group.color === c.key ? ' is-selected' : '');
        sw.dataset.groupColor = c.hex;
        sw.dataset.groupColorKey = c.key;
        sw.style.backgroundColor = c.hex;
        sw.title = c.label;
        sw.setAttribute('aria-label', c.label);
        sw.setAttribute('aria-pressed', group.color === c.key ? 'true' : 'false');
        sw.onclick = (ev) => {
            ev.stopPropagation();
            setProjectGroupColor(group.id, c.key);
            _closeProjectGroupMenus();
        };
        swatchRow.appendChild(sw);
    });
    menu.appendChild(swatchRow);

    const sep1 = document.createElement('div');
    sep1.style.borderTop = '1px solid var(--border-color)';
    sep1.style.margin = '4px 0';
    menu.appendChild(sep1);

    const subAddLabel = document.createElement('div');
    subAddLabel.className = 'tab-ctx-subheading';
    subAddLabel.textContent = t('addBoardToProject');
    menu.appendChild(subAddLabel);

    [
        { type: 'moodinfinite', label: 'Moodinfinite', icon: 'lucide:image' },
        { type: 'storyflow', label: 'Moodflow', icon: 'lucide:clapperboard' },
        { type: 'moodgantt', label: 'Moodgantt', icon: 'lucide:gantt-chart' },
    ].forEach((b) => {
        const bBtn = addItemBtn(`+ ${b.label}`, `add-${b.type}`, b.icon, {
            extraAttrs: { 'data-add-board-type': b.type, 'data-board-type': b.type },
        });
        bBtn.onclick = () => {
            _closeProjectGroupMenus();
            addBoardToProjectGroup(group.id, b.type);
        };
        menu.appendChild(bBtn);
    });

    const settingsBtn = addItemBtn(t('projectSettings'), 'settings', 'lucide:sliders-horizontal');
    settingsBtn.dataset.action = 'settings';
    settingsBtn.onclick = () => {
        _closeProjectGroupMenus();
        openProjectSettingsDialog(group.id);
    };
    menu.appendChild(settingsBtn);

    const sep2 = document.createElement('div');
    sep2.style.borderTop = '1px solid var(--border-color)';
    sep2.style.margin = '4px 0';
    menu.appendChild(sep2);

    const genMetaCheckWrap = document.createElement('label');
    genMetaCheckWrap.className = 'gen-share-check';
    genMetaCheckWrap.style.padding = '4px 8px';
    genMetaCheckWrap.style.fontSize = '0.76rem';
    genMetaCheckWrap.innerHTML = `<input type="checkbox" id="group-menu-bundle-genmeta" checked><span>${t('exportBundleIncludeGenMeta')}</span>`;
    genMetaCheckWrap.onclick = (ev) => ev.stopPropagation();
    menu.appendChild(genMetaCheckWrap);

    const exportBundleBtn = addItemBtn(t('exportProjectBundle'), 'export-bundle', 'lucide:package-plus');
    exportBundleBtn.dataset.action = 'export-bundle';
    exportBundleBtn.onclick = () => {
        const includeGenMeta = document.getElementById('group-menu-bundle-genmeta')?.checked !== false;
        _closeProjectGroupMenus();
        if (hasHook('exportProjectBundle')) {
            callHook('exportProjectBundle', group.id, { includeGenMeta });
        } else if (typeof window !== 'undefined' && typeof window.exportProjectBundle === 'function') {
            window.exportProjectBundle(group.id, { includeGenMeta });
        }
    };
    menu.appendChild(exportBundleBtn);

    const syncDriveBtn = addItemBtn(t('syncBundleDrive'), 'sync-drive', 'lucide:cloud-upload');
    syncDriveBtn.onclick = () => {
        const includeGenMeta = document.getElementById('group-menu-bundle-genmeta')?.checked !== false;
        _closeProjectGroupMenus();
        if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.saveProjectBundle === 'function') {
            void window.CloudSync.saveProjectBundle(group.id, false, { includeGenMeta });
        }
    };
    menu.appendChild(syncDriveBtn);

    const shareBtn = addItemBtn(t('shareProjectLink'), 'share-bundle', 'lucide:share-2');
    shareBtn.dataset.action = 'share-bundle';
    shareBtn.onclick = () => {
        _closeProjectGroupMenus();
        if (typeof window !== 'undefined' && window.MoodShare && typeof window.MoodShare.openBundleShareDialog === 'function') {
            void window.MoodShare.openBundleShareDialog(group.id);
        }
    };
    menu.appendChild(shareBtn);

    const sep3 = document.createElement('div');
    sep3.style.borderTop = '1px solid var(--border-color)';
    sep3.style.margin = '4px 0';
    menu.appendChild(sep3);

    const ungroupBtn = addItemBtn(t('ungroupTabs'), 'ungroup', 'lucide:folder-minus');
    ungroupBtn.dataset.action = 'ungroup';
    ungroupBtn.onclick = () => {
        _closeProjectGroupMenus();
        ungroupProjectGroup(group.id);
    };
    menu.appendChild(ungroupBtn);

    const deleteBtn = addItemBtn(t('deleteProjectAndBoards'), 'delete', 'lucide:trash-2', { danger: true });
    deleteBtn.onclick = () => {
        _closeProjectGroupMenus();
        openConfirmationModal({
            title: t('deleteProjectConfirmTitle'),
            message: t('deleteProjectConfirmDesc'),
            confirmLabel: t('deleteConfirmBtn'),
            onConfirm: () => deleteProjectGroup(group.id),
        });
    };
    menu.appendChild(deleteBtn);

    let cx = 160;
    let cy = 54;
    if (anchorOrEvent && typeof anchorOrEvent.clientX === 'number') {
        cx = anchorOrEvent.clientX;
        cy = anchorOrEvent.clientY;
    } else if (anchorOrEvent && typeof anchorOrEvent.getBoundingClientRect === 'function') {
        const r = anchorOrEvent.getBoundingClientRect();
        cx = r.left;
        cy = r.bottom + 4;
    }
    _positionFloatingMenu(menu, cx, cy, 'flex');
}

// ── LEGACY MIGRATION ──

export function migrateLegacyProject(project) {
    if (!project || typeof project !== 'object') return false;
    if (project.type === 'colorseeker') {
        const d = project.data || {};
        const mtWidth = 660;
        const mtHeight = 360;
        const offsetX = window.innerWidth / 2;
        const offsetY = (window.innerHeight - 48) / 2;
        const mtItem = (typeof window !== 'undefined' && window.MoodtoneNodeManager)
            ? window.MoodtoneNodeManager.createItem({
                x: Math.round(-mtWidth / 2),
                y: Math.round(-mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                mode: d.mode || 'shades',
                baseColor: d.baseColor || state.accentColor || '#d4a359',
                colors: Array.isArray(d.colors) ? d.colors.slice() : null,
                lockedColors: Array.isArray(d.lockedColors) ? d.lockedColors.slice() : [],
            })
            : {
                id: 'moodtone_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                type: 'moodtone',
                x: Math.round(-mtWidth / 2),
                y: Math.round(-mtHeight / 2),
                width: mtWidth,
                height: mtHeight,
                rotation: 0,
                isPinned: false,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
                mode: d.mode || 'shades',
                baseColor: d.baseColor || '#d4a359',
                colors: Array.isArray(d.colors) ? d.colors.slice() : generatePalette(d.baseColor || '#d4a359', d.mode || 'shades', d.lockedColors),
                lockedColors: Array.isArray(d.lockedColors) ? d.lockedColors.slice() : [],
            };
        project.type = 'moodinfinite';
        project.data = {
            items: [mtItem],
            cameraOffset: { x: offsetX, y: offsetY },
            cameraZoom: 1,
            canvasBackgroundColor: d.canvasBackgroundColor || state.defaultCanvasBg,
            accentColor: state.accentColor || state.defaultAccent,
            gridColor: state.gridColor || state.defaultGridColor,
        };
        if (project.id != null) {
            HistoryManager.resetScope('board:' + String(project.id), JSON.stringify([mtItem], historyReplacer));
            markBoardDirty(project.id);
        }
        return true;
    }
    if (project.type === 'moodlist') {
        const d = project.data || {};
        const cards = Array.isArray(d.cards) ? d.cards : [];
        const convertedItems = [];
        const colW = 260;
        const gapX = 28;
        const gapY = 28;
        const cols = 3;
        cards.forEach((card, idx) => {
            if (!card) return;
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const rows = (card.items || []).map((it) => ({
                text: (it && it.text ? String(it.text) : 'Item') + (it && it.due ? ` (${it.due})` : ''),
                completed: !!(it && it.checked),
                indent: it && it.indent ? 1 : 0,
            }));
            if (!rows.length) rows.push({ text: 'Item 1', completed: false, indent: 0 });
            const cardX = col * (colW + gapX) - 416;
            const cardY = row * (220 + gapY) - 180;
            const itemObj = {
                id: card.id || ('group_' + Date.now() + '_' + idx),
                type: 'textList',
                title: card.title || 'Untitled',
                items: rows,
                text: rows.map((r) => r.text).join('\n'),
                color: (card.color && /^#[0-9a-f]{3,6}$/i.test(card.color)) ? card.color : '#2E2923',
                fontSize: 15,
                fontFamily: 'Nunito',
                textAlign: 'left',
                fontWeight: 'bold',
                fontStyle: 'normal',
                x: cardX,
                y: cardY,
                width: colW,
                height: Math.max(140, 64 + rows.length * 24),
                rotation: 0,
                isPinned: !!card.pinned,
                opacity: 1,
                scaleX: 1,
                scaleY: 1,
            };
            convertedItems.push(itemObj);

            if (card.image != null && _isSafeImportedImageRef(card.image, state.globalImageCache)) {
                const rawImgRef = String(card.image).trim();
                let imageId = null;
                let safeDataUrl = null;
                if (Object.prototype.hasOwnProperty.call(state.globalImageCache, rawImgRef) && _isSafeImageRenderSrc(state.globalImageCache[rawImgRef])) {
                    imageId = rawImgRef;
                    safeDataUrl = state.globalImageCache[rawImgRef].trim();
                } else if (_isSafeInlineImageDataUrl(rawImgRef)) {
                    safeDataUrl = rawImgRef;
                    imageId = ensureImageInCache(safeDataUrl);
                }
                if (imageId && safeDataUrl) {
                    const imgH = 160;
                    convertedItems.push({
                        id: 'img_ml_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 6),
                        type: 'image',
                        imageId,
                        caption: card.title ? String(card.title) : '',
                        x: cardX,
                        y: cardY - imgH - 12,
                        width: colW,
                        height: imgH,
                        originalWidth: colW,
                        originalHeight: imgH,
                        rotation: 0,
                        isPinned: !!card.pinned,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1,
                    });
                }
            }
        });
        restoreImages(convertedItems);
        project.type = 'moodinfinite';
        project.data = {
            items: convertedItems,
            cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
            cameraZoom: 1,
            canvasBackgroundColor: d.canvasBackgroundColor || state.defaultCanvasBg,
            accentColor: state.accentColor || state.defaultAccent,
            gridColor: state.gridColor || state.defaultGridColor,
        };
        if (project.id != null) {
            HistoryManager.resetScope('board:' + String(project.id), JSON.stringify(convertedItems, historyReplacer));
            markBoardDirty(project.id);
        }
        return true;
    }
    return false;
}

// ── SWITCH / CLOSE / RENAME / DUPLICATE TABS ──

function _realSwitchTab(projectId, options) {
    const force = !!(options && options.force);
    if (String(state.activeProjectId) === String(projectId) && !force) {
        scrollActiveTabIntoView();
        return;
    }

    callHook('stopStoryflowAnimatic');
    callHook('stopStoryflowFullscreen');
    callHook('closeGenMetaPanel');
    callHook('clearGridCellHover');
    state.dragOverGridCell = null;
    state.touchGridTapCandidate = null;
    state.hoveredFlowNode = null;
    state.isPointerOnFlowOverlay = false;
    state.hoveredTextList = null;
    state.hoveredListControl = null;
    state.isPointerOnTextListOverlay = false;
    callHook('closeTextListQuickAdd', { restoreToolbar: false });
    if (state.activeInlineListEdit) callHook('finishTextListInlineEdit', true);
    callHook('syncGridCellOverlay');
    callHook('syncFlowNodeOverlay');
    callHook('syncTextListOverlay');

    if (state.currentlyEditingText) {
        if (state.items.includes(state.currentlyEditingText)) {
            callHook('finishEditingText');
        } else {
            state.currentlyEditingText = null;
            if (dom.noteEditorOverlay) closeModal(dom.noteEditorOverlay, 'cancel');
            if (dom.textEditor) dom.textEditor.style.display = 'none';
        }
    }

    if (state.activeProjectId != null && String(state.activeProjectId) !== String(projectId)) {
        const currentProject = state.projects.find((p) => String(p.id) === String(state.activeProjectId));
        if (currentProject && currentProject.type === 'moodinfinite') {
            currentProject.data.items = state.items;
            currentProject.data.cameraOffset = state.cameraOffset;
            currentProject.data.cameraZoom = state.cameraZoom;
            currentProject.data.canvasBackgroundColor = state.canvasBackgroundColor;
            currentProject.data.accentColor = state.accentColor;
            currentProject.data.gridColor = state.gridColor;
            currentProject.data.showGrid = state.showGrid;
            currentProject.data.snapToGrid = state.snapToGrid;
            currentProject.data.showDropShadow = state.showDropShadow;
            currentProject.data.gridSize = state.gridSize;
            currentProject.data.gridOpacity = state.gridOpacity;

            const pauseAllVideos = (itemList) => {
                if (!Array.isArray(itemList)) return;
                itemList.forEach((item) => {
                    if (!item || typeof item !== 'object') return;
                    if (item.type === 'video' && item.video) {
                        if (!item.video.paused) {
                            captureVideoFrameCache(item);
                            item.video.pause();
                        }
                        item.video._playPending = false;
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        pauseAllVideos(item.items);
                    }
                });
            };
            pauseAllVideos(state.items);
            if (currentProject.data._isDirty) markBoardDirty(currentProject.id);
        }
    }

    const newActiveProject = state.projects.find((p) => String(p.id) === String(projectId));
    if (!newActiveProject) return;
    state.activeProjectId = newActiveProject.id;
    if (!newActiveProject.data || typeof newActiveProject.data !== 'object') {
        newActiveProject.data = {};
    }

    state.canvasBackgroundColor = newActiveProject.data.canvasBackgroundColor || '#121110';
    state.accentColor = newActiveProject.data.accentColor || '#D4A359';
    state.gridColor = newActiveProject.data.gridColor || '#F4F1EA';

    const scopeKey = 'board:' + String(newActiveProject.id);
    const legacyViewerEl = dom.shareLegacyMoodpromptViewer
        || (typeof document !== 'undefined' ? document.getElementById('share-legacy-moodprompt-viewer') : null);
    const storyflowMinimapEl = typeof document !== 'undefined' ? document.getElementById('storyflow-minimap') : null;
    const ganttContEl = typeof document !== 'undefined' ? document.getElementById('gantt-container') : null;

    if (isShareReadOnly() && newActiveProject.type === 'moodprompt') {
        if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
        if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
        if (storyflowMinimapEl) storyflowMinimapEl.style.display = 'none';
        if (ganttContEl) ganttContEl.style.display = 'none';
        if (legacyViewerEl) legacyViewerEl.style.display = 'flex';
        HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
        if (hasHook('renderLegacyMoodpromptShareViewer')) {
            callHook('renderLegacyMoodpromptShareViewer', legacyViewerEl, newActiveProject);
        } else {
            callHook('renderMoodpromptView', newActiveProject);
        }
    } else {
        if (legacyViewerEl) legacyViewerEl.style.display = 'none';

        if (newActiveProject.type === 'storyflow') {
            if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
            if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'flex';
            if (storyflowMinimapEl) storyflowMinimapEl.style.display = 'flex';
            if (ganttContEl) ganttContEl.style.display = 'none';
            HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
            callHook('renderStoryflowView', newActiveProject);
        } else if (newActiveProject.type === 'moodgantt') {
            if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
            if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
            if (storyflowMinimapEl) storyflowMinimapEl.style.display = 'none';
            if (ganttContEl) ganttContEl.style.display = 'flex';
            HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
            callHook('ganttCloseDetail');
            callHook('renderGanttView', newActiveProject);
        } else {
            if (!Array.isArray(newActiveProject.data.items)) newActiveProject.data.items = [];
            if (!newActiveProject.data.cameraOffset || typeof newActiveProject.data.cameraOffset !== 'object') {
                newActiveProject.data.cameraOffset = { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 };
            }
            if (typeof newActiveProject.data.cameraZoom !== 'number' || !Number.isFinite(newActiveProject.data.cameraZoom) || newActiveProject.data.cameraZoom <= 0) {
                newActiveProject.data.cameraZoom = 1;
            }
            state.items = newActiveProject.data.items;
            state.cameraOffset = newActiveProject.data.cameraOffset;
            state.cameraZoom = newActiveProject.data.cameraZoom;
            state.currentProjectName = newActiveProject.name;

            if (Array.isArray(newActiveProject.data.historyStack) && newActiveProject.data.historyStack.length > 0) {
                const entry = HistoryManager.ensureRawScope(scopeKey);
                if (entry.stack.length === 0) {
                    entry.stack = newActiveProject.data.historyStack.slice();
                    const idx = newActiveProject.data.historyIndex;
                    entry.index = (typeof idx === 'number' && Number.isFinite(idx)) ? idx : (entry.stack.length - 1);
                }
                delete newActiveProject.data.historyStack;
                delete newActiveProject.data.historyIndex;
            } else {
                delete newActiveProject.data.historyStack;
                delete newActiveProject.data.historyIndex;
                HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
            }

            if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'block';
            if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
            if (storyflowMinimapEl) storyflowMinimapEl.style.display = 'none';
            if (ganttContEl) ganttContEl.style.display = 'none';
            callHook('resizeCanvas');
        }
    }

    if (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncAllNodes === 'function') {
        window.MoodtoneNodeManager.syncAllNodes();
    }
    if (newActiveProject.type !== 'moodinfinite' && hasHook('closeLayersPanel')) {
        callHook('closeLayersPanel');
    }
    if (typeof window !== 'undefined') {
        window.MoodMetrics?.track?.('board_view', { boardType: newActiveProject.type, projectId: newActiveProject.id });
    }

    if (dom.savePngBtn) {
        const exportLabel = newActiveProject.type === 'storyflow' ? t('exportPdf') : t('exportPng');
        dom.savePngBtn.title = exportLabel;
        dom.savePngBtn.setAttribute('aria-label', exportLabel);
    }

    const exportSheetBtnEl = document.getElementById('export-sheet-btn');
    if (exportSheetBtnEl) {
        exportSheetBtnEl.style.display = newActiveProject.type === 'storyflow' ? '' : 'none';
    }

    const copyToClipboardBtnEl = document.getElementById('copy-to-clipboard-btn');
    if (copyToClipboardBtnEl) {
        copyToClipboardBtnEl.style.display = newActiveProject.type === 'storyflow' ? 'none' : '';
    }

    state.selectedItems = [];
    state.isDragging = false;
    state.isMovingItems = false;
    state.isSelectingBox = false;
    state.activeGizmo = null;
    state.isTransforming = false;
    state.isTransformingArrow = false;
    callHook('clearHoverStates');
    state.isDrawing = false;
    state.isConnectionMode = false;
    state.connectionSourceItem = null;
    state.isDraggingConnector = false;
    state.tempConnector = null;
    state._activeOverlayItems = null;
    state.activeSnapGuides = [];
    state.axisLockActive = null;
    state.isCroppingEdge = false;
    state.croppingHandle = null;
    state.hoveredCropHandle = null;
    callHook('cancelImageCrop');
    callHook('stopCameraMotion');
    state.currentlyEditingText = false;
    if (dom.ctx && typeof dom.ctx.setLineDash === 'function') dom.ctx.setLineDash([]);
    callHook('updateSelectionToolbar');

    applySettingsToUI();
    if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'none';

    document.querySelectorAll('.tab-item').forEach((tabEl) => {
        const isActive = tabEl.dataset.id === String(newActiveProject.id);
        tabEl.classList.toggle('active', isActive);
        const tabBtn = tabEl.querySelector('button[role="tab"]');
        if (tabBtn) {
            tabBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            tabBtn.tabIndex = isActive ? 0 : -1;
        } else if (tabEl.getAttribute('role') === 'tab') {
            tabEl.setAttribute('aria-selected', isActive ? 'true' : 'false');
            tabEl.tabIndex = isActive ? 0 : -1;
        }
    });
    scrollActiveTabIntoView();
    markMetaDirty('workspace');
    scheduleAutoSave({ metaOnly: true });
    callHook('requestUpdate');
    callHook('syncGenMetaSearchVisibility');
    updateUndoRedoButtonState();

    if (hasHook('onMoodpromptsBoardChanged')) {
        callHook('onMoodpromptsBoardChanged', newActiveProject);
    } else if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager.onActiveBoardChanged === 'function') {
        window.MoodpromptsManager.onActiveBoardChanged(newActiveProject);
    }
    callHook('onProductivityBoardChanged', newActiveProject);

    if (typeof window !== 'undefined') {
        if (window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
            window.CloudSync.updateIndicator();
        }
        if (window.MoodShare && typeof window.MoodShare.onActiveTabChanged === 'function') {
            window.MoodShare.onActiveTabChanged(newActiveProject);
        }
    }
}

let _switchTabImpl = _realSwitchTab;

export function switchTab(...args) {
    return _switchTabImpl.apply(this, args);
}

export function __getSwitchTab() {
    return _switchTabImpl;
}

export function __setSwitchTab(next) {
    _switchTabImpl = typeof next === 'function' ? next : _realSwitchTab;
}

export function closeTab(projectId, event) {
    if (event) event.stopPropagation();
    state.projectPendingClose = projectId;
    if (event && event.shiftKey) {
        actuallyCloseTab();
    } else if (dom.closeBoardModalOverlay) {
        openModal(dom.closeBoardModalOverlay, {
            initialFocus: dom.cancelCloseBtn || null,
            onCancel: () => {
                state.projectPendingClose = null;
            },
        });
    }
}

export function actuallyCloseTab() {
    if (state.projectPendingClose === null || state.projectPendingClose === undefined) return;
    const projectId = String(state.projectPendingClose);
    const index = state.projects.findIndex((p) => String(p.id) === projectId);
    if (index > -1) {
        const closingProject = state.projects[index];
        const wasActive = String(state.activeProjectId) === projectId;
        if (closingProject && closingProject.type === 'moodinfinite') {
            pauseAndReleaseVideos(wasActive ? state.items : closingProject.data?.items);
        }
        state.projects.splice(index, 1);
        HistoryManager.deleteScope('board:' + projectId);
        // Clean up empty project group if last member board was closed
        if (closingProject?.groupId) {
            if (getBoardsInGroup(closingProject.groupId).length === 0) {
                state.projectGroups = (state.projectGroups || []).filter((g) => g && g.id !== closingProject.groupId);
                markMetaDirty('project_groups');
            } else {
                const remainingGroup = getProjectGroup(closingProject.groupId);
                if (remainingGroup) {
                    remainingGroup.updatedAt = Date.now();
                    remainingGroup._bundleDirty = true;
                    markMetaDirty('project_groups');
                }
            }
        }
        pruneUnusedMediaCaches({ deleteFromDb: true });
        scheduleOrphanMediaPrune();
        markMetaDirty('workspace');
        if (wasActive) {
            if (state.projects.length > 0) {
                const newActiveIndex = Math.max(0, index - 1);
                state.activeProjectId = null;
                switchTab(state.projects[newActiveIndex].id);
            } else {
                state.activeProjectId = null;
                createNewProject('moodinfinite');
                state.projectPendingClose = null;
                if (dom.closeBoardModalOverlay) closeModal(dom.closeBoardModalOverlay, 'confirm');
                scheduleAutoSave();
                return;
            }
        }
        renderTabs();
    }
    state.projectPendingClose = null;
    if (dom.closeBoardModalOverlay) closeModal(dom.closeBoardModalOverlay, 'confirm');
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        renderMobileTabsPopup();
    }
    scheduleAutoSave();
}

export function hideCloseBoardModal() {
    state.projectPendingClose = null;
    if (dom.closeBoardModalOverlay) closeModal(dom.closeBoardModalOverlay, 'cancel');
}

export function updateTabName(projectId, newName) {
    const project = state.projects.find((p) => String(p.id) === String(projectId));
    if (project) {
        project.name = newName;
        if (project.type === 'moodinfinite' && String(project.id) === String(state.activeProjectId)) {
            state.currentProjectName = newName;
        }
        const safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(project.id)) : String(project.id);
        const tab = document.querySelector(`.tab-item[data-id="${safeId}"]`);
        if (tab) {
            tab.title = newName;
            const nameSpan = tab.querySelector('.tab-name');
            if (nameSpan) {
                nameSpan.textContent = newName;
                nameSpan.title = newName;
                nameSpan.style.display = '';
            }
            const nameInput = tab.querySelector('.tab-name-input');
            if (nameInput) {
                nameInput.value = newName;
                nameInput.style.display = 'none';
            }
        }
        markBoardDirty(project.id);
        if (project.groupId) {
            const grp = getProjectGroup(project.groupId);
            if (grp) {
                grp.updatedAt = Date.now();
                grp._bundleDirty = true;
                markMetaDirty('project_groups');
            }
        }
        scheduleAutoSave();
    }
}

export function duplicateProject(projectId) {
    const source = state.projects.find((p) => String(p.id) === String(projectId));
    if (!source || !source.data) return null;
    if (source.type === 'moodinfinite' && String(source.id) === String(state.activeProjectId)) {
        source.data.items = state.items;
        source.data.cameraOffset = state.cameraOffset;
        source.data.cameraZoom = state.cameraZoom;
    }
    const copy = JSON.parse(JSON.stringify(source, storageReplacer));
    _stripSyncMetadata(copy.data);
    if (copy.data && typeof copy.data === 'object') {
        delete copy.data.historyStack;
        delete copy.data.historyIndex;
    }
    _restoreProjectItemsAndAlignHistory(copy);
    copy.id = nextProjectId();
    copy.name = getDeduplicatedTabName(source.name);
    copy.pinned = false;
    copy.groupId = source.groupId || null;
    const idx = state.projects.findIndex((p) => String(p.id) === String(source.id));
    state.projects.splice(idx + 1, 0, copy);
    _normalizeProjectOrdering();
    markBoardDirty(copy.id);
    markMetaDirty('workspace');
    HistoryManager.ensureScope('board:' + String(copy.id), serializeBoardForHistory(copy));
    renderTabs();
    switchTab(copy.id);
    showToast(t('toastBoardDuplicated'));
    return copy.id;
}

// ── DESKTOP RENDER TABS (WITH PROJECT TAB-GROUPS & ZERO CLICK LAG) ──

function _createDesktopTabElement(project) {
    const currentActive = state.activeProjectId;
    const tab = document.createElement('div');
    const isActive = String(project.id) === String(currentActive);
    tab.className = 'tab-item';
    tab.classList.toggle('active', isActive);
    tab.classList.toggle('pinned', !!project.pinned);
    tab.setAttribute('role', 'presentation');
    tab.dataset.id = String(project.id);
    tab.dataset.type = project.type;
    tab.dataset.groupId = project.groupId ? String(project.groupId) : '';
    tab.draggable = true;
    tab.title = project.name;

    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'tab-select-btn';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    tabBtn.tabIndex = isActive ? 0 : -1;
    tabBtn.dataset.id = String(project.id);
    tabBtn.dataset.type = project.type;
    tabBtn.dataset.groupId = project.groupId ? String(project.groupId) : '';
    tabBtn.setAttribute('aria-label', project.name);

    const icon = document.createElement('span');
    icon.className = 'tab-icon';
    const tabIconName = project.type === 'storyflow'
        ? 'lucide:clapperboard'
        : project.type === 'moodgantt'
            ? 'lucide:gantt-chart'
            : 'lucide:image';
    icon.innerHTML = `<iconify-icon icon="${tabIconName}" width="16" height="16"></iconify-icon>`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'tab-name';
    nameSpan.textContent = project.name;
    nameSpan.title = project.name;

    tabBtn.appendChild(icon);
    tabBtn.appendChild(nameSpan);

    const nameInput = !project.pinned ? document.createElement('input') : null;
    if (nameInput) {
        nameInput.type = 'text';
        nameInput.className = 'tab-name-input';
        nameInput.value = project.name;
        nameInput.setAttribute('aria-label', t('rename'));
    }

    const closeBtn = document.createElement('span');
    closeBtn.className = 'tab-close-btn';
    closeBtn.setAttribute('aria-hidden', 'true');
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeTab(project.id, e);
    };

    tab.appendChild(tabBtn);
    if (nameInput) tab.appendChild(nameInput);
    tab.appendChild(closeBtn);

    const startEditing = () => {
        if (project.pinned || !nameInput) return; // M-48 / T2-53: pinned tabs cannot inline-rename on double-click
        nameSpan.style.display = 'none';
        tabBtn.style.flex = '0 0 auto';
        nameInput.style.display = 'block';
        nameInput.focus();
        nameInput.select();
    };

    const finishEditing = () => {
        if (!nameInput) return;
        const newName = nameInput.value.trim();
        if (newName && newName !== project.name) {
            updateTabName(project.id, newName);
            nameSpan.textContent = newName;
        } else {
            nameInput.value = project.name;
            nameSpan.textContent = project.name;
        }
        nameSpan.title = project.name;
        tab.title = project.name;
        tabBtn.setAttribute('aria-label', nameSpan.textContent || project.name);
        tabBtn.style.flex = '';
        nameInput.style.display = 'none';
        nameSpan.style.display = '';
    };

    // Zero-lag click switching (removed 200ms setTimeout!)
    tab.addEventListener('click', (e) => {
        if (nameInput && e.target === nameInput) return;
        if (e.target && e.target.closest?.('.tab-close-btn')) return;
        switchTab(project.id);
    });

    tab.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if ((!nameInput || e.target !== nameInput) && !project.pinned) {
            startEditing();
        }
    });

    tabBtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
            const tabsList = document.getElementById('tabs-list');
            if (!tabsList) return;
            const tabBtns = Array.from(tabsList.querySelectorAll('button[role="tab"]'))
                .filter((el) => el.getClientRects().length > 0);
            const idx = tabBtns.indexOf(tabBtn);
            if (idx === -1 || !tabBtns.length) return;
            e.preventDefault();
            let nextIdx = idx;
            if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
            else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
            else if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = tabBtns.length - 1;
            const nextBtn = tabBtns[nextIdx];
            if (nextBtn) {
                tabBtns.forEach((b) => { b.tabIndex = b === nextBtn ? 0 : -1; });
                nextBtn.focus();
                nextBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            switchTab(project.id);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && !project.pinned) {
            e.preventDefault();
            closeTab(project.id, e);
        }
    });

    if (nameInput) {
        nameInput.addEventListener('blur', finishEditing);
        nameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') nameInput.blur();
            else if (e.key === 'Escape') {
                nameInput.value = project.name;
                nameInput.blur();
            }
        });
        nameInput.onclick = (e) => e.stopPropagation();
    }

    tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        _closeProjectGroupMenus();
        document.querySelectorAll('#context-menu, #tab-context-menu').forEach((m) => { m.style.display = 'none'; });
        const menu = document.getElementById('tab-context-menu');
        if (!menu) return;
        menu.dataset.tabId = String(project.id);
        const pinLabel = document.querySelector('#pin-tab-btn .menu-label');
        if (pinLabel) {
            pinLabel.textContent = project.pinned ? t('unpin') : t('pinToStart');
        }
        const renameBtn = document.getElementById('rename-tab-btn');
        if (renameBtn) {
            renameBtn.style.display = project.pinned ? 'none' : '';
        }
        const projSection = document.getElementById('tab-ctx-project-section');
        if (projSection) {
            projSection.innerHTML = '';
            const groups = Array.isArray(state.projectGroups) ? state.projectGroups : [];
            if (groups.length > 0) {
                const sub = document.createElement('div');
                sub.className = 'tab-ctx-subheading';
                sub.textContent = t('addToProject');
                projSection.appendChild(sub);
                groups.forEach((grp) => {
                    const gBtn = document.createElement('button');
                    gBtn.type = 'button';
                    gBtn.className = 'menu-item';
                    const isMember = project.groupId === grp.id;
                    gBtn.innerHTML = `<span class="menu-label">${isMember ? '✓ ' : ''}${escapeHtmlInline(grp.name)}</span><span style="width:10px;height:10px;background:${getProjectGroupColorHex(grp.color)};display:inline-block;"></span>`;
                    gBtn.onclick = () => {
                        menu.style.display = 'none';
                        assignBoardToProjectGroup(project.id, grp.id);
                    };
                    projSection.appendChild(gBtn);
                });
            }
            const newFromTabBtn = document.createElement('button');
            newFromTabBtn.type = 'button';
            newFromTabBtn.className = 'menu-item';
            newFromTabBtn.innerHTML = `<span class="menu-label">${t('newProjectFromTab')}</span>`;
            newFromTabBtn.onclick = () => {
                menu.style.display = 'none';
                openNewProjectGroupDialog({ wrapCurrent: true, boardId: project.id });
            };
            projSection.appendChild(newFromTabBtn);

            if (project.groupId) {
                const rmBtn = document.createElement('button');
                rmBtn.type = 'button';
                rmBtn.className = 'menu-item';
                rmBtn.innerHTML = `<span class="menu-label">${t('removeFromProject')}</span>`;
                rmBtn.onclick = () => {
                    menu.style.display = 'none';
                    assignBoardToProjectGroup(project.id, null);
                };
                projSection.appendChild(rmBtn);
            }
        }
        showAndPositionMenu(menu, e);
    });

    tab.addEventListener('dragstart', (e) => {
        if (e.dataTransfer) {
            e.dataTransfer.setData('text/plain', String(project.id));
            e.dataTransfer.effectAllowed = 'move';
        }
        tab.classList.add('dragging');
        setTimeout(() => { tab.classList.add('dragging'); }, 0);
    });

    tab.addEventListener('dragend', () => {
        stopTabDragAutoScroll();
        document.querySelectorAll('.drag-over-group').forEach((el) => el.classList.remove('drag-over-group'));
        const draggingElem = document.querySelector('.tab-item.dragging');
        if (draggingElem) {
            delete draggingElem.dataset.pendingDropGroupId;
            draggingElem.classList.remove('dragging');
        }
    });

    return tab;
}

function escapeHtmlInline(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function renderTabs() {
    if (!dom.tabsList) return;
    _normalizeProjectOrdering(state.projects);
    dom.tabsList.innerHTML = '';
    dom.tabsList.setAttribute('role', 'tablist');

    const groupContainers = new Map();

    state.projects.forEach((project) => {
        if (!project || typeof project !== 'object') return;
        const tabEl = _createDesktopTabElement(project);
        const group = (!project.pinned && project.groupId) ? getProjectGroup(project.groupId) : null;

        if (!group) {
            dom.tabsList.appendChild(tabEl);
            return;
        }

        let container = groupContainers.get(group.id);
        if (!container) {
            const members = getBoardsInGroup(group.id);
            const hex = getProjectGroupColorHex(group.color);
            const ink = contrastInk(hex);

            const groupEl = document.createElement('div');
            groupEl.className = 'tab-group';
            groupEl.dataset.groupId = group.id;
            groupEl.dataset.collapsed = group.collapsed ? 'true' : 'false';
            groupEl.style.setProperty('--group-color', hex);
            groupEl.style.setProperty('--group-ink', ink);

            const headerEl = document.createElement('div');
            headerEl.className = 'tab-group-header';

            const pillBtn = document.createElement('button');
            pillBtn.type = 'button';
            pillBtn.className = 'tab-group-pill';
            pillBtn.draggable = true;
            pillBtn.title = group.name;
            pillBtn.setAttribute('aria-expanded', group.collapsed ? 'false' : 'true');
            pillBtn.setAttribute('aria-label', `${group.name} (${members.length})`);

            const pillLabel = document.createElement('span');
            pillLabel.className = 'tab-group-pill-label';
            pillLabel.textContent = group.name;

            const pillCount = document.createElement('span');
            pillCount.className = 'tab-group-count';
            pillCount.textContent = String(members.length);

            pillBtn.append(pillLabel, pillCount);
            if (group._cloudBundleFileId || group._shareBundleId) {
                const syncDot = document.createElement('span');
                syncDot.className = 'tab-group-sync-dot';
                syncDot.setAttribute('aria-hidden', 'true');
                pillBtn.appendChild(syncDot);
            }

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'tab-group-name-input';
            nameInput.value = group.name;
            nameInput.style.display = 'none';
            nameInput.setAttribute('aria-label', t('renameProject'));

            const commitGroupRename = () => {
                if (nameInput.dataset.committing === '1') return;
                nameInput.dataset.committing = '1';
                try {
                    const next = nameInput.value.trim();
                    nameInput.style.display = 'none';
                    pillBtn.style.display = '';
                    if (next && next !== group.name) {
                        renameProjectGroup(group.id, next);
                    } else {
                        nameInput.value = group.name;
                    }
                } finally {
                    delete nameInput.dataset.committing;
                }
            };
            nameInput.addEventListener('blur', commitGroupRename);
            nameInput.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    commitGroupRename();
                    nameInput.blur();
                } else if (ev.key === 'Escape') {
                    nameInput.value = group.name;
                    nameInput.blur();
                }
            });
            nameInput.onclick = (ev) => ev.stopPropagation();

            const menuBtn = document.createElement('button');
            menuBtn.type = 'button';
            menuBtn.className = 'tab-group-menu-btn';
            menuBtn.setAttribute('aria-haspopup', 'menu');
            menuBtn.setAttribute('aria-label', `${t('projectSettings')}: ${group.name}`);
            menuBtn.title = group.name;
            menuBtn.innerHTML = '<iconify-icon icon="lucide:more-vertical" width="14" height="14" aria-hidden="true"></iconify-icon>';
            menuBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                openProjectGroupMenu(group.id, menuBtn);
            });

            pillBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                _closeProjectGroupMenus();
                toggleProjectGroupCollapsed(group.id);
            });

            pillBtn.addEventListener('contextmenu', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                openProjectGroupMenu(group.id, ev);
            });

            pillBtn.addEventListener('dragstart', (ev) => {
                if (ev.dataTransfer) {
                    ev.dataTransfer.setData('text/plain', `group:${group.id}`);
                    ev.dataTransfer.effectAllowed = 'move';
                }
                groupEl.classList.add('dragging-group');
            });
            pillBtn.addEventListener('dragend', () => {
                stopTabDragAutoScroll();
                document.querySelectorAll('.dragging-group, .drag-over-group').forEach((el) => {
                    el.classList.remove('dragging-group', 'drag-over-group');
                });
            });

            headerEl.append(pillBtn, nameInput, menuBtn);

            const tabsWrap = document.createElement('div');
            tabsWrap.className = 'tab-group-tabs';
            if (group.collapsed) tabsWrap.hidden = true;

            const addBoardBtn = document.createElement('button');
            addBoardBtn.type = 'button';
            addBoardBtn.className = 'tab-group-add-btn';
            addBoardBtn.textContent = '+';
            addBoardBtn.title = `${t('addBoardToProject')}: ${group.name}`;
            addBoardBtn.setAttribute('aria-label', `${t('addBoardToProject')}: ${group.name}`);
            addBoardBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                openTabGroupAddMenu(group.id, addBoardBtn);
            });

            tabsWrap.appendChild(addBoardBtn);
            groupEl.append(headerEl, tabsWrap);
            dom.tabsList.appendChild(groupEl);

            container = { groupEl, tabsWrap, addBoardBtn };
            groupContainers.set(group.id, container);
        }

        container.tabsWrap.insertBefore(tabEl, container.addBoardBtn);
    });

    scrollActiveTabIntoView();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollActiveTabIntoView);
    setTimeout(scrollActiveTabIntoView, 0);
}

// ── MOBILE TABS POPUP (FULL PARITY: GROUPS, RENAME, PIN, MOVE, DUPLICATE, CLOSE) ──

function _moveMobileBoardToNextProject(project) {
    const groups = Array.isArray(state.projectGroups) ? state.projectGroups : [];
    if (groups.length === 0) {
        openNewProjectGroupDialog({ wrapCurrent: true, boardId: project.id });
        return;
    }
    const choices = [...groups.map((g) => g.id), null];
    const currentIdx = choices.indexOf(project.groupId || null);
    const nextGroupId = choices[(currentIdx + 1) % choices.length];
    assignBoardToProjectGroup(project.id, nextGroupId);
    const nextGroup = nextGroupId ? getProjectGroup(nextGroupId) : null;
    showToast(nextGroup ? `${project.name} → ${nextGroup.name}` : `${project.name} → ${t('ungroupedBoards')}`);
}

function _createMobileTabRow(project) {
    const item = document.createElement('div');
    item.className = 'mobile-tab-item';
    item.classList.toggle('active', String(project.id) === String(state.activeProjectId));
    item.dataset.id = String(project.id);
    item.dataset.type = project.type;
    item.dataset.mobileTabId = String(project.id);

    const iconName = project.type === 'storyflow' ? 'lucide:clapperboard'
        : project.type === 'moodgantt' ? 'lucide:gantt-chart'
        : 'lucide:image';

    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'mobile-tab-switch-btn';
    switchBtn.setAttribute('aria-label', project.name);

    const iconSpan = document.createElement('span');
    iconSpan.className = 'mobile-tab-icon';
    iconSpan.innerHTML = `<iconify-icon icon="${iconName}" width="16" height="16"></iconify-icon>`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'mobile-tab-name';
    nameSpan.textContent = project.name;

    switchBtn.append(iconSpan, nameSpan);
    switchBtn.onclick = () => {
        switchTab(project.id);
        toggleMobileTabsPopup();
    };

    const actions = document.createElement('div');
    actions.className = 'mobile-tab-actions';

    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'mobile-tab-action-btn mobile-tab-rename-btn';
    renameBtn.dataset.action = 'rename';
    renameBtn.title = t('rename');
    renameBtn.setAttribute('aria-label', t('rename'));
    renameBtn.innerHTML = '<iconify-icon icon="lucide:pencil" width="14" height="14"></iconify-icon>';
    if (project.pinned) {
        renameBtn.disabled = true;
        renameBtn.style.opacity = '0.4';
    }
    renameBtn.onclick = (e) => {
        e.stopPropagation();
        if (project.pinned) return;
        const existingInput = item.querySelector('.mobile-tab-name-edit');
        if (existingInput) {
            existingInput.focus();
            return;
        }
        const editInp = document.createElement('input');
        editInp.type = 'text';
        editInp.className = 'mobile-tab-name-edit';
        editInp.style.userSelect = 'text';
        editInp.value = project.name;
        editInp.setAttribute('aria-label', t('rename'));
        switchBtn.style.display = 'none';
        item.insertBefore(editInp, actions);
        editInp.focus();
        editInp.select();
        let selectAllOnFirstTap = true;
        editInp.addEventListener('mousedown', (ev) => {
            ev.stopPropagation();
            if (selectAllOnFirstTap || ev.detail >= 3) {
                ev.preventDefault();
                selectAllOnFirstTap = false;
                editInp.focus();
                editInp.select();
            }
        });
        editInp.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.detail >= 2 || selectAllOnFirstTap) {
                selectAllOnFirstTap = false;
                editInp.select();
            }
        });
        const commit = () => {
            const nextName = editInp.value.trim();
            if (nextName && nextName !== project.name) {
                updateTabName(project.id, nextName);
            }
            renderMobileTabsPopup();
            if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'block';
        };
        editInp.addEventListener('blur', commit);
        editInp.addEventListener('keydown', (ev) => {
            selectAllOnFirstTap = false;
            if (ev.key === 'Enter') {
                ev.preventDefault();
                editInp.blur();
            } else if (ev.key === 'Escape') {
                editInp.value = project.name;
                editInp.blur();
            }
        });
    };

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'mobile-tab-action-btn mobile-tab-pin-btn';
    pinBtn.dataset.action = 'pin';
    const pinTitle = project.pinned ? t('unpin') : t('pinToStart');
    pinBtn.title = pinTitle;
    pinBtn.setAttribute('aria-label', pinTitle);
    pinBtn.setAttribute('aria-pressed', project.pinned ? 'true' : 'false');
    pinBtn.innerHTML = `<iconify-icon icon="${project.pinned ? 'lucide:pin-off' : 'lucide:pin'}" width="14" height="14"></iconify-icon>`;
    pinBtn.onclick = (e) => {
        e.stopPropagation();
        project.pinned = !project.pinned;
        if (project.pinned) project.groupId = null;
        _normalizeProjectOrdering();
        markBoardDirty(project.id);
        markMetaDirty('workspace');
        renderTabs();
        renderMobileTabsPopup();
        if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'block';
        saveToBrowser();
        showToast(project.pinned ? t('toastTabPinned') : t('toastTabUnpinned'));
    };

    const moveBtn = document.createElement('button');
    moveBtn.type = 'button';
    moveBtn.className = 'mobile-tab-action-btn';
    moveBtn.dataset.action = 'move';
    moveBtn.title = t('moveToProject');
    moveBtn.setAttribute('aria-label', t('moveToProject'));
    moveBtn.innerHTML = '<iconify-icon icon="lucide:folder-input" width="14" height="14"></iconify-icon>';
    moveBtn.onclick = (e) => {
        e.stopPropagation();
        _moveMobileBoardToNextProject(project);
    };

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'mobile-tab-dup-btn';
    dupBtn.dataset.action = 'duplicate';
    dupBtn.title = t('duplicate');
    dupBtn.setAttribute('aria-label', t('duplicate'));
    dupBtn.innerHTML = '<iconify-icon icon="lucide:copy-plus" width="16" height="16"></iconify-icon>';
    dupBtn.onclick = (e) => {
        e.stopPropagation();
        duplicateProject(project.id);
        renderMobileTabsPopup();
        if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'block';
    };

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'tab-close-btn';
    deleteBtn.dataset.action = 'close';
    deleteBtn.title = t('closeTab');
    deleteBtn.setAttribute('aria-label', t('closeTab'));
    deleteBtn.innerHTML = '&times;';
    deleteBtn.onclick = (e) => {
        e.stopPropagation();
        closeTab(project.id, e);
        renderMobileTabsPopup();
    };

    actions.append(renameBtn, pinBtn, moveBtn, dupBtn, deleteBtn);
    item.append(switchBtn, actions);
    return item;
}

export function renderMobileTabsPopup() {
    if (!dom.mobileTabsPopup) return;
    dom.mobileTabsPopup.innerHTML = '';

    const actionsBar = document.createElement('div');
    actionsBar.className = 'mobile-tabs-actions-bar';

    const newProjectBtn = document.createElement('button');
    newProjectBtn.type = 'button';
    newProjectBtn.id = 'mobile-add-project-btn';
    newProjectBtn.className = 'mobile-new-project-btn';
    newProjectBtn.dataset.action = 'new-project';
    newProjectBtn.innerHTML = `<iconify-icon icon="lucide:folder-plus" width="16" height="16" aria-hidden="true"></iconify-icon><span>+ ${t('newProjectGroup')}</span>`;
    newProjectBtn.onclick = (e) => {
        e.stopPropagation();
        openNewProjectGroupDialog({ reopenMobileTabs: true });
    };

    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.id = 'mobile-open-search-btn';
    searchBtn.dataset.action = 'open-search';
    searchBtn.innerHTML = `<iconify-icon icon="lucide:search" width="16" height="16" aria-hidden="true"></iconify-icon><span>${t('searchEverything')}</span>`;
    searchBtn.onclick = (e) => {
        e.stopPropagation();
        if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'none';
        if (hasHook('openCommandPalette')) callHook('openCommandPalette');
        else if (typeof window !== 'undefined' && window.CommandPalette) window.CommandPalette.open();
    };

    actionsBar.append(newProjectBtn, searchBtn);
    dom.mobileTabsPopup.appendChild(actionsBar);

    if (state.projects.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'mobile-tab-item';
        emptyEl.style.justifyContent = 'center';
        emptyEl.textContent = 'No boards open.';
        dom.mobileTabsPopup.appendChild(emptyEl);
        return;
    }

    const groups = Array.isArray(state.projectGroups) ? state.projectGroups : [];
    const renderedIds = new Set();

    groups.forEach((group) => {
        const members = getBoardsInGroup(group.id);
        const section = document.createElement('section');
        section.className = 'mobile-tab-group';
        section.dataset.groupId = group.id;
        section.style.setProperty('--group-color', getProjectGroupColorHex(group.color));

        const header = document.createElement('div');
        header.className = 'mobile-tab-group-header';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'mobile-tab-group-toggle';
        toggleBtn.setAttribute('aria-expanded', group.collapsed ? 'false' : 'true');
        toggleBtn.innerHTML = `<iconify-icon icon="${group.collapsed ? 'lucide:chevron-right' : 'lucide:chevron-down'}" width="16" height="16" aria-hidden="true"></iconify-icon><span>${escapeHtmlInline(group.name)}</span><span class="mobile-tab-group-count">${members.length}</span>`;
        toggleBtn.onclick = (e) => {
            e.stopPropagation();
            toggleProjectGroupCollapsed(group.id);
        };

        const addBoardBtn = document.createElement('button');
        addBoardBtn.type = 'button';
        addBoardBtn.className = 'mobile-tab-group-icon-btn';
        addBoardBtn.setAttribute('aria-label', `${t('addBoardToProject')}: ${group.name}`);
        addBoardBtn.innerHTML = '<iconify-icon icon="lucide:plus" width="16" height="16"></iconify-icon>';
        addBoardBtn.onclick = (e) => {
            e.stopPropagation();
            openTabGroupAddMenu(group.id, addBoardBtn);
        };

        const groupMenuBtn = document.createElement('button');
        groupMenuBtn.type = 'button';
        groupMenuBtn.className = 'mobile-tab-group-icon-btn';
        groupMenuBtn.setAttribute('aria-label', `${t('projectSettings')}: ${group.name}`);
        groupMenuBtn.innerHTML = '<iconify-icon icon="lucide:more-vertical" width="16" height="16"></iconify-icon>';
        groupMenuBtn.onclick = (e) => {
            e.stopPropagation();
            openProjectGroupMenu(group.id, groupMenuBtn);
        };

        header.append(toggleBtn, addBoardBtn, groupMenuBtn);
        section.appendChild(header);

        const list = document.createElement('div');
        list.className = 'mobile-tab-group-list';
        if (group.collapsed) list.hidden = true;
        members.forEach((p) => {
            renderedIds.add(String(p.id));
            list.appendChild(_createMobileTabRow(p));
        });
        section.appendChild(list);
        dom.mobileTabsPopup.appendChild(section);
    });

    const ungrouped = state.projects.filter((p) => p && !renderedIds.has(String(p.id)));
    if (ungrouped.length > 0) {
        if (groups.length > 0) {
            const labelEl = document.createElement('div');
            labelEl.className = 'mobile-tabs-section-label';
            labelEl.textContent = t('ungroupedBoards');
            dom.mobileTabsPopup.appendChild(labelEl);
        }
        ungrouped.forEach((project) => {
            dom.mobileTabsPopup.appendChild(_createMobileTabRow(project));
        });
    }
}

export function toggleMobileTabsPopup() {
    if (!dom.mobileTabsPopup) return;
    const isVisible = dom.mobileTabsPopup.style.display === 'block';
    if (isVisible) {
        dom.mobileTabsPopup.style.display = 'none';
    } else {
        renderMobileTabsPopup();
        dom.mobileTabsPopup.style.display = 'block';
    }
}

// ── POPUPS: PALETTE & NEW BOARD MENU ──

export function syncPaletteButton() {
    if (!dom.paletteBtn) return;
    dom.paletteBtn.setAttribute('aria-haspopup', 'true');
    const open = !!(dom.palettePanel && dom.palettePanel.classList.contains('open'));
    dom.paletteBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

export function closePalettePopup(returnFocus) {
    if (!dom.palettePanel) return;
    const wasOpen = dom.palettePanel.classList.contains('open');
    dom.palettePanel.classList.remove('open');
    syncPaletteButton();
    if (wasOpen && returnFocus && dom.paletteBtn) dom.paletteBtn.focus();
}

export function markPaletteOpen() {
    if (!dom.palettePanel) return;
    dom.palettePanel.classList.add('open');
    syncPaletteButton();
}

export function syncNewBoardButton() {
    if (!dom.addMoodinfiniteTabBtn) return;
    dom.addMoodinfiniteTabBtn.setAttribute('aria-haspopup', 'menu');
    const open = !!(dom.newBoardPanel && dom.newBoardPanel.classList.contains('open'));
    dom.addMoodinfiniteTabBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

export function closeNewBoardPanel(returnFocus) {
    if (!dom.newBoardPanel) return;
    const wasOpen = dom.newBoardPanel.classList.contains('open');
    dom.newBoardPanel.classList.remove('open');
    syncNewBoardButton();
    if (wasOpen && returnFocus && dom.addMoodinfiniteTabBtn) dom.addMoodinfiniteTabBtn.focus();
}

export function markNewBoardPanelOpen() {
    if (!dom.newBoardPanel) return;
    dom.newBoardPanel.classList.add('open');
    syncNewBoardButton();
}

export function positionNewBoardPanel() {
    if (!dom.addMoodinfiniteTabBtn || !dom.newBoardPanel) return;
    const buttonRect = dom.addMoodinfiniteTabBtn.getBoundingClientRect();
    const screenPadding = 8;
    const topPos = Math.max(screenPadding, Math.round(buttonRect.bottom + 8));
    const bottomReserve = window.innerWidth <= 768
        ? (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bottom-toolbar-height')) || 66) + 24
        : screenPadding;
    const maxPanelHeight = Math.max(120, Math.floor(window.innerHeight - topPos - bottomReserve));
    dom.newBoardPanel.style.maxHeight = `${maxPanelHeight}px`;
    dom.newBoardPanel.style.overflowY = 'auto';
    dom.newBoardPanel.style.top = `${topPos}px`;
    dom.newBoardPanel.style.left = `0px`;
    const panelWidth = dom.newBoardPanel.offsetWidth;
    const newLeft = Math.max(screenPadding, Math.min(buttonRect.left, window.innerWidth - panelWidth - screenPadding));
    dom.newBoardPanel.style.left = `${newLeft}px`;
}

export function openNewBoardPanel({ focusFirst = true } = {}) {
    if (!dom.addMoodinfiniteTabBtn || !dom.newBoardPanel) return;
    closePalettePopup(false);
    _closeProjectGroupMenus();
    if (dom.contextMenu) dom.contextMenu.style.display = 'none';
    if (dom.tabContextMenu) dom.tabContextMenu.style.display = 'none';
    if (dom.sfContextMenu) dom.sfContextMenu.style.display = 'none';
    if (dom.iconPickerPanel) dom.iconPickerPanel.style.display = 'none';
    markNewBoardPanelOpen();
    positionNewBoardPanel();
    if (focusFirst) {
        const firstItem = dom.newBoardPanel.querySelector('[role="menuitem"]');
        if (firstItem) firstItem.focus();
    }
}

// ── UUID-SAFE TAB & GROUP DRAG-AND-DROP ──

export function getDragAfterElement(container, x) {
    const draggableElements = [...container.querySelectorAll('.tab-item:not(.dragging)')];
    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = x - box.left - box.width / 2;
        if (offset < 0 && offset > closest.offset) {
            return { offset, element: child };
        }
        return closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

function _getDragAfterTopChild(x) {
    if (!dom.tabsList) return null;
    const children = [...dom.tabsList.children].filter((el) => !el.classList.contains('dragging') && !el.classList.contains('dragging-group'));
    return children.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = x - box.left - box.width / 2;
        if (offset < 0 && offset > closest.offset) {
            return { offset, element: child };
        }
        return closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

export function getEffectiveTabDragClientX(e) {
    if (!e) return 0;
    const target = e.target instanceof Element ? e.target : null;
    const rightInd = target && target.closest ? target.closest('#scroll-right-indicator, .scroll-indicator.right') : null;
    if (rightInd) {
        const r = rightInd.getBoundingClientRect();
        return (e.clientX !== 0 || e.clientY !== 0) ? Math.max(e.clientX, r.right - 2) : (r.right - 2);
    }
    const leftInd = target && target.closest ? target.closest('#scroll-left-indicator, .scroll-indicator.left') : null;
    if (leftInd) {
        const r = leftInd.getBoundingClientRect();
        return (e.clientX !== 0 || e.clientY !== 0) ? Math.min(e.clientX, r.left + 2) : (r.left + 2);
    }
    if (e.clientX !== 0 || e.clientY !== 0) {
        return e.clientX;
    }
    if (target) {
        const r = target.getBoundingClientRect();
        if (r.width > 0) return r.left + r.width / 2;
    }
    return e.clientX || 0;
}

export function updateDraggedTabPosition(clientX, target = null) {
    if (!dom.tabsList) return;
    const draggingGroup = document.querySelector('.tab-group.dragging-group');
    if (draggingGroup) {
        const afterChild = _getDragAfterTopChild(clientX);
        if (afterChild == null) dom.tabsList.appendChild(draggingGroup);
        else if (afterChild !== draggingGroup) dom.tabsList.insertBefore(draggingGroup, afterChild);
        return;
    }

    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab) return;

    document.querySelectorAll('.drag-over-group').forEach((el) => el.classList.remove('drag-over-group'));
    const targetGroupEl = target && target.closest ? target.closest('.tab-group') : null;
    const onGroupHeader = Boolean(target && target.closest && target.closest('.tab-group-pill, .tab-group-header'));

    if (onGroupHeader && targetGroupEl) {
        targetGroupEl.classList.add('drag-over-group');
        draggingTab.dataset.pendingDropGroupId = targetGroupEl.dataset.groupId || '';
        return;
    }

    if (targetGroupEl && targetGroupEl.dataset.collapsed !== 'true') {
        const tabsWrap = targetGroupEl.querySelector('.tab-group-tabs');
        const addBtn = tabsWrap?.querySelector('.tab-group-add-btn') || null;
        if (tabsWrap) {
            draggingTab.dataset.pendingDropGroupId = targetGroupEl.dataset.groupId || '';
            const afterInGroup = getDragAfterElement(tabsWrap, clientX);
            if (afterInGroup == null) tabsWrap.insertBefore(draggingTab, addBtn);
            else if (afterInGroup !== draggingTab) tabsWrap.insertBefore(draggingTab, afterInGroup);
            return;
        }
    }

    // Ungrouped destination inside #tabs-list
    draggingTab.dataset.pendingDropGroupId = '';
    const afterElement = getDragAfterElement(dom.tabsList, clientX);
    if (afterElement == null) {
        dom.tabsList.appendChild(draggingTab);
    } else if (afterElement !== draggingTab) {
        const parentGroup = afterElement.closest('.tab-group');
        if (parentGroup) {
            dom.tabsList.insertBefore(draggingTab, parentGroup);
        } else {
            dom.tabsList.insertBefore(draggingTab, afterElement);
        }
    }
}

export function stopTabDragAutoScroll() {
    tabDragAutoScrollDir = 0;
    tabDragLastClientX = null;
    if (tabDragAutoScrollTimer !== null) {
        clearInterval(tabDragAutoScrollTimer);
        tabDragAutoScrollTimer = null;
    }
}

export function stepTabDragAutoScroll() {
    if (!dom.tabsList || !tabDragAutoScrollDir) {
        stopTabDragAutoScroll();
        return;
    }
    const draggingElem = document.querySelector('.tab-item.dragging, .tab-group.dragging-group');
    if (!draggingElem) {
        stopTabDragAutoScroll();
        return;
    }
    const maxScroll = Math.max(0, dom.tabsList.scrollWidth - dom.tabsList.clientWidth);
    if (maxScroll > 0) {
        const nextScroll = Math.max(0, Math.min(maxScroll, dom.tabsList.scrollLeft + tabDragAutoScrollDir * TAB_DRAG_SCROLL_STEP));
        if (nextScroll !== dom.tabsList.scrollLeft) {
            dom.tabsList.scrollLeft = nextScroll;
            updateScrollIndicators();
        }
    }
    if (typeof tabDragLastClientX === 'number' && !isNaN(tabDragLastClientX)) {
        updateDraggedTabPosition(tabDragLastClientX, null);
    }
}

export function startTabDragAutoScroll(dir, clientX) {
    if (typeof clientX === 'number' && !isNaN(clientX)) {
        tabDragLastClientX = clientX;
    }
    if (!dir) {
        stopTabDragAutoScroll();
        return;
    }
    tabDragAutoScrollDir = dir;
    if (tabDragAutoScrollTimer === null) {
        tabDragAutoScrollTimer = setInterval(stepTabDragAutoScroll, TAB_DRAG_SCROLL_INTERVAL_MS);
    }
}

export function getTabDragAutoScrollDir(e, clientX) {
    const target = e && e.target instanceof Element ? e.target : null;
    if (target && target.closest) {
        if (target.closest('#scroll-left-indicator, .scroll-indicator.left')) return -1;
        if (target.closest('#scroll-right-indicator, .scroll-indicator.right')) return 1;
    }
    const container = (dom.tabsList && dom.tabsList.closest('.tabs-list-container')) || dom.tabsList;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    if (clientX <= rect.left + TAB_DRAG_EDGE_ZONE) return -1;
    if (clientX >= rect.right - TAB_DRAG_EDGE_ZONE) return 1;
    return 0;
}

export function handleTabDragOver(e) {
    e.preventDefault();
    if (e._tabDragOverHandled) return;
    e._tabDragOverHandled = true;
    const draggingElem = document.querySelector('.tab-item.dragging, .tab-group.dragging-group');
    if (!draggingElem || !dom.tabsList) return;
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
    }
    const clientX = getEffectiveTabDragClientX(e);
    const target = e.target instanceof Element ? e.target : null;
    updateDraggedTabPosition(clientX, target);
    const dir = getTabDragAutoScrollDir(e, clientX);
    if (dir !== 0) {
        startTabDragAutoScroll(dir, clientX);
    } else {
        stopTabDragAutoScroll();
    }
}

export function commitTabDrop(e) {
    e.preventDefault();
    stopTabDragAutoScroll();
    if (e._tabDropCommitted) return;
    document.querySelectorAll('.drag-over-group').forEach((el) => el.classList.remove('drag-over-group'));

    const rawData = e.dataTransfer ? String(e.dataTransfer.getData('text/plain') || '').trim() : '';

    // Handle atomic group pill drag reorder
    const draggingGroupEl = document.querySelector('.tab-group.dragging-group');
    if (rawData.startsWith('group:') || draggingGroupEl) {
        const gId = rawData.startsWith('group:') ? rawData.slice('group:'.length) : (draggingGroupEl?.dataset.groupId || '');
        if (!gId || !getProjectGroup(gId)) return;
        e._tabDropCommitted = true;
        if (draggingGroupEl) draggingGroupEl.classList.remove('dragging-group');
        const domOrder = Array.from(dom.tabsList.querySelectorAll('.tab-item')).map((el) => String(el.dataset.id));
        state.projects.sort((a, b) => {
            const ia = domOrder.indexOf(String(a.id));
            const ib = domOrder.indexOf(String(b.id));
            return (ia === -1 ? Number.MAX_SAFE_INTEGER : ia) - (ib === -1 ? Number.MAX_SAFE_INTEGER : ib);
        });
        _normalizeProjectOrdering();
        markMetaDirty('workspace');
        renderTabs();
        scheduleAutoSave();
        return;
    }

    const draggingTab = document.querySelector('.tab-item.dragging');
    const tId = (rawData && state.projects.some((p) => String(p.id) === rawData))
        ? rawData
        : (draggingTab ? String(draggingTab.dataset.id || '') : '');
    const draggedProj = tId ? state.projects.find((p) => String(p.id) === tId) : null;
    if (!draggedProj) return;
    e._tabDropCommitted = true;

    const dropTargetEl = e.target instanceof Element ? e.target : null;
    const dropGroupEl = dropTargetEl && dropTargetEl.closest ? dropTargetEl.closest('.tab-group') : null;
    let targetGroupId = null;
    if (dropGroupEl && dropGroupEl.dataset.groupId) {
        targetGroupId = dropGroupEl.dataset.groupId;
    } else if (draggingTab && draggingTab.dataset.pendingDropGroupId) {
        targetGroupId = draggingTab.dataset.pendingDropGroupId;
    }

    if (draggingTab) {
        delete draggingTab.dataset.pendingDropGroupId;
        draggingTab.classList.remove('dragging');
    }

    const order = Array.from(dom.tabsList.querySelectorAll('.tab-item')).map((el) => String(el.dataset.id));
    state.projects.sort((a, b) => {
        const ia = order.indexOf(String(a.id));
        const ib = order.indexOf(String(b.id));
        return (ia === -1 ? Number.MAX_SAFE_INTEGER : ia) - (ib === -1 ? Number.MAX_SAFE_INTEGER : ib);
    });

    if (!draggedProj.pinned) {
        if (targetGroupId && getProjectGroup(targetGroupId)) {
            draggedProj.groupId = targetGroupId;
            const targetGrp = getProjectGroup(targetGroupId);
            if (targetGrp && targetGrp.collapsed) {
                targetGrp.collapsed = false;
                markMetaDirty('project_groups');
            }
            markBoardDirty(draggedProj.id);
        } else {
            if (draggedProj.groupId !== null) {
                draggedProj.groupId = null;
                markBoardDirty(draggedProj.id);
            }
        }
    }

    _normalizeProjectOrdering();
    markMetaDirty('workspace');
    renderTabs();
    refreshWorkerSelects();
    callHook('onMoodpromptsBoardChanged', getActiveProject());
    scheduleAutoSave();
}

export function getDeduplicatedTabName(baseName) {
    const existingNames = new Set(state.projects.map((p) => p.name));
    if (!existingNames.has(baseName)) {
        return baseName;
    }
    let count = 2;
    while (existingNames.has(`${baseName} (${count})`)) {
        count++;
    }
    return `${baseName} (${count})`;
}

export function paletteSupportsPreview(project) {
    return !!(project && (project.type === 'moodinfinite' || project.type === 'storyflow' || project.type === 'moodgantt'));
}

export function buildPaletteMenu() {
    if (!dom.palettePanel) return;
    dom.palettePanel.innerHTML = '';

    colorPalettes.forEach((palette, index) => {
        const option = document.createElement('div');
        option.className = 'palette-option';
        option.setAttribute('role', 'button');
        option.tabIndex = 0;
        option.setAttribute('aria-label', `Palette ${index + 1}: background ${palette.bg}, accent ${palette.accent}, grid ${palette.grid}`);
        option.innerHTML = `<div class="palette-color" style="background-color: ${palette.bg}"></div><div class="palette-color" style="background-color: ${palette.accent}"></div><div class="palette-color" style="background-color: ${palette.grid}"></div>`;

        option.addEventListener('mouseenter', () => {
            const activeProject = state.projects.find((p) => String(p.id) === String(state.activeProjectId));
            if (paletteSupportsPreview(activeProject)) {
                state.canvasBackgroundColor = palette.bg;
                state.accentColor = palette.accent;
                state.gridColor = palette.grid;
                callHook('updateUIColors');
            }
        });

        option.addEventListener('mouseleave', () => {
            const activeProject = state.projects.find((p) => String(p.id) === String(state.activeProjectId));
            if (paletteSupportsPreview(activeProject)) {
                state.canvasBackgroundColor = activeProject.data.canvasBackgroundColor || '#121110';
                state.accentColor = activeProject.data.accentColor || '#D4A359';
                state.gridColor = activeProject.data.gridColor || '#F4F1EA';
                callHook('updateUIColors');
            }
        });

        option.addEventListener('click', () => {
            const activeProject = state.projects.find((p) => String(p.id) === String(state.activeProjectId));
            if (paletteSupportsPreview(activeProject)) {
                activeProject.data.canvasBackgroundColor = palette.bg;
                activeProject.data.accentColor = palette.accent;
                activeProject.data.gridColor = palette.grid;
                state.canvasBackgroundColor = palette.bg;
                state.accentColor = palette.accent;
                state.gridColor = palette.grid;
                markBoardDirty(activeProject.id);
                scheduleAutoSave();
                callHook('updateUIColors');
            }
            closePalettePopup(true);
        });

        option.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            option.click();
        });
        dom.palettePanel.appendChild(option);
    });

    const separator = document.createElement('div');
    separator.style.borderTop = '1px solid var(--border-color)';
    separator.style.margin = '4px 0';
    dom.palettePanel.appendChild(separator);

    const setDefaultBtn = document.createElement('button');
    setDefaultBtn.className = 'set-default-btn';
    setDefaultBtn.innerHTML = `<iconify-icon icon="lucide:save" width="14" height="14"></iconify-icon> ${t('setCurrentAsDefault')}`;
    setDefaultBtn.onclick = (e) => {
        e.stopPropagation();
        saveDefaultTheme();
        closePalettePopup(true);
    };
    dom.palettePanel.appendChild(setDefaultBtn);
}

export function buildNewBoardMenu() {
    if (!dom.newBoardPanel) return;
    dom.newBoardPanel.innerHTML = '';

    const emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'new-board-empty-btn';
    emptyBtn.setAttribute('role', 'menuitem');
    emptyBtn.dataset.boardTemplate = '';
    emptyBtn.innerHTML = `<iconify-icon icon="lucide:file-plus-2" width="14" height="14" aria-hidden="true"></iconify-icon><span>${t('emptyBoard')}</span>`;
    emptyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeNewBoardPanel(false);
        callHook('createNewMoodinfiniteBoard', '');
    });
    dom.newBoardPanel.appendChild(emptyBtn);

    const separator = document.createElement('hr');
    separator.className = 'new-board-separator';
    dom.newBoardPanel.appendChild(separator);

    CANVAS_TEMPLATES.forEach((tpl) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'new-board-option';
        option.setAttribute('role', 'menuitem');
        option.dataset.boardTemplate = tpl.id;
        option.innerHTML = `<span class="new-board-option-swatch" aria-hidden="true"><iconify-icon icon="${tpl.icon}" width="14" height="14"></iconify-icon></span><span>${tpl.label}</span>`;
        option.addEventListener('click', (e) => {
            e.stopPropagation();
            closeNewBoardPanel(false);
            callHook('createNewMoodinfiniteBoard', tpl.id);
        });
        dom.newBoardPanel.appendChild(option);
    });

    if (!dom.newBoardPanel._keyboardBound) {
        dom.newBoardPanel._keyboardBound = true;
        dom.newBoardPanel.addEventListener('keydown', (e) => {
            const menuItems = Array.from(dom.newBoardPanel.querySelectorAll('[role="menuitem"]')).filter((el) => !el.disabled);
            if (!menuItems.length) return;
            if (e.key === 'Tab') {
                closeNewBoardPanel(false);
                return;
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const currentIdx = menuItems.indexOf(document.activeElement);
            let nextIdx = 0;
            if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = menuItems.length - 1;
            else if (e.key === 'ArrowDown') nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % menuItems.length;
            else if (e.key === 'ArrowUp') nextIdx = currentIdx <= 0 ? menuItems.length - 1 : currentIdx - 1;
            menuItems[nextIdx].focus();
        });
    }
}

// ── PROJECT-SCOPED ASSET LIBRARY ──

const ASSET_LIBRARY_BATCH_SIZE = 48;
const ASSET_LIBRARY_ABOVE_FOLD_COUNT = 18;

const _assetLibSourceLabels = {
    moodinfinite: 'Board',
    storyflow: 'Flow',
    moodprompts: 'Prompt',
    moodgantt: 'Gantt',
    session: 'Session',
};

const _assetLibUi = {
    wired: false,
    density: 'md',
    fit: 'contain',
    sort: 'newest',
    query: '',
    source: 'all',
    orientation: 'all',
    scope: 'all',
    activeCallback: null,
    entries: [],
    sourceCounts: {},
    scopeCounts: {},
    filtered: [],
    renderedCount: 0,
    thumbObserver: null,
    sentinelObserver: null,
    abortController: null,
    searchTimer: null,
    renderSeq: 0,
    probing: false,
};

function _disconnectAssetLibObservers() {
    if (_assetLibUi.thumbObserver) {
        try { _assetLibUi.thumbObserver.disconnect(); } catch (_) {}
        _assetLibUi.thumbObserver = null;
    }
    if (_assetLibUi.sentinelObserver) {
        try { _assetLibUi.sentinelObserver.disconnect(); } catch (_) {}
        _assetLibUi.sentinelObserver = null;
    }
}

function _abortAssetLibWork() {
    if (_assetLibUi.searchTimer) {
        clearTimeout(_assetLibUi.searchTimer);
        _assetLibUi.searchTimer = null;
    }
    if (_assetLibUi.abortController) {
        try { _assetLibUi.abortController.abort(); } catch (_) {}
        _assetLibUi.abortController = null;
    }
    _assetLibUi.probing = false;
    _disconnectAssetLibObservers();
}

function _hasActiveAssetLibFilters() {
    return Boolean(
        _assetLibUi.scope !== 'all'
        || _assetLibUi.source !== 'all'
        || _assetLibUi.orientation !== 'all'
        || String(_assetLibUi.query || '').trim() !== ''
    );
}

function _applyDimsToAssetEntry(entry, dims) {
    if (!entry || !dims) return false;
    const w = Number(dims.width) || 0;
    const h = Number(dims.height) || 0;
    if (!(w > 0) || !(h > 0)) return false;
    const prevOrient = entry.orientation;
    const prevAspect = entry.aspectLabel;
    entry.width = w;
    entry.height = h;
    entry.orientation = classifyOrientation(w, h);
    entry.aspectLabel = formatAspectLabel(w, h);
    return prevOrient !== entry.orientation || prevAspect !== entry.aspectLabel;
}

function _syncAssetLibToolbarUI() {
    if (dom.assetLibrarySearch) {
        if (dom.assetLibrarySearch.value !== _assetLibUi.query) {
            dom.assetLibrarySearch.value = _assetLibUi.query;
        }
    }
    if (dom.assetLibrarySearchClear) {
        dom.assetLibrarySearchClear.hidden = !String(_assetLibUi.query || '').length;
    }
    if (dom.assetLibrarySort && dom.assetLibrarySort.value !== _assetLibUi.sort) {
        dom.assetLibrarySort.value = _assetLibUi.sort;
    }
    if (dom.assetLibraryFilter && dom.assetLibraryFilter.value !== _assetLibUi.scope) {
        const hasOpt = Array.from(dom.assetLibraryFilter.options || []).some((o) => o.value === _assetLibUi.scope);
        dom.assetLibraryFilter.value = hasOpt ? _assetLibUi.scope : 'all';
    }
    if (dom.assetLibrarySourceFilters) {
        dom.assetLibrarySourceFilters.querySelectorAll('[data-asset-source]').forEach((btn) => {
            const key = btn.getAttribute('data-asset-source') || 'all';
            const count = Number(_assetLibUi.sourceCounts[key] || 0);
            btn.setAttribute('aria-pressed', key === _assetLibUi.source ? 'true' : 'false');
            const countEl = btn.querySelector('.asset-library-pill-count');
            const labelBase = btn.textContent.replace(/\s*\(\d+\)\s*$/, '').trim();
            if (!countEl) {
                btn.textContent = labelBase;
                const span = document.createElement('span');
                span.className = 'asset-library-pill-count';
                span.textContent = `(${count})`;
                btn.appendChild(span);
            } else {
                countEl.textContent = `(${count})`;
            }
            if (key === 'ai') {
                btn.hidden = count === 0 && _assetLibUi.source !== 'ai';
            } else if (key !== 'all') {
                btn.disabled = count === 0 && _assetLibUi.source !== key;
            }
        });
    }
    if (dom.assetLibraryOrientFilters) {
        dom.assetLibraryOrientFilters.querySelectorAll('[data-asset-orient]').forEach((btn) => {
            const key = btn.getAttribute('data-asset-orient') || 'all';
            btn.setAttribute('aria-pressed', key === _assetLibUi.orientation ? 'true' : 'false');
        });
    }
    if (dom.assetLibraryFitBtn) {
        const isCover = _assetLibUi.fit === 'cover';
        dom.assetLibraryFitBtn.dataset.fit = _assetLibUi.fit;
        dom.assetLibraryFitBtn.setAttribute('aria-pressed', isCover ? 'true' : 'false');
        dom.assetLibraryFitBtn.textContent = isCover ? t('assetLibraryFitCover') : t('assetLibraryFitContain');
    }
    if (dom.assetLibraryOverlay) {
        dom.assetLibraryOverlay.querySelectorAll('[data-asset-density]').forEach((btn) => {
            const key = btn.getAttribute('data-asset-density') || 'md';
            btn.setAttribute('aria-pressed', key === _assetLibUi.density ? 'true' : 'false');
        });
    }
    if (dom.assetLibraryGrid) {
        dom.assetLibraryGrid.dataset.density = _assetLibUi.density;
        dom.assetLibraryGrid.dataset.fit = _assetLibUi.fit;
    }
    const filtersActive = _hasActiveAssetLibFilters();
    if (dom.assetLibraryResetBtn) {
        dom.assetLibraryResetBtn.hidden = !filtersActive;
    }
}

function _updateAssetLibCountLabel() {
    if (!dom.assetLibraryCount) return;
    const total = _assetLibUi.entries.length;
    const shown = _assetLibUi.filtered.length;
    if (_assetLibUi.probing) {
        dom.assetLibraryCount.textContent = `${shown} / ${total} · ${t('assetLibraryProbingOrientations')}`;
    } else if (total === 0) {
        dom.assetLibraryCount.textContent = '0';
    } else {
        dom.assetLibraryCount.textContent = t('assetLibraryCountShown', { shown, total });
    }
}

function _createAssetTile(entry, index, callback, seq, signal) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'asset-library-item asset-tile';
    if (index >= ASSET_LIBRARY_ABOVE_FOLD_COUNT) {
        item.classList.add('asset-library-item--deferred');
    }
    const labelText = entry.primaryLabel || entry.boardNames?.[0] || t('selectAssetImageAria');
    item.setAttribute('aria-label', labelText);
    if (entry.primaryLabel || entry.secondaryLabel) {
        item.title = [entry.primaryLabel, entry.secondaryLabel].filter(Boolean).join(' · ');
    }

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'asset-library-thumb';

    const badges = document.createElement('div');
    badges.className = 'asset-library-badges';
    const leftBadges = document.createElement('div');
    leftBadges.className = 'asset-library-badge-left';

    const srcBadge = document.createElement('span');
    srcBadge.className = 'asset-library-badge';
    srcBadge.textContent = _assetLibSourceLabels[entry.primarySource] || 'Asset';
    leftBadges.appendChild(srcBadge);

    if (entry.hasGenMeta) {
        const aiBadge = document.createElement('span');
        aiBadge.className = 'asset-library-badge asset-library-badge--ai';
        aiBadge.textContent = t('assetLibrarySourceAi') || 'AI';
        leftBadges.appendChild(aiBadge);
    }

    const ratioBadge = document.createElement('span');
    ratioBadge.className = 'asset-library-badge asset-library-ratio-badge';
    ratioBadge.textContent = entry.aspectLabel || '';
    ratioBadge.hidden = !entry.aspectLabel;

    badges.append(leftBadges, ratioBadge);

    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';

    const markLoaded = () => {
        if (seq !== _assetLibUi.renderSeq) return;
        item.classList.add('is-loaded');
    };
    const applyResolvedThumb = (url) => {
        if (seq !== _assetLibUi.renderSeq || (signal && signal.aborted)) return;
        img.onload = markLoaded;
        img.onerror = () => {
            if (img.src !== entry.src) {
                img.src = entry.src;
            } else {
                markLoaded();
            }
        };
        img.src = url;
        if (img.complete && img.naturalWidth > 0) {
            markLoaded();
        }
    };

    const cachedThumb = peekAssetThumbnail(entry.cacheKey, entry.src);
    if (cachedThumb && cachedThumb.thumbUrl) {
        if (_applyDimsToAssetEntry(entry, cachedThumb) && entry.aspectLabel) {
            ratioBadge.textContent = entry.aspectLabel;
            ratioBadge.hidden = false;
        }
        applyResolvedThumb(cachedThumb.thumbUrl);
    } else {
        item._hydrateAsset = () => {
            if (item._hydrationStarted || seq !== _assetLibUi.renderSeq || (signal && signal.aborted)) return;
            item._hydrationStarted = true;
            requestAssetThumbnail(entry.cacheKey, entry.src, { maxEdge: 320, signal })
                .then((res) => {
                    if (seq !== _assetLibUi.renderSeq || (signal && signal.aborted)) return;
                    if (res && res.thumbUrl) {
                        if (_applyDimsToAssetEntry(entry, res) && entry.aspectLabel) {
                            ratioBadge.textContent = entry.aspectLabel;
                            ratioBadge.hidden = false;
                        }
                        applyResolvedThumb(res.thumbUrl);
                    } else {
                        applyResolvedThumb(entry.src);
                    }
                })
                .catch(() => {
                    applyResolvedThumb(entry.src);
                });
        };
    }

    thumbWrap.append(badges, img);

    const meta = document.createElement('div');
    meta.className = 'asset-library-meta';

    const titleEl = document.createElement('span');
    titleEl.className = 'asset-library-meta-title';
    titleEl.textContent = entry.primaryLabel || entry.boardNames?.[0] || entry.cacheKey || 'Asset';
    meta.appendChild(titleEl);

    if (entry.secondaryLabel || entry.tags?.length) {
        const subEl = document.createElement('span');
        subEl.className = 'asset-library-meta-sub';
        subEl.textContent = entry.secondaryLabel || entry.tags.slice(0, 3).join(', ');
        meta.appendChild(subEl);
    }

    item.append(thumbWrap, meta);

    item.addEventListener('click', () => {
        if (typeof callback === 'function') callback(entry.src, entry);
        if (dom.assetLibraryOverlay) closeModal(dom.assetLibraryOverlay, 'select');
    });

    return item;
}

function _appendAssetBatch(seq, signal) {
    if (!dom.assetLibraryGrid || seq !== _assetLibUi.renderSeq) return;
    const oldSentinel = dom.assetLibraryGrid.querySelector('.asset-library-sentinel');
    if (oldSentinel) oldSentinel.remove();

    const start = _assetLibUi.renderedCount;
    const total = _assetLibUi.filtered.length;
    if (start >= total) return;

    const end = Math.min(total, start + ASSET_LIBRARY_BATCH_SIZE);
    const fragment = document.createDocumentFragment();
    const toObserve = [];

    for (let i = start; i < end; i++) {
        const tile = _createAssetTile(_assetLibUi.filtered[i], i, _assetLibUi.activeCallback, seq, signal);
        fragment.appendChild(tile);
        if (tile._hydrateAsset) toObserve.push(tile);
    }
    _assetLibUi.renderedCount = end;

    if (end < total) {
        const sentinel = document.createElement('div');
        sentinel.className = 'asset-library-sentinel';
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'asset-library-pill';
        moreBtn.textContent = t('assetLibraryLoadMore', { count: total - end });
        moreBtn.addEventListener('click', () => _appendAssetBatch(seq, signal));
        sentinel.appendChild(moreBtn);
        fragment.appendChild(sentinel);
        dom.assetLibraryGrid.appendChild(fragment);

        if (_assetLibUi.sentinelObserver) {
            _assetLibUi.sentinelObserver.observe(sentinel);
        }
    } else {
        dom.assetLibraryGrid.appendChild(fragment);
    }

    if (_assetLibUi.thumbObserver) {
        for (let i = 0; i < toObserve.length; i++) {
            _assetLibUi.thumbObserver.observe(toObserve[i]);
        }
    } else {
        for (let i = 0; i < toObserve.length; i++) {
            toObserve[i]._hydrateAsset();
        }
    }
}

function _probeMissingOrientationsIfNeeded(seq, signal) {
    if (_assetLibUi.orientation === 'all' || !dom.assetLibraryOverlay?.open) {
        _assetLibUi.probing = false;
        _updateAssetLibCountLabel();
        return;
    }

    const candidates = filterAssetLibraryItems(_assetLibUi.entries, {
        scope: _assetLibUi.scope,
        query: _assetLibUi.query,
        source: _assetLibUi.source,
        orientation: 'all',
        sort: _assetLibUi.sort,
    }).filter((entry) => entry.orientation === 'unknown');

    if (candidates.length === 0) {
        _assetLibUi.probing = false;
        _updateAssetLibCountLabel();
        return;
    }

    _assetLibUi.probing = true;
    _updateAssetLibCountLabel();

    let foundNew = false;
    let cursor = 0;
    const concurrency = 3;

    const runWorker = async () => {
        while (cursor < candidates.length && seq === _assetLibUi.renderSeq && !signal.aborted) {
            const entry = candidates[cursor++];
            try {
                const res = await requestAssetThumbnail(entry.cacheKey, entry.src, { maxEdge: 320, signal });
                if (seq !== _assetLibUi.renderSeq || signal.aborted) return;
                if (res && _applyDimsToAssetEntry(entry, res) && entry.orientation === _assetLibUi.orientation) {
                    foundNew = true;
                }
            } catch (_) {}
        }
    };

    Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, runWorker))
        .then(() => {
            if (seq !== _assetLibUi.renderSeq || signal.aborted) return;
            _assetLibUi.probing = false;
            if (foundNew) {
                _renderFilteredAssets({ skipProbe: true });
            } else {
                _updateAssetLibCountLabel();
            }
        });
}

function _renderFilteredAssets({ skipProbe = false } = {}) {
    if (!dom.assetLibraryGrid) return;

    _disconnectAssetLibObservers();
    if (_assetLibUi.abortController) {
        try { _assetLibUi.abortController.abort(); } catch (_) {}
    }
    const abortController = (typeof AbortController !== 'undefined') ? new AbortController() : { signal: null, abort() {} };
    _assetLibUi.abortController = abortController;
    const seq = ++_assetLibUi.renderSeq;

    _assetLibUi.filtered = filterAssetLibraryItems(_assetLibUi.entries, {
        scope: _assetLibUi.scope,
        query: _assetLibUi.query,
        source: _assetLibUi.source,
        orientation: _assetLibUi.orientation,
        sort: _assetLibUi.sort,
    });
    _assetLibUi.renderedCount = 0;

    _syncAssetLibToolbarUI();
    _updateAssetLibCountLabel();

    dom.assetLibraryGrid.innerHTML = '';

    if (_assetLibUi.filtered.length === 0) {
        dom.assetLibraryGrid.hidden = true;
        dom.assetLibraryGrid.style.display = 'none';
        if (dom.assetLibraryEmpty) {
            dom.assetLibraryEmpty.hidden = false;
            dom.assetLibraryEmpty.style.display = 'flex';
        }
        const canReset = _hasActiveAssetLibFilters() && _assetLibUi.entries.length > 0;
        if (dom.assetLibraryEmptyText) {
            dom.assetLibraryEmptyText.textContent = canReset ? t('assetLibraryNoMatches') : t('assetLibraryEmpty');
        }
        if (dom.assetLibraryEmptyReset) {
            dom.assetLibraryEmptyReset.hidden = !canReset;
        }
        if (!skipProbe && _assetLibUi.orientation !== 'all') {
            _probeMissingOrientationsIfNeeded(seq, abortController.signal);
        }
        return;
    }

    if (dom.assetLibraryEmpty) {
        dom.assetLibraryEmpty.hidden = true;
        dom.assetLibraryEmpty.style.display = 'none';
    }
    dom.assetLibraryGrid.hidden = false;
    dom.assetLibraryGrid.style.display = 'grid';

    if (typeof IntersectionObserver !== 'undefined') {
        _assetLibUi.thumbObserver = new IntersectionObserver((entries, observer) => {
            for (let i = 0; i < entries.length; i++) {
                const ioEntry = entries[i];
                if (!ioEntry.isIntersecting) continue;
                const tile = ioEntry.target;
                observer.unobserve(tile);
                if (typeof tile._hydrateAsset === 'function') tile._hydrateAsset();
            }
        }, {
            root: dom.assetLibraryGrid,
            rootMargin: '280px 0px',
            threshold: 0.01,
        });

        _assetLibUi.sentinelObserver = new IntersectionObserver((entries) => {
            for (let i = 0; i < entries.length; i++) {
                if (entries[i].isIntersecting) {
                    _appendAssetBatch(seq, abortController.signal);
                    break;
                }
            }
        }, {
            root: dom.assetLibraryGrid,
            rootMargin: '320px 0px',
            threshold: 0.01,
        });
    }

    _appendAssetBatch(seq, abortController.signal);

    if (!skipProbe && _assetLibUi.orientation !== 'all') {
        _probeMissingOrientationsIfNeeded(seq, abortController.signal);
    }
}

function _resetAssetLibFilters() {
    _assetLibUi.scope = 'all';
    _assetLibUi.query = '';
    _assetLibUi.source = 'all';
    _assetLibUi.orientation = 'all';
    if (dom.assetLibrarySearch) dom.assetLibrarySearch.value = '';
    if (dom.assetLibraryFilter) dom.assetLibraryFilter.value = 'all';
    _renderFilteredAssets();
}

function _ensureAssetLibControlsWired() {
    if (_assetLibUi.wired) return;
    _assetLibUi.wired = true;

    if (dom.assetLibraryFilter) {
        dom.assetLibraryFilter.addEventListener('change', (e) => {
            _assetLibUi.scope = e.target.value || 'all';
            _renderFilteredAssets();
        });
    }
    if (dom.assetLibrarySearch) {
        dom.assetLibrarySearch.addEventListener('input', (e) => {
            _assetLibUi.query = e.target.value || '';
            if (dom.assetLibrarySearchClear) {
                dom.assetLibrarySearchClear.hidden = !_assetLibUi.query.length;
            }
            if (_assetLibUi.searchTimer) clearTimeout(_assetLibUi.searchTimer);
            _assetLibUi.searchTimer = setTimeout(() => {
                _assetLibUi.searchTimer = null;
                _renderFilteredAssets();
            }, 80);
        });
    }
    if (dom.assetLibrarySearchClear) {
        dom.assetLibrarySearchClear.addEventListener('click', () => {
            _assetLibUi.query = '';
            if (dom.assetLibrarySearch) {
                dom.assetLibrarySearch.value = '';
                dom.assetLibrarySearch.focus();
            }
            _renderFilteredAssets();
        });
    }
    if (dom.assetLibrarySort) {
        dom.assetLibrarySort.addEventListener('change', (e) => {
            _assetLibUi.sort = e.target.value || 'newest';
            _renderFilteredAssets();
        });
    }
    if (dom.assetLibrarySourceFilters) {
        dom.assetLibrarySourceFilters.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-asset-source]');
            if (!btn || btn.disabled) return;
            _assetLibUi.source = btn.getAttribute('data-asset-source') || 'all';
            _renderFilteredAssets();
        });
    }
    if (dom.assetLibraryOrientFilters) {
        dom.assetLibraryOrientFilters.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-asset-orient]');
            if (!btn) return;
            _assetLibUi.orientation = btn.getAttribute('data-asset-orient') || 'all';
            _renderFilteredAssets();
        });
    }
    if (dom.assetLibraryFitBtn) {
        dom.assetLibraryFitBtn.addEventListener('click', () => {
            _assetLibUi.fit = _assetLibUi.fit === 'cover' ? 'contain' : 'cover';
            _syncAssetLibToolbarUI();
        });
    }
    if (dom.assetLibraryOverlay) {
        dom.assetLibraryOverlay.addEventListener('click', (e) => {
            const densityBtn = e.target.closest('[data-asset-density]');
            if (!densityBtn) return;
            _assetLibUi.density = densityBtn.getAttribute('data-asset-density') || 'md';
            _syncAssetLibToolbarUI();
        });
        dom.assetLibraryOverlay.addEventListener('close', () => {
            _abortAssetLibWork();
        });
    }
    if (dom.assetLibraryResetBtn) {
        dom.assetLibraryResetBtn.addEventListener('click', _resetAssetLibFilters);
    }
    if (dom.assetLibraryEmptyReset) {
        dom.assetLibraryEmptyReset.addEventListener('click', _resetAssetLibFilters);
    }
}

export function openAssetLibrary(callback, { preferCurrentProject = true } = {}) {
    if (!dom.assetLibraryOverlay || !dom.assetLibraryGrid) return;

    _ensureAssetLibControlsWired();
    _abortAssetLibWork();

    const { entries, sourceCounts, scopeCounts } = buildAssetLibraryIndex({
        globalImageCache: state.globalImageCache,
        projects: state.projects,
        activeProjectId: state.activeProjectId,
        activeItems: state.items,
        projectGroups: state.projectGroups,
        moodpromptsStore: state.moodpromptsStore,
        isSafeSrc: _isSafeImageRenderSrc,
        getDimensions: (cacheKey, src) => peekAssetThumbnail(cacheKey, src),
    });

    _assetLibUi.activeCallback = callback;
    _assetLibUi.entries = entries;
    _assetLibUi.sourceCounts = sourceCounts;
    _assetLibUi.scopeCounts = scopeCounts;
    _assetLibUi.query = '';
    _assetLibUi.source = 'all';
    _assetLibUi.orientation = 'all';

    const groups = Array.isArray(state.projectGroups) ? state.projectGroups : [];
    const activeGroup = getProjectGroupForBoard(state.activeProjectId);

    let initialFilter = 'all';
    if (preferCurrentProject && activeGroup) {
        const curKey = `project:${activeGroup.id}`;
        if ((scopeCounts[curKey] || 0) > 0) {
            initialFilter = curKey;
        }
    }
    _assetLibUi.scope = initialFilter;

    if (dom.assetLibraryFilter) {
        dom.assetLibraryFilter.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = `${t('allAssets')} (${scopeCounts.all || 0})`;
        dom.assetLibraryFilter.appendChild(allOpt);

        if (activeGroup) {
            const curKey = `project:${activeGroup.id}`;
            const curOpt = document.createElement('option');
            curOpt.value = curKey;
            curOpt.textContent = `${t('currentProjectAssets', { name: activeGroup.name })} (${scopeCounts[curKey] || 0})`;
            dom.assetLibraryFilter.appendChild(curOpt);
        }

        if (groups.length > 0) {
            const projOg = document.createElement('optgroup');
            projOg.label = t('projectsOptgroup');
            groups.forEach((grp) => {
                if (activeGroup && grp.id === activeGroup.id) return;
                const pKey = `project:${grp.id}`;
                const opt = document.createElement('option');
                opt.value = pKey;
                opt.textContent = `${grp.name} (${scopeCounts[pKey] || 0})`;
                projOg.appendChild(opt);
            });
            if (projOg.children.length > 0) {
                dom.assetLibraryFilter.appendChild(projOg);
            }
        }

        const boardOg = document.createElement('optgroup');
        boardOg.label = t('boardsOptgroup');
        state.projects.forEach((p) => {
            const count = scopeCounts[String(p.id)] || 0;
            if (count > 0) {
                const opt = document.createElement('option');
                opt.value = String(p.id);
                opt.textContent = `${p.name} (${count})`;
                boardOg.appendChild(opt);
            }
        });
        if (boardOg.children.length > 0) {
            dom.assetLibraryFilter.appendChild(boardOg);
        }

        if ((scopeCounts.moodprompts || 0) > 0) {
            const mpOpt = document.createElement('option');
            mpOpt.value = 'moodprompts';
            mpOpt.textContent = `${t('moodpromptsTitle') || 'Moodprompts'} (${scopeCounts.moodprompts})`;
            dom.assetLibraryFilter.appendChild(mpOpt);
        }

        dom.assetLibraryFilter.value = initialFilter;
    }

    _renderFilteredAssets();
    openModal(dom.assetLibraryOverlay, {
        initialFocus: dom.assetLibrarySearch || dom.closeAssetLibraryBtn || null,
    });
}

export function renderAssetGrid(imagesSet, callback) {
    if (!dom.assetLibraryGrid) return;
    _assetLibUi.activeCallback = callback;

    const rawList = Array.from(imagesSet || []);
    const entries = rawList
        .map((item, idx) => {
            if (item && typeof item === 'object' && typeof item.src === 'string') return item;
            if (typeof item !== 'string' || !_isSafeImageRenderSrc(item)) return null;
            const trimmed = item.trim();
            const dims = peekAssetThumbnail('', trimmed);
            const width = dims?.width || 0;
            const height = dims?.height || 0;
            return {
                id: `direct_${idx}`,
                cacheKey: '',
                src: trimmed,
                sources: ['session'],
                primarySource: 'session',
                boardIds: [],
                boardNames: [],
                projectGroupIds: [],
                projectGroupNames: [],
                primaryLabel: '',
                secondaryLabel: '',
                tags: [],
                hasGenMeta: false,
                width,
                height,
                orientation: classifyOrientation(width, height),
                aspectLabel: formatAspectLabel(width, height),
                timestamp: 0,
                orderIndex: idx,
                searchText: '',
            };
        })
        .filter(Boolean);

    _assetLibUi.entries = entries;
    _assetLibUi.sourceCounts = { all: entries.length };
    _assetLibUi.scopeCounts = { all: entries.length };
    _assetLibUi.scope = 'all';
    _assetLibUi.query = '';
    _assetLibUi.source = 'all';
    _assetLibUi.orientation = 'all';
    _renderFilteredAssets({ skipProbe: true });
}

// ── SHARED WORKERS ──

export function rememberSharedWorker(name) {
    if (typeof window !== 'undefined' && window.isShareReadOnly?.()) return false;
    const clean = String(name || '').trim();
    if (!clean) return false;
    let changed = false;

    const activeGroup = getProjectGroupForBoard(state.activeProjectId);
    if (activeGroup) {
        if (!Array.isArray(activeGroup.sharedWorkers)) activeGroup.sharedWorkers = [];
        if (!activeGroup.sharedWorkers.some((w) => w.toLowerCase() === clean.toLowerCase())) {
            activeGroup.sharedWorkers.push(clean);
            activeGroup.updatedAt = Date.now();
            markMetaDirty('project_groups');
            changed = true;
        }
    }

    if (!getSharedWorkers().some((worker) => worker.toLowerCase() === clean.toLowerCase())) {
        state.sharedWorkers.push(clean);
        markMetaDirty('shared_workers');
        changed = true;
    }

    (state.projects || []).forEach((project) => {
        if (!project.data || project.type !== 'moodgantt') return;
        project.data.workers = project.data.workers || [];
        if (!project.data.workers.some((worker) => worker.toLowerCase() === clean.toLowerCase())) {
            project.data.workers.push(clean);
            markBoardDirty(project.id);
        }
    });
    if (!changed) return false;
    scheduleAutoSave();
    return true;
}

export function forgetSharedWorker(name) {
    if (typeof window !== 'undefined' && window.isShareReadOnly?.()) return;
    const key = String(name || '').trim().toLowerCase();
    if (!key) return;
    state.sharedWorkers = state.sharedWorkers.filter((worker) => worker.toLowerCase() !== key);
    (state.projectGroups || []).forEach((group) => {
        if (group && Array.isArray(group.sharedWorkers)) {
            const next = group.sharedWorkers.filter((w) => w.toLowerCase() !== key);
            if (next.length !== group.sharedWorkers.length) {
                group.sharedWorkers = next;
                markMetaDirty('project_groups');
            }
        }
    });
    (state.projects || []).forEach((project) => {
        if (!project.data || !project.data.workers) return;
        const nextWorkers = project.data.workers.filter((worker) => worker.toLowerCase() !== key);
        if (nextWorkers.length !== project.data.workers.length) {
            project.data.workers = nextWorkers;
            markBoardDirty(project.id);
        }
    });
    markMetaDirty('shared_workers');
    scheduleAutoSave();
}

export function fillWorkerSelect(select, current) {
    if (!select) return;
    const value = current || '';
    select.innerHTML = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'Unassigned';
    select.appendChild(empty);
    let found = !value;
    getEffectiveWorkers(state.activeProjectId).forEach((name) => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        if (name === value) found = true;
        select.appendChild(opt);
    });
    if (value && !found) {
        const custom = document.createElement('option');
        custom.value = value;
        custom.textContent = value;
        select.appendChild(custom);
    }
    select.value = value;
}

export function refreshWorkerSelects() {
    document.querySelectorAll('select.story-artist').forEach((select) => fillWorkerSelect(select, select.value));
    const assignee = document.getElementById('gantt-detail-assignee');
    const panel = document.getElementById('gantt-detail-panel');
    if (assignee && panel && panel.classList.contains('open')) fillWorkerSelect(assignee, assignee.value);
}

// ── LISTENERS SETUP ──

export function setupProjectListeners() {
    syncPaletteButton();
    syncNewBoardButton();

    if (_projectListenersBound || typeof document === 'undefined') return;
    _projectListenersBound = true;

    if (dom.addProjectGroupBtn) {
        dom.addProjectGroupBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            createProjectGroup({ wrapCurrent: true });
        });
    }

    // New Project Group Dialog wiring
    const newGroupDialog = dom.newProjectGroupDialog || document.getElementById('new-project-group-dialog');
    if (newGroupDialog) {
        setupDialogDismiss(newGroupDialog, () => {
            _reopenMobileTabsAfterNewGroup = false;
        });
        const newGroupForm = document.getElementById('new-project-group-form');
        const closeBtn = document.getElementById('new-project-close-btn');
        const cancelBtn = document.getElementById('new-project-cancel-btn');
        if (closeBtn) closeBtn.addEventListener('click', () => {
            _reopenMobileTabsAfterNewGroup = false;
            closeModal(newGroupDialog, 'cancel');
        });
        if (cancelBtn) cancelBtn.addEventListener('click', () => {
            _reopenMobileTabsAfterNewGroup = false;
            closeModal(newGroupDialog, 'cancel');
        });
        if (newGroupForm) {
            newGroupForm.addEventListener('submit', (e) => {
                e.preventDefault();
                const nameInput = document.getElementById('new-project-name-input');
                const wrapCb = document.getElementById('new-project-wrap-cb');
                const starterCb = document.getElementById('new-project-starter-cb');
                const includeBoardId = wrapCb?.dataset.includeBoardId || '';
                const shouldReopenMobile = _reopenMobileTabsAfterNewGroup;
                _reopenMobileTabsAfterNewGroup = false;
                closeModal(newGroupDialog, 'confirm');
                createProjectGroup({
                    name: nameInput ? nameInput.value : '',
                    color: _newGroupDraftColor,
                    wrapCurrent: Boolean(wrapCb && wrapCb.checked),
                    starterPack: Boolean(starterCb && starterCb.checked),
                    includeBoardIds: (wrapCb?.checked && includeBoardId) ? [includeBoardId] : null,
                });
                if (shouldReopenMobile && dom.mobileTabsPopup) {
                    dom.mobileTabsPopup.style.display = 'block';
                    renderMobileTabsPopup();
                }
            });
        }
    }

    // Project Settings Dialog wiring
    const settingsDialog = dom.projectSettingsDialog || document.getElementById('project-settings-dialog');
    if (settingsDialog) {
        setupDialogDismiss(settingsDialog, () => {
            _activeSettingsGroupId = null;
        });
        const form = document.getElementById('project-settings-form');
        const closeBtn = document.getElementById('project-settings-close-btn');
        const cancelBtn = document.getElementById('project-settings-cancel-btn');
        const addWorkerBtn = document.getElementById('project-add-worker-btn');
        const workerInp = document.getElementById('project-worker-input');
        const addVarBtn = document.getElementById('project-add-var-btn');
        const varKeyInp = document.getElementById('project-var-key-input');
        const varValInp = document.getElementById('project-var-val-input');

        if (closeBtn) closeBtn.addEventListener('click', () => closeModal(settingsDialog, 'cancel'));
        if (cancelBtn) cancelBtn.addEventListener('click', () => closeModal(settingsDialog, 'cancel'));

        const _appendDraftWorkers = (raw) => {
            const parts = String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
            for (const clean of parts) {
                if (!_draftSettingsWorkers.some((w) => w.toLowerCase() === clean.toLowerCase())) {
                    _draftSettingsWorkers.push(clean);
                }
            }
        };
        const addDraftWorker = () => {
            const raw = String(workerInp?.value || '');
            if (!raw.trim()) return;
            _appendDraftWorkers(raw);
            if (workerInp) workerInp.value = '';
            _renderProjectSettingsWorkersAndVars();
        };
        if (addWorkerBtn) addWorkerBtn.addEventListener('click', addDraftWorker);
        if (workerInp) {
            workerInp.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
                    ev.preventDefault();
                    addDraftWorker();
                }
            });
        }

        const addDraftVar = () => {
            const k = String(varKeyInp?.value || '').trim();
            if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
            _draftSettingsVariables[k] = varValInp ? String(varValInp.value || '') : '';
            if (varKeyInp) varKeyInp.value = '';
            if (varValInp) varValInp.value = '';
            _renderProjectSettingsWorkersAndVars();
        };
        if (addVarBtn) addVarBtn.addEventListener('click', addDraftVar);

        if (form) {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const group = getProjectGroup(_activeSettingsGroupId);
                if (group) {
                    const nameEl = document.getElementById('project-settings-name');
                    const notesEl = document.getElementById('project-shared-notes');
                    const cleanName = String(nameEl?.value || '').trim();
                    if (cleanName) group.name = cleanName;
                    group.sharedNotes = notesEl ? String(notesEl.value || '') : '';
                    // Flush any typed-not-clicked draft inputs
                    _appendDraftWorkers(workerInp?.value);
                    const pendingK = String(varKeyInp?.value || '').trim();
                    if (pendingK && pendingK !== '__proto__' && pendingK !== 'constructor' && pendingK !== 'prototype') {
                        _draftSettingsVariables[pendingK] = varValInp ? String(varValInp.value || '') : '';
                    }
                    group.sharedWorkers = _draftSettingsWorkers.slice();
                    group.sharedVariables = { ..._draftSettingsVariables };
                    group.updatedAt = Date.now();
                    group._bundleDirty = true;
                    markMetaDirty('project_groups');
                    renderTabs();
                    refreshWorkerSelects();
                    callHook('onMoodpromptsBoardChanged', getActiveProject());
                    scheduleAutoSave();
                    if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.updateIndicator === 'function') {
                        window.CloudSync.updateIndicator();
                    }
                }
                _activeSettingsGroupId = null;
                closeModal(settingsDialog, 'confirm');
            });
        }
    }

    // #tab-group-add-menu click delegation
    const addMenu = document.getElementById('tab-group-add-menu');
    if (addMenu) {
        addMenu.addEventListener('click', (e) => {
            const btn = e.target instanceof Element ? e.target.closest('[data-add-board-type]') : null;
            if (!btn) return;
            e.stopPropagation();
            const bType = btn.getAttribute('data-add-board-type');
            const gId = addMenu.dataset.groupId || _activeAddMenuGroupId;
            _closeProjectGroupMenus();
            if (gId && bType) addBoardToProjectGroup(gId, bType);
        });
    }

    document.addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target : null;
        const groupMenu = dom.projectGroupContextMenu || document.getElementById('project-group-context-menu');
        const addBoardMenu = document.getElementById('tab-group-add-menu');
        if (groupMenu && groupMenu.style.display !== 'none' && !target?.closest('#project-group-context-menu') && !target?.closest('.tab-group-menu-btn')) {
            groupMenu.style.display = 'none';
            groupMenu.innerHTML = '';
        }
        if (addBoardMenu && addBoardMenu.style.display !== 'none' && !target?.closest('#tab-group-add-menu') && !target?.closest('.tab-group-add-btn')) {
            addBoardMenu.style.display = 'none';
        }
    });

    if (dom.tabsList) {
        dom.tabsList.addEventListener('dragover', handleTabDragOver);
        dom.tabsList.addEventListener('drop', commitTabDrop);
        dom.tabsList.addEventListener('dragleave', (e) => {
            const container = dom.tabsList.closest('.tabs-list-container');
            if (e.relatedTarget && ((container && container.contains(e.relatedTarget)) || dom.tabsList.contains(e.relatedTarget))) return;
            stopTabDragAutoScroll();
        });
    }
    document.addEventListener('dragend', stopTabDragAutoScroll);
    document.addEventListener('drop', stopTabDragAutoScroll);

    const nativeScrollLeftDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft');
    if (dom.tabsList && nativeScrollLeftDesc && nativeScrollLeftDesc.get && nativeScrollLeftDesc.set) {
        let updatingScrollLeft = false;
        Object.defineProperty(dom.tabsList, 'scrollLeft', {
            configurable: true,
            enumerable: true,
            get() {
                return nativeScrollLeftDesc.get.call(this);
            },
            set(val) {
                nativeScrollLeftDesc.set.call(this, val);
                if (!updatingScrollLeft) {
                    updatingScrollLeft = true;
                    try {
                        updateScrollIndicators();
                    } finally {
                        updatingScrollLeft = false;
                    }
                }
            },
        });
    }

    const bindHorizontalWheel = (el) => {
        if (!el) return;
        el.addEventListener('wheel', (e) => {
            if (e.defaultPrevented) return;
            const ox = getComputedStyle(el).overflowX;
            if (ox === 'hidden' || ox === 'clip' || ox === 'visible') return;
            if (el.scrollWidth > el.clientWidth) {
                const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
                if (delta !== 0) {
                    e.preventDefault();
                    el.scrollLeft += delta;
                    if (el === dom.tabsList) updateScrollIndicators();
                }
            }
        }, { passive: false });
    };
    bindHorizontalWheel(dom.tabsList);

    const tabsListContainer = document.querySelector('.tabs-list-container');
    if (tabsListContainer && dom.tabsList) {
        tabsListContainer.addEventListener('dragover', handleTabDragOver);
        tabsListContainer.addEventListener('drop', commitTabDrop);
        tabsListContainer.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && tabsListContainer.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
        tabsListContainer.addEventListener('wheel', (e) => {
            if (e.defaultPrevented) return;
            if (dom.tabsList.scrollWidth > dom.tabsList.clientWidth) {
                const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
                if (delta !== 0) {
                    e.preventDefault();
                    dom.tabsList.scrollLeft += delta;
                    updateScrollIndicators();
                }
            }
        }, { passive: false });
    }
    bindHorizontalWheel(document.querySelector('#tabs-bar > .h-scroll-track'));
    bindHorizontalWheel(document.querySelector('#left-bar > .h-scroll-track'));

    if (dom.tabsList) {
        let isTabPointerDown = false;
        let isTabDragScrolling = false;
        let suppressNextTabClick = false;
        let tabDragStartX = 0;
        let tabDragStartScrollLeft = 0;
        const TAB_DRAG_SCROLL_THRESHOLD = 5;

        dom.tabsList.addEventListener('mousedown', (e) => {
            if (e.button !== 0 && e.button !== 1) return;
            if (e.target.closest('.tab-item') || e.target.closest('.tab-group-header') || e.target.closest('.tab-group-add-btn') || e.target.closest('.tab-close-btn') || e.target.closest('.tab-name-input')) return;
            if (dom.tabsList.scrollWidth <= dom.tabsList.clientWidth) return;
            isTabPointerDown = true;
            isTabDragScrolling = false;
            tabDragStartX = e.clientX;
            tabDragStartScrollLeft = dom.tabsList.scrollLeft;
        });

        dom.tabsList.addEventListener('dragstart', (e) => {
            if (e.target.closest('.tab-item, .tab-group-pill')) {
                isTabPointerDown = false;
                isTabDragScrolling = false;
                dom.tabsList.classList.remove('dragging-scroll');
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (!isTabPointerDown) return;
            if (document.querySelector('.tab-item.dragging, .tab-group.dragging-group')) {
                isTabPointerDown = false;
                isTabDragScrolling = false;
                dom.tabsList.classList.remove('dragging-scroll');
                return;
            }
            const dx = e.clientX - tabDragStartX;
            if (!isTabDragScrolling && Math.abs(dx) > TAB_DRAG_SCROLL_THRESHOLD) {
                isTabDragScrolling = true;
                dom.tabsList.classList.add('dragging-scroll');
            }
            if (isTabDragScrolling) {
                dom.tabsList.scrollLeft = tabDragStartScrollLeft - dx;
                updateScrollIndicators();
            }
        });

        window.addEventListener('mouseup', () => {
            if (!isTabPointerDown) return;
            if (isTabDragScrolling) {
                suppressNextTabClick = true;
                setTimeout(() => { suppressNextTabClick = false; }, 50);
            }
            isTabPointerDown = false;
            isTabDragScrolling = false;
            dom.tabsList.classList.remove('dragging-scroll');
        });

        dom.tabsList.addEventListener('click', (e) => {
            if (suppressNextTabClick) {
                suppressNextTabClick = false;
                e.stopPropagation();
                e.preventDefault();
            }
        }, true);

        dom.tabsList.addEventListener('dblclick', (e) => {
            if (e.target === dom.tabsList) createNewProject('moodinfinite');
        });
        dom.tabsList.addEventListener('scroll', updateScrollIndicators);
        window.addEventListener('resize', updateScrollIndicators);
        if (typeof ResizeObserver !== 'undefined') {
            const tabObserver = new ResizeObserver(updateScrollIndicators);
            tabObserver.observe(dom.tabsList);
            if (tabsListContainer) tabObserver.observe(tabsListContainer);
        }
    }

    const forwardScrollIndicatorContextMenu = (indicatorEl) => (e) => {
        if (!indicatorEl) return;
        e.preventDefault();
        e.stopPropagation();
        let under = null;
        const prevPointerEvents = indicatorEl.style.pointerEvents;
        try {
            indicatorEl.style.pointerEvents = 'none';
            under = document.elementFromPoint(e.clientX, e.clientY);
        } finally {
            indicatorEl.style.pointerEvents = prevPointerEvents;
        }
        const groupPill = under && under.closest ? under.closest('.tab-group-pill, .tab-group-header') : null;
        if (groupPill) {
            const groupId = groupPill.closest('.tab-group')?.dataset.groupId;
            if (groupId) {
                openProjectGroupMenu(groupId, e);
                return;
            }
        }
        const tabItem = under && under.closest ? under.closest('.tab-item') : null;
        if (tabItem) {
            tabItem.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: e.clientX,
                clientY: e.clientY,
                button: 2,
            }));
        }
    };

    if (dom.leftScrollIndicator) {
        const scrollLeftByStep = () => {
            if (!dom.tabsList) return;
            dom.tabsList.scrollLeft -= 180;
            updateScrollIndicators();
        };
        dom.leftScrollIndicator.addEventListener('click', scrollLeftByStep);
        dom.leftScrollIndicator.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                scrollLeftByStep();
            }
        });
        dom.leftScrollIndicator.addEventListener('contextmenu', forwardScrollIndicatorContextMenu(dom.leftScrollIndicator));
        dom.leftScrollIndicator.addEventListener('dragover', handleTabDragOver);
        dom.leftScrollIndicator.addEventListener('drop', commitTabDrop);
        dom.leftScrollIndicator.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && dom.leftScrollIndicator.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
    }

    if (dom.rightScrollIndicator) {
        const scrollRightByStep = () => {
            if (!dom.tabsList) return;
            dom.tabsList.scrollLeft += 180;
            updateScrollIndicators();
        };
        dom.rightScrollIndicator.addEventListener('click', scrollRightByStep);
        dom.rightScrollIndicator.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                scrollRightByStep();
            }
        });
        dom.rightScrollIndicator.addEventListener('contextmenu', forwardScrollIndicatorContextMenu(dom.rightScrollIndicator));
        dom.rightScrollIndicator.addEventListener('dragover', handleTabDragOver);
        dom.rightScrollIndicator.addEventListener('drop', commitTabDrop);
        dom.rightScrollIndicator.addEventListener('dragleave', (e) => {
            if (e.relatedTarget && dom.rightScrollIndicator.contains(e.relatedTarget)) return;
            stopTabDragAutoScroll();
        });
    }

    if (dom.addMoodinfiniteTabBtn) {
        dom.addMoodinfiniteTabBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open')) {
                closeNewBoardPanel(false);
            } else {
                openNewBoardPanel({ focusFirst: true });
            }
        });
        dom.addMoodinfiniteTabBtn.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                openNewBoardPanel({ focusFirst: true });
            }
        });
    }
    if (dom.addStoryflowTabBtn) dom.addStoryflowTabBtn.addEventListener('click', () => createNewProject('storyflow'));

    const renameTabBtn = document.getElementById('rename-tab-btn');
    const closeContextTabBtn = document.getElementById('close-context-tab-btn');
    const duplicateTabBtn = document.getElementById('duplicate-tab-btn');
    const sendTabToStartBtn = document.getElementById('send-tab-to-start-btn');
    const sendTabToLastBtn = document.getElementById('send-tab-to-last-btn');
    const pinTabBtn = document.getElementById('pin-tab-btn');

    if (renameTabBtn && dom.tabContextMenu) {
        renameTabBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) {
                const project = state.projects.find((p) => String(p.id) === String(id));
                if (project && project.pinned) {
                    dom.tabContextMenu.style.display = 'none';
                    return;
                }
                const safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id)) : String(id);
                const tab = document.querySelector(`.tab-item[data-id="${safeId}"]`);
                if (tab && !tab.classList.contains('pinned')) {
                    const nameSpan = tab.querySelector('.tab-name');
                    const nameInput = tab.querySelector('.tab-name-input');
                    if (nameSpan) nameSpan.style.display = 'none';
                    if (nameInput) {
                        nameInput.style.display = 'block';
                        nameInput.focus();
                        nameInput.select();
                    }
                }
            }
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (duplicateTabBtn && dom.tabContextMenu) {
        duplicateTabBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) duplicateProject(id);
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (closeContextTabBtn && dom.tabContextMenu) {
        closeContextTabBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) closeTab(id);
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (pinTabBtn && dom.tabContextMenu) {
        pinTabBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) {
                const project = state.projects.find((p) => String(p.id) === String(id));
                if (project) {
                    project.pinned = !project.pinned;
                    if (project.pinned) project.groupId = null;
                    _normalizeProjectOrdering();
                    markBoardDirty(project.id);
                    markMetaDirty('workspace');
                    renderTabs();
                    saveToBrowser();
                    showToast(project.pinned ? t('toastTabPinned') : t('toastTabUnpinned'));
                }
            }
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (sendTabToStartBtn && dom.tabContextMenu) {
        sendTabToStartBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) {
                const idx = state.projects.findIndex((p) => String(p.id) === String(id));
                if (idx > 0) {
                    const [moved] = state.projects.splice(idx, 1);
                    state.projects.unshift(moved);
                    _normalizeProjectOrdering();
                    markMetaDirty('workspace');
                    renderTabs();
                    saveToBrowser();
                    showToast(t('toastTabMovedStart'));
                }
            }
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (sendTabToLastBtn && dom.tabContextMenu) {
        sendTabToLastBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) {
                const idx = state.projects.findIndex((p) => String(p.id) === String(id));
                if (idx !== -1 && idx < state.projects.length - 1) {
                    const [moved] = state.projects.splice(idx, 1);
                    state.projects.push(moved);
                    _normalizeProjectOrdering();
                    markMetaDirty('workspace');
                    renderTabs();
                    saveToBrowser();
                    showToast(t('toastTabMovedLast'));
                }
            }
            dom.tabContextMenu.style.display = 'none';
        });
    }

    if (dom.paletteBtn && dom.palettePanel) {
        dom.paletteBtn.addEventListener('click', () => {
            if (dom.palettePanel.classList.contains('open')) {
                closePalettePopup(false);
            } else {
                closeNewBoardPanel(false);
                _closeProjectGroupMenus();
                const buttonRect = dom.paletteBtn.getBoundingClientRect();
                dom.palettePanel.style.top = `${buttonRect.bottom + 8}px`;
                dom.palettePanel.style.left = '0px';
                markPaletteOpen();
                const panelWidth = dom.palettePanel.offsetWidth;
                const panelHeight = dom.palettePanel.offsetHeight;
                const screenPadding = 8;
                const newLeft = Math.max(screenPadding, Math.min(buttonRect.right - panelWidth, window.innerWidth - panelWidth - screenPadding));
                const newTop = Math.max(screenPadding, Math.min(buttonRect.bottom + 8, window.innerHeight - panelHeight - screenPadding));
                dom.palettePanel.style.left = `${newLeft}px`;
                dom.palettePanel.style.top = `${newTop}px`;
                const firstOption = dom.palettePanel.querySelector('.palette-option');
                if (firstOption) firstOption.focus();
            }
        });
    }

    if (dom.mobileTabsBtn) dom.mobileTabsBtn.addEventListener('click', toggleMobileTabsPopup);

    if (dom.confirmCloseBtn) dom.confirmCloseBtn.addEventListener('click', actuallyCloseTab);
    if (dom.cancelCloseBtn) dom.cancelCloseBtn.addEventListener('click', hideCloseBoardModal);
    if (dom.closeBoardModalOverlay) {
        setupDialogDismiss(dom.closeBoardModalOverlay, () => {
            state.projectPendingClose = null;
        });
        if (!isDialogElement(dom.closeBoardModalOverlay)) {
            dom.closeBoardModalOverlay.addEventListener('click', (e) => {
                if (e.target === dom.closeBoardModalOverlay) hideCloseBoardModal();
            });
        }
    }

    if (dom.closeAssetLibraryBtn && dom.assetLibraryOverlay) {
        dom.closeAssetLibraryBtn.addEventListener('click', () => closeModal(dom.assetLibraryOverlay, 'cancel'));
    }
    if (dom.assetLibraryOverlay) {
        setupDialogDismiss(dom.assetLibraryOverlay);
        if (!isDialogElement(dom.assetLibraryOverlay)) {
            dom.assetLibraryOverlay.addEventListener('click', (e) => {
                if (e.target === dom.assetLibraryOverlay) closeModal(dom.assetLibraryOverlay, 'cancel');
            });
        }
    }
}
