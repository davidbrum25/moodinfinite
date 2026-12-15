// Layer 0 (Rank R0) — Internationalization (en / neutral es)

export const SUPPORTED_LANGS = Object.freeze(['en', 'es']);
export const LANG_STORAGE_KEY = 'moodinfinite_lang';

const DICTIONARIES = Object.freeze({
    en: Object.freeze({
        // Top bar actions
        openProject: 'Open Project (Ctrl+O)',
        saveProject: 'Save Project (Ctrl+S)',
        newMoodinfinite: 'New Moodinfinite Board',
        toggleMoodprompts: 'Toggle Moodprompts',
        newStoryflow: 'New Moodflow Board',
        newMoodgantt: 'New Moodgantt Board',
        undo: 'Undo (Ctrl+Z)',
        redo: 'Redo (Ctrl+Shift+Z)',
        exportPng: 'Export as PNG (Shift+S)',
        exportPdf: 'Export as PDF',
        exportSheet: 'Export as Sheet',
        printTab: 'Print Tab',
        copyClipboard: 'Copy to Clipboard (Shift+C)',
        colorPalettes: 'Color Palettes',
        shareBoard: 'Share Board',
        signInDrive: 'Sign in to Google Drive',
        installApp: 'Install Moodinfinite',
        openBoards: 'Open Boards',
        actions: 'Actions',
        scrollTabsLeft: 'Scroll tabs left',
        scrollTabsRight: 'Scroll tabs right',

        // Account Menu & Preferences / Privacy
        preferences: 'Preferences',
        preferencesAndPrivacy: 'Preferences & Privacy',
        saveToDrive: 'Save to Drive',
        openFromDrive: 'Open from Drive',
        sharedLinks: 'Shared Links',
        internalMetrics: 'Internal Metrics',
        autosaveDrive: 'Autosave to Drive',
        intervalMin: 'Interval (min)',
        configureComfy: 'Configure ComfyUI',
        language: 'Language',
        analyticsShareLabel: 'Share anonymous usage analytics',
        analyticsDntNotice: "Disabled by your browser's Do Not Track / Global Privacy Control signal.",
        switchAccount: 'Switch Account',
        signOut: 'Sign Out',
        privacy: 'Privacy',
        terms: 'Terms',
        privacyPolicy: 'Privacy Policy',
        termsOfService: 'Terms of Service',

        // Context menus
        colors: 'Colors',
        dropShadow: 'Drop Shadow',
        showNotifications: 'Show Notifications',
        opacity: 'Opacity',
        showGrid: 'Show Grid',
        snapToGrid: 'Snap to Grid',
        gridOpacity: 'Grid Opacity',
        gridSize: 'Grid Size',
        downloadSource: 'Download Source',
        connectTo: 'Connect to...',
        exportSelectionPng: 'Export selection as PNG',
        aiEdit: 'Edit with AI...',
        aiRemoveBg: 'Remove background (AI)',
        aiRegenerate: 'Regenerate with AI',
        genMetaOpen: 'Generation metadata',
        exportShareMood: 'Export for sharing (.mood)',
        deleteSelected: 'Delete Selected',
        rename: 'Rename',
        duplicate: 'Duplicate',
        pinToStart: 'Pin to Start',
        unpin: 'Unpin',
        sendToStart: 'Send to Start',
        sendToLast: 'Send to Last',
        closeTab: 'Close Tab',
        copyLinkToCanvas: 'Copy Link to Canvas',
        addFrameLeft: 'Add Frame Left',
        addFrameRight: 'Add Frame Right',
        duplicateFrame: 'Duplicate Frame',
        clearFrame: 'Clear Frame',
        moveLeft: 'Move Left',
        moveRight: 'Move Right',
        downloadImage: 'Download Image',
        deleteFrame: 'Delete Frame',

        // Modals & Dialogs
        confirmNewTitle: 'Create New Board?',
        confirmNewDesc: 'All unsaved changes will be lost. Are you sure you want to continue?',
        confirmNewBtn: 'Yes, Clear Board',
        confirmCloseTitle: 'Close Board?',
        confirmCloseDesc: 'Are you sure you want to close this board? Any unsaved data will be lost.',
        confirmCloseBtn: 'Yes, Close Board',
        deleteGroupTitle: 'Delete Group?',
        deleteGroupDesc: 'Are you sure you want to delete this group and all its tasks?',
        deleteConfirmBtn: 'Yes, Delete',
        addLink: 'Add Link',
        linkUrlLabel: 'URL (Hyperlink)',
        linkTitleLabel: 'Title (Optional)',
        noteEditorTitle: 'Note Editor',
        noteTitlePlaceholder: 'Title (optional)',
        noteEditorDone: 'Done',
        cancel: 'Cancel',
        confirm: 'Confirm',
        close: 'Close',
        export: 'Export',
        helpTitle: 'Moodinfinite Help',
        assetLibraryTitle: 'Asset Library',
        allAssets: 'All Assets',
        assetLibraryEmpty: 'No images found in your current session.',
        manageWorkersTitle: 'Manage Workers',
        newWorkerPlaceholder: 'New worker name...',
        add: 'Add',
        genMetaTitle: 'Generation metadata',
        genMetaEmpty: 'No generation metadata',
        genMetaSearchPlaceholder: 'Search prompt, model or LoRA',
        genMetaSearchAria: 'Search on board',
        genMetaFieldAria: 'Search field',
        genMetaFieldAll: 'All',
        genMetaFieldPrompt: 'Prompt',
        genMetaFieldNegative: 'Negative prompt',
        genMetaFieldModel: 'Model',
        genMetaFieldSeed: 'Seed',
        genMetaFieldLora: 'LoRA',
        genMetaFieldTool: 'Tool',
        genMetaFieldDate: 'Date',
        genMetaFieldNotes: 'Notes',
        genMetaClear: 'Clear',
        genMetaClearAria: 'Clear search',
        genMetaCloseAria: 'Close generation metadata',
        genMetaCopy: 'Copy',
        genMetaCopyAll: 'Copy all',
        genMetaNegative: 'Negative',
        genMetaModel: 'Model',
        genMetaSeed: 'Seed',
        genMetaDate: 'Date',
        genMetaTool: 'Tool',
        genMetaNoTool: 'No tool',
        genMetaNotes: 'Notes',
        genShareTitle: 'Export for sharing',
        genShareDesc: 'If left unchecked, the file will not include the prompt, model, or LoRAs.',
        genShareInclude: 'Include generation metadata (.mood)',
        syncConflictTitle: 'Sync Conflict',
        keepDriveVersion: 'Keep Drive Version',
        overwriteWithLocal: 'Overwrite with Local',
        deleteFileTitle: 'Delete File?',
        deleteFileDesc: 'Are you sure you want to permanently delete this file from Google Drive?',
        sortBy: 'Sort by',
        variableManagerTitle: 'Variable Manager',
        variableManagerDesc: 'Define global variables to use across all your prompts. Use {{variable_name}} in your text.',
        addVariable: 'Add Variable',
        emptyBoard: 'Empty Board',
        setCurrentAsDefault: 'Set current as default',

        // Moodprompts global sidepanel & bridges
        moodpromptsTitle: 'Moodprompts',
        closeMoodprompts: 'Close Moodprompts',
        addPrompt: 'New Prompt',
        searchPromptsPlaceholder: 'Search prompts, tags, providers...',
        searchPromptsAria: 'Search prompts',
        clearSearch: 'Clear search',
        filterProviderAria: 'Filter by provider',
        filterTagAria: 'Filter by tag',
        allProviders: 'All Providers',
        allTags: 'All Tags',
        variables: 'Variables',
        livePreview: 'Live Preview',
        resolvedPreview: 'Resolved Preview',
        undefinedVariable: 'Undefined: {{{name}}}',
        defineVariable: '+ Define',
        negativePrompt: 'Negative Prompt',
        negativePromptPlaceholder: 'Negative prompt (optional)...',
        generationParams: 'Generation Parameters',
        versionHistory: 'Version History',
        restoreVersion: 'Restore',
        versionsCount: 'History ({count})',
        sendToComfy: 'Send to ComfyUI',
        sendToNote: 'Send to Note',
        sendToMoodflow: 'Send to Frame',
        saveToMoodprompts: 'Save to Moodprompts',
        saveToMoodpromptsLabel: 'Save prompt metadata to global Moodprompts',
        exportMarkdown: 'Export Markdown (.md)',
        exportCsv: 'Export CSV (.csv)',
        exportJson: 'Export JSON (.json)',
        copyAllPrompts: 'Copy All Prompts',
        printPrompts: 'Print Prompts',
        deletePromptConfirmTitle: 'Delete Prompt?',
        deletePromptConfirmMsg: 'Are you sure you want to delete this prompt? You can undo this action.',
        migratedPromptsToast: 'Migrated {count} prompts & {vars} variables into global Moodprompts panel.',
        importedDrivePromptsToast: 'Imported {count} prompts from Drive into Moodprompts.',
        importedFilePromptsToast: 'Imported {count} prompts from "{name}" into Moodprompts.',
        syncMoodpromptsDrive: 'Sync Moodprompts to Drive',
        mpSyncSignedOut: 'Sign in to sync Moodprompts with Google Drive',
        mpSyncSynced: 'Moodprompts synced with Google Drive',
        mpSyncSyncing: 'Syncing Moodprompts with Google Drive…',
        mpSyncPending: 'Unsaved Moodprompts changes — syncing to Drive…',
        mpSyncOffline: 'Offline — Moodprompts changes saved locally and queued for Drive',
        mpSyncError: 'Moodprompts Drive sync error — click to retry',
        mpSyncedFromDriveToast: 'Moodprompts synced from Google Drive ✓',
        mpUpToDateToast: 'Moodprompts is already up to date ✓',
        customProviderAdd: '+ Add "{name}" (Global)',
        customProviderRemove: 'Remove custom provider',
        providerLabel: 'AI Provider or Model',
        legacyShareViewerBadge: 'Moodprompt (Legacy · Read-Only)',
        collapseAll: 'Collapse All',
        expandAll: 'Expand All',
        moveUp: 'Move Prompt Up',
        moveDown: 'Move Prompt Down',
        pickFromLibrary: 'Asset Library',
        uploadImage: 'Upload Image',
        copyFailedToast: 'Copy failed. Clipboard access unavailable.',
        copiedToast: 'Copied to clipboard!',
        promptTitlePlaceholder: 'Prompt title...',
        promptTextPlaceholder: 'Write your prompt... Use {{var}} for variables',
        promptTagsPlaceholder: 'Add tag...',
        mediaTypeImage: 'Image',
        mediaTypeVideo: 'Video',
        mediaTypeAudio: 'Audio',
        mediaType3d: '3D',
        mediaTypeText: 'Text',
        favoritePrompt: 'Favorite prompt',
        statusDraft: 'Draft',
        statusReady: 'Ready',
        statusArchived: 'Archived',
        copyPrompt: 'Copy prompt',
        duplicatePrompt: 'Duplicate prompt',
        deletePrompt: 'Delete prompt',
        removeImage: 'Remove image',
        replaceImage: 'Replace image',
        enlargeImage: 'Enlarge image',
        resizePanel: 'Resize Moodprompts panel',
        paramModel: 'Model',
        paramSeed: 'Seed',
        paramSteps: 'Steps',
        paramCfg: 'CFG Scale',
        paramAspectRatio: 'Aspect Ratio',
        paramSampler: 'Sampler',
        paramLoras: 'LoRAs',
        saveToMoodpromptsSuccess: 'Saved prompt to Moodprompts!',
        sendToComfySuccess: 'Prompt sent to ComfyUI node!',
        sendToNoteSuccess: 'Prompt added as canvas note!',
        sendToMoodflowSuccess: 'Prompt sent to Moodflow frame!',
        moodpromptsCountAria: 'Global prompts count',

        // Empty states & status
        boardEmptyTitle: 'This board is empty',
        noPromptsYet: 'No prompts yet',
        noPromptsMatch: 'No prompts match',
        noFramesYet: 'No frames yet',
        noGroupsYet: 'No groups yet',
        snapOn: 'Snap on',
        snapOffShift: 'Snap off (Shift)',

        // Key toasts
        toastBoardDuplicated: 'Board duplicated.',
        toastCopiedClipboard: 'Copied to clipboard!',
        toastCopiedPrompts: 'All prompts copied to clipboard!',
        toastProjectExported: 'Project exported successfully.',
        toastProjectLoaded: 'Project loaded successfully.',
        toastSaveFailed: 'Failed to save locally (storage full or unavailable).',
        toastThemeDefault: 'Current theme set as default for new boards.',
        toastTabPinned: 'Tab pinned to start.',
        toastTabUnpinned: 'Tab unpinned.',
        toastTabMovedStart: 'Tab moved to start.',
        toastTabMovedLast: 'Tab moved to last.',
        toastWorkerExists: 'Worker already exists',
        toastShareExportReady: 'Export ready for sharing.',
        toastReadOnlyExportDisabled: 'Downloading .mood is disabled in read-only mode.',

        // Projects Tab-Groups, .moodbundle, Cross-Board Bridges & Global Search
        newProjectGroup: 'New Project Group',
        createProject: 'Create Project',
        projectName: 'Project Name',
        projectColor: 'Project Color',
        wrapCurrentTab: 'Wrap current board in this project',
        starterPackBoards: 'Include starter pack (Moodboard + Moodflow + Moodgantt)',
        renameProject: 'Rename Project',
        changeColor: 'Change Color',
        addBoardToProject: 'Add Board to Project',
        projectSettings: 'Project Info & Variables',
        exportProjectBundle: 'Export Project (.moodbundle)',
        exportBundleIncludeGenMeta: 'Include AI generation metadata',
        syncBundleDrive: 'Sync Project Bundle to Drive',
        shareProjectLink: 'Share Project Link',
        ungroupTabs: 'Ungroup Tabs',
        deleteProjectAndBoards: 'Delete Project & Boards',
        deleteProjectConfirmTitle: 'Delete Project Group?',
        deleteProjectConfirmDesc: 'Delete this project group and close all its boards?',
        sharedNotes: 'Project Notes / Brief',
        sharedWorkers: 'Project Crew / Workers',
        sharedVariables: 'Project Variables',
        ungroupedBoards: 'Ungrouped Boards',
        moveToProject: 'Move to Project',
        addToProject: 'Add to Project',
        removeFromProject: 'Remove from Project',
        newProjectFromTab: 'New Project from Tab...',
        openInMoodgantt: 'Open in Moodgantt',
        sendToMoodgantt: 'Send to Moodgantt',
        searchEverything: 'Global Search (F3 / Ctrl+K)',
        commandPaletteTitle: 'Global Search & Command Palette',
        commandPalettePlaceholder: 'Search boards, prompts, notes, shots, tasks, or type > for commands...',
        scopeAll: 'All',
        scopeCanvas: 'Canvas',
        scopePrompts: 'Prompts',
        scopeFlow: 'Moodflow',
        scopeGantt: 'Moodgantt',
        scopeBoards: 'Projects & Tabs',
        scopeCommands: 'Commands',
        currentProjectAssets: 'Current Project: {name}',
        projectsOptgroup: 'Projects',
        boardsOptgroup: 'Boards',
        projectScopeAll: 'All Prompts',
        projectScopeCurrent: 'Project: {name}',
        toastBundleExported: 'Project bundle exported (.moodbundle).',
        toastBundleImported: 'Imported project "{name}" ({count} boards).',
        toastBundleSyncedDrive: 'Project bundle synced to Google Drive.',
        toastSyncedToGantt: 'Synced {count} frames to Moodgantt schedule.',
    }),

    es: Object.freeze({
        // Top bar actions
        openProject: 'Abrir proyecto (Ctrl+O)',
        saveProject: 'Guardar proyecto (Ctrl+S)',
        newMoodinfinite: 'Nuevo tablero Moodinfinite',
        toggleMoodprompts: 'Abrir o cerrar Moodprompts',
        newStoryflow: 'Nuevo tablero Moodflow',
        newMoodgantt: 'Nuevo tablero Moodgantt',
        undo: 'Deshacer (Ctrl+Z)',
        redo: 'Rehacer (Ctrl+Shift+Z)',
        exportPng: 'Exportar como PNG (Shift+S)',
        exportPdf: 'Exportar como PDF',
        exportSheet: 'Exportar como hoja',
        printTab: 'Imprimir pestaña',
        copyClipboard: 'Copiar al portapapeles (Shift+C)',
        colorPalettes: 'Paletas de color',
        shareBoard: 'Compartir tablero',
        signInDrive: 'Iniciar sesión en Google Drive',
        installApp: 'Instalar Moodinfinite',
        openBoards: 'Tableros abiertos',
        actions: 'Acciones',
        scrollTabsLeft: 'Desplazar pestañas a la izquierda',
        scrollTabsRight: 'Desplazar pestañas a la derecha',

        // Account Menu & Preferences / Privacy
        preferences: 'Preferencias',
        preferencesAndPrivacy: 'Preferencias y privacidad',
        saveToDrive: 'Guardar en Drive',
        openFromDrive: 'Abrir desde Drive',
        sharedLinks: 'Enlaces compartidos',
        internalMetrics: 'Métricas internas',
        autosaveDrive: 'Autoguardar en Drive',
        intervalMin: 'Intervalo (min)',
        configureComfy: 'Configurar ComfyUI',
        language: 'Idioma',
        analyticsShareLabel: 'Compartir analíticas anónimas de uso',
        analyticsDntNotice: 'Desactivado por la señal Do Not Track / Global Privacy Control de tu navegador.',
        switchAccount: 'Cambiar cuenta',
        signOut: 'Cerrar sesión',
        privacy: 'Privacidad',
        terms: 'Términos',
        privacyPolicy: 'Política de privacidad',
        termsOfService: 'Términos de servicio',

        // Context menus
        colors: 'Colores',
        dropShadow: 'Sombra paralela',
        showNotifications: 'Mostrar notificaciones',
        opacity: 'Opacidad',
        showGrid: 'Mostrar cuadrícula',
        snapToGrid: 'Ajustar a la cuadrícula',
        gridOpacity: 'Opacidad de cuadrícula',
        gridSize: 'Tamaño de cuadrícula',
        downloadSource: 'Descargar original',
        connectTo: 'Conectar con...',
        exportSelectionPng: 'Exportar selección como PNG',
        aiEdit: 'Editar con IA...',
        aiRemoveBg: 'Quitar fondo (IA)',
        aiRegenerate: 'Regenerar con IA',
        genMetaOpen: 'Datos de generación',
        exportShareMood: 'Exportar para compartir (.mood)',
        deleteSelected: 'Eliminar selección',
        rename: 'Renombrar',
        duplicate: 'Duplicar',
        pinToStart: 'Fijar al inicio',
        unpin: 'Desfijar',
        sendToStart: 'Enviar al inicio',
        sendToLast: 'Enviar al final',
        closeTab: 'Cerrar pestaña',
        copyLinkToCanvas: 'Copiar enlace al lienzo',
        addFrameLeft: 'Agregar cuadro a la izquierda',
        addFrameRight: 'Agregar cuadro a la derecha',
        duplicateFrame: 'Duplicar cuadro',
        clearFrame: 'Limpiar cuadro',
        moveLeft: 'Mover a la izquierda',
        moveRight: 'Mover a la derecha',
        downloadImage: 'Descargar imagen',
        deleteFrame: 'Eliminar cuadro',

        // Modals & Dialogs
        confirmNewTitle: '¿Crear nuevo tablero?',
        confirmNewDesc: 'Se perderán los cambios no guardados. ¿Deseas continuar?',
        confirmNewBtn: 'Sí, limpiar tablero',
        confirmCloseTitle: '¿Cerrar tablero?',
        confirmCloseDesc: '¿Seguro que deseas cerrar este tablero? Se perderán los datos no guardados.',
        confirmCloseBtn: 'Sí, cerrar tablero',
        deleteGroupTitle: '¿Eliminar grupo?',
        deleteGroupDesc: '¿Seguro que deseas eliminar este grupo y todas sus tareas?',
        deleteConfirmBtn: 'Sí, eliminar',
        addLink: 'Agregar enlace',
        linkUrlLabel: 'URL (Hipervínculo)',
        linkTitleLabel: 'Título (Opcional)',
        noteEditorTitle: 'Editor de notas',
        noteTitlePlaceholder: 'Título (opcional)',
        noteEditorDone: 'Listo',
        cancel: 'Cancelar',
        confirm: 'Confirmar',
        close: 'Cerrar',
        export: 'Exportar',
        helpTitle: 'Ayuda de Moodinfinite',
        assetLibraryTitle: 'Biblioteca de recursos',
        allAssets: 'Todos los recursos',
        assetLibraryEmpty: 'No se encontraron imágenes en tu sesión actual.',
        manageWorkersTitle: 'Gestionar colaboradores',
        newWorkerPlaceholder: 'Nombre del colaborador...',
        add: 'Agregar',
        genMetaTitle: 'Datos de generación',
        genMetaEmpty: 'Sin datos de generación',
        genMetaSearchPlaceholder: 'Buscar prompt, modelo o LoRA',
        genMetaSearchAria: 'Buscar en el tablero',
        genMetaFieldAria: 'Campo de búsqueda',
        genMetaFieldAll: 'Todo',
        genMetaFieldPrompt: 'Prompt',
        genMetaFieldNegative: 'Prompt negativo',
        genMetaFieldModel: 'Modelo',
        genMetaFieldSeed: 'Semilla',
        genMetaFieldLora: 'LoRA',
        genMetaFieldTool: 'Herramienta',
        genMetaFieldDate: 'Fecha',
        genMetaFieldNotes: 'Notas',
        genMetaClear: 'Limpiar',
        genMetaClearAria: 'Limpiar búsqueda',
        genMetaCloseAria: 'Cerrar datos de generación',
        genMetaCopy: 'Copiar',
        genMetaCopyAll: 'Copiar todo',
        genMetaNegative: 'Negativo',
        genMetaModel: 'Modelo',
        genMetaSeed: 'Semilla',
        genMetaDate: 'Fecha',
        genMetaTool: 'Herramienta',
        genMetaNoTool: 'Sin herramienta',
        genMetaNotes: 'Notas',
        genShareTitle: 'Exportar para compartir',
        genShareDesc: 'Si se deja desactivado, el archivo no incluirá el prompt, el modelo ni las LoRAs.',
        genShareInclude: 'Incluir datos de generación (.mood)',
        syncConflictTitle: 'Conflicto de sincronización',
        keepDriveVersion: 'Conservar versión de Drive',
        overwriteWithLocal: 'Sobrescribir con local',
        deleteFileTitle: '¿Eliminar archivo?',
        deleteFileDesc: '¿Seguro que deseas eliminar permanentemente este archivo de Google Drive?',
        sortBy: 'Ordenar por',
        variableManagerTitle: 'Gestor de variables',
        variableManagerDesc: 'Define variables globales para usar en todos tus prompts. Usa {{variable_name}} en el texto.',
        addVariable: 'Agregar variable',
        emptyBoard: 'Tablero vacío',
        setCurrentAsDefault: 'Usar actual como predeterminado',

        // Panel lateral global Moodprompts y puentes
        moodpromptsTitle: 'Moodprompts',
        closeMoodprompts: 'Cerrar Moodprompts',
        addPrompt: 'Nuevo prompt',
        searchPromptsPlaceholder: 'Buscar prompts, etiquetas o proveedores...',
        searchPromptsAria: 'Buscar prompts',
        clearSearch: 'Limpiar búsqueda',
        filterProviderAria: 'Filtrar por proveedor',
        filterTagAria: 'Filtrar por etiqueta',
        allProviders: 'Todos los proveedores',
        allTags: 'Todas las etiquetas',
        variables: 'Variables',
        livePreview: 'Vista previa en vivo',
        resolvedPreview: 'Vista previa resuelta',
        undefinedVariable: 'Sin definir: {{{name}}}',
        defineVariable: '+ Definir',
        negativePrompt: 'Prompt negativo',
        negativePromptPlaceholder: 'Prompt negativo (opcional)...',
        generationParams: 'Parámetros de generación',
        versionHistory: 'Historial de versiones',
        restoreVersion: 'Restaurar',
        versionsCount: 'Historial ({count})',
        sendToComfy: 'Enviar a ComfyUI',
        sendToNote: 'Enviar a nota',
        sendToMoodflow: 'Enviar a cuadro',
        saveToMoodprompts: 'Guardar en Moodprompts',
        saveToMoodpromptsLabel: 'Guardar metadatos del prompt en Moodprompts global',
        exportMarkdown: 'Exportar Markdown (.md)',
        exportCsv: 'Exportar CSV (.csv)',
        exportJson: 'Exportar JSON (.json)',
        copyAllPrompts: 'Copiar todos los prompts',
        printPrompts: 'Imprimir prompts',
        deletePromptConfirmTitle: '¿Eliminar prompt?',
        deletePromptConfirmMsg: '¿Seguro que deseas eliminar este prompt? Puedes deshacer esta acción.',
        migratedPromptsToast: 'Se migraron {count} prompts y {vars} variables al panel global Moodprompts.',
        importedDrivePromptsToast: 'Se importaron {count} prompts desde Drive a Moodprompts.',
        importedFilePromptsToast: 'Se importaron {count} prompts de "{name}" a Moodprompts.',
        syncMoodpromptsDrive: 'Sincronizar Moodprompts con Drive',
        mpSyncSignedOut: 'Inicia sesión para sincronizar Moodprompts con Google Drive',
        mpSyncSynced: 'Moodprompts sincronizados con Google Drive',
        mpSyncSyncing: 'Sincronizando Moodprompts con Google Drive…',
        mpSyncPending: 'Cambios pendientes en Moodprompts — sincronizando con Drive…',
        mpSyncOffline: 'Sin conexión — cambios en Moodprompts guardados localmente en espera de Drive',
        mpSyncError: 'Error al sincronizar Moodprompts con Drive — haz clic para reintentar',
        mpSyncedFromDriveToast: 'Moodprompts sincronizados desde Google Drive ✓',
        mpUpToDateToast: 'Moodprompts ya está al día ✓',
        customProviderAdd: '+ Agregar "{name}" (Global)',
        customProviderRemove: 'Eliminar proveedor personalizado',
        providerLabel: 'Proveedor o modelo de IA',
        legacyShareViewerBadge: 'Moodprompt (Legado · Solo lectura)',
        collapseAll: 'Contraer todo',
        expandAll: 'Expandir todo',
        moveUp: 'Subir prompt',
        moveDown: 'Bajar prompt',
        pickFromLibrary: 'Biblioteca',
        uploadImage: 'Subir imagen',
        copyFailedToast: 'Error al copiar. Portapapeles no disponible.',
        copiedToast: '¡Copiado al portapapeles!',
        promptTitlePlaceholder: 'Título del prompt...',
        promptTextPlaceholder: 'Escribe tu prompt... Usa {{var}} para variables',
        promptTagsPlaceholder: 'Agregar etiqueta...',
        mediaTypeImage: 'Imagen',
        mediaTypeVideo: 'Video',
        mediaTypeAudio: 'Audio',
        mediaType3d: '3D',
        mediaTypeText: 'Texto',
        favoritePrompt: 'Marcar como favorito',
        statusDraft: 'Borrador',
        statusReady: 'Listo',
        statusArchived: 'Archivado',
        copyPrompt: 'Copiar prompt',
        duplicatePrompt: 'Duplicar prompt',
        deletePrompt: 'Eliminar prompt',
        removeImage: 'Quitar imagen',
        replaceImage: 'Reemplazar imagen',
        enlargeImage: 'Ampliar imagen',
        resizePanel: 'Redimensionar panel Moodprompts',
        paramModel: 'Modelo',
        paramSeed: 'Semilla',
        paramSteps: 'Pasos',
        paramCfg: 'Escala CFG',
        paramAspectRatio: 'Relación de aspecto',
        paramSampler: 'Muestreador',
        paramLoras: 'LoRAs',
        saveToMoodpromptsSuccess: '¡Prompt guardado en Moodprompts!',
        sendToComfySuccess: '¡Prompt enviado al nodo de ComfyUI!',
        sendToNoteSuccess: '¡Prompt agregado como nota al lienzo!',
        sendToMoodflowSuccess: '¡Prompt enviado al cuadro de Moodflow!',
        moodpromptsCountAria: 'Cantidad de prompts globales',

        // Empty states & status
        boardEmptyTitle: 'Este tablero está vacío',
        noPromptsYet: 'Aún no hay prompts',
        noPromptsMatch: 'Ningún prompt coincide',
        noFramesYet: 'Aún no hay cuadros',
        noGroupsYet: 'Aún no hay grupos',
        snapOn: 'Ajuste activado',
        snapOffShift: 'Ajuste desactivado (Shift)',

        // Key toasts
        toastBoardDuplicated: 'Tablero duplicado.',
        toastCopiedClipboard: '¡Copiado al portapapeles!',
        toastCopiedPrompts: '¡Todos los prompts copiados al portapapeles!',
        toastProjectExported: 'Proyecto exportado correctamente.',
        toastProjectLoaded: 'Proyecto cargado correctamente.',
        toastSaveFailed: 'No se pudo guardar localmente (almacenamiento lleno o no disponible).',
        toastThemeDefault: 'Tema actual guardado como predeterminado para nuevos tableros.',
        toastTabPinned: 'Pestaña fijada al inicio.',
        toastTabUnpinned: 'Pestaña desfijada.',
        toastTabMovedStart: 'Pestaña movida al inicio.',
        toastTabMovedLast: 'Pestaña movida al final.',
        toastWorkerExists: 'El colaborador ya existe',
        toastShareExportReady: 'Exportación lista para compartir.',
        toastReadOnlyExportDisabled: 'La descarga de .mood está deshabilitada en modo solo lectura.',

        // Proyectos (tab-groups), .moodbundle, puentes entre tableros y búsqueda global
        newProjectGroup: 'Nuevo grupo de proyecto',
        createProject: 'Crear proyecto',
        projectName: 'Nombre del proyecto',
        projectColor: 'Color del proyecto',
        wrapCurrentTab: 'Incluir el tablero actual en este proyecto',
        starterPackBoards: 'Incluir pack inicial (Moodboard + Moodflow + Moodgantt)',
        renameProject: 'Renombrar proyecto',
        changeColor: 'Cambiar color',
        addBoardToProject: 'Agregar tablero al proyecto',
        projectSettings: 'Info y variables del proyecto',
        exportProjectBundle: 'Exportar proyecto (.moodbundle)',
        exportBundleIncludeGenMeta: 'Incluir metadatos de generación IA',
        syncBundleDrive: 'Sincronizar paquete con Drive',
        shareProjectLink: 'Compartir enlace del proyecto',
        ungroupTabs: 'Desagrupar pestañas',
        deleteProjectAndBoards: 'Eliminar proyecto y tableros',
        deleteProjectConfirmTitle: '¿Eliminar grupo de proyecto?',
        deleteProjectConfirmDesc: '¿Eliminar este proyecto y cerrar todos sus tableros?',
        sharedNotes: 'Notas / Brief del proyecto',
        sharedWorkers: 'Equipo / Colaboradores del proyecto',
        sharedVariables: 'Variables del proyecto',
        ungroupedBoards: 'Tableros sin agrupar',
        moveToProject: 'Mover a proyecto',
        addToProject: 'Agregar a proyecto',
        removeFromProject: 'Quitar del proyecto',
        newProjectFromTab: 'Nuevo proyecto desde pestaña...',
        openInMoodgantt: 'Abrir en Moodgantt',
        sendToMoodgantt: 'Enviar a Moodgantt',
        searchEverything: 'Búsqueda global (F3 / Ctrl+K)',
        commandPaletteTitle: 'Búsqueda global y paleta de comandos',
        commandPalettePlaceholder: 'Buscar tableros, prompts, notas, cuadros, tareas o escribe > para comandos...',
        scopeAll: 'Todo',
        scopeCanvas: 'Lienzo',
        scopePrompts: 'Prompts',
        scopeFlow: 'Moodflow',
        scopeGantt: 'Moodgantt',
        scopeBoards: 'Proyectos y pestañas',
        scopeCommands: 'Comandos',
        currentProjectAssets: 'Proyecto actual: {name}',
        projectsOptgroup: 'Proyectos',
        boardsOptgroup: 'Tableros',
        projectScopeAll: 'Todos los prompts',
        projectScopeCurrent: 'Proyecto: {name}',
        toastBundleExported: 'Paquete de proyecto exportado (.moodbundle).',
        toastBundleImported: 'Proyecto "{name}" importado ({count} tableros).',
        toastBundleSyncedDrive: 'Paquete del proyecto sincronizado con Google Drive.',
        toastSyncedToGantt: 'Se sincronizaron {count} cuadros con el cronograma Moodgantt.',
    }),
});

