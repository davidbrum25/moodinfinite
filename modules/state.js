// Layer 1 (Rank R10): Central Mutable State, DOM Refs, Hook Registry & Pure State Queries (0 Imports)

export const MAX_ZOOM = 5;
export const MIN_ZOOM = 0.1;
export const SCROLL_SENSITIVITY = 0.0005;
export const HISTORY_LIMIT = 50;

export const defaultCanvasBg = '#121110';
export const defaultAccent = '#D4A359';
export const defaultGridColor = '#F4F1EA';

export const COLORABLE_ITEM_TYPES = [
    'box',
    'circle',
    'text',
    'measure',
    'comment',
    'link',
    'textList',
    'connector',
    'arrow',
    'stroke',
    'counter',
    'frame',
    'portal',
    'table',
    'pdf',
    'audio',
];

export const CANVAS_TEMPLATES = [
    { id: 'moodboard', label: 'Moodboard', icon: 'lucide:layout-dashboard' },
    { id: 'flowchart', label: 'Flowchart', icon: 'lucide:git-branch' },
    { id: 'image-grid', label: 'Image grid', icon: 'lucide:layout-grid' },
    { id: 'mindmap', label: 'Mind map', icon: 'lucide:network' },
    { id: 'creative-brief', label: 'Creative brief', icon: 'lucide:file-text' },
    { id: 'kanban', label: 'Kanban', icon: 'lucide:columns-3' },
    { id: 'color-palette', label: 'Color palette', icon: 'lucide:swatch-book' },
];

export const PROJECT_GROUP_COLORS = Object.freeze([
    Object.freeze({ key: 'amber',   label: 'Amber',   hex: '#D4A359' }),
    Object.freeze({ key: 'cobalt',  label: 'Cobalt',  hex: '#2589BD' }),
    Object.freeze({ key: 'coral',   label: 'Coral',   hex: '#E06C75' }),
    Object.freeze({ key: 'emerald', label: 'Emerald', hex: '#3FB978' }),
    Object.freeze({ key: 'violet',  label: 'Violet',  hex: '#9B7EDE' }),
    Object.freeze({ key: 'teal',    label: 'Teal',    hex: '#2EB8AC' }),
    Object.freeze({ key: 'rose',    label: 'Rose',    hex: '#E67EB3' }),
    Object.freeze({ key: 'slate',   label: 'Slate',   hex: '#94A3B8' }),
]);

export function getProjectGroupColorHex(colorKeyOrHex) {
    const raw = String(colorKeyOrHex || '').trim();
    if (!raw) return '#D4A359';
    const byKey = PROJECT_GROUP_COLORS.find((c) => c.key === raw.toLowerCase());
    if (byKey) return byKey.hex;
    if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(raw)) return raw;
    return '#D4A359';
}

