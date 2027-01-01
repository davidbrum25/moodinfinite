// Layer 4 (Rank R40): Global Window Compatibility Bridge (190+ Symbols + Namespaces + Spy Cells)
// Imports Layer 0..3 modules cleanly (strictly acyclic DAG) and bridges live state, RO refs, spyable cells, and helpers onto window.

import {
    generatePalette,
    getContrastTextColor,
    getDarkMineralInk,
    hexToCmyk,
    hexToHsl,
    hexToRgb,
    hslToHex,
    mixHex,
    paletteFromImage,
    wcagContrast,
} from './color-utils.js';
import { MoodI18n } from './i18n.js';
import {
    state,
    dom,
    MIN_ZOOM,
    callHook,
    _isSafeImportedImageRef,
    _isSafeImageRenderSrc,
    isItemHidden,
    _resolveGanttLinkDisplay,
    ganttAddDays,
    ganttAddMonths,
    ganttFormatDate,
    ganttParseDate,
    ganttToday,
    genMetaFilterState,
    getSharedWorkers,
    isShareReadOnly,
} from './state.js';
import {
    MoodModals,
    showAndPositionMenu,
    showToast,
} from './ui-modals.js';
import {
    MoodStorage,
    DRAG_SCRATCH_KEYS,
    __getAutoSaveTimeout,
    __setAutoSaveTimeout,
    __getScheduleAutoSave,
    __setScheduleAutoSave,
    _stripSyncMetadata,
    captureVideoFrameCache,
    configureVideoElement,
    ensureVideoSrc,
    getMediaBlob,
    getFileBlob,
    getFileMeta,
    getFileObjectUrl,
    registerFileBlob,
    registerImageBlob,
    resolveImageDataUrl,
    historyReplacer,
    markMediaCacheDirty,
    markMetaDirty,
    pauseAndReleaseVideos,
    pauseVideosInList,
    pruneUnusedMediaCaches,
    releaseVideoSrc,
    restoreImages,
    saveSettings,
    saveToBrowser,
    serializeItems,
    storageReplacer,
} from './storage.js';
import {
    HistoryManager,
    __getHistoryStack,
    __setHistoryStack,
    __getHistoryIndex,
    __setHistoryIndex,
    loadStateFromHistory,
    redoLastAction,
    saveStateForUndo,
    undoLastAction,
    updateUndoRedoButtonState,
} from './history.js';
import {
    ProjectContext,
    colorPalettes,
    __getSwitchTab,
    __setSwitchTab,
    addBoardToProjectGroup,
    assignBoardToProjectGroup,
    createNewProject,
    createProjectGroup,
    deleteProjectGroup,
    duplicateProject,
    getBoardsInGroup,
    getDeduplicatedTabName,
    getProjectGroup,
    getProjectGroupForBoard,
    migrateWorkspaceIds,
    nextProjectGroupId,
    nextProjectId,
    openAssetLibrary,
    openNewProjectGroupDialog,
    openProjectSettingsDialog,
    rememberSharedWorker,
    renderMobileTabsPopup,
    renderTabs,
    renameProjectGroup,
    setProjectGroupColor,
    toggleProjectGroupCollapsed,
    ungroupProjectGroup,
    updateScrollIndicators,
    updateTabName,
} from './projects.js';
import {
    MoodpromptsManager,
    addCustomProvider,
    closeMoodprompts,
    openMoodprompts,
    openVariableManager,
    prepareAndPrintMoodprompts,
    redoMoodprompts,
    removeCustomProvider,
    renderLegacyMoodpromptShareViewer,
    renderMoodpromptView,
    sendToGenNode,
    sendToMoodflow,
    sendToNote,
    toggleMoodprompts,
    undoMoodprompts,
} from './moodprompts.js';
import {
    __getReloadCurrentProjectFromBlob,
    __setReloadCurrentProjectFromBlob,
    buildProjectBundleBlob,
    cloneSharedBoardToLocalWorkspace,
    exportProjectBundle,
    importProjectBundle,
    loadFileAsNewTab,
    loadFileFromObject,
    loadProject,
    loadSharedProjectFromBlob,
    packImageEntryForZip,
    reloadProjectGroupFromBlob,
    saveProject,
    unpackMoodpromptsBlob,
} from './bundle.js';
import {
    __getGetItemBoundingBox,
    __setGetItemBoundingBox,
    __getSyncCanvasMinimap,
    __setSyncCanvasMinimap,
    _getItemSelectionFrame,
    _measureTextNoteLayout,
    addItemToLayeredItems,
    animateCameraTo,
    bringSelectedToFront,
    buildConnectorRoute,
    centerView,
    createSimpleConnector,
    fitAllToView,
    focusOnSelection,
    getArrowCurveGeometry,
    getCanvasSettings,
    getGizmoAtPosition,
    getGizmoHandleAtPosition,
    getHoveredConnector,
    getItemAtPosition,
    getItemPorts,
    getTextListLayout,
    groupSelectedItems,
    isCanvasNavigating,
    markCanvasNavigating,
    normalizeTextNoteDimensions,
    panCanvasToWorldPoint,
    requestUpdate,
    requestOverlayUpdate,
    getCanvasViewSize,
    resetBoard,
    resetCanvasZoom,
    resizeCanvas,
    runVideoMaintenance,
    scheduleVideoMaintenance,
    screenToWorld,
    setZoomPreset,
    startCameraInertia,
    stopCameraMotion,
    syncActiveMoodboard,
    syncCanvasChrome,
    toggleMinimapCollapsed,
    ungroupSelectedItems,
    updateHScrollOverflowHints,
    updateMobileBottomToolbarHeight,
    updateUIColors,
    worldToScreen,
    applyBoardThemeColors,
} from './canvas-core.js';
import { getStrokePathData } from './freehand.js';
import { collectSnapTargets, computeMoveSnap, computeScaleSnap } from './snap-engine.js';
import {
    __getDrawBoxItem,
    __setDrawBoxItem,
    draw,
    drawLaserOverlay,
    drawOverlay,
    drawTextItem,
    getVideoPlayButtonRadius,
    isVideoPlayButtonHit,
    isVideoShowingPlayOverlay,
} from './canvas-render.js';
import {
    clearGenMetaSearch,
    closeGenMetaPanel,
    closeGenShareDialog,
    moodboardHasImageCard,
    openGenMetaPanel,
    openGenShareDialog,
    syncGenMetaSearchVisibility,
} from './gen-meta-ui.js';
import {
    addStoryflowFrames,
    buildMoodflowSheetHtml,
    buildStoryflowPdf,
    closeLightbox,
    closeStoryLightbox,
    exportMoodflowAsSheet,
    openStoryLightbox,
    renderStoryflowView,
    saveStoryflowAsPdf,
    showStoryflowFullscreenFrame,
    stopStoryflowAnimatic,
    stopStoryflowFullscreen,
    syncStoryflowToMoodgantt,
    toggleStoryflowScript,
} from './moodflow.js';
import {
    computeGanttCriticalPath,
    exportGanttAsCsv,
    exportGanttAsIcal,
    exportGanttAsPdf,
    exportGanttAsPng,
    ganttAddGroup,
    ganttAddTask,
    ganttCleanOrphanDependencies,
    ganttGetColumns,
    ganttJumpToToday,
    ganttOpenDetail,
    getGanttDescendants,
    getTaskDependencies,
    jumpToGanttTask,
    renderGanttView,
    renderSharedWorkersList,
} from './moodgantt.js';
import {
    CommandPalette,
    openCommandPalette,
    toggleCommandPalette,
} from './search-palette.js';
import {
    copySelectionToClipboard,
    copyToClipboard,
    exportBoardAsSvg,
    exportSelectionAsPng,
    prepareAndPrint,
    saveAsPng,
} from './canvas-export.js';
import {
    LayersFramesManager,
} from './layers-frames.js';
import * as MoodImageFx from './image-fx.js';
import * as MoodLocalBgRemove from './bg-remove-local.js';
import * as MoodAutoLayout from './auto-layout.js';
import * as MoodFontStudio from './font-studio.js';
import * as MoodDesignTokens from './design-tokens.js';
import * as MoodFolderSync from './folder-sync.js';
import {
    __getHoveredItem,
    __getUpdateToolbarPosition,
    __setUpdateToolbarPosition,
    _closeAllToolGroupFlyouts,
    applyImageCrop,
    applyTextListBulkAction,
    cancelImageCrop,
    cancelNoteEditing,
    copyItems,
    deleteItem,
    deleteSelectedItems,
    duplicateItems,
    editText,
    extractVideoFrame,
    finishEditingText,
    getCheckboxHitIndex,
    getGridCellScreenMetrics,
    getHandleHitIndex,
    getSelectedVideoItem,
    loadFilesIntoGridCells,
    onContextMenu,
    onDoubleClick,
    openComfySettings,
    openImageCropMode,
    pasteItems,
    pauseVideoItem,
    playVideoItem,
    positionToolGroupFlyout,
    processFiles,
    rejoinConnectorsAround,
    resetImageCrop,
    setActiveGizmo,
    setCurrentTool,
    shouldSuppressMiddleClickPaste,
    showLinkInputModal,
    startMovingGenNode,
    stepVideoFrame,
    syncCropToolbarPosition,
    syncTextListProperty,
    syncVideoToolbarPlayback,
    toggleVideoPlayPause,
    updateNoteDimensions,
    updateSelectionToolbar,
    updateTextListDimensions,
    validateAndNormalizeLinkUrl,
} from './canvas-interact.js';