let currentLang = detectInitialLanguage();
let _langClickListenerBound = false;

export function detectInitialLanguage() {
    if (typeof localStorage !== 'undefined') {
        try {
            const stored = localStorage.getItem(LANG_STORAGE_KEY);
            if (stored && SUPPORTED_LANGS.includes(stored)) {
                return stored;
            }
        } catch (_) {}
    }
    if (typeof navigator !== 'undefined') {
        const navLang = navigator.language
            || (Array.isArray(navigator.languages) && navigator.languages[0])
            || '';
        if (/^es(?:\b|-|_)/i.test(String(navLang))) {
            return 'es';
        }
    }
    return 'en';
}

export function getLanguage() {
    return currentLang;
}

export function t(key, params = null) {
    const k = String(key ?? '');
    const dict = DICTIONARIES[currentLang] || DICTIONARIES.en;
    const raw = Object.prototype.hasOwnProperty.call(dict, k)
        ? dict[k]
        : (Object.prototype.hasOwnProperty.call(DICTIONARIES.en, k) ? DICTIONARIES.en[k] : k);
    if (!params || typeof params !== 'object') {
        return String(raw);
    }
    return String(raw).replace(/\{(\w+)\}/g, (_, token) => (
        Object.prototype.hasOwnProperty.call(params, token) && params[token] != null
            ? String(params[token])
            : ''
    ));
}

