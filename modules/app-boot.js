// Layer 4 (Rank R41): Application Entry Point (Zero Top-Level Await)
// Runs synchronous DOM/bridge/hook/i18n/listener wiring immediately, then completes async workspace boot cleanly.

import { initI18n, t } from './i18n.js';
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
    migrateWorkspaceIds,
    nextProjectId,
    openAssetLibrary,
    renderMobileTabsPopup,
    renderTabs,
    setupProjectListeners,
    switchTab,
} from './projects.js';
import {
    addPromptFromGenMeta,
    closeMoodprompts,
    closeMoodpromptsOnEscape,
    getMoodpromptUiState,
    migrateLegacyMoodpromptTabs,
    onActiveBoardChanged,
    openMoodprompts,
    redoMoodprompts,
    renderLegacyMoodpromptShareViewer,
    renderMoodpromptView,
    setupMoodpromptsListeners,
    toggleMoodprompts,
    undoMoodprompts,
} from './moodprompts.js';
import {
    setupBundleListeners,
    buildProjectBundleBlob,
    exportProjectBundle,
    importProjectBundle,
} from './bundle.js';
import {
    autoAlignSelection,
    centerView,
    createNewMoodinfiniteBoard,
    focusOnSelection,
    gameLoop,
    groupOrderedItems,
    groupSelectedItems,
    initHScrollOverflowHints,
    normalizeTextNoteDimensions,
    registerVideoFrameCallback,
    requestUpdate,
    resetBoard,
    resetCanvasZoom,
    resizeCanvas,
    screenToWorld,
    setupCanvasCoreListeners,
    stopCameraMotion,
    syncActiveMoodboard,
    syncCanvasChrome,
    syncToolActiveOverlays,
    toggleMinimapCollapsed,
    setZoomPreset,
    ungroupSelectedItems,
    updateLeftBarState,
    updateUIColors,
} from './canvas-core.js';
import { draw, drawOverlay } from './canvas-render.js';
import {
    prepareAndPrintMoodprompts,
    setupCanvasExportListeners,
} from './canvas-export.js';
import {
    LayersFramesManager,
    setupLayersFramesListeners,
    syncLayersPanelIfOpen,
    closeLayersPanel,
    toggleLayersPanel,
    enterPresentationMode,
} from './layers-frames.js';
import {
    setupLeftSidebar,
    refreshLeftSidebarLabels,
} from './left-sidebar.js';
import {
    applyImageCrop,
    cancelImageCrop,
    cancelNoteEditing,
    clearGridCellHover,
    clearHoverStates,
    closeTextListQuickAdd,
    createPromptNoteOnCanvas,
    cropSelectedImage,
    finishEditingText,
    finishTextListInlineEdit,
    getSelectedVideoItem,
    hideLinkInputModal,
    isTextEntryTarget,
    markToolbarSizeDirty,
    openComfySettings,
    openFrameAutoLayoutPanel,
    openFontStudioForSelection,
    openImageFxPanel,
    openShaderFillPanel,
    openTokenBindPopover,
    removeBgLocalSelected,
    setCurrentTool,
    setupCanvasInteractListeners,
    syncCropToolbarPosition,
    syncFlowNodeOverlay,
    syncGridCellOverlay,
    syncTextListOverlay,
    syncVideoToolbarPlayback,
    toggleGridVisibility,
    toggleSnapToGrid,
    updateSelectionToolbar,
    updateToolbarPosition,
} from './canvas-interact.js';
import {
    hydrateCustomFonts,
    setupFontStudioListeners,
} from './font-studio.js';
import {
    openProjectFromFolder,
    saveProjectToFolder,
    setupFolderSyncListeners,
} from './folder-sync.js';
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
    sendPromptToMoodflowFrame,
    setupMoodflowListeners,
    stopStoryflowAnimatic,
    stopStoryflowFullscreen,
    syncStoryflowToMoodgantt,
} from './moodflow.js';
import { initMoodflowConnectorsUi } from './moodflow-connect.js';
import {
    exportGanttAsCsv,
    exportGanttAsIcal,
    exportGanttAsPdf,
    exportGanttAsPng,
    ganttAddGroup,
    ganttAddTask,
    ganttCloseDetail,
    ganttJumpToToday,
    ganttShiftView,
    ganttSyncOrCloseDetailOnHistory,
    jumpToGanttTask,
    renderGanttView,
    renderSharedWorkersList,
    setupGanttListeners,
} from './moodgantt.js';
import { installGlobalsBridge } from './globals-bridge.js';
import {
    setupSearchPaletteListeners,
    openCommandPalette,
    toggleCommandPalette,
} from './search-palette.js';
import {
    setupBoardProductivityListeners,
    openPortalPickerAt,
    openPortalItem,
    toggleBookmarksPanel,
    jumpToCameraBookmark,
    toggleSnapshotsPanel,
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
    closeShareCommentPopovers,
    onProductivityBoardChanged,
} from './board-productivity.js';