let _bridgeInstalled = false;

function _defineRW(target, prop, get, set) {
    Object.defineProperty(target, prop, {
        configurable: true,
        enumerable: true,
        get,
        set,
    });
}

function _defineRO(target, prop, get) {
    Object.defineProperty(target, prop, {
        configurable: true,
        enumerable: true,
        get,
    });
}

export function installGlobalsBridge(target = (typeof window !== 'undefined' ? window : globalThis)) {
    if (!target) return target;
    if (_bridgeInstalled && target === (typeof window !== 'undefined' ? window : globalThis)) {
        return target;
    }

    // ── Category A: Read-Write Live State Properties (35 defineProperty + 4 plain boot flags) ──
    const stateRwKeys = [
        'projects',
        'projectGroups',
        'activeProjectId',
        'items',
        'cameraOffset',
        'clipboard',
        'currentTool',
        'activeGizmo',
        'accentColor',
        'canvasBackgroundColor',
        'gridColor',
        'showGrid',
        'snapToGrid',
        'showDropShadow',
        'showNotifications',
        'gridSize',
        'gridOpacity',
        'globalImageCache',
        'globalVideoCache',
        'globalFileCache',
        '_webpBlobCache',
        'sharedWorkers',
        'moodpromptFilterPlatform',
        'moodpromptSearchQuery',
        'ganttContextTarget',
        'hoveredTextList',
        'lastTap',
        'currentlyEditingText',
        'genMetaQuery',
        'isMovingItems',
        'isRearrangingList',
        'isTransforming',
        'freeScaleMode',
        'rotateSnap15',
        'activeSnapGuides',
        'axisLockActive',
        'editingCropItem',
        'activeStrokeWidth',
        '_cameraAnim',
        '_cameraInertia',
    ];
    for (const key of stateRwKeys) {
        _defineRW(
            target,
            key,
            () => state[key],
            (val) => { state[key] = val; }
        );
    }

    // RW properties with mandatory setter side effects
    _defineRW(
        target,
        'selectedItems',
        () => state.selectedItems,
        (val) => {
            state.selectedItems = val;
            callHook('updateSelectionToolbar');
        }
    );
    _defineRW(
        target,
        'cameraZoom',
        () => state.cameraZoom,
        (val) => {
            state.cameraZoom = val;
            callHook('syncCanvasChrome');
        }
    );

    // Live historyStack / historyIndex backed by HistoryManager active board scope
    _defineRW(target, 'historyStack', __getHistoryStack, __setHistoryStack);
    _defineRW(target, 'historyIndex', __getHistoryIndex, __setHistoryIndex);

    // Live autoSaveTimeout owned by storage.js
    _defineRW(target, 'autoSaveTimeout', __getAutoSaveTimeout, __setAutoSaveTimeout);

    // Plain writable boot flags
    if (target.__moodinfiniteBootReady === undefined) target.__moodinfiniteBootReady = false;
    if (target.__moodShareViewerMode === undefined) target.__moodShareViewerMode = false;
    if (target.__pendingShareId === undefined) target.__pendingShareId = null;
    if (target.__moodGameLoopStarted === undefined) target.__moodGameLoopStarted = false;

    // ── Category B: 7 Read-Only State / Constants / DOM Refs ──
    const moodinfiniteApi = {
        get projects() { return state.projects; },
        get activeProjectId() { return state.activeProjectId; },
        get globalImageCache() { return state.globalImageCache; },
        get globalFileCache() { return state.globalFileCache; },
        serializeItems,
        loadFileFromObject,
        showToast,
    };
    _defineRO(target, '__moodinfinite', () => moodinfiniteApi);
    _defineRO(target, 'canvas', () => dom.canvas || state.canvas);
    _defineRO(target, 'ctx', () => dom.ctx || state.ctx);
    _defineRO(target, 'colorPalettes', () => colorPalettes);
    _defineRO(target, 'DRAG_SCRATCH_KEYS', () => DRAG_SCRATCH_KEYS);
    _defineRO(target, 'helpModalOverlay', () => dom.helpModalOverlay);
    _defineRO(target, 'MIN_ZOOM', () => MIN_ZOOM);

    // ── Category C: Spy-Wrappable / Reassignable Functions ──
    _defineRW(target, 'getItemBoundingBox', __getGetItemBoundingBox, __setGetItemBoundingBox);
    _defineRW(target, 'drawBoxItem', __getDrawBoxItem, __setDrawBoxItem);
    _defineRW(target, 'scheduleAutoSave', __getScheduleAutoSave, __setScheduleAutoSave);
    _defineRW(target, 'switchTab', __getSwitchTab, __setSwitchTab);
    _defineRW(target, 'reloadCurrentProjectFromBlob', __getReloadCurrentProjectFromBlob, __setReloadCurrentProjectFromBlob);
    _defineRW(target, 'syncCanvasMinimap', __getSyncCanvasMinimap, __setSyncCanvasMinimap);
    _defineRW(target, 'updateToolbarPosition', __getUpdateToolbarPosition, __setUpdateToolbarPosition);

    // ── Category D: Standard Bridged Functions & Namespaces ──
    Object.assign(target, {
        // Infrastructure Namespaces
        MoodI18n,
        MoodModals,
        MoodStorage,
        HistoryManager,
        _packImageEntryForZip: packImageEntryForZip,

        // color-utils.js (8)
        generatePalette,
        getContrastTextColor,
        getDarkMineralInk,
        hexToCmyk,
        hexToHsl,
        hexToRgb,
        hslToHex,
        paletteFromImage,

        // state.js
        _isSafeImportedImageRef,
        _isSafeImageRenderSrc,
        isItemHidden,
        _resolveGanttLinkDisplay,
        ganttAddDays,
        ganttAddMonths,
        ganttFormatDate,
        ganttParseDate,
        ganttToday,
        genMetaFilterState,
        getSharedWorkers,
        isShareReadOnly,

        // ui-modals.js (2)
        showAndPositionMenu,
        showToast,

        // storage.js
        _stripSyncMetadata,
        captureVideoFrameCache,
        configureVideoElement,
        ensureVideoSrc,
        getMediaBlob,
        getFileBlob,
        getFileMeta,
        getFileObjectUrl,
        registerFileBlob,
        registerImageBlob,
        resolveImageDataUrl,
        historyReplacer,
        markMediaCacheDirty,
        markMetaDirty,
        pauseAndReleaseVideos,
        pauseVideosInList,
        pruneUnusedMediaCaches,
        releaseVideoSrc,
        restoreImages,
        saveSettings,
        saveToBrowser,
        serializeItems,
        storageReplacer,

        // history.js (5)
        loadStateFromHistory,
        redoLastAction,
        saveStateForUndo,
        undoLastAction,
        updateUndoRedoButtonState,

        // projects.js
        ProjectContext,
        nextProjectId,
        nextProjectGroupId,
        migrateWorkspaceIds,
        getProjectGroup,
        getProjectGroupForBoard,
        getBoardsInGroup,
        createProjectGroup,
        addBoardToProjectGroup,
        assignBoardToProjectGroup,
        renameProjectGroup,
        setProjectGroupColor,
        toggleProjectGroupCollapsed,
        ungroupProjectGroup,
        deleteProjectGroup,
        openNewProjectGroupDialog,
        openProjectSettingsDialog,
        createNewProject,
        duplicateProject,
        getDeduplicatedTabName,
        openAssetLibrary,
        rememberSharedWorker,
        renderTabs,
        renderMobileTabsPopup,
        updateScrollIndicators,
        updateTabName,

        // moodprompts.js (15)
        MoodpromptsManager,
        openMoodprompts,
        closeMoodprompts,
        toggleMoodprompts,
        undoMoodprompts,
        redoMoodprompts,
        openVariableManager,
        addCustomProvider,
        removeCustomProvider,
        sendToGenNode,
        sendToNote,
        sendToMoodflow,
        prepareAndPrintMoodprompts,
        renderLegacyMoodpromptShareViewer,
        renderMoodpromptView,

        // bundle.js
        buildProjectBundleBlob,
        exportProjectBundle,
        importProjectBundle,
        cloneSharedBoardToLocalWorkspace,
        loadFileAsNewTab,
        loadFileFromObject,
        loadProject,
        loadSharedProjectFromBlob,
        reloadProjectGroupFromBlob,
        saveProject,
        unpackMoodpromptsBlob,

        // canvas-core.js
        _getItemSelectionFrame,
        _measureTextNoteLayout,
        addItemToLayeredItems,
        animateCameraTo,
        bringSelectedToFront,
        buildConnectorRoute,
        centerView,
        createSimpleConnector,
        fitAllToView,
        focusOnSelection,
        getArrowCurveGeometry,
        getCanvasSettings,
        getGizmoAtPosition,
        getGizmoHandleAtPosition,
        getHoveredConnector,
        getItemAtPosition,
        getItemPorts,
        getTextListLayout,
        groupSelectedItems,
        isCanvasNavigating,
        markCanvasNavigating,
        normalizeTextNoteDimensions,
        panCanvasToWorldPoint,
        requestUpdate,
        requestOverlayUpdate,
        getCanvasViewSize,
        resetBoard,
        resetCanvasZoom,
        resizeCanvas,
        runVideoMaintenance,
        scheduleVideoMaintenance,
        screenToWorld,
        setZoomPreset,
        startCameraInertia,
        stopCameraMotion,
        syncActiveMoodboard,
        syncCanvasChrome,
        toggleMinimapCollapsed,
        ungroupSelectedItems,
        updateHScrollOverflowHints,
        updateMobileBottomToolbarHeight,
        updateUIColors,
        worldToScreen,
        applyBoardThemeColors,
        wcagContrast,
        mixHex,

        // freehand.js
        getStrokePathData,

        // snap-engine.js
        collectSnapTargets,
        computeMoveSnap,
        computeScaleSnap,

        // canvas-render.js
        draw,
        drawLaserOverlay,
        drawOverlay,
        drawTextItem,
        getVideoPlayButtonRadius,
        isVideoPlayButtonHit,
        isVideoShowingPlayOverlay,

        // gen-meta-ui.js (7)
        clearGenMetaSearch,
        closeGenMetaPanel,
        closeGenShareDialog,
        moodboardHasImageCard,
        openGenMetaPanel,
        openGenShareDialog,
        syncGenMetaSearchVisibility,

        // moodflow.js (13)
        addStoryflowFrames,
        buildMoodflowSheetHtml,
        buildStoryflowPdf,
        closeLightbox,
        closeStoryLightbox,
        exportMoodflowAsSheet,
        openStoryLightbox,
        renderStoryflowView,
        saveStoryflowAsPdf,
        showStoryflowFullscreenFrame,
        stopStoryflowAnimatic,
        stopStoryflowFullscreen,
        syncStoryflowToMoodgantt,
        toggleStoryflowScript,

        // moodgantt.js
        computeGanttCriticalPath,
        exportGanttAsCsv,
        exportGanttAsIcal,
        exportGanttAsPdf,
        exportGanttAsPng,
        ganttAddGroup,
        ganttAddTask,
        ganttCleanOrphanDependencies,
        ganttGetColumns,
        ganttJumpToToday,
        ganttOpenDetail,
        getGanttDescendants,
        getTaskDependencies,
        jumpToGanttTask,
        renderGanttView,
        renderSharedWorkersList,

        // search-palette.js
        CommandPalette,
        openCommandPalette,
        toggleCommandPalette,

        // canvas-export.js (6)
        copySelectionToClipboard,
        copyToClipboard,
        exportBoardAsSvg,
        exportSelectionAsPng,
        prepareAndPrint,
        saveAsPng,

        // layers-frames.js
        LayersFramesManager,

        // Canvas Studio Suite namespaces
        MoodImageFx,
        MoodLocalBgRemove,
        MoodAutoLayout,
        MoodFontStudio,
        MoodDesignTokens,
        MoodFolderSync,

        // canvas-interact.js
        __getHoveredItem,
        _closeAllToolGroupFlyouts,
        applyImageCrop,
        applyTextListBulkAction,
        cancelImageCrop,
        cancelNoteEditing,
        copyItems,
        deleteItem,
        deleteSelectedItems,
        duplicateItems,
        editText,
        extractVideoFrame,
        finishEditingText,
        getCheckboxHitIndex,
        getGridCellScreenMetrics,
        getHandleHitIndex,
        getSelectedVideoItem,
        loadFilesIntoGridCells,
        onContextMenu,
        onDoubleClick,
        openComfySettings,
        openImageCropMode,
        pasteItems,
        pauseVideoItem,
        playVideoItem,
        positionToolGroupFlyout,
        processFiles,
        rejoinConnectorsAround,
        resetImageCrop,
        setActiveGizmo,
        setCurrentTool,
        shouldSuppressMiddleClickPaste,
        showLinkInputModal,
        startMovingGenNode,
        stepVideoFrame,
        syncCropToolbarPosition,
        syncTextListProperty,
        syncVideoToolbarPlayback,
        toggleVideoPlayPause,
        updateNoteDimensions,
        updateSelectionToolbar,
        updateTextListDimensions,
        validateAndNormalizeLinkUrl,
    });

    if (typeof window !== 'undefined' && target === window) {
        _bridgeInstalled = true;
    }
    return target;
}