function syncLangButtons(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('[data-lang-btn]').forEach((btn) => {
        const btnLang = btn.dataset.langBtn;
        const active = btnLang === currentLang;
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        btn.classList.toggle('active', active);
    });
}

export function applyTranslations(root = (typeof document !== 'undefined' ? document : null)) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.dataset.i18n;
        if (key) el.textContent = t(key);
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
        const key = el.dataset.i18nTitle;
        if (key) el.title = t(key);
    });
    root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
        const key = el.dataset.i18nAriaLabel;
        if (key) el.setAttribute('aria-label', t(key));
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        const key = el.dataset.i18nPlaceholder;
        if (key) el.setAttribute('placeholder', t(key));
    });
    syncLangButtons(root);
}

export function applyLanguage(root = (typeof document !== 'undefined' ? document : null)) {
    return applyTranslations(root);
}

export function setLanguage(lang, opts = {}) {
    const { persist = true } = opts || {};
    const next = String(lang || '').trim().toLowerCase();
    if (!SUPPORTED_LANGS.includes(next)) {
        return currentLang;
    }
    currentLang = next;
    if (persist && typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(LANG_STORAGE_KEY, next);
        } catch (_) {}
    }
    if (typeof document !== 'undefined') {
        if (document.documentElement) {
            document.documentElement.lang = next;
        }
        applyTranslations(document);
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('moodinfinite:lang-change', { detail: { lang: next } }));
    }
    return currentLang;
}