const METRICS_OPTOUT_KEY = 'moodinfinite_metrics_optout';
const ALLOWED_SHORTCUT_BOARDS = new Set(['moodinfinite', 'storyflow', 'moodgantt']);

let _optOutListenersBound = false;
let _langRefreshBound = false;
let _workspaceBootStarted = false;

const PLATFORM_TO_GEN_META_TOOL = {
    comfyui: 'ComfyUI',
    veo: 'Flow',
    kling: 'Kling',
    seedance: 'Seedance',
    sd: 'A1111',
    others: 'Otro',
};

function addPromptFromGenMetaAdapter(genMeta = {}, imageId = null, item = null) {
    const src = (genMeta && typeof genMeta === 'object') ? genMeta : {};
    const itemMeta = (item && item.genMeta && typeof item.genMeta === 'object') ? item.genMeta : {};
    const params = (src.params && typeof src.params === 'object') ? src.params : {};
    const platformVal = typeof src.platform === 'string' ? src.platform.trim() : '';
    const rawItemTool = typeof itemMeta.tool === 'string' ? itemMeta.tool.trim() : '';
    const mappedPlatformTool = PLATFORM_TO_GEN_META_TOOL[platformVal] || platformVal;
    let resolvedTool = src.tool != null ? String(src.tool) : '';
    if (!resolvedTool) {
        if (rawItemTool && (!platformVal || rawItemTool.toLowerCase() === mappedPlatformTool.toLowerCase())) {
            resolvedTool = rawItemTool;
        } else {
            resolvedTool = mappedPlatformTool || rawItemTool || '';
        }
    }
    const normalized = {
        ...itemMeta,
        ...src,
        tool: resolvedTool,
        prompt: src.prompt != null ? src.prompt : (src.text != null ? src.text : (itemMeta.prompt ?? '')),
        negativePrompt: src.negativePrompt != null ? src.negativePrompt : (itemMeta.negativePrompt ?? ''),
        model: src.model != null ? src.model : (params.model != null ? params.model : (itemMeta.model ?? '')),
        seed: src.seed != null ? src.seed : (params.seed != null ? params.seed : (itemMeta.seed ?? '')),
        loras: src.loras != null ? src.loras : (params.loras != null ? params.loras : (itemMeta.loras ?? [])),
    };
    return addPromptFromGenMeta(normalized, imageId, item);
}

