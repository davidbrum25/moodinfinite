// Layer 4 (Rank R41) — Application Entry Point (Zero Top-Level Await)
// Runs synchronous DOM/bridge/hook/i18n/listener wiring immediately, then completes async workspace boot cleanly.

import { initI18n } from './i18n.js';
import {
    state,
    initDomRefs,
    registerHooks,
    getSharedWorkers,
} from './state.js';
import {
    setupModalListeners,
    showToast,
} from './ui-modals.js';
import {
    MoodStorage,
    _restoreProjectItemsAndAlignHistory,
    loadSettings,
    saveToBrowser,
    scheduleAutoSave,
    setupStorageListeners,
} from './storage.js';
import {
    HistoryManager,
    serializeBoardForHistory,
    setupHistoryListeners,
    updateUndoRedoButtonState,
} from './history.js';
import {
    buildNewBoardMenu,
    buildPaletteMenu,
    closeNewBoardPanel,
    closePalettePopup,
    createNewProject,
    hideCloseBoardModal,
    migrateLegacyProject,
    nextProjectId,
    renderTabs,
    setupProjectListeners,
    switchTab,
} from './projects.js';
import {
    getMoodpromptUiState,
    renderMoodpromptView,
} from './moodprompts.js';
import { setupBundleListeners } from './bundle.js';
import {
    centerView,
    createNewMoodinfiniteBoard,
    focusOnSelection,
    gameLoop,
    initHScrollOverflowHints,
    normalizeTextNoteDimensions,
    registerVideoFrameCallback,
    requestUpdate,
    resetBoard,
    resizeCanvas,
    screenToWorld,
    setupCanvasCoreListeners,
    syncActiveMoodboard,
    syncCanvasChrome,
    syncToolActiveOverlays,
    updateLeftBarState,
    updateUIColors,
} from './canvas-core.js';
import { draw } from './canvas-render.js';
import { setupCanvasExportListeners } from './canvas-export.js';
import {
    cancelNoteEditing,
    clearGridCellHover,
    clearHoverStates,
    closeTextListQuickAdd,
    finishEditingText,
    finishTextListInlineEdit,
    hideLinkInputModal,
    isTextEntryTarget,
    openComfySettings,
    setupCanvasInteractListeners,
    syncFlowNodeOverlay,
    syncGridCellOverlay,
    syncTextListOverlay,
    updateSelectionToolbar,
    updateToolbarPosition,
} from './canvas-interact.js';
import {
    clearGenMetaSearch,
    closeGenMetaPanel,
    closeGenShareDialog,
    openGenMetaPanel,
    openGenShareDialog,
    setupGenMetaUi,
    syncGenMetaSearchVisibility,
} from './gen-meta-ui.js';
import {
    exportMoodflowAsSheet,
    renderStoryflowView,
    saveStoryflowAsPdf,
    setupMoodflowListeners,
    stopStoryflowAnimatic,
    stopStoryflowFullscreen,
} from './moodflow.js';
import {
    ganttAddGroup,
    ganttAddTask,
    ganttCloseDetail,
    ganttJumpToToday,
    ganttShiftView,
    ganttSyncOrCloseDetailOnHistory,
    renderGanttView,
    renderSharedWorkersList,
    setupGanttListeners,
} from './moodgantt.js';
import { installGlobalsBridge } from './globals-bridge.js';

const METRICS_OPTOUT_KEY = 'moodinfinite_metrics_optout';
const ALLOWED_SHORTCUT_BOARDS = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt']);

let _optOutListenersBound = false;
let _langRefreshBound = false;
let _workspaceBootStarted = false;

function registerAppHooks() {
    registerHooks({
        syncActiveMoodboard,
        requestUpdate,
        registerVideoFrameCallback,
        updateUIColors,
        updateLeftBarState,
        resetBoard,
        resizeCanvas,
        centerView,
        focusOnSelection,
        createNewMoodinfiniteBoard,
        syncCanvasChrome,
        syncToolActiveOverlays,
        screenToWorld,
        normalizeTextNoteDimensions,
        draw,
        updateSelectionToolbar,
        updateToolbarPosition,
        clearGridCellHover,
        clearHoverStates,
        closeTextListQuickAdd,
        finishEditingText,
        finishTextListInlineEdit,
        syncGridCellOverlay,
        syncFlowNodeOverlay,
        syncTextListOverlay,
        cancelNoteEditing,
        hideLinkInputModal,
        isTextEntryTarget,
        syncGenMetaSearchVisibility,
        closeGenMetaPanel,
        clearGenMetaSearch,
        closeGenShareDialog,
        openGenMetaPanel,
        openGenShareDialog,
        renderMoodpromptView,
        getMoodpromptUiState,
        renderStoryflowView,
        stopStoryflowAnimatic,
        stopStoryflowFullscreen,
        saveStoryflowAsPdf,
        exportMoodflowAsSheet,
        renderGanttView,
        ganttCloseDetail,
        ganttSyncOrCloseDetailOnHistory,
        renderSharedWorkersList,
        ganttAddGroup,
        ganttAddTask,
        ganttJumpToToday,
        ganttShiftView,
        closePalettePopup,
        closeNewBoardPanel,
        hideCloseBoardModal,
        openComfySettings,
    });
}