export function getDictionary(lang = currentLang) {
    const key = SUPPORTED_LANGS.includes(lang) ? lang : 'en';
    return Object.freeze({ ...DICTIONARIES[key] });
}

export function initI18n() {
    const initial = detectInitialLanguage();
    setLanguage(initial, { persist: false });
    if (typeof document !== 'undefined' && !_langClickListenerBound) {
        _langClickListenerBound = true;
        document.addEventListener('click', (e) => {
            const target = e.target && typeof e.target.closest === 'function'
                ? e.target
                : e.target?.parentElement;
            const btn = target ? target.closest('[data-lang-btn]') : null;
            if (btn) {
                const targetLang = btn.dataset.langBtn;
                if (SUPPORTED_LANGS.includes(targetLang)) {
                    setLanguage(targetLang, { persist: true });
                }
                return;
            }
            const switcher = target ? target.closest('#lang-switcher, #help-lang-switcher, .lang-switcher') : null;
            if (switcher) {
                const next = currentLang === 'en' ? 'es' : 'en';
                setLanguage(next, { persist: true });
            }
        }, true);
    }
    return currentLang;
}

export const MoodI18n = {
    SUPPORTED_LANGS,
    LANG_STORAGE_KEY,
    detectInitialLanguage,
    getLanguage,
    setLanguage,
    t,
    applyTranslations,
    applyLanguage,
    getDictionary,
    initI18n,
};