function sendPromptToGenNodeAdapter(payload = {}) {
    if (typeof window === 'undefined' || !window.ComfyGenNodeManager || typeof window.ComfyGenNodeManager.sendPromptToGenNode !== 'function') {
        return false;
    }
    const p = payload && typeof payload === 'object' ? payload : {};
    const promptStr = p.promptText != null
        ? String(p.promptText)
        : (p.text != null ? String(p.text) : (typeof p.prompt === 'string' ? p.prompt : (p.prompt && typeof p.prompt.text === 'string' ? p.prompt.text : '')));
    const imageId = p.imageId
        ?? p.image1Id
        ?? (typeof p.image1Ref === 'string' && !p.image1Ref.startsWith('data:') ? p.image1Ref : null)
        ?? p.image2Id
        ?? (typeof p.image2Ref === 'string' && !p.image2Ref.startsWith('data:') ? p.image2Ref : null)
        ?? null;
    const imageSrc = p.imageSrc
        ?? p.image1DataUrl
        ?? (typeof p.image1Ref === 'string' && p.image1Ref.startsWith('data:') ? p.image1Ref : null)
        ?? p.image2DataUrl
        ?? (typeof p.image2Ref === 'string' && p.image2Ref.startsWith('data:') ? p.image2Ref : null)
        ?? null;
    const res = window.ComfyGenNodeManager.sendPromptToGenNode({
        title: p.title ?? '',
        prompt: promptStr,
        negativePrompt: p.negativePrompt ?? '',
        params: (p.params && typeof p.params === 'object') ? p.params : {},
        imageId,
        imageSrc,
    });
    if (!res || res.ok === false) return false;
    return res;
}

function sendPromptToCanvasNoteAdapter(payload = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const posText = p.text != null
        ? String(p.text)
        : (p.promptText != null ? String(p.promptText) : (typeof p.prompt === 'string' ? p.prompt : (p.prompt && typeof p.prompt.text === 'string' ? p.prompt.text : '')));
    const negText = p.negativePrompt ? String(p.negativePrompt).trim() : '';
    const text = negText ? `${posText}\n\nNegative: ${negText}` : posText;
    const res = createPromptNoteOnCanvas({
        title: p.title ?? '',
        text,
    });
    if (!res || res.ok === false) return false;
    return res;
}

function sendPromptToMoodflowFrameAdapter(payload = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const text = p.text != null
        ? String(p.text)
        : (p.promptText != null ? String(p.promptText) : (typeof p.prompt === 'string' ? p.prompt : (p.prompt && typeof p.prompt.text === 'string' ? p.prompt.text : '')));
    const imageId = p.imageId
        ?? p.image1Id
        ?? (typeof p.image1Ref === 'string' && !p.image1Ref.startsWith('data:') ? p.image1Ref : null)
        ?? p.image2Id
        ?? (typeof p.image2Ref === 'string' && !p.image2Ref.startsWith('data:') ? p.image2Ref : null)
        ?? null;
    const imageSrc = p.imageSrc
        ?? p.image1DataUrl
        ?? (typeof p.image1Ref === 'string' && p.image1Ref.startsWith('data:') ? p.image1Ref : null)
        ?? p.image2DataUrl
        ?? (typeof p.image2Ref === 'string' && p.image2Ref.startsWith('data:') ? p.image2Ref : null)
        ?? null;
    const res = sendPromptToMoodflowFrame({
        title: p.title ?? '',
        text,
        imageId,
        imageSrc,
    });
    if (!res || res.ok === false) return false;
    return res;
}