function readBrowserPrivacySignalFallback() {
    try {
        if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return true;
        if (typeof window !== 'undefined' && window.doNotTrack === '1') return true;
        if (typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true) return true;
    } catch (_) {}
    return false;
}

function syncMetricsOptOutUI() {
    if (typeof document === 'undefined') return;
    const metricsApi = typeof window !== 'undefined' ? window.MoodMetrics : null;
    const browserSignal = (metricsApi && typeof metricsApi.isBrowserPrivacySignalActive === 'function')
        ? Boolean(metricsApi.isBrowserPrivacySignalActive())
        : readBrowserPrivacySignalFallback();

    let optedOut = browserSignal;
    if (!optedOut) {
        if (metricsApi && typeof metricsApi.isOptedOut === 'function') {
            optedOut = Boolean(metricsApi.isOptedOut());
        } else {
            try {
                optedOut = typeof localStorage !== 'undefined' && localStorage.getItem(METRICS_OPTOUT_KEY) === '1';
            } catch (_) {
                optedOut = false;
            }
        }
    }

    ['metrics-optout-toggle', 'help-metrics-optout-toggle'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.checked = !optedOut;
        el.disabled = browserSignal;
    });

    ['metrics-optout-dnt-note', 'help-metrics-optout-dnt-note'].forEach((id) => {
        const note = document.getElementById(id);
        if (!note) return;
        note.hidden = !browserSignal;
    });
}

function setupMetricsOptOutControls() {
    if (typeof document === 'undefined' || _optOutListenersBound) return;
    _optOutListenersBound = true;

    const handleToggleChange = (e) => {
        const target = e.currentTarget;
        if (!target) return;
        const optOut = !target.checked;
        if (typeof window !== 'undefined' && window.MoodMetrics && typeof window.MoodMetrics.setOptOut === 'function') {
            window.MoodMetrics.setOptOut(optOut);
        } else {
            try {
                if (optOut) localStorage.setItem(METRICS_OPTOUT_KEY, '1');
                else localStorage.removeItem(METRICS_OPTOUT_KEY);
            } catch (_) {}
        }
        syncMetricsOptOutUI();
    };

    ['metrics-optout-toggle', 'help-metrics-optout-toggle'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', handleToggleChange);
    });

    if (typeof window !== 'undefined') {
        window.addEventListener('moodinfinite:metrics-optout-change', syncMetricsOptOutUI);
    }
    syncMetricsOptOutUI();
}

function setupLangRefreshListeners() {
    if (typeof window === 'undefined' || _langRefreshBound) return;
    _langRefreshBound = true;
    window.addEventListener('moodinfinite:lang-change', () => {
        buildPaletteMenu();
        buildNewBoardMenu();
        syncMetricsOptOutUI();
    });
}

function markBootReady() {
    updateUndoRedoButtonState();
    syncMetricsOptOutUI();
    if (typeof window !== 'undefined') {
        window.__moodinfiniteBootReady = true;
        window.dispatchEvent(new CustomEvent('moodinfinite:ready'));
    }
}

function ensureGameLoopStarted() {
    if (typeof window === 'undefined') return;
    if (!window.__moodGameLoopStarted) {
        window.__moodGameLoopStarted = true;
        gameLoop();
    }
}

function getBootShareId() {
    if (typeof window === 'undefined') return '';
    try {
        return (new URL(window.location.href).searchParams.get('share') || '').trim();
    } catch (_) {
        return '';
    }
}

function initSyncStage() {
    initDomRefs();
    installGlobalsBridge();
    registerAppHooks();

    initI18n();
    loadSettings();
    initHScrollOverflowHints();

    setupStorageListeners();
    setupHistoryListeners();
    setupModalListeners();
    setupProjectListeners();
    setupBundleListeners();
    setupCanvasCoreListeners();
    setupCanvasExportListeners();
    setupCanvasInteractListeners();
    setupMoodflowListeners();
    setupGanttListeners();
    setupGenMetaUi();

    buildPaletteMenu();
    buildNewBoardMenu();
    setupMetricsOptOutControls();
    setupLangRefreshListeners();

    const bootShareId = getBootShareId();
    if (bootShareId && typeof window !== 'undefined' && typeof document !== 'undefined') {
        window.__pendingShareId = bootShareId;
        window.__moodShareViewerMode = true;
        document.documentElement.classList.add('share-viewer-mode');
        if (document.body) document.body.classList.add('share-viewer-mode');
        state.projects = [];
        state.items = [];
        state.globalImageCache = {};
        state.globalVideoCache = {};
        state.sharedWorkers = [];
        state.activeProjectId = null;
        renderTabs();
        updateUndoRedoButtonState();
        resizeCanvas();
    }
}

