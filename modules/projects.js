// Layer 2 (Rank R20) — Multi-Tab Workspace, Tab Switcher, Drag-Reorder, Palettes, Asset Library & Shared Workers
// Imports only R0 (color-utils, i18n) and R1 (state, ui-modals, storage, history). Zero upward imports.

import { generatePalette } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    CANVAS_TEMPLATES,
    _isSafeImportedImageRef,
    _isSafeInlineImageDataUrl,
    ganttToday,
    ganttFormatDate,
    ganttAddMonths,
    getSharedWorkers,
} from './state.js';
import {
    openModal,
    closeModal,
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

export function updateScrollIndicators() {
    if (!dom.tabsList) return;
    const container = dom.tabsList.closest('.tabs-list-container');
    const hasOverflow = dom.tabsList.scrollWidth > dom.tabsList.clientWidth + 1;
    const scrollBuffer = 1;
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
    const activeTab = Array.from(dom.tabsList.querySelectorAll('.tab-item'))
        .find((el) => el.dataset.id == String(state.activeProjectId))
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
    const maxScroll = Math.max(0, dom.tabsList.scrollWidth - dom.tabsList.clientWidth);
    if (!activeTab.previousElementSibling && tabRect.left < listRect.left) {
        dom.tabsList.scrollLeft = 0;
    } else if (!activeTab.nextElementSibling && tabRect.right > listRect.right) {
        dom.tabsList.scrollLeft = maxScroll;
    } else if (tabRect.left < listRect.left) {
        dom.tabsList.scrollLeft = Math.max(0, dom.tabsList.scrollLeft - (listRect.left - tabRect.left));
    } else if (tabRect.right > listRect.right) {
        dom.tabsList.scrollLeft = Math.min(maxScroll, dom.tabsList.scrollLeft + (tabRect.right - listRect.right));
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

    const currentIdx = state.projects.findIndex((p) => p.id === state.activeProjectId);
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
        name.textContent = proj.name;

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
        switchTab(proj.id);
    }
    closeTabSwitcher();
}

export function closeTabSwitcher() {
    isTabSwitcherOpen = false;
    const overlay = document.getElementById('tab-switcher-overlay');
    if (overlay) overlay.style.display = 'none';
}

export function nextProjectId() {
    let id = Date.now();
    while (state.projects.some((p) => p.id === id)) id += 1;
    return id;
}

export function createNewProject(type) {
    const newId = nextProjectId();
    let newProject;
    if (type === 'moodinfinite') {
        const projectCount = state.projects.filter((p) => p.type === 'moodinfinite').length;
        newProject = {
            id: newId,
            type: 'moodinfinite',
            name: `Board ${projectCount + 1}`,
            data: {
                items: [],
                cameraOffset: { x: window.innerWidth / 2, y: (window.innerHeight - 48) / 2 },
                cameraZoom: 1,
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
    } else if (type === 'storyflow') {
        const projectCount = state.projects.filter((p) => p.type === 'storyflow').length;
        newProject = {
            id: newId,
            type: 'storyflow',
            name: `Story ${projectCount + 1}`,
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
            type: 'moodgantt',
            name: `Plan ${gcnt + 1}`,
            data: {
                zoomLevel: 'week',
                viewStartDate: gToday,
                viewEndDate: gEnd,
                groups: [],
                workers: getSharedWorkers().slice(),
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
    } else {
        const projectCount = state.projects.filter((p) => p.type === 'moodprompt').length;
        newProject = {
            id: newId,
            type: 'moodprompt',
            name: `Prompts ${projectCount + 1}`,
            uiState: { filterPlatform: 'all', searchQuery: '' },
            data: {
                prompts: [],
                canvasBackgroundColor: state.defaultCanvasBg,
            },
        };
    }
    state.projects.push(newProject);
    markBoardDirty(newId);
    markMetaDirty('workspace');
    HistoryManager.ensureScope('board:' + String(newId), serializeBoardForHistory(newProject));
    renderTabs();
    switchTab(newId);
    if (typeof window !== 'undefined' && window.__moodinfiniteBootReady === true) {
        window.MoodMetrics?.track?.('board_create', { boardType: newProject.type });
    }
}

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
                if (Object.prototype.hasOwnProperty.call(state.globalImageCache, rawImgRef) && _isSafeInlineImageDataUrl(state.globalImageCache[rawImgRef])) {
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

function _realSwitchTab(projectId, options) {
    const force = !!(options && options.force);
    if (state.activeProjectId === projectId && !force) {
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

    if (state.activeProjectId && state.activeProjectId !== projectId) {
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId);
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
                    if (item.type === 'video' && item.video && !item.video.paused) {
                        item.video.pause();
                    } else if (item.type === 'group' && Array.isArray(item.items)) {
                        pauseAllVideos(item.items);
                    }
                });
            };
            pauseAllVideos(state.items);
            if (currentProject.data._isDirty) markBoardDirty(currentProject.id);
        }
    }

    state.activeProjectId = projectId;
    const newActiveProject = state.projects.find((p) => p.id === projectId);
    if (!newActiveProject) return;
    if (!newActiveProject.data || typeof newActiveProject.data !== 'object') {
        newActiveProject.data = {};
    }

    state.canvasBackgroundColor = newActiveProject.data.canvasBackgroundColor || '#121110';
    state.accentColor = newActiveProject.data.accentColor || '#D4A359';
    state.gridColor = newActiveProject.data.gridColor || '#F4F1EA';

    const scopeKey = 'board:' + String(projectId);

    if (newActiveProject.type === 'moodinfinite') {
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

        // Absorb any legacy transient historyStack if present (e.g. legacy runtime migration), then strip it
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
        if (dom.moodpromptContainer) dom.moodpromptContainer.style.display = 'none';
        if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'none';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'none';
        callHook('resizeCanvas');
    } else if (newActiveProject.type === 'storyflow') {
        if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
        if (dom.moodpromptContainer) dom.moodpromptContainer.style.display = 'none';
        if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'flex';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'flex';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'none';
        HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
        callHook('renderStoryflowView', newActiveProject);
    } else if (newActiveProject.type === 'moodgantt') {
        if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
        if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
        const sfm2 = document.getElementById('storyflow-minimap');
        if (sfm2) sfm2.style.display = 'none';
        if (dom.moodpromptContainer) dom.moodpromptContainer.style.display = 'none';
        const ganttCont = document.getElementById('gantt-container');
        if (ganttCont) ganttCont.style.display = 'flex';
        HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
        callHook('ganttCloseDetail');
        callHook('renderGanttView', newActiveProject);
    } else {
        if (dom.moodinfiniteContainer) dom.moodinfiniteContainer.style.display = 'none';
        if (dom.storyflowContainer) dom.storyflowContainer.style.display = 'none';
        const storyflowMinimap = document.getElementById('storyflow-minimap');
        if (storyflowMinimap) storyflowMinimap.style.display = 'none';
        const ganttCont2 = document.getElementById('gantt-container');
        if (ganttCont2) ganttCont2.style.display = 'none';
        const fallbackUiState = newActiveProject.uiState || { filterPlatform: 'all', searchQuery: '' };
        const mpUiState = callHook('getMoodpromptUiState', newActiveProject) || fallbackUiState;
        state.moodpromptFilterPlatform = mpUiState.filterPlatform || 'all';
        state.moodpromptSearchQuery = mpUiState.searchQuery || '';
        if (dom.moodpromptContainer) dom.moodpromptContainer.style.display = 'flex';
        HistoryManager.ensureScope(scopeKey, serializeBoardForHistory(newActiveProject));
        callHook('renderMoodpromptView', newActiveProject);
    }

    if (typeof window !== 'undefined' && window.MoodtoneNodeManager && typeof window.MoodtoneNodeManager.syncAllNodes === 'function') {
        window.MoodtoneNodeManager.syncAllNodes();
    }
    if (typeof window !== 'undefined') {
        window.MoodMetrics?.track?.('board_view', { boardType: newActiveProject.type, projectId: newActiveProject.id });
    }

    if (dom.savePngBtn) {
        dom.savePngBtn.title = newActiveProject.type === 'storyflow' ? t('exportPdf') : t('exportPng');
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
    state.currentlyEditingText = false;
    if (dom.ctx && typeof dom.ctx.setLineDash === 'function') dom.ctx.setLineDash([]);
    callHook('updateSelectionToolbar');

    applySettingsToUI();
    if (dom.mobileTabsPopup) dom.mobileTabsPopup.style.display = 'none';

    document.querySelectorAll('.tab-item').forEach((tabEl) => {
        tabEl.classList.toggle('active', tabEl.dataset.id == projectId);
    });
    scrollActiveTabIntoView();
    markMetaDirty('workspace');
    scheduleAutoSave();
    callHook('requestUpdate');
    callHook('syncGenMetaSearchVisibility');
    updateUndoRedoButtonState();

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
    if (state.projectPendingClose === null) return;
    const projectId = state.projectPendingClose;
    const index = state.projects.findIndex((p) => p.id === projectId);
    if (index > -1) {
        const closingProject = state.projects[index];
        const wasActive = state.activeProjectId === projectId;
        if (closingProject && closingProject.type === 'moodinfinite') {
            pauseAndReleaseVideos(wasActive ? state.items : closingProject.data?.items);
        }
        state.projects.splice(index, 1);
        HistoryManager.deleteScope('board:' + String(projectId));
        pruneUnusedMediaCaches({ deleteFromDb: true });
        scheduleOrphanMediaPrune();
        markMetaDirty('workspace');
        if (wasActive) {
            if (state.projects.length > 0) {
                const newActiveIndex = Math.max(0, index - 1);
                state.activeProjectId = null;
                switchTab(state.projects[newActiveIndex].id);
            } else {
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
    scheduleAutoSave();
}

export function hideCloseBoardModal() {
    state.projectPendingClose = null;
    if (dom.closeBoardModalOverlay) closeModal(dom.closeBoardModalOverlay, 'cancel');
}

export function updateTabName(projectId, newName) {
    const project = state.projects.find((p) => p.id === projectId);
    if (project) {
        project.name = newName;
        if (project.type === 'moodinfinite' && project.id === state.activeProjectId) {
            state.currentProjectName = newName;
        }
        const tab = document.querySelector(`.tab-item[data-id='${projectId}']`);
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
        markBoardDirty(projectId);
        scheduleAutoSave();
    }
}

export function duplicateProject(projectId) {
    const source = state.projects.find((p) => p.id.toString() === String(projectId));
    if (!source || !source.data) return null;
    if (source.type === 'moodinfinite' && source.id === state.activeProjectId) {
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
    const idx = state.projects.findIndex((p) => p.id === source.id);
    state.projects.splice(idx + 1, 0, copy);
    markBoardDirty(copy.id);
    markMetaDirty('workspace');
    HistoryManager.ensureScope('board:' + String(copy.id), serializeBoardForHistory(copy));
    renderTabs();
    switchTab(copy.id);
    showToast(t('toastBoardDuplicated'));
    return copy.id;
}

export function renderTabs() {
    if (!dom.tabsList) return;
    const currentActive = state.activeProjectId;
    dom.tabsList.innerHTML = '';
    state.projects.forEach((project) => {
        const tab = document.createElement('div');
        tab.className = 'tab-item';
        tab.classList.toggle('active', project.id === currentActive);
        tab.classList.toggle('pinned', !!project.pinned);
        tab.dataset.id = project.id;
        tab.draggable = true;
        tab.title = project.name;

        const icon = document.createElement('span');
        icon.className = 'tab-icon';
        icon.innerHTML = project.type === 'moodinfinite'
            ? `<iconify-icon icon="lucide:image" width="16" height="16"></iconify-icon>`
            : project.type === 'storyflow'
                ? `<iconify-icon icon="lucide:clapperboard" width="16" height="16"></iconify-icon>`
                : project.type === 'moodgantt'
                    ? `<iconify-icon icon="lucide:gantt-chart" width="16" height="16"></iconify-icon>`
                    : `<iconify-icon icon="lucide:pen-tool" width="16" height="16"></iconify-icon>`;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'tab-name';
        nameSpan.textContent = project.name;
        nameSpan.title = project.name;

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'tab-name-input';
        nameInput.value = project.name;

        const closeBtn = document.createElement('button');
        closeBtn.className = 'tab-close-btn';
        closeBtn.innerHTML = '&times;';
        closeBtn.onclick = (e) => closeTab(project.id, e);

        tab.appendChild(icon);
        tab.appendChild(nameSpan);
        tab.appendChild(nameInput);
        tab.appendChild(closeBtn);

        let clickTimeout = null;
        const startEditing = () => {
            clearTimeout(clickTimeout);
            nameSpan.style.display = 'none';
            nameInput.style.display = 'block';
            nameInput.focus();
            nameInput.select();
        };

        const finishEditing = () => {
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
            nameInput.style.display = 'none';
            nameSpan.style.display = '';
        };

        tab.addEventListener('click', (e) => {
            if (e.target === nameInput) return;
            clearTimeout(clickTimeout);
            clickTimeout = setTimeout(() => { switchTab(project.id); }, 200);
        });

        tab.addEventListener('dblclick', (e) => {
            if (e.target !== nameInput) { clearTimeout(clickTimeout); startEditing(); }
        });

        nameInput.addEventListener('blur', finishEditing);
        nameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') nameInput.blur();
            else if (e.key === 'Escape') { nameInput.value = project.name; nameInput.blur(); }
        });
        nameInput.onclick = (e) => e.stopPropagation();

        tab.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            document.querySelectorAll('#context-menu, #tab-context-menu').forEach((m) => { m.style.display = 'none'; });
            const menu = document.getElementById('tab-context-menu');
            if (!menu) return;
            menu.dataset.tabId = project.id;
            const pinLabel = document.querySelector('#pin-tab-btn .menu-label');
            if (pinLabel) {
                pinLabel.textContent = project.pinned ? t('unpin') : t('pinToStart');
            }
            const renameBtn = document.getElementById('rename-tab-btn');
            if (renameBtn) {
                renameBtn.style.display = project.pinned ? 'none' : '';
            }
            showAndPositionMenu(menu, e);
        });

        tab.addEventListener('dragstart', (e) => {
            if (e.dataTransfer) {
                e.dataTransfer.setData('text/plain', project.id.toString());
                e.dataTransfer.effectAllowed = 'move';
            }
            tab.classList.add('dragging');
            setTimeout(() => { tab.classList.add('dragging'); }, 0);
        });

        tab.addEventListener('dragend', () => {
            stopTabDragAutoScroll();
            const draggingElem = document.querySelector('.tab-item.dragging');
            if (draggingElem) draggingElem.classList.remove('dragging');
        });

        dom.tabsList.appendChild(tab);
    });
    scrollActiveTabIntoView();
    setTimeout(scrollActiveTabIntoView, 0);
}

export function renderMobileTabsPopup() {
    if (!dom.mobileTabsPopup) return;
    dom.mobileTabsPopup.innerHTML = '';
    if (state.projects.length === 0) {
        dom.mobileTabsPopup.innerHTML = '<div class="mobile-tab-item" style="justify-content: center; color: var(--text-color-light);">No boards open.</div>';
    }

    state.projects.forEach((project) => {
        const item = document.createElement('div');
        item.className = 'mobile-tab-item';
        item.classList.toggle('active', project.id === state.activeProjectId);
        item.dataset.type = project.type;

        const iconName = project.type === 'moodinfinite' ? 'lucide:image'
            : project.type === 'storyflow' ? 'lucide:clapperboard'
            : project.type === 'moodgantt' ? 'lucide:gantt-chart'
            : 'lucide:pen-tool';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'mobile-tab-name';
        nameSpan.textContent = project.name;

        const iconSpan = document.createElement('span');
        iconSpan.className = 'mobile-tab-icon';
        iconSpan.innerHTML = `<iconify-icon icon="${iconName}" width="16" height="16"></iconify-icon>`;

        const dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.className = 'mobile-tab-dup-btn';
        dupBtn.title = t('duplicate');
        dupBtn.setAttribute('aria-label', t('duplicate'));
        dupBtn.innerHTML = '<iconify-icon icon="lucide:copy-plus" width="16" height="16"></iconify-icon>';
        dupBtn.onclick = (e) => {
            e.stopPropagation();
            duplicateProject(project.id);
            renderMobileTabsPopup();
            dom.mobileTabsPopup.style.display = 'block';
        };

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'tab-close-btn';
        deleteBtn.innerHTML = '&times;';
        deleteBtn.onclick = (e) => {
            e.stopPropagation();
            closeTab(project.id, e);
            renderMobileTabsPopup();
        };

        item.appendChild(iconSpan);
        item.appendChild(nameSpan);
        item.appendChild(dupBtn);
        item.appendChild(deleteBtn);

        item.onclick = () => {
            switchTab(project.id);
            toggleMobileTabsPopup();
        };
        dom.mobileTabsPopup.appendChild(item);
    });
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

export function updateDraggedTabPosition(clientX) {
    if (!dom.tabsList) return;
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab) return;
    const afterElement = getDragAfterElement(dom.tabsList, clientX);
    if (afterElement == null) {
        dom.tabsList.appendChild(draggingTab);
    } else if (afterElement !== draggingTab) {
        dom.tabsList.insertBefore(draggingTab, afterElement);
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
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab) {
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
        updateDraggedTabPosition(tabDragLastClientX);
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
    const draggingTab = document.querySelector('.tab-item.dragging');
    if (!draggingTab || !dom.tabsList) return;
    if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
    }
    const clientX = getEffectiveTabDragClientX(e);
    updateDraggedTabPosition(clientX);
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
    const draggingTab = document.querySelector('.tab-item.dragging');
    const rawData = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
    const parsedData = parseInt(rawData, 10);
    const tId = !isNaN(parsedData) ? parsedData : (draggingTab ? parseInt(draggingTab.dataset.id, 10) : NaN);
    if (isNaN(tId) || !state.projects.some((p) => p.id === tId)) return;
    e._tabDropCommitted = true;
    if (draggingTab) {
        draggingTab.classList.remove('dragging');
    }
    const order = Array.from(dom.tabsList.querySelectorAll('.tab-item')).map((el) => parseInt(el.dataset.id, 10));
    state.projects.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    state.projects.sort((a, b) => {
        if (a.pinned && !b.pinned) return -1;
        if (!a.pinned && b.pinned) return 1;
        return 0;
    });
    markMetaDirty('workspace');
    renderTabs();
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
    return !!(project && (project.type === 'moodinfinite' || project.type === 'moodprompt' || project.type === 'storyflow' || project.type === 'moodgantt'));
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
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (paletteSupportsPreview(activeProject)) {
                state.canvasBackgroundColor = palette.bg;
                state.accentColor = palette.accent;
                state.gridColor = palette.grid;
                callHook('updateUIColors');
            }
        });

        option.addEventListener('mouseleave', () => {
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (paletteSupportsPreview(activeProject)) {
                state.canvasBackgroundColor = activeProject.data.canvasBackgroundColor || '#121110';
                state.accentColor = activeProject.data.accentColor || '#D4A359';
                state.gridColor = activeProject.data.gridColor || '#F4F1EA';
                callHook('updateUIColors');
            }
        });

        option.addEventListener('click', () => {
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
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

export function openAssetLibrary(callback) {
    if (!dom.assetLibraryOverlay || !dom.assetLibraryGrid) return;

    const addSafeAssetRef = (ref, outSet) => {
        if (typeof ref !== 'string') return;
        const resolved = Object.prototype.hasOwnProperty.call(state.globalImageCache, ref)
            ? state.globalImageCache[ref]
            : ref;
        if (_isSafeInlineImageDataUrl(resolved)) {
            outSet.add(resolved.trim());
        }
    };

    const allImages = new Set();
    Object.values(state.globalImageCache).forEach((val) => {
        if (_isSafeInlineImageDataUrl(val)) allImages.add(val.trim());
    });
    const imagesByProject = { all: new Set() };

    const collectCanvasImages = (arr, outSet) => {
        if (!Array.isArray(arr)) return;
        arr.forEach((item) => {
            if (!item) return;
            if (item.type === 'image' && item.imageId) {
                addSafeAssetRef(item.imageId, outSet);
            } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                Object.values(item.cells).forEach((cell) => {
                    if (cell && cell.imageId) addSafeAssetRef(cell.imageId, outSet);
                });
            } else if (item.type === 'group' && Array.isArray(item.items)) {
                collectCanvasImages(item.items, outSet);
            }
        });
    };

    state.projects.forEach((p) => {
        const projectImages = new Set();
        if (p.type === 'moodinfinite') {
            const sourceItems = p.id === state.activeProjectId ? state.items : (p.data && p.data.items);
            collectCanvasImages(sourceItems, projectImages);
        } else if (p.type === 'storyflow' && p.data && p.data.frames) {
            p.data.frames.forEach((frame) => {
                if (frame && frame.image) addSafeAssetRef(frame.image, projectImages);
            });
        } else if (p.type === 'moodprompt' && p.data && p.data.prompts) {
            p.data.prompts.forEach((prompt) => {
                if (!prompt) return;
                if (prompt.image1) addSafeAssetRef(prompt.image1, projectImages);
                if (prompt.image2) addSafeAssetRef(prompt.image2, projectImages);
            });
        } else if (p.type === 'moodgantt' && p.data && Array.isArray(p.data.groups)) {
            p.data.groups.forEach((group) => {
                if (!group || !Array.isArray(group.tasks)) return;
                group.tasks.forEach((task) => {
                    if (task && task.attachment) addSafeAssetRef(task.attachment, projectImages);
                });
            });
        }

        if (projectImages.size > 0) {
            imagesByProject[p.id] = projectImages;
            projectImages.forEach((img) => allImages.add(img));
        }
    });

    if (state.moodpromptsStore && Array.isArray(state.moodpromptsStore.prompts)) {
        state.moodpromptsStore.prompts.forEach((prompt) => {
            if (!prompt) return;
            if (prompt.image1) addSafeAssetRef(prompt.image1, allImages);
            if (prompt.image2) addSafeAssetRef(prompt.image2, allImages);
        });
    }

    imagesByProject.all = allImages;

    if (dom.assetLibraryFilter) {
        dom.assetLibraryFilter.innerHTML = `<option value="all">${t('allAssets')}</option>`;
        state.projects.forEach((p) => {
            if (imagesByProject[p.id] && imagesByProject[p.id].size > 0) {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                dom.assetLibraryFilter.appendChild(opt);
            }
        });

        dom.assetLibraryFilter.onchange = (e) => {
            renderAssetGrid(imagesByProject[e.target.value], callback);
        };
    }

    renderAssetGrid(allImages, callback);
    openModal(dom.assetLibraryOverlay, {
        initialFocus: dom.closeAssetLibraryBtn || null,
    });
}

export function renderAssetGrid(imagesSet, callback) {
    if (!dom.assetLibraryGrid) return;
    if (dom.assetLibraryGrid._renderRaf) {
        cancelAnimationFrame(dom.assetLibraryGrid._renderRaf);
        dom.assetLibraryGrid._renderRaf = 0;
    }

    dom.assetLibraryGrid.innerHTML = '';
    const images = Array.from(imagesSet || [])
        .filter(_isSafeInlineImageDataUrl)
        .map((src) => src.trim());

    if (images.length === 0) {
        if (dom.assetLibraryEmpty) dom.assetLibraryEmpty.style.display = 'flex';
        dom.assetLibraryGrid.style.display = 'none';
    } else {
        if (dom.assetLibraryEmpty) dom.assetLibraryEmpty.style.display = 'none';
        dom.assetLibraryGrid.style.display = 'grid';

        const fragment = document.createDocumentFragment();
        images.forEach((imgData) => {
            const item = document.createElement('div');
            item.className = 'asset-library-item';
            item.tabIndex = 0;
            item.setAttribute('role', 'button');
            item.setAttribute('aria-label', 'Select asset image');

            const img = document.createElement('img');
            img.src = imgData;
            img.alt = 'Asset library thumbnail';
            img.loading = 'lazy';

            item.appendChild(img);
            const pickAsset = () => {
                if (typeof callback === 'function') callback(imgData);
                if (dom.assetLibraryOverlay) closeModal(dom.assetLibraryOverlay, 'select');
            };
            item.onclick = pickAsset;
            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    pickAsset();
                }
            });
            fragment.appendChild(item);
        });

        dom.assetLibraryGrid._renderRaf = requestAnimationFrame(() => {
            dom.assetLibraryGrid._renderRaf = 0;
            dom.assetLibraryGrid.appendChild(fragment);
        });
    }
}