async function prepareAndPrintMoodpromptsAdapter() {
    const panel = typeof document !== 'undefined' ? document.getElementById('moodprompts-panel') : null;
    const wasHidden = Boolean(panel && panel.hidden);
    if (wasHidden && panel) panel.hidden = false;
    try {
        return await prepareAndPrintMoodprompts();
    } finally {
        if (wasHidden && panel && typeof window !== 'undefined') {
            window.addEventListener('afterprint', () => {
                panel.hidden = true;
            }, { once: true });
        }
    }
}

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
        stopCameraMotion,
        createNewMoodinfiniteBoard,
        syncCanvasChrome,
        syncToolActiveOverlays,
        screenToWorld,
        normalizeTextNoteDimensions,
        draw,
        drawOverlay,
        getSelectedVideoItem,
        syncVideoToolbarPlayback,
        markToolbarSizeDirty,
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
        syncCropToolbarPosition,
        applyImageCrop,
        cancelImageCrop,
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
        exportGanttAsPng,
        exportGanttAsPdf,
        exportGanttAsCsv,
        exportGanttAsIcal,
        closePalettePopup,
        closeNewBoardPanel,
        hideCloseBoardModal,
        openComfySettings,
        openAssetLibrary,
        onMoodpromptsBoardChanged: onActiveBoardChanged,
        openMoodprompts,
        closeMoodprompts,
        toggleMoodprompts,
        closeMoodpromptsOnEscape,
        renderLegacyMoodpromptShareViewer,
        addPromptFromGenMeta: addPromptFromGenMetaAdapter,
        undoMoodprompts,
        redoMoodprompts,
        sendPromptToGenNode: sendPromptToGenNodeAdapter,
        sendPromptToCanvasNote: sendPromptToCanvasNoteAdapter,
        sendPromptToMoodflowFrame: sendPromptToMoodflowFrameAdapter,
        prepareAndPrintMoodprompts: prepareAndPrintMoodpromptsAdapter,
        jumpToGanttTask,
        syncStoryflowToMoodgantt,
        buildProjectBundleBlob,
        exportProjectBundle,
        importProjectBundle,
        openCommandPalette,
        toggleCommandPalette,
        syncLayersPanelIfOpen,
        closeLayersPanel,
        toggleLayersPanel,
        enterPresentationMode,
        setCurrentTool,
        resetCanvasZoom,
        toggleMinimapCollapsed,
        setZoomPreset,
        toggleGridVisibility,
        toggleSnapToGrid,
        cropSelectedImage,
        autoAlignSelection,
        groupSelectedItems,
        groupOrderedItems,
        ungroupSelectedItems,
        openPortalPickerAt,
        openPortalItem,
        toggleBookmarksPanel,
        jumpToCameraBookmark,
        toggleSnapshotsPanel,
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
        closeShareCommentPopovers,
        onProductivityBoardChanged,
        hydrateCustomFonts,
        openProjectFromFolder,
        saveProjectToFolder,
        openImageFxPanel,
        openShaderFillPanel,
        openFrameAutoLayoutPanel,
        openTokenBindPopover,
        openFontStudioForSelection,
        removeBgLocalSelected,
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
        if (!getBootShareId() && typeof document !== 'undefined') {
            document.title = t('pageTitle');
        }
        buildPaletteMenu();
        buildNewBoardMenu();
        refreshLeftSidebarLabels();
        renderTabs();
        const mobilePopup = document.getElementById('mobile-tabs-popup');
        if (mobilePopup && !mobilePopup.hidden) {
            renderMobileTabsPopup();
        }
        const layersPanel = document.getElementById('layers-panel');
        if (layersPanel && !layersPanel.hidden) {
            LayersFramesManager.renderLayers();
        }
        updateLeftBarState();
        updateSelectionToolbar();
        const activeProj = Array.isArray(state.projects)
            ? state.projects.find((p) => p && p.id === state.activeProjectId)
            : null;
        const savePngBtn = document.getElementById('save-png-btn');
        if (savePngBtn) {
            const exportLabel = activeProj?.type === 'storyflow' ? t('exportPdf') : t('exportPng');
            savePngBtn.title = exportLabel;
            savePngBtn.setAttribute('aria-label', exportLabel);
        }
        if (activeProj?.type === 'storyflow') {
            renderStoryflowView(activeProj);
        } else if (activeProj?.type === 'moodgantt') {
            renderGanttView(activeProj);
        }
        syncCanvasChrome();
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
    setupLeftSidebar();
    setupMoodflowListeners();
    setupGanttListeners();
    setupGenMetaUi();
    setupMoodpromptsListeners();
    setupSearchPaletteListeners();
    setupLayersFramesListeners();
    setupBoardProductivityListeners();
    setupFontStudioListeners();
    setupFolderSyncListeners();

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
        state.globalFileCache = {};
        state.sharedWorkers = [];
        state.activeProjectId = null;
        onActiveBoardChanged(null);
        renderTabs();
        updateUndoRedoButtonState();
        resizeCanvas();
    }
}