async function bootLocalWorkspace() {
    let searchUrl = null;
    let requestedNewBoard = null;
    try {
        searchUrl = new URL(window.location.href);
        requestedNewBoard = searchUrl.searchParams.get('new');
    } catch (_) {}

    const clearNewShortcutParam = () => {
        if (searchUrl && searchUrl.searchParams.has('new')) {
            searchUrl.searchParams.delete('new');
            try {
                window.history.replaceState(null, '', searchUrl.pathname + (searchUrl.search || '') + searchUrl.hash);
            } catch (_) {}
        }
    };

    let ws = null;
    try {
        ws = await MoodStorage.loadWorkspace({ applyToState: true });
    } catch (err) {
        console.error('Failed to load workspace from indexedDB', err);
        showToast('Could not read saved projects from browser storage.', 'error');
        const fallbackBoard = {
            id: nextProjectId(),
            type: 'moodinfinite',
            name: 'Moodboard 1',
            pinned: false,
            data: {
                items: [],
                cameraOffset: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
                cameraZoom: 1,
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
        state.projects = [fallbackBoard];
        HistoryManager.ensureScope('board:' + String(fallbackBoard.id), serializeBoardForHistory(fallbackBoard));
        renderTabs();
        switchTab(fallbackBoard.id, { force: true });
        resizeCanvas();
        if (ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard)) {
            createNewProject(requestedNewBoard);
        }
        clearNewShortcutParam();
        ensureGameLoopStarted();
        markBootReady();
        return;
    }

    // Apply IDB settings only when localStorage didn't provide them
    if (ws && ws.settings && typeof ws.settings === 'object') {
        let hasLocalSettings = false;
        try {
            hasLocalSettings = Boolean(typeof localStorage !== 'undefined' && localStorage.getItem('moodinfinite-settings'));
        } catch (_) {}
        if (!hasLocalSettings) {
            const s = ws.settings;
            state.showGrid = s.showGrid ?? state.showGrid;
            state.snapToGrid = s.snapToGrid ?? state.snapToGrid;
            state.showDropShadow = s.showDropShadow ?? state.showDropShadow;
            state.showNotifications = s.showNotifications ?? state.showNotifications;
            state.gridSize = s.gridSize ?? state.gridSize;
            state.gridOpacity = s.gridOpacity ?? state.gridOpacity;
        }
    }

    const savedProjects = Array.isArray(ws?.projects) ? ws.projects : [];
    const savedActiveTabId = ws?.activeProjectId ?? null;

    if (savedProjects.length > 0) {
        let migratedLegacy = false;
        savedProjects.forEach((p) => {
            if (migrateLegacyProject(p)) migratedLegacy = true;
            _restoreProjectItemsAndAlignHistory(p);
            if (p && p.data && typeof p.data === 'object' && p.id !== savedActiveTabId) {
                delete p.data.historyStack;
                delete p.data.historyIndex;
            }
        });
        state.projects = savedProjects;
        state.sharedWorkers = getSharedWorkers();
        renderTabs();

        const targetProject = (savedActiveTabId != null
            ? state.projects.find((p) => p && (p.id === savedActiveTabId || String(p.id) === String(savedActiveTabId)))
            : null) || state.projects[0];

        if (targetProject) {
            switchTab(targetProject.id, { force: true });
            HistoryManager.ensureScope('board:' + String(targetProject.id), serializeBoardForHistory(targetProject));
        }

        if (ws.recoveredFromPendingSnapshot || ws.migratedFromV1) {
            await saveToBrowser();
        } else if (migratedLegacy) {
            scheduleAutoSave();
        }

        if (ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard)) {
            createNewProject(requestedNewBoard);
        }
        clearNewShortcutParam();
        ensureGameLoopStarted();
        markBootReady();
        return;
    }

    const initialType = ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard) ? requestedNewBoard : 'moodinfinite';
    createNewProject(initialType);
    clearNewShortcutParam();
    ensureGameLoopStarted();
    markBootReady();
}

async function bootAfterDeferredScripts() {
    if (_workspaceBootStarted) return;
    _workspaceBootStarted = true;

    syncMetricsOptOutUI();
    updateUndoRedoButtonState();

    const bootShareId = getBootShareId();
    if (bootShareId) {
        if (typeof window !== 'undefined' && window.MoodShare && typeof window.MoodShare.bootViewer === 'function') {
            window.MoodShare.bootViewer(bootShareId);
        }
        ensureGameLoopStarted();
        markBootReady();
        return;
    }

    await bootLocalWorkspace();
}

// Synchronous initialization executes immediately (zero top-level await) before deferred/module siblings run
initSyncStage();

if (typeof document !== 'undefined') {
    if (document.readyState === 'complete') {
        void bootAfterDeferredScripts();
    } else {
        document.addEventListener('DOMContentLoaded', () => {
            void bootAfterDeferredScripts();
        }, { once: true });
    }
}