export function normalizeProjectGroup(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const now = Date.now();
    const id = (typeof src.id === 'string' && src.id.trim())
        ? src.id.trim()
        : ('pg_' + (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${now}_${Math.random().toString(36).slice(2, 8)}`));
    const rawColor = (typeof src.color === 'string' && src.color.trim()) ? src.color.trim() : 'amber';
    const colorEntry = PROJECT_GROUP_COLORS.find((c) => c.key === rawColor.toLowerCase() || c.hex.toLowerCase() === rawColor.toLowerCase());
    const color = colorEntry ? colorEntry.key : (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(rawColor) ? rawColor : 'amber');
    const sharedVariables = {};
    if (src.sharedVariables && typeof src.sharedVariables === 'object' && !Array.isArray(src.sharedVariables)) {
        Object.entries(src.sharedVariables).forEach(([k, v]) => {
            const cleanKey = String(k || '').trim();
            if (cleanKey && cleanKey !== '__proto__' && cleanKey !== 'constructor' && cleanKey !== 'prototype') {
                sharedVariables[cleanKey] = v == null ? '' : String(v);
            }
        });
    }
    const seenWorkers = new Set();
    const sharedWorkers = [];
    if (Array.isArray(src.sharedWorkers)) {
        src.sharedWorkers.forEach((w) => {
            const clean = String(w || '').trim();
            const low = clean.toLowerCase();
            if (!clean || seenWorkers.has(low)) return;
            seenWorkers.add(low);
            sharedWorkers.push(clean);
        });
    }
    const out = {
        id,
        name: (typeof src.name === 'string' && src.name.trim()) ? src.name.trim() : 'Project 1',
        color,
        collapsed: Boolean(src.collapsed),
        sharedVariables,
        sharedWorkers,
        sharedNotes: src.sharedNotes == null ? '' : String(src.sharedNotes),
        createdAt: (typeof src.createdAt === 'number' && Number.isFinite(src.createdAt)) ? src.createdAt : now,
        updatedAt: (typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt)) ? src.updatedAt : now,
    };
    if (typeof src._cloudBundleFileId === 'string' && src._cloudBundleFileId) out._cloudBundleFileId = src._cloudBundleFileId;
    if (typeof src._cloudBundleFileName === 'string' && src._cloudBundleFileName) out._cloudBundleFileName = src._cloudBundleFileName;
    if (typeof src._cloudBundleModifiedTime === 'string' && src._cloudBundleModifiedTime) out._cloudBundleModifiedTime = src._cloudBundleModifiedTime;
    if (src._cloudBundleVersion != null) out._cloudBundleVersion = src._cloudBundleVersion;
    if (typeof src._cloudBundleSaved === 'number' && Number.isFinite(src._cloudBundleSaved)) out._cloudBundleSaved = src._cloudBundleSaved;
    if (typeof src._shareBundleId === 'string' && src._shareBundleId) out._shareBundleId = src._shareBundleId;
    if (typeof src._bundleDirty === 'boolean') out._bundleDirty = src._bundleDirty;
    return out;
}

export function createDefaultMoodpromptsStore() {
    return {
        schemaVersion: 2,
        updatedAt: 0,
        prompts: [],
        variables: {},
        variableMeta: {},
        customProviders: [],
        deletedPrompts: {},
        deletedCustomProviders: {},
        uiState: {
            desktopOpen: false,
            panelWidth: 400,
            filterPlatform: 'all',
            filterTag: 'all',
            projectScope: 'all',
            searchQuery: '',
            showPreview: false,
        },
    };
}

function _normalizeTimestampTombstoneMap(rawMap, maxEntries) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
    const entries = [];
    for (const [rawKey, rawTs] of Object.entries(rawMap)) {
        const key = String(rawKey || '').trim();
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const ts = Number(rawTs);
        if (Number.isFinite(ts) && ts > 0) {
            entries.push([key, Math.round(ts)]);
        }
    }
    if (entries.length > maxEntries) {
        entries.sort((a, b) => b[1] - a[1]);
        entries.length = maxEntries;
    }
    const out = {};
    for (const [key, ts] of entries) {
        out[key] = ts;
    }
    return out;
}

function _normalizeVariableMetaMap(rawMeta, variablesObj) {
    if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) return {};
    const out = {};
    for (const [rawKey, entry] of Object.entries(rawMeta)) {
        const key = String(rawKey || '').trim();
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (!entry || typeof entry !== 'object') continue;
        const rawTs = Number(entry.updatedAt);
        const updatedAt = (Number.isFinite(rawTs) && rawTs > 0) ? Math.round(rawTs) : 0;
        const deleted = Boolean(entry.deleted);
        const isPresent = Boolean(variablesObj && Object.prototype.hasOwnProperty.call(variablesObj, key));
        if (updatedAt > 0 || deleted || isPresent) {
            out[key] = deleted ? { updatedAt, deleted: true } : { updatedAt };
        }
    }
    return out;
}

export function normalizeMoodpromptsStore(raw) {
    const def = createDefaultMoodpromptsStore();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return def;
    }
    const rawUi = (raw.uiState && typeof raw.uiState === 'object' && !Array.isArray(raw.uiState))
        ? raw.uiState
        : {};
    const parsedWidth = Number(rawUi.panelWidth);
    const panelWidth = (Number.isFinite(parsedWidth) && parsedWidth >= 240 && parsedWidth <= 1000)
        ? Math.round(parsedWidth)
        : def.uiState.panelWidth;
    const rawUpdatedAt = Number(raw.updatedAt);
    const variables = (raw.variables && typeof raw.variables === 'object' && !Array.isArray(raw.variables))
        ? { ...raw.variables }
        : {};
    const out = {
        schemaVersion: 2,
        updatedAt: (Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0) ? rawUpdatedAt : 0,
        prompts: Array.isArray(raw.prompts)
            ? raw.prompts.filter((p) => p && typeof p === 'object')
            : [],
        variables,
        variableMeta: _normalizeVariableMetaMap(raw.variableMeta, variables),
        customProviders: Array.isArray(raw.customProviders)
            ? raw.customProviders.filter((cp) => cp && typeof cp === 'object')
            : [],
        deletedPrompts: _normalizeTimestampTombstoneMap(raw.deletedPrompts, 500),
        deletedCustomProviders: _normalizeTimestampTombstoneMap(raw.deletedCustomProviders, 200),
        uiState: {
            desktopOpen: Boolean(rawUi.desktopOpen),
            panelWidth,
            filterPlatform: (typeof rawUi.filterPlatform === 'string' && rawUi.filterPlatform) ? rawUi.filterPlatform : 'all',
            filterTag: (typeof rawUi.filterTag === 'string' && rawUi.filterTag) ? rawUi.filterTag : 'all',
            projectScope: rawUi.projectScope === 'project' ? 'project' : 'all',
            searchQuery: typeof rawUi.searchQuery === 'string' ? rawUi.searchQuery : '',
            showPreview: Boolean(rawUi.showPreview),
        },
    };
    if (typeof raw._cloudFileId === 'string' && raw._cloudFileId) out._cloudFileId = raw._cloudFileId;
    if (typeof raw._cloudModifiedTime === 'string' && raw._cloudModifiedTime) out._cloudModifiedTime = raw._cloudModifiedTime;
    if (raw._cloudVersion != null) out._cloudVersion = raw._cloudVersion;
    if (typeof raw._cloudFileName === 'string' && raw._cloudFileName) out._cloudFileName = raw._cloudFileName;
    if (typeof raw._cloudSaved === 'boolean') out._cloudSaved = raw._cloudSaved;
    if (typeof raw._cloudSynced === 'boolean') out._cloudSynced = raw._cloudSynced;
    if (Number.isFinite(Number(raw._cloudSavedAt)) && Number(raw._cloudSavedAt) > 0) {
        out._cloudSavedAt = Number(raw._cloudSavedAt);
    }
    if (typeof raw._cloudAccountEmail === 'string' && raw._cloudAccountEmail.trim()) {
        out._cloudAccountEmail = raw._cloudAccountEmail.trim().toLowerCase();
    }
    if (typeof raw._cloudDirty === 'boolean') out._cloudDirty = raw._cloudDirty;
    return out;
}

export const state = {
    projects: [],
    activeProjectId: null,
    storyflowAnimaticTimer: 0,
    storyflowFullscreenTimer: 0,
    storyflowSelectedFrameId: null,
    projectPendingClose: null,
    moodpromptFilterPlatform: 'all',
    moodpromptSearchQuery: '',
    moodpromptsReturnFocus: null,

    cameraOffset: { x: 0, y: 0 },
    cameraZoom: 1,
    items: [],
    selectedItems: [],

    genMetaQuery: '',
    genMetaField: 'all',
    genMetaPanelItemId: null,
    genMetaReturnFocus: null,
    genShareReturnFocus: null,

    globalImageCache: {},
    globalVideoCache: {},
    globalFileCache: {},
    _webpBlobCache: {},

    portalTrail: [],
    shareComments: [],
    activeCommentPinId: null,
    showOwnerShareComments: false,
    customFonts: [],

    clipboard: [],
    internalClipboardTimestamp: 0,
    isDragging: false,
    dragStart: { x: 0, y: 0 },
    isRearrangingList: false,
    rearrangingListObj: null,
    rearrangingItemIndex: -1,
    isMovingItems: false,
    moveStart: { x: 0, y: 0 },

    currentTool: null,
    isDrawing: false,
    isLaserDrawing: false,
    _pickingForElement: null,

    defaultCanvasBg,
    defaultAccent,
    defaultGridColor,
    canvasBackgroundColor: defaultCanvasBg,
    accentColor: defaultAccent,
    gridColor: defaultGridColor,

    isConnectionMode: false,
    connectionSourceItem: null,
    activeGizmo: null,
    isTransforming: false,
    isTransformingArrow: false,
    transformingHandle: null,
    transformStart: { x: 0, y: 0 },
    originalItemState: null,
    hoveredGizmo: null,
    hoveredGizmoHandle: null,
    transformingGizmo: null,
    transformTelemetry: null,
    freeScaleMode: false,
    rotateSnap15: false,
    lastInputWasTouch: false,
    hoveredArrowHandle: null,
    isSelectingBox: false,
    selectionBox: { startX: 0, startY: 0, endX: 0, endY: 0 },
    currentlyEditingText: null,
    hoveredItem: null,
    hoveredGridCell: null,
    dragOverGridCell: null,
    pendingGridCellTarget: null,
    isPointerOnGridOverlay: false,
    isTouchGridCellActive: false,
    touchGridTapCandidate: null,
    touchMoveStartScreen: null,
    hoveredFlowNode: null,
    isPointerOnFlowOverlay: false,
    hoveredTextList: null,
    hoveredListControl: null,
    isPointerOnTextListOverlay: false,
    activeQuickAddList: null,
    activeQuickAddMode: 'item',
    activeInlineListEdit: null,
    isDraggingConnector: false,
    tempConnector: null,
    hoveredPort: null,
    hoveredConnector: null,

    showGrid: true,
    snapToGrid: true,
    showDropShadow: true,
    showNotifications: true,
    minimapCollapsed: false,
    gridSize: 50,
    gridOpacity: 0.05,
    currentProjectName: 'moodinfinite',
    needsUpdate: true,
    needsSceneUpdate: true,
    needsOverlayUpdate: true,
    chromeDirty: true,
    rafId: 0,
    pointerHeld: false,
    isSpacePressed: false,
    presentedDrawTimer: 0,
    lastPresentedDrawAt: 0,
    canvasCssWidth: 0,
    canvasCssHeight: 0,
    canvasDpr: 1,
    _activeOverlayItems: null,
    _graphMutationSeq: 0,
    lastCanvasNavAt: 0,
    videoMaintenanceTimer: 0,
    videoSpinnerTimer: 0,
    isScrubbingVideoSlider: false,
    wasPlayingBeforeScrub: false,
    hoveredVideoPlayBtn: null,
    activeSnapGuides: [],
    axisLockActive: null,
    editingCropItem: null,
    isCroppingEdge: false,
    croppingHandle: null,
    hoveredCropHandle: null,
    activeStrokeWidth: 6,
    _cameraAnim: null,
    _cameraInertia: null,
    _wheelZoomTarget: null,

    sharedWorkers: [],
    projectGroups: [],
    _sharedBundleMeta: null,
    _sharedBundleMoodprompts: null,
    moodpromptsStore: createDefaultMoodpromptsStore(),
    lastTap: 0,
    ganttContextTarget: null,
    _activeConfirmCallback: null,

    canvas: null,
    ctx: null,
};

export const dom = {
    tabsBar: null,
    tabsList: null,
    addMoodinfiniteTabBtn: null,
    addStoryflowTabBtn: null,
    addProjectGroupBtn: null,
    commandPaletteBtn: null,
    commandPaletteDialog: null,
    projectGroupContextMenu: null,
    projectSettingsDialog: null,
    newProjectGroupDialog: null,
    openGanttLinkBtn: null,
    storyflowSendGanttBtn: null,
    moodinfiniteContainer: null,
    storyflowContainer: null,
    promptImageInput: null,
    moodpromptsToggleBtn: null,
    moodpromptsToggleCount: null,
    moodpromptsPanel: null,
    moodpromptsBackdrop: null,
    shareLegacyMoodpromptViewer: null,
    mobileTabsBtn: null,
    mobileTabsPopup: null,
    assetLibraryOverlay: null,
    assetLibraryGrid: null,
    assetLibraryEmpty: null,
    assetLibraryEmptyText: null,
    assetLibraryEmptyReset: null,
    closeAssetLibraryBtn: null,
    assetLibraryFilter: null,
    assetLibraryCount: null,
    assetLibrarySearch: null,
    assetLibrarySearchClear: null,
    assetLibrarySort: null,
    assetLibrarySourceFilters: null,
    assetLibraryOrientFilters: null,
    assetLibraryFitBtn: null,
    assetLibraryResetBtn: null,
    closeBoardModalOverlay: null,
    cancelCloseBtn: null,
    confirmCloseBtn: null,
    leftScrollIndicator: null,
    rightScrollIndicator: null,

    canvas: null,
    ctx: null,
    imageInput: null,
    videoInput: null,
    projectInput: null,
    addImageBtn: null,
    addVideoBtn: null,
    videoPlayAllBtn: null,
    videoPauseAllBtn: null,
    videoToolsContainer: null,
    videoPrevFrameBtn: null,
    videoPlayPauseBtn: null,
    videoNextFrameBtn: null,
    videoSeekSlider: null,
    videoTimeDisplay: null,
    videoMuteBtn: null,
    videoExtractFrameBtn: null,
    imageCaptionContainer: null,
    imageCaptionInput: null,
    frameTitleContainer: null,
    frameTitleInput: null,
    addTextBtn: null,
    addCommentBtn: null,
    addArrowBtn: null,
    addBoxBtn: null,
    addCircleBtn: null,
    addMeasureBtn: null,
    addGridBtn: null,
    addTextListBtn: null,
    addCounterBtn: null,
    drawBtn: null,
    alignBtn: null,
    contextMenu: null,
    tabContextMenu: null,
    sfContextMenu: null,
    ganttContextMenu: null,
    showGridToggle: null,
    snapGridToggle: null,
    dropShadowToggle: null,
    showNotificationsToggle: null,
    gridSizeSlider: null,
    gridSizeValue: null,
    gridOpacitySlider: null,
    gridOpacityValue: null,
    deleteItemBtn: null,
    savePngBtn: null,
    printBtn: null,
    saveProjectBtn: null,
    loadProjectBtn: null,
    bgColorPicker: null,
    accentColorPicker: null,
    gridColorPicker: null,
    toolbarAccentColorPicker: null,
    textEditor: null,
    itemColorToolContainer: null,
    itemColorPicker: null,
    selectionToolbar: null,
    toggleBoxStyleBtn: null,
    scaleBtn: null,
    rotateBtn: null,
    resetTransformBtn: null,
    flipHorizontalBtn: null,
    flipVerticalBtn: null,
    pinBtn: null,
    duplicateSelectionBtn: null,
    copySelectionClipboardBtn: null,
    contextCopySelectionBtn: null,
    exportSelectionPngBtn: null,
    contextExportSelectionBtn: null,
    deleteSelectionBtn: null,
    bringFrontBtn: null,
    sendBackBtn: null,
    confirmationModalOverlay: null,
    confirmNewBtn: null,
    cancelNewBtn: null,
    opacitySliderContainer: null,
    opacitySeparator: null,
    itemOpacitySlider: null,
    itemOpacityValue: null,
    paletteBtn: null,
    palettePanel: null,
    newBoardPanel: null,
    eyedropperBtn: null,
    groupBtn: null,
    groupOrderedBtn: null,
    connectBtn: null,
    ungroupBtn: null,
    textToolsContainer: null,
    iconToolsContainer: null,
    commentIconBtn: null,
    iconPickerPanel: null,
    gridToolsContainer: null,
    measureToolsContainer: null,
    gridRowsInput: null,
    gridColsInput: null,
    measureUnitSelect: null,
    fontFamilySelect: null,
    textAlignLeftBtn: null,
    textAlignCenterBtn: null,
    textAlignRightBtn: null,
    textStyleBoldBtn: null,
    textStyleItalicBtn: null,
    openHelpBtn: null,
    helpModalOverlay: null,
    closeHelpBtn: null,
    selectToolBtn: null,
    downloadImageBtn: null,
    contextConnectBtn: null,
    downloadSeparator: null,
    addLinkBtn: null,
    inputModalOverlay: null,
    inputModalTitle: null,
    linkUrlInput: null,
    linkTitleInput: null,
    cancelInputBtn: null,
    confirmInputBtn: null,
    linkToolsContainer: null,
    editLinkBtn: null,
    openLinkBtn: null,
    mobileContextBtn: null,
    noteEditorOverlay: null,
    noteTitleInput: null,
    noteBodyInput: null,
    cancelNoteBtn: null,
    confirmNoteBtn: null,
    noteFmtBtns: null,
    noteBgColorInput: null,
    noteBgColorWrapper: null,
    centerSelectedBtn: null,
    gridCellOverlay: null,
    gridCellImageInput: null,
    flowNodeOverlay: null,
    textlistOverlay: null,
    textlistAddTitleBtn: null,
    textlistTitleForm: null,
    textlistTitleInput: null,
    textlistAddBtn: null,
    textlistQuickAddForm: null,
    textlistQuickAddInput: null,
    textlistInlineEditForm: null,
    textlistInlineEditInput: null,
    textlistToolsContainer: null,
    connectorToolsContainer: null,
    connectorLabelInput: null,
    connectorArrowBtn: null,
    boxShapeContainer: null,
    addFrameBtn: null,
    layersToggleBtn: null,
    layersPanel: null,
    presentationModeBtn: null,
    exportSvgBtn: null,
    exportFramePngBtn: null,
    exportFrameSvgBtn: null,
    cropImageBtn: null,
    cropOverlay: null,
    imageCropToolbar: null,
    cropZoomSlider: null,
    cropZoomValue: null,
    cropResetBtn: null,
    cropApplyBtn: null,
    cropCancelBtn: null,
    strokeToolsContainer: null,
    overlayCanvas: null,
    overlayCtx: null,
    laserCanvas: null,
    laserCtx: null,
    worldDom: null,
    worldCamera: null,
    videoLayer: null,
};

export function initDomRefs() {
    if (typeof document === 'undefined') return dom;
    const byId = (id) => document.getElementById(id);

    dom.tabsBar = byId('tabs-bar');
    dom.tabsList = byId('tabs-list');
    dom.addMoodinfiniteTabBtn = byId('add-moodinfinite-tab-btn');
    dom.addStoryflowTabBtn = byId('add-storyflow-tab-btn');
    dom.addProjectGroupBtn = byId('add-project-group-btn');
    dom.commandPaletteBtn = byId('command-palette-btn');
    dom.commandPaletteDialog = byId('command-palette-dialog');
    dom.projectGroupContextMenu = byId('project-group-context-menu');
    dom.projectSettingsDialog = byId('project-settings-dialog');
    dom.newProjectGroupDialog = byId('new-project-group-dialog');
    dom.openGanttLinkBtn = byId('open-gantt-link-btn');
    dom.storyflowSendGanttBtn = byId('storyflow-send-gantt-btn');
    dom.moodinfiniteContainer = byId('moodinfinite-container');
    dom.storyflowContainer = byId('storyflow-container');
    dom.promptImageInput = byId('prompt-image-input');
    dom.moodpromptsToggleBtn = byId('moodprompts-toggle-btn');
    dom.moodpromptsToggleCount = byId('moodprompts-toggle-count')
        || (dom.moodpromptsToggleBtn ? dom.moodpromptsToggleBtn.querySelector('.moodprompts-toggle-count') : null);
    dom.moodpromptsPanel = byId('moodprompts-panel');
    dom.moodpromptsBackdrop = byId('moodprompts-backdrop');
    dom.shareLegacyMoodpromptViewer = byId('share-legacy-moodprompt-viewer');
    dom.mobileTabsBtn = byId('mobile-tabs-btn');
    dom.mobileTabsPopup = byId('mobile-tabs-popup');
    dom.assetLibraryOverlay = byId('asset-library-overlay');
    dom.assetLibraryGrid = byId('asset-library-grid');
    dom.assetLibraryEmpty = byId('asset-library-empty');
    dom.assetLibraryEmptyText = byId('asset-library-empty-text');
    dom.assetLibraryEmptyReset = byId('asset-library-empty-reset');
    dom.closeAssetLibraryBtn = byId('close-asset-library-btn');
    dom.assetLibraryFilter = byId('asset-library-filter');
    dom.assetLibraryCount = byId('asset-library-count');
    dom.assetLibrarySearch = byId('asset-library-search');
    dom.assetLibrarySearchClear = byId('asset-library-search-clear');
    dom.assetLibrarySort = byId('asset-library-sort');
    dom.assetLibrarySourceFilters = byId('asset-library-source-filters');
    dom.assetLibraryOrientFilters = byId('asset-library-orient-filters');
    dom.assetLibraryFitBtn = byId('asset-library-fit-btn');
    dom.assetLibraryResetBtn = byId('asset-library-reset-btn');
    dom.closeBoardModalOverlay = byId('close-board-modal-overlay');
    dom.cancelCloseBtn = byId('cancel-close-btn');
    dom.confirmCloseBtn = byId('confirm-close-btn');
    dom.leftScrollIndicator = byId('scroll-left-indicator') || document.querySelector('.tabs-list-container .scroll-indicator.left');
    dom.rightScrollIndicator = byId('scroll-right-indicator') || document.querySelector('.tabs-list-container .scroll-indicator.right');

    dom.canvas = byId('moodboard-canvas');
    dom.ctx = dom.canvas && typeof dom.canvas.getContext === 'function' ? dom.canvas.getContext('2d') : null;
    dom.overlayCanvas = byId('moodboard-overlay-canvas');
    dom.overlayCtx = dom.overlayCanvas && typeof dom.overlayCanvas.getContext === 'function' ? dom.overlayCanvas.getContext('2d') : null;
    dom.worldDom = byId('canvas-world-dom');
    dom.worldCamera = byId('canvas-world-camera');
    dom.videoLayer = byId('canvas-video-layer');
    state.canvas = dom.canvas;
    state.ctx = dom.ctx;

    dom.imageInput = byId('image-input');
    dom.videoInput = byId('video-input');
    dom.projectInput = byId('project-input');
    dom.addImageBtn = byId('add-image-btn');
    dom.addVideoBtn = byId('add-video-btn');
    dom.videoPlayAllBtn = byId('video-play-all-btn');
    dom.videoPauseAllBtn = byId('video-pause-all-btn');
    dom.videoToolsContainer = byId('video-tools-container');
    dom.videoPrevFrameBtn = byId('video-prev-frame-btn');
    dom.videoPlayPauseBtn = byId('video-play-pause-btn');
    dom.videoNextFrameBtn = byId('video-next-frame-btn');
    dom.videoSeekSlider = byId('video-seek-slider');
    dom.videoTimeDisplay = byId('video-time-display');
    dom.videoMuteBtn = byId('video-mute-btn');
    dom.videoExtractFrameBtn = byId('video-extract-frame-btn');
    dom.imageCaptionContainer = byId('image-caption-container');
    dom.imageCaptionInput = byId('image-caption-input');
    dom.frameTitleContainer = byId('frame-title-container');
    dom.frameTitleInput = byId('frame-title-input');
    dom.addTextBtn = byId('add-text-btn');
    dom.addCommentBtn = byId('add-comment-btn');
    dom.addArrowBtn = byId('add-arrow-btn');
    dom.addBoxBtn = byId('add-box-btn');
    dom.addCircleBtn = byId('add-circle-btn');
    dom.addMeasureBtn = byId('add-measure-btn');
    dom.addGridBtn = byId('add-grid-btn');
    dom.addTextListBtn = byId('add-text-list-btn') || byId('add-textList-btn');
    dom.addCounterBtn = byId('add-counter-btn');
    dom.drawBtn = byId('draw-btn');
    dom.alignBtn = byId('align-btn');
    dom.contextMenu = byId('context-menu');
    dom.tabContextMenu = byId('tab-context-menu');
    dom.sfContextMenu = byId('storyflow-context-menu');
    dom.ganttContextMenu = byId('gantt-context-menu');
    dom.showGridToggle = byId('show-grid-toggle');
    dom.snapGridToggle = byId('snap-grid-toggle');
    dom.dropShadowToggle = byId('drop-shadow-toggle');
    dom.showNotificationsToggle = byId('show-notifications-toggle');
    dom.gridSizeSlider = byId('grid-size-slider');
    dom.gridSizeValue = byId('grid-size-value');
    dom.gridOpacitySlider = byId('grid-opacity-slider');
    dom.gridOpacityValue = byId('grid-opacity-value');
    dom.deleteItemBtn = byId('delete-item-btn');
    dom.savePngBtn = byId('save-png-btn');
    dom.printBtn = byId('print-btn');
    dom.saveProjectBtn = byId('save-project-btn');
    dom.loadProjectBtn = byId('load-project-btn');
    dom.bgColorPicker = byId('bg-color-picker');
    dom.accentColorPicker = byId('accent-color-picker');
    dom.gridColorPicker = byId('grid-color-picker');
    dom.toolbarAccentColorPicker = byId('toolbar-accent-color-picker');
    dom.textEditor = byId('text-editor');
    dom.itemColorToolContainer = byId('item-color-tool-container');
    dom.itemColorPicker = byId('item-color-picker');
    dom.selectionToolbar = byId('selection-toolbar');
    dom.toggleBoxStyleBtn = byId('toggle-box-style-btn');
    dom.scaleBtn = byId('scale-btn');
    dom.rotateBtn = byId('rotate-btn');
    dom.resetTransformBtn = byId('reset-transform-btn');
    dom.flipHorizontalBtn = byId('flip-horizontal-btn');
    dom.flipVerticalBtn = byId('flip-vertical-btn');
    dom.pinBtn = byId('pin-btn');
    dom.duplicateSelectionBtn = byId('duplicate-selection-btn');
    dom.copySelectionClipboardBtn = byId('copy-selection-clipboard-btn');
    dom.contextCopySelectionBtn = byId('context-copy-selection-btn');
    dom.exportSelectionPngBtn = byId('export-selection-png-btn');
    dom.contextExportSelectionBtn = byId('context-export-selection-btn');
    dom.deleteSelectionBtn = byId('delete-selection-btn');
    dom.bringFrontBtn = byId('bring-front-btn');
    dom.sendBackBtn = byId('send-back-btn');
    dom.confirmationModalOverlay = byId('confirmation-modal-overlay');
    dom.confirmNewBtn = byId('confirm-new-btn');
    dom.cancelNewBtn = byId('cancel-new-btn');
    dom.opacitySliderContainer = byId('opacity-slider-container');
    dom.opacitySeparator = byId('opacity-separator');
    dom.itemOpacitySlider = byId('item-opacity-slider');
    dom.itemOpacityValue = byId('item-opacity-value');
    dom.paletteBtn = byId('palette-btn');
    dom.palettePanel = byId('palette-panel');
    dom.newBoardPanel = byId('new-board-panel');
    dom.eyedropperBtn = byId('eyedropper-btn');
    dom.groupBtn = byId('group-btn');
    dom.groupOrderedBtn = byId('group-ordered-btn');
    dom.connectBtn = byId('connect-btn');
    dom.ungroupBtn = byId('ungroup-btn');
    dom.textToolsContainer = byId('text-tools-container');
    dom.iconToolsContainer = byId('icon-tools-container');
    dom.commentIconBtn = byId('comment-icon-btn');
    dom.iconPickerPanel = byId('icon-picker-panel');
    dom.gridToolsContainer = byId('grid-tools-container');
    dom.measureToolsContainer = byId('measure-tools-container');
    dom.gridRowsInput = byId('grid-rows-input');
    dom.gridColsInput = byId('grid-cols-input');
    dom.measureUnitSelect = byId('measure-unit-select');
    dom.fontFamilySelect = byId('font-family-select');
    dom.textAlignLeftBtn = byId('text-align-left-btn');
    dom.textAlignCenterBtn = byId('text-align-center-btn');
    dom.textAlignRightBtn = byId('text-align-right-btn');
    dom.textStyleBoldBtn = byId('text-style-bold-btn');
    dom.textStyleItalicBtn = byId('text-style-italic-btn');
    dom.openHelpBtn = byId('open-help-btn');
    dom.helpModalOverlay = byId('help-modal-overlay');
    dom.closeHelpBtn = byId('close-help-btn');
    dom.selectToolBtn = byId('select-tool-btn');
    dom.downloadImageBtn = byId('download-image-btn');
    dom.contextConnectBtn = byId('context-connect-btn');
    dom.downloadSeparator = byId('download-separator');
    dom.addLinkBtn = byId('add-link-btn');
    dom.inputModalOverlay = byId('input-modal-overlay');
    dom.inputModalTitle = byId('input-modal-title');
    dom.linkUrlInput = byId('link-url-input');
    dom.linkTitleInput = byId('link-title-input');
    dom.cancelInputBtn = byId('cancel-input-btn');
    dom.confirmInputBtn = byId('confirm-input-btn');
    dom.linkToolsContainer = byId('link-tools-container');
    dom.editLinkBtn = byId('edit-link-btn');
    dom.openLinkBtn = byId('open-link-btn');
    dom.mobileContextBtn = byId('mobile-context-btn');
    dom.noteEditorOverlay = byId('note-editor-overlay');
    dom.noteTitleInput = byId('note-title-input');
    dom.noteBodyInput = byId('note-body-input');
    dom.cancelNoteBtn = byId('cancel-note-btn');
    dom.confirmNoteBtn = byId('confirm-note-btn');
    dom.noteFmtBtns = document.querySelectorAll('.note-fmt-btn');
    dom.noteBgColorInput = byId('note-bg-color-input');
    dom.noteBgColorWrapper = byId('note-bg-color-wrapper');
    dom.centerSelectedBtn = byId('center-selected-btn');
    dom.gridCellOverlay = byId('grid-cell-overlay');
    dom.gridCellImageInput = byId('grid-cell-image-input');
    dom.flowNodeOverlay = byId('flow-node-overlay');
    dom.textlistOverlay = byId('textlist-overlay');
    dom.textlistAddTitleBtn = byId('textlist-add-title-btn');
    dom.textlistTitleForm = byId('textlist-title-form');
    dom.textlistTitleInput = byId('textlist-title-input');
    dom.textlistAddBtn = byId('textlist-add-btn');
    dom.textlistQuickAddForm = byId('textlist-quick-add-form');
    dom.textlistQuickAddInput = byId('textlist-quick-add-input');
    dom.textlistInlineEditForm = byId('textlist-inline-edit-form');
    dom.textlistInlineEditInput = byId('textlist-inline-edit-input');
    dom.textlistToolsContainer = byId('textlist-tools-container');
    dom.connectorToolsContainer = byId('connector-tools-container');
    dom.connectorLabelInput = byId('connector-label-input');
    dom.connectorArrowBtn = byId('connector-arrow-btn');
    dom.boxShapeContainer = byId('box-shape-container');
    dom.addFrameBtn = byId('add-frame-btn');
    dom.layersToggleBtn = byId('layers-toggle-btn');
    dom.layersPanel = byId('layers-panel');
    dom.presentationModeBtn = byId('presentation-mode-btn');
    dom.exportSvgBtn = byId('export-svg-btn');
    dom.exportFramePngBtn = byId('export-frame-png-btn');
    dom.exportFrameSvgBtn = byId('export-frame-svg-btn');
    dom.cropImageBtn = byId('crop-image-btn');
    dom.cropOverlay = byId('crop-overlay');
    dom.imageCropToolbar = byId('image-crop-toolbar');
    dom.cropZoomSlider = byId('crop-zoom-slider');
    dom.cropZoomValue = byId('crop-zoom-value');
    dom.cropResetBtn = byId('crop-reset-btn');
    dom.cropApplyBtn = byId('crop-apply-btn');
    dom.cropCancelBtn = byId('crop-cancel-btn');
    dom.strokeToolsContainer = byId('stroke-tools-container');
    dom.laserCanvas = byId('moodboard-laser-canvas');

    return dom;
}

if (typeof document !== 'undefined') {
    initDomRefs();
}

export const bus = typeof EventTarget !== 'undefined' ? new EventTarget() : null;

export function emit(type, detail) {
    if (!bus) return;
    try {
        bus.dispatchEvent(typeof CustomEvent === 'function'
            ? new CustomEvent(type, { detail })
            : Object.assign(new Event(type), { detail }));
    } catch (_) { /* ignore listener errors */ }
}

export function on(type, fn) {
    if (bus && typeof fn === 'function') bus.addEventListener(type, fn);
    return () => off(type, fn);
}

export function off(type, fn) {
    if (bus && typeof fn === 'function') bus.removeEventListener(type, fn);
}

const _hooks = Object.create(null);
const _hookCallers = new Map();

export function registerHook(name, fn) {
    if (name && typeof fn === 'function') {
        _hooks[name] = fn;
    }
}

export function registerHooks(map) {
    if (!map || typeof map !== 'object') return;
    Object.entries(map).forEach(([name, fn]) => {
        if (typeof fn === 'function') _hooks[name] = fn;
    });
}

export function unregisterHook(name) {
    if (name) delete _hooks[name];
}

export function callHook(name, ...args) {
    const fn = _hooks[name];
    return typeof fn === 'function' ? fn(...args) : undefined;
}

export function hasHook(name) {
    return typeof _hooks[name] === 'function';
}

export function getRegisteredHookNames() {
    return Object.keys(_hooks).sort();
}

export const hooks = new Proxy(Object.create(null), {
    get(_target, name) {
        if (typeof name !== 'string') return undefined;
        let caller = _hookCallers.get(name);
        if (!caller) {
            caller = function hookTrampoline(...args) {
                return callHook(name, ...args);
            };
            _hookCallers.set(name, caller);
        }
        return caller;
    },
    set() {
        return false;
    },
});

// --- Pure State / Validation / Date / GenMeta Helpers ---

export function isShareReadOnly() {
    return Boolean(typeof window !== 'undefined' && window.__moodShareViewerMode);
}

export function _isSafeImportedImageRef(val, allowedCache = null) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed) return false;
    // Allow strict base64 data:image/* URIs only (base64 alphabet cannot contain CSS/HTML injection chars)
    if (/^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
        return true;
    }
    // Block CSS injection characters, HTML/script tokens, multi-layer url() tricks, and all URI schemes
    if (/["'()<>\\;]/.test(trimmed) || /url\s*\(/i.test(trimmed)) return false;
    if (trimmed.includes(':') || trimmed.startsWith('//')) return false;
    // Allow clean internal cache IDs only
    if (/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
        if (allowedCache && typeof allowedCache === 'object') {
            return Object.prototype.hasOwnProperty.call(allowedCache, trimmed);
        }
        return true;
    }
    return false;
}

export function _isSafeInlineImageDataUrl(val) {
    return typeof val === 'string' && _isSafeImportedImageRef(val) && val.trim().toLowerCase().startsWith('data:image/');
}

export function _isSafeImageRenderSrc(val) {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return false;
    if (_isSafeInlineImageDataUrl(trimmed)) return true;
    return trimmed.toLowerCase().startsWith('blob:');
}

export function isItemHidden(item) {
    return Boolean(item && (item.layerHidden || item.isHidden));
}

export function _isSafeInlineVideoDataUrl(val) {
    return typeof val === 'string' && /^data:video\/(mp4|webm|ogg);base64,[A-Za-z0-9+/=\s]+$/i.test(val.trim());
}

export function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveVariables(text, projectOrVars) {
    if (!text || typeof text !== 'string') return text;
    let vars = null;
    const isProjectObj = Boolean(
        projectOrVars
        && typeof projectOrVars === 'object'
        && (
            (projectOrVars.data && typeof projectOrVars.data === 'object' && !Array.isArray(projectOrVars.data))
            || (typeof projectOrVars.type === 'string' && projectOrVars.id !== undefined)
        )
    );
    if (isProjectObj) {
        vars = (projectOrVars.data && projectOrVars.data.variables && typeof projectOrVars.data.variables === 'object')
            ? projectOrVars.data.variables
            : null;
    } else if (projectOrVars && typeof projectOrVars === 'object' && !Array.isArray(projectOrVars)) {
        if (projectOrVars.variables && typeof projectOrVars.variables === 'object' && !Array.isArray(projectOrVars.variables) && Array.isArray(projectOrVars.prompts)) {
            vars = projectOrVars.variables;
        } else {
            vars = projectOrVars;
        }
    } else if (projectOrVars == null) {
        vars = (state.moodpromptsStore && state.moodpromptsStore.variables && typeof state.moodpromptsStore.variables === 'object')
            ? state.moodpromptsStore.variables
            : null;
    }
    if (!vars) return text;
    let resolved = text;
    Object.entries(vars).forEach(([key, val]) => {
        if (!key) return;
        const regex = new RegExp(`\\{\\{${escapeRegExp(key)}\\}\\}`, 'g');
        const replacement = val == null ? '' : String(val);
        resolved = resolved.replace(regex, () => replacement);
    });
    return resolved;
}

export function _coerceNoteStr(val) {
    return val == null ? '' : String(val);
}

export function _hasLiveGanttLink(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.type === 'text') return !!(item.ganttLink && typeof item.ganttLink === 'object');
    if (item.type === 'group' && Array.isArray(item.items)) {
        return item.items.some(_hasLiveGanttLink);
    }
    return false;
}

export function _resolveGanttLinkDisplay(item) {
    const fallbackColor = (typeof state.accentColor === 'string' && state.accentColor) ? state.accentColor : '#D4A359';
    if (!item || !item.ganttLink || typeof item.ganttLink !== 'object') {
        const rawColor = (item && typeof item.color === 'string' && item.color) ? item.color : fallbackColor;
        return {
            title: _coerceNoteStr(item && item.title),
            text: _coerceNoteStr(item && item.text),
            color: rawColor,
            status: '',
            badge: '',
            liveTask: null,
        };
    }
    const p = Array.isArray(state.projects)
        ? state.projects.find(proj => proj && String(proj.id) === String(item.ganttLink.projectId) && proj.type === 'moodgantt')
        : null;
    let task = null;
    if (p && p.data && Array.isArray(p.data.groups)) {
        for (const g of p.data.groups) {
            if (!g || !Array.isArray(g.tasks)) continue;
            task = g.tasks.find(t => t && String(t.id) === String(item.ganttLink.taskId));
            if (task) break;
        }
    }
    if (task) {
        const rawName = _coerceNoteStr(task.name);
        const liveTitle = rawName !== '' ? rawName : 'Untitled Task';
        const liveStatus = _coerceNoteStr(task.status);
        const rawProgress = (typeof task.progress !== 'boolean') ? Number(task.progress) : NaN;
        const liveProgress = Number.isFinite(rawProgress) ? rawProgress : 0;
        const liveAssignee = _coerceNoteStr(task.assignee);
        const liveStart = _coerceNoteStr(task.startDate);
        const liveEnd = _coerceNoteStr(task.endDate);
        const liveText = `**Status:** ${liveStatus || 'None'}\n**Progress:** ${liveProgress}%\n**Assignee:** ${liveAssignee || 'Unassigned'}\n**Dates:** ${liveStart || 'TBD'} to ${liveEnd || 'TBD'}`;
        let liveColor = fallbackColor;
        if (task.status === 'done') liveColor = '#D4A359';
        else if (task.status === 'blocked') liveColor = '#E8A0A0';
        else if (task.status === 'review') liveColor = '#2589BD';
        return {
            title: liveTitle,
            text: liveText,
            color: liveColor,
            status: liveStatus,
            badge: '',
            liveTask: task,
        };
    }
    // Non-destructive snapshot fallback: preserve cached text without mutating item during render
    const hasOwnTitle = item.title != null && item.title !== '';
    const hasOwnText = item.text != null && item.text !== '';
    const snapColor =
        (typeof item.color === 'string' && item.color) ? item.color
        : ((typeof item.ganttLink.cachedColor === 'string' && item.ganttLink.cachedColor) ? item.ganttLink.cachedColor : fallbackColor);
    return {
        title: hasOwnTitle ? _coerceNoteStr(item.title) : _coerceNoteStr(item.ganttLink.cachedTitle),
        text: hasOwnText ? _coerceNoteStr(item.text) : _coerceNoteStr(item.ganttLink.cachedText),
        color: snapColor,
        status: _coerceNoteStr(item.ganttLink.cachedStatus),
        badge: p ? 'Task removed' : 'Snapshot · Offline',
        liveTask: null,
    };
}

export function ganttToday() {
    const t = new Date();
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}

export function ganttParseDate(str) {
    if (!str) return ganttToday();
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
}

export function ganttFormatDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function ganttAddDays(date, n) {
    const d = new Date(date);
    d.setDate(d.getDate() + n);
    return d;
}

export function ganttAddMonths(date, n) {
    const months = Math.trunc(Number(n) || 0);
    const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(date.getDate(), last));
    return target;
}

export function getSharedWorkers() {
    const seen = new Set();
    const list = [];
    const add = (raw) => {
        const name = String(raw || '').trim();
        const key = name.toLowerCase();
        if (!name || seen.has(key)) return;
        seen.add(key);
        list.push(name);
    };
    (state.sharedWorkers || []).forEach(add);
    (state.projects || []).forEach(project => {
        ((project && project.data && project.data.workers) || []).forEach(add);
    });
    return list;
}

export function genMetaQueryActive() {
    return String(state.genMetaQuery || '').trim().length > 0;
}

export function genMetaDimFactor(item) {
    if (!genMetaQueryActive() || !item || item.type !== 'image') return 1;
    if (typeof window === 'undefined' || !window.GenMeta || typeof window.GenMeta.itemMatchesGenQuery !== 'function') return 1;
    return window.GenMeta.itemMatchesGenQuery(item, state.genMetaQuery, state.genMetaField) ? 1 : 0.22;
}

export function genMetaFilterState(item) {
    if (!genMetaQueryActive()) return 'idle';
    if (!item || item.type !== 'image') return 'skip';
    return genMetaDimFactor(item) < 1 ? 'dim' : 'match';
}

export function stripGenMetaFromItems(list) {
    if (typeof window !== 'undefined' && window.GenMeta && typeof window.GenMeta.stripGenMeta === 'function') {
        return window.GenMeta.stripGenMeta(list);
    }
    if (!Array.isArray(list)) return [];
    return list.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const copy = { ...item };
        delete copy.genMeta;
        if (copy.type === 'group' && Array.isArray(copy.items)) copy.items = stripGenMetaFromItems(copy.items);
        return copy;
    });
}

export function getActiveProject() {
    if (!Array.isArray(state.projects)) return null;
    return state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId))) || null;
}

export function getProjectById(id) {
    if (!Array.isArray(state.projects) || id == null) return null;
    return state.projects.find((p) => p && (p.id === id || String(p.id) === String(id))) || null;
}