async function bootLocalWorkspace() {
    let searchUrl = null;
    let requestedNewBoard = null;
    let requestedPanel = null;
    let requestedMoodtone = null;
    let requestedMoodtoneAs = null;
    try {
        searchUrl = new URL(window.location.href);
        requestedNewBoard = searchUrl.searchParams.get('new');
        requestedPanel = searchUrl.searchParams.get('panel');
        requestedMoodtone = searchUrl.searchParams.get('importMoodtone');
        requestedMoodtoneAs = searchUrl.searchParams.get('as');
    } catch (_) {}

    const wantsMoodpromptsPanel = requestedPanel === 'moodprompts' || requestedNewBoard === 'moodprompt';

    const clearShortcutParams = () => {
        if (!searchUrl) return;
        let changed = false;
        if (searchUrl.searchParams.has('new')) {
            searchUrl.searchParams.delete('new');
            changed = true;
        }
        if (searchUrl.searchParams.has('panel')) {
            searchUrl.searchParams.delete('panel');
            changed = true;
        }
        if (searchUrl.searchParams.has('importMoodtone')) {
            searchUrl.searchParams.delete('importMoodtone');
            changed = true;
        }
        if (searchUrl.searchParams.has('as')) {
            searchUrl.searchParams.delete('as');
            changed = true;
        }
        if (changed) {
            try {
                window.history.replaceState(null, '', searchUrl.pathname + (searchUrl.search || '') + searchUrl.hash);
            } catch (_) {}
        }
    };

    const applyIncomingMoodtone = () => {
        if (!requestedMoodtone) return;
        const mgr = typeof window !== 'undefined' ? window.MoodtoneNodeManager : null;
        if (!mgr || typeof mgr.decodePaletteParam !== 'function' || typeof mgr.importExternalPalette !== 'function') return;
        const decoded = mgr.decodePaletteParam(requestedMoodtone);
        if (!decoded) return;
        const activeProj = state.projects.find((p) => p && p.id === state.activeProjectId);
        if (!activeProj || activeProj.type !== 'moodinfinite') {
            const firstCanvas = state.projects.find((p) => p && p.type === 'moodinfinite');
            if (firstCanvas) {
                switchTab(firstCanvas.id, { force: true });
            } else {
                createNewProject('moodinfinite');
            }
        }
        mgr.importExternalPalette(decoded, { as: requestedMoodtoneAs === 'swatches' ? 'swatches' : 'node' });
    };

    let ws = null;
    try {
        ws = await MoodStorage.loadWorkspace({ applyToState: true });
        void hydrateCustomFonts();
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
        if (wantsMoodpromptsPanel) {
            openMoodprompts({ focus: true });
        }
        applyIncomingMoodtone();
        clearShortcutParams();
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
            state.minimapCollapsed = Boolean(s.minimapCollapsed ?? state.minimapCollapsed);
            state.gridSize = s.gridSize ?? state.gridSize;
            state.gridOpacity = s.gridOpacity ?? state.gridOpacity;
        }
    }

    const savedProjects = Array.isArray(ws?.projects) ? ws.projects : [];
    let savedActiveTabId = ws?.activeProjectId ?? null;

    if (savedProjects.length > 0) {
        const wasLegacyMoodpromptActive = savedProjects.some((p) => (
            p
            && (p.type === 'moodprompt' || Array.isArray(p.data?.prompts))
            && (p.id === savedActiveTabId || String(p.id) === String(savedActiveTabId))
        ));

        const mpMigration = await migrateLegacyMoodpromptTabs(savedProjects, { activeProjectId: savedActiveTabId });
        savedActiveTabId = mpMigration.activeProjectId;

        let migratedLegacy = false;
        savedProjects.forEach((p) => {
            if (migrateLegacyProject(p)) migratedLegacy = true;
            _restoreProjectItemsAndAlignHistory(p);
            if (p && p.data && typeof p.data === 'object' && p.id !== savedActiveTabId) {
                delete p.data.historyStack;
                delete p.data.historyIndex;
            }
        });
        const idMigration = migrateWorkspaceIds(savedProjects, { activeProjectId: savedActiveTabId });
        savedActiveTabId = idMigration.activeProjectId;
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

        if (ws.recoveredFromPendingSnapshot || ws.migratedFromV1 || mpMigration.migratedCount > 0 || idMigration.migratedCount > 0) {
            await saveToBrowser();
        } else if (migratedLegacy) {
            scheduleAutoSave();
        }

        if (mpMigration.migratedCount > 0 && (mpMigration.promptCount > 0 || mpMigration.variableCount > 0)) {
            showToast(t('migratedPromptsToast', { count: mpMigration.promptCount, vars: mpMigration.variableCount }));
        }

        if (ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard)) {
            createNewProject(requestedNewBoard);
        }

        const isDesktop = typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(max-width: 768px)').matches;
        if (wantsMoodpromptsPanel) {
            openMoodprompts({ focus: true });
        } else if (wasLegacyMoodpromptActive && isDesktop) {
            openMoodprompts({ focus: false });
        }

        applyIncomingMoodtone();
        clearShortcutParams();
        ensureGameLoopStarted();
        markBootReady();
        return;
    }

    const initialType = ALLOWED_SHORTCUT_BOARDS.has(requestedNewBoard) ? requestedNewBoard : 'moodinfinite';
    createNewProject(initialType);
    if (wantsMoodpromptsPanel) {
        openMoodprompts({ focus: true });
    }
    applyIncomingMoodtone();
    clearShortcutParams();
    ensureGameLoopStarted();
    markBootReady();
}