export function rememberSharedWorker(name) {
    if (typeof window !== 'undefined' && window.isShareReadOnly?.()) return false;
    const clean = String(name || '').trim();
    if (!clean) return false;
    if (getSharedWorkers().some((worker) => worker.toLowerCase() === clean.toLowerCase())) return false;
    state.sharedWorkers.push(clean);
    (state.projects || []).forEach((project) => {
        if (!project.data || project.type !== 'moodgantt') return;
        project.data.workers = project.data.workers || [];
        if (!project.data.workers.some((worker) => worker.toLowerCase() === clean.toLowerCase())) {
            project.data.workers.push(clean);
            markBoardDirty(project.id);
        }
    });
    markMetaDirty('shared_workers');
    scheduleAutoSave();
    return true;
}

export function forgetSharedWorker(name) {
    if (typeof window !== 'undefined' && window.isShareReadOnly?.()) return;
    const key = String(name || '').trim().toLowerCase();
    if (!key) return;
    state.sharedWorkers = state.sharedWorkers.filter((worker) => worker.toLowerCase() !== key);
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
    getSharedWorkers().forEach((name) => {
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

export function setupProjectListeners() {
    syncPaletteButton();
    syncNewBoardButton();

    if (_projectListenersBound || typeof document === 'undefined') return;
    _projectListenersBound = true;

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
            if (e.target.closest('.tab-item') || e.target.closest('.tab-close-btn') || e.target.closest('.tab-name-input')) return;
            if (dom.tabsList.scrollWidth <= dom.tabsList.clientWidth) return;
            isTabPointerDown = true;
            isTabDragScrolling = false;
            tabDragStartX = e.clientX;
            tabDragStartScrollLeft = dom.tabsList.scrollLeft;
        });

        dom.tabsList.addEventListener('dragstart', (e) => {
            if (e.target.closest('.tab-item')) {
                isTabPointerDown = false;
                isTabDragScrolling = false;
                dom.tabsList.classList.remove('dragging-scroll');
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (!isTabPointerDown) return;
            if (document.querySelector('.tab-item.dragging')) {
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
    if (dom.addMoodpromptTabBtn) dom.addMoodpromptTabBtn.addEventListener('click', () => createNewProject('moodprompt'));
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
                const project = state.projects.find((p) => p.id.toString() === id.toString());
                if (project && project.pinned) {
                    dom.tabContextMenu.style.display = 'none';
                    return;
                }
                const tab = document.querySelector(`.tab-item[data-id='${id}']`);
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
            if (id) closeTab(parseInt(id, 10));
            dom.tabContextMenu.style.display = 'none';
        });
    }
    if (pinTabBtn && dom.tabContextMenu) {
        pinTabBtn.addEventListener('click', () => {
            const id = dom.tabContextMenu.dataset.tabId;
            if (id) {
                const project = state.projects.find((p) => p.id.toString() === id.toString());
                if (project) {
                    project.pinned = !project.pinned;
                    state.projects.sort((a, b) => {
                        if (a.pinned && !b.pinned) return -1;
                        if (!a.pinned && b.pinned) return 1;
                        return 0;
                    });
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
                const idx = state.projects.findIndex((p) => p.id.toString() === id.toString());
                if (idx > 0) {
                    const [moved] = state.projects.splice(idx, 1);
                    state.projects.unshift(moved);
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
                const idx = state.projects.findIndex((p) => p.id.toString() === id.toString());
                if (idx !== -1 && idx < state.projects.length - 1) {
                    const [moved] = state.projects.splice(idx, 1);
                    state.projects.push(moved);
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