function setupMoodtoneBridgeChannel() {
    if (typeof BroadcastChannel === 'undefined' || typeof window === 'undefined') return;
    if (window.__moodtoneBridgeChannel) return;
    try {
        const channel = new BroadcastChannel('brusan-moodtone-bridge');
        channel.addEventListener('message', (ev) => {
            const msg = ev?.data;
            if (!msg || msg.type !== 'moodtone:send' || !msg.payload) return;
            const mgr = window.MoodtoneNodeManager;
            if (!mgr || typeof mgr.importExternalPalette !== 'function') return;
            if (typeof mgr.isReadOnly === 'function' && mgr.isReadOnly()) return;
            const activeProj = state.projects.find((p) => p && p.id === state.activeProjectId);
            if (!activeProj || activeProj.type !== 'moodinfinite') {
                const firstCanvas = state.projects.find((p) => p && p.type === 'moodinfinite');
                if (firstCanvas) {
                    switchTab(firstCanvas.id, { force: true });
                } else {
                    createNewProject('moodinfinite');
                }
            }
            const imported = mgr.importExternalPalette(msg.payload, { as: msg.as === 'swatches' ? 'swatches' : 'node' });
            if (imported) {
                channel.postMessage({ type: 'moodtone:ack', id: msg.id });
            }
        });
        window.__moodtoneBridgeChannel = channel;
    } catch (_) {
        // ignore BroadcastChannel restrictions
    }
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
    setupMoodtoneBridgeChannel();
    initMoodflowConnectorsUi({
        getActiveBoard: () => state.projects.find((p) => p && String(p.id) === String(state.activeProjectId)) || null,
        getImageMap: () => state.globalImageCache || {},
        getGroupName: (board) => {
            if (!board || !board.groupId || !Array.isArray(state.projectGroups)) return '';
            const g = state.projectGroups.find((gr) => gr && String(gr.id) === String(board.groupId));
            return g ? String(g.name || '') : '';
        },
        isReadOnly: () => isShareReadOnly(),
    });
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
