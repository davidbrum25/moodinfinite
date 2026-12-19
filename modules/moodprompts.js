// Layer 2 (Rank R21) — Global Moodprompts Sidepanel, 2026 AI Providers, Editable Combobox,
// 4-Path Legacy Migration, Multi-Version Diff History, Bridges & Legacy Share Viewer.
// Imports ONLY R0 (color-utils, i18n) and R1 (state, ui-modals, storage, history). Zero upward imports.

import { getTagColor } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImportedImageRef,
    createDefaultMoodpromptsStore,
    normalizeMoodpromptsStore,
    resolveVariables as resolveTemplateString,
} from './state.js';
import {
    openModal,
    closeModal,
    openDeleteConfirmDialog,
    openLightbox,
    copyTextToClipboardSafe,
    showToast,
} from './ui-modals.js';
import {
    imageLazyObserver,
    handleImageFile,
    ensureImageInCache,
    markMediaCacheDirty,
    saveMoodpromptsStore,
    _stripSyncMetadata,
} from './storage.js';
import {
    HistoryManager,
    updateUndoRedoButtonState,
    updateMoodpromptsUndoRedoButtonState,
} from './history.js';

export const MOODPROMPTS_HISTORY_SCOPE = 'moodprompts';
export const MAX_PROMPT_VERSIONS = 20;
export const MAX_CUSTOM_PROVIDER_NAME = 60;
export const MIN_PANEL_WIDTH = 340;
export const MAX_PANEL_WIDTH = 640;

export const genericIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>';
const MIDJOURNEY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m8 3l4 8l5-5l5 15H2z"/></svg>';

export const PROVIDER_CATEGORIES = Object.freeze([
    Object.freeze({ id: 'custom', label: 'Custom' }),
    Object.freeze({ id: 'image', label: 'Image' }),
    Object.freeze({ id: 'video', label: 'Video' }),
    Object.freeze({ id: 'audio', label: 'Audio & Music' }),
    Object.freeze({ id: '3d', label: '3D' }),
    Object.freeze({ id: 'llm', label: 'LLM / Text' }),
    Object.freeze({ id: 'other', label: 'Other' }),
]);

export const BUILT_IN_PROVIDERS = Object.freeze([
    // Image (15)
    Object.freeze({ id: 'midjourney', name: 'Midjourney', category: 'image' }),
    Object.freeze({ id: 'flux', name: 'FLUX (Black Forest Labs)', category: 'image' }),
    Object.freeze({ id: 'gpt-image', name: 'OpenAI GPT Image', category: 'image' }),
    Object.freeze({ id: 'nanobanana', name: 'Nano Banana (Gemini Image)', category: 'image' }),
    Object.freeze({ id: 'imagen', name: 'Google Imagen', category: 'image' }),
    Object.freeze({ id: 'seedream', name: 'Seedream (ByteDance)', category: 'image' }),
    Object.freeze({ id: 'ideogram', name: 'Ideogram', category: 'image' }),
    Object.freeze({ id: 'recraft', name: 'Recraft', category: 'image' }),
    Object.freeze({ id: 'qwen-image', name: 'Qwen Image', category: 'image' }),
    Object.freeze({ id: 'higgsfield', name: 'Higgsfield', category: 'image' }),
    Object.freeze({ id: 'adobe-firefly', name: 'Adobe Firefly', category: 'image' }),
    Object.freeze({ id: 'leonardo', name: 'Leonardo AI', category: 'image' }),
    Object.freeze({ id: 'comfyui', name: 'ComfyUI (Local)', category: 'image' }),
    Object.freeze({ id: 'sd', name: 'Stable Diffusion / SDXL', category: 'image' }),
    Object.freeze({ id: 'grok-imagine', name: 'Grok Imagine (xAI)', category: 'image' }),

    // Video (10)
    Object.freeze({ id: 'veo', name: 'Google Veo', category: 'video' }),
    Object.freeze({ id: 'kling', name: 'Kling AI', category: 'video' }),
    Object.freeze({ id: 'runway', name: 'Runway', category: 'video' }),
    Object.freeze({ id: 'seedance', name: 'Seedance (ByteDance)', category: 'video' }),
    Object.freeze({ id: 'minimax', name: 'Hailuo / MiniMax', category: 'video' }),
    Object.freeze({ id: 'luma', name: 'Luma Ray / Dream Machine', category: 'video' }),
    Object.freeze({ id: 'wanvideo', name: 'Wan Video', category: 'video' }),
    Object.freeze({ id: 'ltx', name: 'LTX Video (Lightricks)', category: 'video' }),
    Object.freeze({ id: 'hunyuan', name: 'Hunyuan Video', category: 'video' }),
    Object.freeze({ id: 'pika', name: 'Pika', category: 'video' }),

    // Audio & Music (4)
    Object.freeze({ id: 'elevenlabs', name: 'ElevenLabs', category: 'audio' }),
    Object.freeze({ id: 'suno', name: 'Suno', category: 'audio' }),
    Object.freeze({ id: 'udio', name: 'Udio', category: 'audio' }),
    Object.freeze({ id: 'lyria', name: 'Google Lyria', category: 'audio' }),

    // 3D (3)
    Object.freeze({ id: 'meshy', name: 'Meshy', category: '3d' }),
    Object.freeze({ id: 'tripo', name: 'Tripo 3D', category: '3d' }),
    Object.freeze({ id: 'hunyuan-3d', name: 'Hunyuan 3D', category: '3d' }),

    // LLM / Text (3)
    Object.freeze({ id: 'chatgpt', name: 'ChatGPT (OpenAI)', category: 'llm' }),
    Object.freeze({ id: 'claude', name: 'Claude (Anthropic)', category: 'llm' }),
    Object.freeze({ id: 'gemini', name: 'Google Gemini', category: 'llm' }),

    // Other (1)
    Object.freeze({ id: 'others', name: 'Other / Generic', category: 'other' }),
]);

export const LEGACY_PLATFORM_MAP = Object.freeze({
    dalle3: Object.freeze({ id: 'dalle3', name: 'DALL-E 3 (Legacy)', category: 'image', retired: true, suggestedReplacement: 'gpt-image' }),
    sora: Object.freeze({ id: 'sora', name: 'OpenAI Sora (Legacy)', category: 'video', retired: true, suggestedReplacement: 'veo' }),
    sd3: Object.freeze({ id: 'sd3', name: 'Stable Diffusion 3 (Legacy)', category: 'image', retired: true, suggestedReplacement: 'sd' }),
    haiper: Object.freeze({ id: 'haiper', name: 'Haiper AI (Legacy)', category: 'video', retired: true, suggestedReplacement: 'kling' }),
    genmo: Object.freeze({ id: 'genmo', name: 'Genmo (Legacy)', category: 'video', retired: true, suggestedReplacement: 'wanvideo' }),
    mochi: Object.freeze({ id: 'mochi', name: 'Mochi (Legacy)', category: 'video', retired: true, suggestedReplacement: 'wanvideo' }),
    ltk: Object.freeze({ id: 'ltk', name: 'LTK (Legacy)', category: 'video', retired: true, suggestedReplacement: 'ltx' }),
});

export const PLATFORM_ALIASES = Object.freeze({
    nanobanana2: 'nanobanana',
});

export const platformData = (() => {
    const map = {};
    for (const p of BUILT_IN_PROVIDERS) {
        map[p.id] = {
            name: p.name,
            category: p.category,
            icon: p.id === 'midjourney' ? MIDJOURNEY_ICON : genericIcon,
        };
    }
    for (const [id, legacy] of Object.entries(LEGACY_PLATFORM_MAP)) {
        map[id] = {
            name: legacy.name,
            category: legacy.category,
            retired: true,
            suggestedReplacement: legacy.suggestedReplacement,
            icon: genericIcon,
        };
    }
    return Object.freeze(map);
})();

const BUILT_IN_BY_ID = new Map(BUILT_IN_PROVIDERS.map((p) => [p.id, p]));
const CATEGORY_LABEL_MAP = new Map(PROVIDER_CATEGORIES.map((c) => [c.id, c.label]));
const MEDIA_TYPES = Object.freeze([
    Object.freeze({ id: 'image', key: 'mediaTypeImage', icon: 'lucide:image' }),
    Object.freeze({ id: 'video', key: 'mediaTypeVideo', icon: 'lucide:video' }),
    Object.freeze({ id: 'audio', key: 'mediaTypeAudio', icon: 'lucide:music' }),
    Object.freeze({ id: '3d', key: 'mediaType3d', icon: 'lucide:box' }),
    Object.freeze({ id: 'text', key: 'mediaTypeText', icon: 'lucide:file-text' }),
]);

const BACKGROUND_INERT_IDS = [
    'tabs-bar',
    'mobile-tabs-popup',
    'content-area',
    'gantt-container',
    'cloud-sync-indicator',
    'cloud-user-menu',
    'tab-switcher-overlay',
];

export let moodpromptDraggedId = null;
export let _promptIdSeq = 0;

let _listenersBound = false;
let _mobileQuery = null;
let _baselinedStoreRef = null;
const _inertedElements = new Set();
const _openHistoryCardIds = new Set();
const _openVarManagerWatchers = new Set();
let _activeComboboxCloseFn = null;

function _makeIcon(iconName, size = 16, extraClass = '') {
    const icon = document.createElement('iconify-icon');
    icon.setAttribute('icon', iconName);
    icon.setAttribute('width', String(size));
    icon.setAttribute('height', String(size));
    icon.setAttribute('aria-hidden', 'true');
    if (extraClass) icon.className = extraClass;
    return icon;
}

function _isMobileViewport() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
        return window.matchMedia('(max-width: 768px)').matches;
    } catch (_) {
        return false;
    }
}

function _getPanelEl() {
    if (typeof document === 'undefined') return null;
    return dom.moodpromptsPanel || document.getElementById('moodprompts-panel');
}

function _getBackdropEl() {
    if (typeof document === 'undefined') return null;
    return dom.moodpromptsBackdrop || document.getElementById('moodprompts-backdrop');
}

function _getToggleBtnEl() {
    if (typeof document === 'undefined') return null;
    return dom.moodpromptsToggleBtn || document.getElementById('moodprompts-toggle-btn');
}

function _getToggleCountEl() {
    if (typeof document === 'undefined') return null;
    return dom.moodpromptsToggleCount || document.getElementById('moodprompts-toggle-count');
}

function _getActiveProject() {
    if (!Array.isArray(state.projects)) return null;
    return state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId))) || null;
}

function _slugify(str, maxLen = 28) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, maxLen);
}

function _shortUid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID().replace(/-/g, '').slice(0, 6);
    }
    _promptIdSeq += 1;
    return (Date.now().toString(36) + _promptIdSeq.toString(36) + Math.random().toString(36).slice(2, 6)).slice(-6);
}

function _generateImageCacheId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return 'mp_img_' + crypto.randomUUID();
    }
    _promptIdSeq += 1;
    return `mp_img_${Date.now().toString(36)}_${_promptIdSeq}_${Math.random().toString(36).slice(2, 8)}`;
}

export function generatePromptId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    _promptIdSeq += 1;
    return `mp_${Date.now().toString(36)}_${_promptIdSeq}_${Math.random().toString(36).slice(2, 10)}`;
}

function _readableProviderLabel(rawId) {
    const raw = String(rawId || '').trim();
    if (!raw) return 'Custom Provider';
    let cleaned = raw;
    if (/^custom_/i.test(cleaned)) {
        cleaned = cleaned.replace(/^custom_/i, '').replace(/_[a-z0-9]{4,8}$/i, '');
    }
    cleaned = cleaned.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return 'Custom Provider';
    return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()).slice(0, MAX_CUSTOM_PROVIDER_NAME);
}

function _normalizeProviderId(rawId) {
    const raw = String(rawId || '').trim();
    if (!raw) return 'midjourney';
    const lower = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(PLATFORM_ALIASES, lower)) {
        return PLATFORM_ALIASES[lower];
    }
    if (BUILT_IN_BY_ID.has(lower)) return lower;
    if (Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, lower)) return lower;
    return raw;
}

function _normalizeCustomProviderEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawName = String(raw.name ?? raw.label ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_CUSTOM_PROVIDER_NAME).trim();
    const rawId = String(raw.id || '').trim();
    const name = rawName || (rawId ? _readableProviderLabel(rawId) : '');
    if (!name) return null;
    const builtInMatch = BUILT_IN_PROVIDERS.find(
        (p) => p.name.toLowerCase() === name.toLowerCase() || p.id.toLowerCase() === rawId.toLowerCase()
    );
    if (builtInMatch) return null;
    const slug = _slugify(name, 24) || 'provider';
    const id = rawId && /^[a-zA-Z0-9._-]+$/.test(rawId) ? rawId : `custom_${slug}_${_shortUid()}`;
    const createdAt = Number(raw.createdAt);
    return {
        id,
        name,
        category: 'custom',
        createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
    };
}

function _normalizeParams(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const lorasStr = Array.isArray(src.loras)
        ? src.loras.map((l) => String(l || '').trim()).filter(Boolean).join(', ')
        : (src.loras == null ? '' : String(src.loras));
    return {
        model: src.model == null ? '' : String(src.model),
        seed: src.seed == null ? '' : String(src.seed),
        steps: src.steps === '' || src.steps == null ? '' : (Number.isFinite(Number(src.steps)) ? Number(src.steps) : String(src.steps)),
        cfg: src.cfg === '' || src.cfg == null ? '' : (Number.isFinite(Number(src.cfg)) ? Number(src.cfg) : String(src.cfg)),
        aspectRatio: src.aspectRatio == null ? '' : String(src.aspectRatio),
        sampler: src.sampler == null ? '' : String(src.sampler),
        loras: lorasStr,
    };
}

function _normalizeVersions(rawVersions, legacyPrevious, fallbackTs) {
    const out = [];
    if (Array.isArray(rawVersions)) {
        for (const v of rawVersions) {
            if (!v || typeof v !== 'object') continue;
            const ts = Number(v.savedAt);
            out.push({
                text: v.text == null ? '' : String(v.text),
                negativePrompt: v.negativePrompt == null ? '' : String(v.negativePrompt),
                savedAt: Number.isFinite(ts) && ts > 0 ? ts : fallbackTs,
            });
        }
    }
    if (legacyPrevious !== undefined && legacyPrevious !== null && out.length === 0) {
        out.push({
            text: String(legacyPrevious),
            negativePrompt: '',
            savedAt: fallbackTs,
        });
    }
    if (out.length > MAX_PROMPT_VERSIONS) {
        return out.slice(out.length - MAX_PROMPT_VERSIONS);
    }
    return out;
}

function _storeInlineDataUrlInCache(dataUrl, preferredKey = null) {
    if (!_isSafeInlineImageDataUrl(dataUrl)) return null;
    const clean = dataUrl.trim();
    const cache = state.globalImageCache || (state.globalImageCache = {});
    const safePref = (
        typeof preferredKey === 'string'
        && /^[a-zA-Z0-9._-]+$/.test(preferredKey)
        && preferredKey !== '__proto__'
        && preferredKey !== 'constructor'
        && preferredKey !== 'prototype'
    ) ? preferredKey : null;
    if (safePref) {
        if (cache[safePref] === clean) {
            ensureImageInCache(clean);
            return safePref;
        }
        if (!Object.prototype.hasOwnProperty.call(cache, safePref)) {
            const existing = Object.keys(cache).find((k) => cache[k] === clean);
            if (existing) {
                ensureImageInCache(clean);
                return existing;
            }
            cache[safePref] = clean;
            markMediaCacheDirty('image');
            ensureImageInCache(clean);
            return safePref;
        }
    }
    const existing = Object.keys(cache).find((k) => cache[k] === clean);
    if (existing) {
        ensureImageInCache(clean);
        return existing;
    }
    const id = _generateImageCacheId();
    cache[id] = clean;
    markMediaCacheDirty('image');
    ensureImageInCache(clean);
    return id;
}

function _decoupleImageSlotRef(primaryId, legacyRef, imageMap = null, { requireCachedKey = false } = {}) {
    const candidates = [primaryId, legacyRef];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const trimmed = candidate.trim();
        if (!trimmed) continue;

        if (_isSafeInlineImageDataUrl(trimmed)) {
            return _storeInlineDataUrlInCache(trimmed);
        }

        if (
            trimmed.startsWith('mp_img_')
            && state.globalImageCache
            && Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed)
            && _isSafeInlineImageDataUrl(state.globalImageCache[trimmed])
        ) {
            return trimmed;
        }

        if (imageMap && typeof imageMap === 'object' && Object.prototype.hasOwnProperty.call(imageMap, trimmed)) {
            const mapped = imageMap[trimmed];
            if (_isSafeInlineImageDataUrl(mapped)) {
                return _storeInlineDataUrlInCache(mapped, trimmed);
            }
        }

        if (state.globalImageCache && Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed)) {
            const cachedVal = state.globalImageCache[trimmed];
            if (_isSafeInlineImageDataUrl(cachedVal)) {
                return trimmed;
            }
        }

        // Unsafe URL schemes (http:, https:, javascript:, //) rejected strictly by _isSafeImportedImageRef
        const allowed = requireCachedKey ? state.globalImageCache : null;
        if (!_isSafeImportedImageRef(trimmed, allowed)) {
            continue;
        }
        return trimmed;
    }
    return null;
}

function _pruneTombstoneMap(map, maxEntries) {
    if (!map || typeof map !== 'object') return {};
    const entries = Object.entries(map)
        .filter(([k, v]) => k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && Number.isFinite(Number(v)) && Number(v) > 0)
        .map(([k, v]) => [k, Math.round(Number(v))]);
    if (entries.length > maxEntries) {
        entries.sort((a, b) => b[1] - a[1]);
        entries.length = maxEntries;
    }
    const next = {};
    for (const [k, v] of entries) next[k] = v;
    return next;
}

function _recordDeletedPrompt(store, promptId, ts = Date.now()) {
    if (!store || promptId == null) return;
    const id = String(promptId).trim();
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') return;
    if (!store.deletedPrompts || typeof store.deletedPrompts !== 'object' || Array.isArray(store.deletedPrompts)) {
        store.deletedPrompts = {};
    }
    store.deletedPrompts[id] = Math.round(Number(ts) || Date.now());
    if (Object.keys(store.deletedPrompts).length > 500) {
        store.deletedPrompts = _pruneTombstoneMap(store.deletedPrompts, 500);
    }
}

function _clearDeletedPrompt(store, promptId) {
    if (!store || promptId == null || !store.deletedPrompts || typeof store.deletedPrompts !== 'object') return;
    delete store.deletedPrompts[String(promptId).trim()];
}

function _recordVariableChange(store, key, deleted = false, ts = Date.now()) {
    if (!store || key == null) return;
    const cleanKey = String(key).trim();
    if (!cleanKey || cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') return;
    if (!store.variableMeta || typeof store.variableMeta !== 'object' || Array.isArray(store.variableMeta)) {
        store.variableMeta = {};
    }
    const stamp = Math.round(Number(ts) || Date.now());
    store.variableMeta[cleanKey] = deleted ? { updatedAt: stamp, deleted: true } : { updatedAt: stamp };
}

function _recordDeletedCustomProvider(store, providerId, ts = Date.now()) {
    if (!store || providerId == null) return;
    const id = String(providerId).trim();
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') return;
    if (!store.deletedCustomProviders || typeof store.deletedCustomProviders !== 'object' || Array.isArray(store.deletedCustomProviders)) {
        store.deletedCustomProviders = {};
    }
    store.deletedCustomProviders[id] = Math.round(Number(ts) || Date.now());
    if (Object.keys(store.deletedCustomProviders).length > 200) {
        store.deletedCustomProviders = _pruneTombstoneMap(store.deletedCustomProviders, 200);
    }
}

const _normalizedPromptsWeak = new WeakSet();
let _cachedSharedBundleSource = null;
let _cachedSharedBundleStore = null;

function _getActiveProjectGroup() {
    if (!Array.isArray(state.projects) || !Array.isArray(state.projectGroups)) return null;
    const activeProj = state.projects.find((p) => p && String(p.id) === String(state.activeProjectId));
    if (!activeProj || !activeProj.groupId) return null;
    return state.projectGroups.find((g) => g && String(g.id) === String(activeProj.groupId)) || null;
}

function _ensureStore() {
    if (isShareReadOnly()) {
        const sharedMp = state._sharedBundleMoodprompts;
        if (sharedMp && typeof sharedMp === 'object') {
            if (_cachedSharedBundleSource !== sharedMp || !_cachedSharedBundleStore) {
                _cachedSharedBundleSource = sharedMp;
                _cachedSharedBundleStore = normalizeMoodpromptsStore({
                    schemaVersion: 2,
                    prompts: Array.isArray(sharedMp.prompts) ? sharedMp.prompts : [],
                    customProviders: Array.isArray(sharedMp.customProviders) ? sharedMp.customProviders : [],
                    variables: (sharedMp.variables && typeof sharedMp.variables === 'object') ? sharedMp.variables : {},
                });
            }
            return _cachedSharedBundleStore;
        }
        return createDefaultMoodpromptsStore();
    }
    _cachedSharedBundleSource = null;
    _cachedSharedBundleStore = null;

    const current = state.moodpromptsStore;
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
        state.moodpromptsStore = createDefaultMoodpromptsStore();
    } else if (current.schemaVersion !== 2 || !Array.isArray(current.prompts) || !Array.isArray(current.customProviders) || !current.uiState || typeof current.variables !== 'object') {
        const normalized = normalizeMoodpromptsStore(current);
        current.schemaVersion = 2;
        current.updatedAt = normalized.updatedAt;
        current.prompts = normalized.prompts;
        current.variables = normalized.variables;
        current.variableMeta = normalized.variableMeta;
        current.customProviders = normalized.customProviders;
        current.deletedPrompts = normalized.deletedPrompts;
        current.deletedCustomProviders = normalized.deletedCustomProviders;
        current.uiState = normalized.uiState;
    }

    const store = state.moodpromptsStore;
    if (!store.variables || typeof store.variables !== 'object' || Array.isArray(store.variables)) {
        store.variables = {};
    }
    if (!store.variableMeta || typeof store.variableMeta !== 'object' || Array.isArray(store.variableMeta)) {
        store.variableMeta = {};
    }
    if (!store.deletedPrompts || typeof store.deletedPrompts !== 'object' || Array.isArray(store.deletedPrompts)) {
        store.deletedPrompts = {};
    }
    if (!store.deletedCustomProviders || typeof store.deletedCustomProviders !== 'object' || Array.isArray(store.deletedCustomProviders)) {
        store.deletedCustomProviders = {};
    }
    if (store.uiState.projectScope !== 'project') {
        store.uiState.projectScope = 'all';
    }

    // Deduplicate & normalize customProviders in-place only when needed
    let needsCpClean = false;
    const seenCpIds = new Set();
    const seenCpNames = new Set();
    for (const rawCp of store.customProviders) {
        if (!rawCp || typeof rawCp !== 'object' || rawCp.category !== 'custom' || !rawCp.id || !rawCp.name) {
            needsCpClean = true;
            break;
        }
        const lowerName = String(rawCp.name).toLowerCase();
        if (seenCpIds.has(rawCp.id) || seenCpNames.has(lowerName)) {
            needsCpClean = true;
            break;
        }
        seenCpIds.add(rawCp.id);
        seenCpNames.add(lowerName);
    }
    if (needsCpClean) {
        const cleanIds = new Set();
        const cleanNames = new Set();
        const cleanCps = [];
        for (const rawCp of store.customProviders) {
            const cp = _normalizeCustomProviderEntry(rawCp);
            if (!cp) continue;
            const lowerName = cp.name.toLowerCase();
            if (cleanIds.has(cp.id) || cleanNames.has(lowerName)) continue;
            cleanIds.add(cp.id);
            cleanNames.add(lowerName);
            cleanCps.push(cp);
        }
        store.customProviders = cleanCps;
    }

    // Normalize prompts lazily & in-place so existing card closures retain live prompt references
    const seenIds = new Set();
    for (let i = 0; i < store.prompts.length; i++) {
        const raw = store.prompts[i];
        if (!raw || typeof raw !== 'object') continue;
        if (
            _normalizedPromptsWeak.has(raw)
            && raw.id
            && !seenIds.has(String(raw.id))
            && raw.previous === undefined
            && raw.image1 === undefined
            && raw.image2 === undefined
        ) {
            seenIds.add(String(raw.id));
            continue;
        }
        const normalizedPrompt = _normalizePrompt(raw, {
            store,
            seenIds,
            autoRegisterForeign: false,
        });
        if (normalizedPrompt) {
            delete raw.previous;
            delete raw.image1;
            delete raw.image2;
            Object.assign(raw, normalizedPrompt);
            _normalizedPromptsWeak.add(raw);
            seenIds.add(String(raw.id));
        }
    }

    state.moodpromptFilterPlatform = store.uiState.filterPlatform || 'all';
    state.moodpromptSearchQuery = store.uiState.searchQuery || '';
    return store;
}

function _normalizePrompt(raw, { store = null, seenIds = null, imageMap = null, autoRegisterForeign = false, providerIdRemap = null, requireCachedKey = false } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const targetStore = store || state.moodpromptsStore || createDefaultMoodpromptsStore();
    const now = Date.now();
    const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now;
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt;

    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : (typeof raw.id === 'number' ? String(raw.id) : '');
    if (!id || (seenIds && seenIds.has(id))) {
        id = generatePromptId();
        while (seenIds && seenIds.has(id)) {
            id = generatePromptId();
        }
    }

    let rawPlatform = _normalizeProviderId(raw.platform);
    if (providerIdRemap && providerIdRemap.has(rawPlatform)) {
        rawPlatform = providerIdRemap.get(rawPlatform);
    }
    let platformLabel = typeof raw.platformLabel === 'string' && raw.platformLabel.trim() ? raw.platformLabel.trim() : '';

    if (rawPlatform === 'nanobanana' && platformLabel.toLowerCase() === 'nano banana 2') {
        platformLabel = BUILT_IN_BY_ID.get('nanobanana').name;
    }

    const builtIn = BUILT_IN_BY_ID.get(rawPlatform);
    const legacy = Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, rawPlatform) ? LEGACY_PLATFORM_MAP[rawPlatform] : null;
    const customMatch = (targetStore.customProviders || []).find((cp) => cp && cp.id === rawPlatform);

    if (builtIn) {
        platformLabel = builtIn.name;
    } else if (legacy) {
        platformLabel = legacy.name;
    } else if (customMatch) {
        platformLabel = customMatch.name;
    } else {
        const readable = platformLabel || _readableProviderLabel(rawPlatform);
        platformLabel = readable;
        if (autoRegisterForeign && rawPlatform) {
            const byName = (targetStore.customProviders || []).find((cp) => cp && cp.name.toLowerCase() === readable.toLowerCase());
            const builtInByName = BUILT_IN_PROVIDERS.find((p) => p.name.toLowerCase() === readable.toLowerCase() || p.id.toLowerCase() === rawPlatform.toLowerCase());
            if (builtInByName) {
                rawPlatform = builtInByName.id;
                platformLabel = builtInByName.name;
            } else if (byName) {
                rawPlatform = byName.id;
                platformLabel = byName.name;
            } else {
                const safeId = /^[a-zA-Z0-9._-]+$/.test(rawPlatform) ? rawPlatform : `custom_${_slugify(readable, 24) || 'provider'}_${_shortUid()}`;
                const entry = {
                    id: safeId,
                    name: readable.slice(0, MAX_CUSTOM_PROVIDER_NAME),
                    category: 'custom',
                    createdAt: now,
                };
                targetStore.customProviders.push(entry);
                rawPlatform = entry.id;
                platformLabel = entry.name;
            }
        }
    }

    const mediaType = MEDIA_TYPES.some((m) => m.id === raw.mediaType) ? raw.mediaType : 'image';
    const image1Id = _decoupleImageSlotRef(raw.image1Id, raw.image1, imageMap, { requireCachedKey });
    const image2Id = _decoupleImageSlotRef(raw.image2Id, raw.image2, imageMap, { requireCachedKey });

    const out = {
        id,
        title: raw.title == null ? '' : String(raw.title),
        platform: rawPlatform,
        platformLabel,
        mediaType,
        text: raw.text == null ? '' : String(raw.text),
        negativePrompt: raw.negativePrompt == null ? '' : String(raw.negativePrompt),
        params: _normalizeParams(raw.params),
        versions: _normalizeVersions(raw.versions, raw.previous, updatedAt),
        image1Id,
        image2Id,
        tags: [],
        favorite: Boolean(raw.favorite),
        status: ['draft', 'ready', 'archived'].includes(raw.status) ? raw.status : 'draft',
        collapsed: Boolean(raw.collapsed),
        sourceBoard: typeof raw.sourceBoard === 'string' && raw.sourceBoard.trim() ? raw.sourceBoard.trim() : null,
        projectGroupId: typeof raw.projectGroupId === 'string' && raw.projectGroupId.trim() ? raw.projectGroupId.trim() : null,
        createdAt,
        updatedAt,
    };

    if (Array.isArray(raw.tags)) {
        addUniquePromptTags(out, raw.tags);
    }

    return out;
}

function _serializeMoodpromptsStore(store = _ensureStore()) {
    return JSON.stringify({
        prompts: Array.isArray(store.prompts) ? store.prompts : [],
        variables: (store.variables && typeof store.variables === 'object') ? store.variables : {},
        customProviders: Array.isArray(store.customProviders) ? store.customProviders : [],
    });
}

function _ensureMoodpromptsHistoryBaseline() {
    if (isShareReadOnly()) return;
    const store = _ensureStore();
    const rawScope = HistoryManager.getRawScope(MOODPROMPTS_HISTORY_SCOPE);
    if (!rawScope || !Array.isArray(rawScope.stack) || rawScope.stack.length === 0) {
        HistoryManager.ensureScope(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(store));
        _baselinedStoreRef = store;
        return;
    }
    if (
        _baselinedStoreRef !== store
        && !HistoryManager.canUndo(MOODPROMPTS_HISTORY_SCOPE)
        && !HistoryManager.canRedo(MOODPROMPTS_HISTORY_SCOPE)
    ) {
        HistoryManager.resetScope(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(store));
        _baselinedStoreRef = store;
    }
}

function _recordMoodpromptsHistoryMutation(coalesceKey = null) {
    if (isShareReadOnly()) return false;
    const store = _ensureStore();
    _ensureMoodpromptsHistoryBaseline();
    store.updatedAt = Date.now();
    const recorded = HistoryManager.record(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(store), { coalesceKey });
    updateMoodpromptsUndoRedoButtonState();
    return recorded;
}

function _alignMoodpromptsCurrentHistorySnapshot() {
    if (isShareReadOnly()) return false;
    const store = _ensureStore();
    return HistoryManager.alignCurrentSnapshot(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(store));
}

export function applyMoodpromptsSnapshot(snapStr) {
    moodpromptDraggedId = null;
    const store = _ensureStore();
    const prevPromptIds = new Set((store.prompts || []).map((p) => p && p.id != null ? String(p.id) : '').filter(Boolean));
    const prevVars = { ...(store.variables || {}) };
    const prevCpIds = new Set((store.customProviders || []).map((cp) => cp && cp.id != null ? String(cp.id) : '').filter(Boolean));
    try {
        const parsed = JSON.parse(snapStr);
        const rawPrompts = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
        const rawVars = (parsed?.variables && typeof parsed.variables === 'object' && !Array.isArray(parsed.variables))
            ? parsed.variables
            : {};
        const rawCps = Array.isArray(parsed?.customProviders) ? parsed.customProviders : [];

        const now = Date.now();
        store.customProviders = rawCps.map(_normalizeCustomProviderEntry).filter(Boolean);
        store.variables = { ...rawVars };
        const seenIds = new Set();
        store.prompts = rawPrompts
            .map((p) => _normalizePrompt(p, { store, seenIds, autoRegisterForeign: false }))
            .filter(Boolean);

        const restoredPromptIds = new Set();
        for (const p of store.prompts) {
            const id = String(p.id);
            restoredPromptIds.add(id);
            _clearDeletedPrompt(store, id);
            p.updatedAt = Math.max(Number(p.updatedAt) || 0, now);
        }
        for (const oldId of prevPromptIds) {
            if (!restoredPromptIds.has(oldId)) {
                _recordDeletedPrompt(store, oldId, now);
            }
        }

        const allVarKeys = new Set([...Object.keys(prevVars), ...Object.keys(store.variables)]);
        for (const k of allVarKeys) {
            const hasNext = Object.prototype.hasOwnProperty.call(store.variables, k);
            const hasPrev = Object.prototype.hasOwnProperty.call(prevVars, k);
            if (hasNext) {
                if (!hasPrev || prevVars[k] !== store.variables[k]) {
                    _recordVariableChange(store, k, false, now);
                }
            } else if (hasPrev) {
                _recordVariableChange(store, k, true, now);
            }
        }

        const restoredCpIds = new Set();
        for (const cp of store.customProviders) {
            restoredCpIds.add(String(cp.id));
            if (store.deletedCustomProviders) delete store.deletedCustomProviders[cp.id];
        }
        for (const oldCpId of prevCpIds) {
            if (!restoredCpIds.has(oldCpId)) {
                _recordDeletedCustomProvider(store, oldCpId, now);
            }
        }

        store.updatedAt = now;
    } catch (err) {
        console.error('Failed to restore Moodprompts history snapshot', err);
        return false;
    }

    _syncProviderFilterOptions();
    _syncTagFilterOptions();
    updateTagsDatalist(store);
    _syncToggleBadge();
    renderMoodpromptsPanel();
    updateMoodpromptsUndoRedoButtonState();
    void saveMoodpromptsStore(false);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', { detail: { action: 'history' } }));
    }
    return true;
}

// Legacy compatibility wrapper for board-style snapshot calls
export function applyMoodpromptSnapshot(project, snapStr) {
    if (project && project.type === 'moodprompt' && project.data) {
        try {
            const parsed = JSON.parse(snapStr);
            project.data.prompts = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
            project.data.variables = (parsed?.variables && typeof parsed.variables === 'object') ? parsed.variables : {};
        } catch (_) {}
        return;
    }
    applyMoodpromptsSnapshot(snapStr);
}

HistoryManager.registerScopeHandler(MOODPROMPTS_HISTORY_SCOPE, {
    serialize: () => _serializeMoodpromptsStore(_ensureStore()),
    apply: (_ctx, snapStr) => applyMoodpromptsSnapshot(snapStr),
});

export function undoMoodprompts() {
    if (isShareReadOnly()) return false;
    _ensureMoodpromptsHistoryBaseline();
    const prev = HistoryManager.undo(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(_ensureStore()));
    if (prev == null) {
        updateMoodpromptsUndoRedoButtonState();
        return false;
    }
    const ok = applyMoodpromptsSnapshot(prev);
    updateMoodpromptsUndoRedoButtonState();
    return ok;
}

export function redoMoodprompts() {
    if (isShareReadOnly()) return false;
    const next = HistoryManager.redo(MOODPROMPTS_HISTORY_SCOPE);
    if (next == null) {
        updateMoodpromptsUndoRedoButtonState();
        return false;
    }
    const ok = applyMoodpromptsSnapshot(next);
    updateMoodpromptsUndoRedoButtonState();
    return ok;
}

export function getMoodpromptUiState(target = null) {
    if (target && target.type === 'moodprompt') {
        if (!target.uiState || typeof target.uiState !== 'object') {
            target.uiState = { filterPlatform: 'all', searchQuery: '' };
        }
        return target.uiState;
    }
    return _ensureStore().uiState;
}

export function addUniquePromptTags(prompt, rawTags) {
    if (!prompt) return false;
    if (!Array.isArray(prompt.tags)) prompt.tags = [];
    const seen = new Set(prompt.tags.map((tag) => String(tag || '').trim().toLowerCase()).filter(Boolean));
    let added = false;
    (rawTags || []).forEach((raw) => {
        const clean = String(raw || '').trim();
        const norm = clean.toLowerCase();
        if (!clean || seen.has(norm)) return;
        seen.add(norm);
        prompt.tags.push(clean);
        added = true;
    });
    return added;
}

export function clearMoodpromptDropIndicator(listEl) {
    const scope = listEl || (typeof document !== 'undefined' ? document : null);
    if (!scope) return;
    scope.querySelectorAll('.mp-drop-indicator, .prompt-drop-indicator').forEach((el) => el.remove());
    scope.querySelectorAll('.mp-card.drag-over-before, .mp-card.drag-over-after, .prompt-card.drag-over-before, .prompt-card.drag-over-after').forEach((el) => {
        el.classList.remove('drag-over-before', 'drag-over-after');
    });
}

export function resolveMoodpromptDropTarget(promptList, e) {
    if (!promptList) return null;
    const cards = Array.from(promptList.querySelectorAll('.mp-card, .prompt-card'));
    if (!cards.length) return null;
    const directCard = e?.target?.closest ? e.target.closest('.mp-card, .prompt-card') : null;
    if (directCard && promptList.contains(directCard)) {
        const rect = directCard.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        const position = e.clientY < midY ? 'before' : 'after';
        return { targetCard: directCard, targetId: directCard.dataset.promptId, position };
    }
    for (const card of cards) {
        const rect = card.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY < midY) {
            return { targetCard: card, targetId: card.dataset.promptId, position: 'before' };
        }
    }
    const lastCard = cards[cards.length - 1];
    return { targetCard: lastCard, targetId: lastCard.dataset.promptId, position: 'after' };
}

export function resolveVariablesDetailed(text, extraVars = null, baseVarsOverride = null) {
    const str = text == null ? '' : String(text);
    if (!str) return { resolved: '', missing: [] };
    const store = _ensureStore();
    const storeVars = (store.variables && typeof store.variables === 'object' && !Array.isArray(store.variables))
        ? store.variables
        : {};
    const activeGroup = _getActiveProjectGroup();
    const projectVars = (activeGroup && activeGroup.sharedVariables && typeof activeGroup.sharedVariables === 'object' && !Array.isArray(activeGroup.sharedVariables))
        ? activeGroup.sharedVariables
        : {};
    const baseVars = (baseVarsOverride && typeof baseVarsOverride === 'object' && !Array.isArray(baseVarsOverride))
        ? baseVarsOverride
        : { ...storeVars, ...projectVars };
    const merged = (extraVars && typeof extraVars === 'object' && !Array.isArray(extraVars))
        ? { ...baseVars, ...extraVars }
        : { ...baseVars };

    const missing = [];
    const seenMissing = new Set();
    const resolved = str.replace(/\{\{([^{}]+)\}\}/g, (fullMatch, rawKey) => {
        const trimmedKey = String(rawKey || '').trim();
        if (!trimmedKey) return fullMatch;
        if (Object.prototype.hasOwnProperty.call(merged, rawKey)) {
            const val = merged[rawKey];
            return val == null ? '' : String(val);
        }
        if (Object.prototype.hasOwnProperty.call(merged, trimmedKey)) {
            const val = merged[trimmedKey];
            return val == null ? '' : String(val);
        }
        if (!seenMissing.has(trimmedKey)) {
            seenMissing.add(trimmedKey);
            missing.push(trimmedKey);
        }
        return fullMatch;
    });

    return { resolved, missing };
}

export function getProviderMeta(platformId, fallbackLabel = '', customProvidersOverride = null) {
    const id = _normalizeProviderId(platformId);
    if (BUILT_IN_BY_ID.has(id)) {
        const entry = BUILT_IN_BY_ID.get(id);
        return {
            id: entry.id,
            name: entry.name,
            category: entry.category,
            categoryLabel: CATEGORY_LABEL_MAP.get(entry.category) || entry.category,
            retired: false,
        };
    }
    if (Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, id)) {
        const leg = LEGACY_PLATFORM_MAP[id];
        return {
            id: leg.id,
            name: leg.name,
            category: 'legacy',
            categoryLabel: 'Legacy',
            retired: true,
            suggestedReplacement: leg.suggestedReplacement,
        };
    }
    const customList = Array.isArray(customProvidersOverride)
        ? customProvidersOverride
        : (_ensureStore().customProviders || []);
    const custom = customList.find((cp) => cp && cp.id === id);
    if (custom) {
        return {
            id: custom.id,
            name: custom.name,
            category: 'custom',
            categoryLabel: 'Custom',
            retired: false,
        };
    }
    const safeLabel = (typeof fallbackLabel === 'string' && fallbackLabel.trim())
        ? fallbackLabel.trim()
        : _readableProviderLabel(id);
    return {
        id,
        name: safeLabel,
        category: 'custom',
        categoryLabel: 'Custom',
        retired: false,
        missingFromCatalog: true,
    };
}

function _getAllProvidersGrouped({ includeLegacyId = null, customProvidersOverride = null } = {}) {
    const store = _ensureStore();
    const customList = Array.isArray(customProvidersOverride) ? customProvidersOverride : (store.customProviders || []);
    const groups = [];

    if (customList.length > 0) {
        groups.push({
            id: 'custom',
            label: 'Custom',
            options: customList.map((cp) => ({
                id: cp.id,
                name: cp.name,
                category: 'custom',
                categoryLabel: 'Custom',
                isCustom: true,
            })),
        });
    }

    for (const cat of PROVIDER_CATEGORIES) {
        if (cat.id === 'custom') continue;
        const items = BUILT_IN_PROVIDERS
            .filter((p) => p.category === cat.id)
            .map((p) => ({
                id: p.id,
                name: p.name,
                category: p.category,
                categoryLabel: cat.label,
                isCustom: false,
            }));
        if (items.length > 0) {
            groups.push({ id: cat.id, label: cat.label, options: items });
        }
    }

    if (includeLegacyId && Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, includeLegacyId)) {
        const leg = LEGACY_PLATFORM_MAP[includeLegacyId];
        groups.push({
            id: 'legacy',
            label: 'Legacy',
            options: [{
                id: leg.id,
                name: leg.name,
                category: 'legacy',
                categoryLabel: 'Legacy',
                isCustom: false,
                retired: true,
            }],
        });
    }

    return groups;
}

function _refreshAllCardCombos() {
    const panel = _getPanelEl();
    if (!panel) return;
    const store = _ensureStore();
    panel.querySelectorAll('.mp-card').forEach((card) => {
        const pid = card.dataset.promptId;
        const prompt = store.prompts.find((p) => String(p.id) === String(pid));
        if (!prompt) return;
        const input = card.querySelector('.mp-provider-input');
        const lb = card.querySelector('.mp-provider-listbox');
        if (input && document.activeElement !== input) {
            input.value = getProviderMeta(prompt.platform, prompt.platformLabel).name;
        }
        if (lb && !lb.hidden && typeof lb._refreshOptions === 'function') {
            lb._refreshOptions();
        }
    });
}

function _syncProviderFilterOptions() {
    if (typeof document === 'undefined') return;
    const select = document.getElementById('mp-filter-platform');
    if (!select) return;
    const store = _ensureStore();
    const prevValue = store.uiState.filterPlatform || select.value || 'all';

    select.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = t('allProviders');
    select.appendChild(allOpt);

    const usedLegacyIds = new Set();
    for (const p of store.prompts) {
        if (p && Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, p.platform)) {
            usedLegacyIds.add(p.platform);
        }
    }

    const groups = _getAllProvidersGrouped();
    for (const grp of groups) {
        const optgroup = document.createElement('optgroup');
        optgroup.label = grp.label;
        for (const optData of grp.options) {
            const opt = document.createElement('option');
            opt.value = optData.id;
            opt.textContent = optData.name;
            optgroup.appendChild(opt);
        }
        select.appendChild(optgroup);
    }

    if (usedLegacyIds.size > 0) {
        const legGroup = document.createElement('optgroup');
        legGroup.label = 'Legacy';
        for (const legId of usedLegacyIds) {
            const leg = LEGACY_PLATFORM_MAP[legId];
            if (!leg) continue;
            const opt = document.createElement('option');
            opt.value = leg.id;
            opt.textContent = leg.name;
            legGroup.appendChild(opt);
        }
        select.appendChild(legGroup);
    }

    const validValues = new Set(Array.from(select.options).map((o) => o.value));
    const nextValue = validValues.has(prevValue) ? prevValue : 'all';
    select.value = nextValue;
    store.uiState.filterPlatform = nextValue;
    state.moodpromptFilterPlatform = nextValue;
}

function _syncTagFilterOptions() {
    if (typeof document === 'undefined') return;
    const select = document.getElementById('mp-filter-tag');
    if (!select) return;
    const store = _ensureStore();
    const prevValue = store.uiState.filterTag || select.value || 'all';

    const tagMap = new Map();
    for (const p of store.prompts) {
        if (!p || !Array.isArray(p.tags)) continue;
        for (const rawTag of p.tags) {
            const clean = String(rawTag || '').trim();
            if (!clean) continue;
            const lower = clean.toLowerCase();
            if (!tagMap.has(lower)) tagMap.set(lower, clean);
        }
    }

    select.replaceChildren();
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = t('allTags');
    select.appendChild(allOpt);

    Array.from(tagMap.entries())
        .sort((a, b) => a[1].localeCompare(b[1]))
        .forEach(([lower, display]) => {
            const opt = document.createElement('option');
            opt.value = lower;
            opt.textContent = display;
            select.appendChild(opt);
        });

    const validValues = new Set(Array.from(select.options).map((o) => o.value));
    const nextValue = validValues.has(prevValue) ? prevValue : 'all';
    select.value = nextValue;
    store.uiState.filterTag = nextValue;
}

function _syncToggleBadge() {
    const store = _ensureStore();
    const count = store.prompts.length;
    const badge = _getToggleCountEl();
    if (badge) {
        badge.textContent = String(count);
        badge.hidden = count === 0;
    }
}

export function addCustomProvider(rawName, opts = {}) {
    if (isShareReadOnly()) return null;
    const collapsed = String(rawName ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, MAX_CUSTOM_PROVIDER_NAME)
        .trim();
    if (!collapsed) return null;

    const lower = collapsed.toLowerCase();
    const builtInMatch = BUILT_IN_PROVIDERS.find(
        (p) => p.name.toLowerCase() === lower || p.id.toLowerCase() === lower
    );
    if (builtInMatch) {
        return { id: builtInMatch.id, name: builtInMatch.name, category: builtInMatch.category };
    }

    const store = _ensureStore();
    const existingCustom = store.customProviders.find(
        (cp) => cp && (cp.name.toLowerCase() === lower || cp.id.toLowerCase() === lower)
    );
    if (existingCustom) {
        return existingCustom;
    }

    const slug = _slugify(collapsed, 24) || 'provider';
    let id = `custom_${slug}_${_shortUid()}`;
    while (store.customProviders.some((cp) => cp && cp.id === id)) {
        id = `custom_${slug}_${_shortUid()}`;
    }

    const entry = {
        id,
        name: collapsed,
        category: 'custom',
        createdAt: Date.now(),
    };

    if (!opts._deferHistory) {
        _ensureMoodpromptsHistoryBaseline();
    }
    store.customProviders.push(entry);
    if (store.deletedCustomProviders) delete store.deletedCustomProviders[entry.id];
    store.updatedAt = Date.now();
    if (!opts._deferHistory) {
        _recordMoodpromptsHistoryMutation();
        void saveMoodpromptsStore(false);
    }

    _syncProviderFilterOptions();
    _refreshAllCardCombos();

    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', {
            detail: { provider: entry, action: 'add' },
        }));
    }
    return entry;
}

export function removeCustomProvider(providerId) {
    if (isShareReadOnly() || !providerId) return false;
    const store = _ensureStore();
    const idx = store.customProviders.findIndex((cp) => cp && cp.id === providerId);
    if (idx < 0) return false;

    const removed = store.customProviders[idx];
    _ensureMoodpromptsHistoryBaseline();
    // Preserve readable platformLabel snapshot on any prompt still referencing this custom provider
    for (const prompt of store.prompts) {
        if (prompt && prompt.platform === providerId) {
            if (!prompt.platformLabel || !prompt.platformLabel.trim()) {
                prompt.platformLabel = removed.name;
            }
        }
    }
    store.customProviders.splice(idx, 1);
    _recordDeletedCustomProvider(store, providerId, Date.now());
    if (store.uiState.filterPlatform === providerId) {
        store.uiState.filterPlatform = 'all';
        state.moodpromptFilterPlatform = 'all';
    }
    _recordMoodpromptsHistoryMutation();
    void saveMoodpromptsStore(false);

    _syncProviderFilterOptions();
    renderMoodpromptsPanel();

    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', {
            detail: { provider: removed, removedId: providerId, action: 'remove' },
        }));
    }
    return true;
}

export function updateTagsDatalist(source = null) {
    if (typeof document === 'undefined') return;
    let datalist = document.getElementById('moodprompt-tags-list');
    if (!datalist) {
        datalist = document.createElement('datalist');
        datalist.id = 'moodprompt-tags-list';
        document.body.appendChild(datalist);
    }
    const promptsList = (source && source.data && Array.isArray(source.data.prompts))
        ? source.data.prompts
        : _ensureStore().prompts;
    const allTags = new Set();
    promptsList.forEach((p) => {
        if (p && Array.isArray(p.tags)) {
            p.tags.forEach((tag) => {
                const clean = String(tag || '').trim();
                if (clean) allTags.add(clean);
            });
        }
    });
    datalist.replaceChildren();
    Array.from(allTags).sort().forEach((tag) => {
        const option = document.createElement('option');
        option.value = tag;
        datalist.appendChild(option);
    });
}

function _refreshLivePreviewsAndWarningsInPanel() {
    const panel = _getPanelEl();
    if (!panel || panel.hidden) return;
    panel.querySelectorAll('.mp-card').forEach((card) => {
        if (typeof card._refreshVarPreview === 'function') {
            card._refreshVarPreview();
        }
    });
}

export function openVariableManager(targetOrOpts = null, maybeOpts = {}) {
    if (isShareReadOnly() || typeof document === 'undefined') return;
    let opts = maybeOpts || {};
    let store = null;
    if (targetOrOpts && typeof targetOrOpts === 'object' && Object.prototype.hasOwnProperty.call(targetOrOpts, 'preseedKey')) {
        opts = targetOrOpts;
        store = _ensureStore();
    } else if (targetOrOpts && targetOrOpts.data && typeof targetOrOpts.data === 'object') {
        if (!targetOrOpts.data.variables || typeof targetOrOpts.data.variables !== 'object') {
            targetOrOpts.data.variables = {};
        }
        store = null;
    } else {
        store = _ensureStore();
    }

    const varsOwner = store || targetOrOpts.data;
    const isGlobal = Boolean(store);
    if (!varsOwner.variables || typeof varsOwner.variables !== 'object') {
        varsOwner.variables = {};
    }

    if (isGlobal) _ensureMoodpromptsHistoryBaseline();

    const existing = document.getElementById('variable-manager-dialog') || document.getElementById('variable-manager-overlay');
    if (existing) {
        if (typeof HTMLDialogElement !== 'undefined' && existing instanceof HTMLDialogElement && existing.open) {
            closeModal(existing, '');
        }
        if (existing.isConnected) existing.remove();
    }

    let focusKeyOnRender = null;
    const preseedKey = typeof opts.preseedKey === 'string' ? opts.preseedKey.trim().replace(/[{}]/g, '') : '';
    if (preseedKey && !Object.prototype.hasOwnProperty.call(varsOwner.variables, preseedKey)) {
        varsOwner.variables[preseedKey] = '';
        focusKeyOnRender = preseedKey;
        if (isGlobal) {
            _recordVariableChange(store, preseedKey, false, Date.now());
            _recordMoodpromptsHistoryMutation();
            void saveMoodpromptsStore(false);
        }
    } else if (preseedKey) {
        focusKeyOnRender = preseedKey;
    }

    const overlay = document.createElement('dialog');
    overlay.id = 'variable-manager-dialog';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('closedby', 'any');
    overlay.setAttribute('aria-labelledby', 'variable-manager-title');
    document.body.appendChild(overlay);

    let currentListEl = null;
    let closeBtnEl = null;

    const commitVarsFromDom = () => {
        if (!currentListEl) return;
        const newVars = {};
        currentListEl.querySelectorAll('.var-row').forEach((row) => {
            const kInput = row.querySelector('.var-key');
            const vInput = row.querySelector('.var-val');
            const k = (kInput?.value || '').trim().replace(/[{}]/g, '');
            if (k) newVars[k] = vInput?.value ?? '';
        });
        const prevVars = varsOwner.variables || {};
        const prevJson = JSON.stringify(prevVars);
        const nextJson = JSON.stringify(newVars);
        if (prevJson !== nextJson) {
            if (isGlobal) _ensureMoodpromptsHistoryBaseline();
            if (isGlobal) {
                const varNow = Date.now();
                for (const oldKey of Object.keys(prevVars)) {
                    if (!Object.prototype.hasOwnProperty.call(newVars, oldKey)) {
                        _recordVariableChange(store, oldKey, true, varNow);
                    }
                }
                for (const [k, v] of Object.entries(newVars)) {
                    if (!Object.prototype.hasOwnProperty.call(prevVars, k) || prevVars[k] !== v) {
                        _recordVariableChange(store, k, false, varNow);
                    }
                }
            }
            varsOwner.variables = newVars;
            if (isGlobal) {
                _recordMoodpromptsHistoryMutation();
                void saveMoodpromptsStore(false);
            }
            _refreshLivePreviewsAndWarningsInPanel();
            _openVarManagerWatchers.forEach((fn) => {
                try { fn(); } catch (_) {}
            });
        }
    };

    const renderContent = () => {
        overlay.replaceChildren();
        const modal = document.createElement('div');
        modal.className = 'app-modal';
        modal.style.width = '500px';
        modal.style.maxWidth = '90vw';

        const title = document.createElement('h2');
        title.id = 'variable-manager-title';
        title.textContent = t('variableManagerTitle');

        const desc = document.createElement('p');
        desc.style.color = 'var(--text-color-light)';
        desc.style.fontSize = '0.9rem';
        desc.style.marginBottom = '1rem';
        desc.textContent = t('variableManagerDesc');

        const listEl = document.createElement('div');
        listEl.id = 'var-list';
        listEl.style.display = 'flex';
        listEl.style.flexDirection = 'column';
        listEl.style.gap = '0.5rem';
        listEl.style.marginBottom = '1rem';
        listEl.style.maxHeight = '260px';
        listEl.style.overflowY = 'auto';
        currentListEl = listEl;

        let targetFocusValInput = null;

        Object.entries(varsOwner.variables).forEach(([key, val]) => {
            const row = document.createElement('div');
            row.className = 'var-row';
            row.dataset.varKey = key;
            row.style.display = 'flex';
            row.style.gap = '0.5rem';

            const keyInput = document.createElement('input');
            keyInput.type = 'text';
            keyInput.className = 'form-input var-key';
            keyInput.value = key;
            keyInput.placeholder = 'Name (e.g. subject)';
            keyInput.setAttribute('aria-label', t('mpVarNameAria'));
            keyInput.style.width = '32%';
            keyInput.addEventListener('change', commitVarsFromDom);
            keyInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    commitVarsFromDom();
                }
            });

            const valInput = document.createElement('input');
            valInput.type = 'text';
            valInput.className = 'form-input var-val';
            valInput.value = val ?? '';
            valInput.placeholder = 'Value';
            valInput.setAttribute('aria-label', t('mpVarValAria', { name: key }));
            valInput.style.flexGrow = '1';
            valInput.addEventListener('input', commitVarsFromDom);
            valInput.addEventListener('change', commitVarsFromDom);
            valInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    commitVarsFromDom();
                }
            });

            if (focusKeyOnRender && key === focusKeyOnRender) {
                targetFocusValInput = valInput;
            }

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'modal-button cancel delete-var-btn';
            delBtn.style.padding = '0.5rem';
            delBtn.setAttribute('aria-label', t('mpDeleteVarAria'));
            delBtn.textContent = '×';
            delBtn.addEventListener('click', () => {
                if (isGlobal) _ensureMoodpromptsHistoryBaseline();
                const currentKey = keyInput.value.trim().replace(/[{}]/g, '');
                delete varsOwner.variables[currentKey];
                delete varsOwner.variables[key];
                if (isGlobal) {
                    const delNow = Date.now();
                    if (currentKey) _recordVariableChange(store, currentKey, true, delNow);
                    _recordVariableChange(store, key, true, delNow);
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                }
                renderContent();
                _refreshLivePreviewsAndWarningsInPanel();
            });

            row.append(keyInput, valInput, delBtn);
            listEl.appendChild(row);
        });

        const quickRow = document.createElement('div');
        quickRow.className = 'var-quick-add-row';
        quickRow.style.display = 'flex';
        quickRow.style.gap = '0.5rem';
        quickRow.style.marginBottom = '0.75rem';

        const quickKeyInput = document.createElement('input');
        quickKeyInput.id = 'mp-var-key-input';
        quickKeyInput.type = 'text';
        quickKeyInput.name = 'varKey';
        quickKeyInput.className = 'form-input var-key-input';
        quickKeyInput.placeholder = 'Name (e.g. subject)';
        quickKeyInput.setAttribute('aria-label', t('mpNewVarNameAria'));
        quickKeyInput.style.width = '32%';

        const quickValInput = document.createElement('input');
        quickValInput.id = 'mp-var-val-input';
        quickValInput.type = 'text';
        quickValInput.name = 'varValue';
        quickValInput.className = 'form-input var-val-input';
        quickValInput.placeholder = 'Value';
        quickValInput.setAttribute('aria-label', t('mpNewVarValAria'));
        quickValInput.style.flexGrow = '1';

        const quickAddBtn = document.createElement('button');
        quickAddBtn.id = 'mp-var-add-btn';
        quickAddBtn.type = 'button';
        quickAddBtn.className = 'modal-button confirm';
        quickAddBtn.dataset.action = 'add-var';
        quickAddBtn.append(_makeIcon('lucide:plus', 15), ' ', document.createTextNode(t('addVariable')));

        const handleQuickAdd = () => {
            commitVarsFromDom();
            const k = (quickKeyInput.value || '').trim().replace(/[{}]/g, '');
            const v = quickValInput.value ?? '';
            if (!k) {
                quickKeyInput.focus();
                return;
            }
            if (isGlobal) _ensureMoodpromptsHistoryBaseline();
            const _hasVar = Object.prototype.hasOwnProperty.call(varsOwner.variables, k);
            varsOwner.variables[k] = v;
            focusKeyOnRender = null;
            if (isGlobal || _hasVar) {
                if (isGlobal) {
                    _recordVariableChange(store, k, false, Date.now());
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                }
            }
            renderContent();
            _refreshLivePreviewsAndWarningsInPanel();
            _openVarManagerWatchers.forEach((fn) => {
                try { fn(); } catch (_) {}
            });
        };
        quickAddBtn.addEventListener('click', handleQuickAdd);
        [quickKeyInput, quickValInput].forEach((inp) => {
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    handleQuickAdd();
                }
            });
        });
        quickRow.append(quickKeyInput, quickValInput, quickAddBtn);

        const addBtn = document.createElement('button');
        addBtn.id = 'add-var-btn';
        addBtn.type = 'button';
        addBtn.className = 'modal-button';
        addBtn.style.width = '100%';
        addBtn.style.marginBottom = '1rem';
        addBtn.append(_makeIcon('lucide:plus', 15), ' ', document.createTextNode(t('addVariable')));
        addBtn.addEventListener('click', () => {
            if (isGlobal) _ensureMoodpromptsHistoryBaseline();
            let idx = 1;
            while (`var${idx}` in varsOwner.variables) idx++;
            const newKey = `var${idx}`;
            varsOwner.variables[newKey] = '';
            focusKeyOnRender = newKey;
            if (isGlobal) {
                _recordVariableChange(store, newKey, false, Date.now());
                _recordMoodpromptsHistoryMutation();
                void saveMoodpromptsStore(false);
            }
            renderContent();
            _refreshLivePreviewsAndWarningsInPanel();
        });

        const btns = document.createElement('div');
        btns.className = 'modal-buttons';
        const closeBtn = document.createElement('button');
        closeBtn.id = 'close-var-btn';
        closeBtn.type = 'button';
        closeBtn.className = 'modal-button confirm';
        closeBtn.dataset.action = 'close';
        closeBtn.textContent = t('noteEditorDone');
        closeBtn.addEventListener('click', () => {
            commitVarsFromDom();
            closeModal(overlay, 'confirm');
        });
        closeBtnEl = closeBtn;
        btns.appendChild(closeBtn);

        modal.append(title, desc, listEl, quickRow, addBtn, btns);
        overlay.appendChild(modal);

        if (targetFocusValInput && typeof targetFocusValInput.focus === 'function') {
            setTimeout(() => {
                try { targetFocusValInput.focus({ preventScroll: true }); } catch (_) {}
            }, 0);
        }
    };

    renderContent();
    openModal(overlay, {
        removeOnClose: false,
        initialFocus: focusKeyOnRender ? null : closeBtnEl,
        onClose: () => {
            commitVarsFromDom();
            _refreshLivePreviewsAndWarningsInPanel();
        },
    });
}

function _computeWordDiff(oldText, newText) {
    const tokenize = (s) => String(s || '').match(/\S+|\s+/g) || [];
    const a = tokenize(oldText);
    const b = tokenize(newText);
    if (a.length * b.length > 12000) {
        return [{ type: 'del', text: String(oldText || '') }, { type: 'add', text: String(newText || '') }];
    }
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
            else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        if (a[i] === b[j]) {
            ops.push({ type: 'same', text: a[i] });
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            ops.push({ type: 'del', text: a[i] });
            i++;
        } else {
            ops.push({ type: 'add', text: b[j] });
            j++;
        }
    }
    while (i < m) ops.push({ type: 'del', text: a[i++] });
    while (j < n) ops.push({ type: 'add', text: b[j++] });
    return ops;
}

function _buildDiffFragment(oldText, newText) {
    const frag = document.createDocumentFragment();
    const ops = _computeWordDiff(oldText, newText);
    let bufType = null;
    let bufText = '';
    const flush = () => {
        if (!bufText) return;
        if (bufType === 'add') {
            const ins = document.createElement('ins');
            ins.className = 'mp-diff-add';
            ins.textContent = bufText;
            frag.appendChild(ins);
        } else if (bufType === 'del') {
            const del = document.createElement('del');
            del.className = 'mp-diff-del';
            del.textContent = bufText;
            frag.appendChild(del);
        } else {
            frag.appendChild(document.createTextNode(bufText));
        }
        bufText = '';
    };
    for (const op of ops) {
        if (op.type === bufType) {
            bufText += op.text;
        } else {
            flush();
            bufType = op.type;
            bufText = op.text;
        }
    }
    flush();
    return frag;
}

export function resolvePromptImageSrc(prompt, slotNumber, extraImageCache = null) {
    if (!prompt || typeof prompt !== 'object') return null;
    const idKey = `image${slotNumber}Id`;
    const legacyKey = `image${slotNumber}`;
    const candidates = [prompt[idKey], prompt[legacyKey]];
    for (const ref of candidates) {
        if (typeof ref !== 'string') continue;
        const trimmed = ref.trim();
        if (!trimmed) continue;
        if (_isSafeInlineImageDataUrl(trimmed)) return trimmed;
        if (extraImageCache && Object.prototype.hasOwnProperty.call(extraImageCache, trimmed)) {
            const val = extraImageCache[trimmed];
            if (_isSafeInlineImageDataUrl(val)) return val.trim();
        }
        if (state.globalImageCache && Object.prototype.hasOwnProperty.call(state.globalImageCache, trimmed)) {
            const val = state.globalImageCache[trimmed];
            if (_isSafeInlineImageDataUrl(val)) return val.trim();
        }
    }
    return null;
}

function _setPromptSlotImage(prompt, slotNumber, dataUrlOrNull) {
    const idKey = `image${slotNumber}Id`;
    const legacyKey = `image${slotNumber}`;
    if (!dataUrlOrNull) {
        prompt[idKey] = null;
        delete prompt[legacyKey];
        return null;
    }
    const cacheId = _decoupleImageSlotRef(null, dataUrlOrNull);
    if (!cacheId) return null;
    prompt[idKey] = cacheId;
    delete prompt[legacyKey];
    return cacheId;
}

export function choosePromptImage(onData) {
    const input = dom.promptImageInput || (typeof document !== 'undefined' ? document.getElementById('prompt-image-input') : null);
    if (!input) return;
    input.value = '';
    input.onchange = (ev) => {
        const file = ev.target.files && ev.target.files[0];
        input.value = '';
        input.onchange = null;
        handleImageFile(file, onData);
    };
    input.click();
}

function _triggerAssetLibraryPicker(onPicked) {
    if (hasHook('openAssetLibrary')) {
        callHook('openAssetLibrary', onPicked);
        return;
    }
    if (typeof window !== 'undefined' && typeof window.openAssetLibrary === 'function') {
        window.openAssetLibrary(onPicked);
    }
}

function _createProviderCombobox(prompt, { readOnly = false, onChanged } = {}) {
    const store = _ensureStore();
    const safeCardId = String(prompt.id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const lbId = `mp-provider-lb-${safeCardId}`;

    const wrap = document.createElement('div');
    wrap.className = 'mp-provider-combobox provider-combobox';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mp-provider-input';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', lbId);
    input.setAttribute('aria-label', t('providerLabel'));
    input.setAttribute('autocomplete', 'off');
    input.readOnly = readOnly;
    input.value = getProviderMeta(prompt.platform, prompt.platformLabel).name;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'mp-provider-toggle';
    toggleBtn.tabIndex = -1;
    toggleBtn.setAttribute('aria-label', t('providerLabel'));
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.disabled = readOnly;
    toggleBtn.appendChild(_makeIcon('lucide:chevron-down', 14));

    const listbox = document.createElement('div');
    listbox.id = lbId;
    listbox.className = 'mp-provider-listbox';
    listbox.setAttribute('role', 'listbox');
    listbox.setAttribute('aria-label', t('providerLabel'));
    listbox.hidden = true;

    let isOpen = false;
    let isFiltering = false;
    let activeIndex = -1;
    let renderedOptionEls = [];
    let blurTimer = 0;

    const setActiveIndex = (idx) => {
        renderedOptionEls.forEach((el, i) => {
            el.classList.toggle('is-active', i === idx);
        });
        activeIndex = idx;
        if (idx >= 0 && renderedOptionEls[idx]) {
            input.setAttribute('aria-activedescendant', renderedOptionEls[idx].id);
            renderedOptionEls[idx].scrollIntoView?.({ block: 'nearest' });
        } else {
            input.removeAttribute('aria-activedescendant');
        }
    };

    const closeListbox = (restoreInput = true) => {
        if (!isOpen) return;
        isOpen = false;
        isFiltering = false;
        listbox.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        toggleBtn.setAttribute('aria-expanded', 'false');
        setActiveIndex(-1);
        if (restoreInput) {
            input.value = getProviderMeta(prompt.platform, prompt.platformLabel).name;
        }
        if (_activeComboboxCloseFn === closeListbox) {
            _activeComboboxCloseFn = null;
        }
    };

    const commitProviderEntry = (entry, { isNewCustom = false, deferSave = false } = {}) => {
        if (readOnly || !entry) return;
        _ensureMoodpromptsHistoryBaseline();
        prompt.platform = entry.id;
        prompt.platformLabel = entry.name;
        prompt.updatedAt = Date.now();
        input.value = entry.name;
        closeListbox(false);
        _recordMoodpromptsHistoryMutation();
        if (!deferSave) void saveMoodpromptsStore(false);
        _syncProviderFilterOptions();
        if (isNewCustom && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', {
                detail: { provider: entry, action: 'add' },
            }));
        }
        _refreshAllCardCombos();
        if (store.uiState.filterPlatform !== 'all') {
            renderMoodpromptsPanel({ focusPromptId: prompt.id, focusSelector: '.mp-provider-input' });
        }
        if (typeof onChanged === 'function') onChanged(entry);
    };

    const selectOrCreateFromInput = (rawText) => {
        const collapsed = String(rawText || '').trim().replace(/\s+/g, ' ').slice(0, MAX_CUSTOM_PROVIDER_NAME).trim();
        if (!collapsed) {
            closeListbox(true);
            return;
        }
        const lower = collapsed.toLowerCase();
        const builtIn = BUILT_IN_PROVIDERS.find((p) => p.name.toLowerCase() === lower || p.id.toLowerCase() === lower);
        if (builtIn) {
            commitProviderEntry(builtIn);
            return;
        }
        if (Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, lower) || (LEGACY_PLATFORM_MAP[prompt.platform]?.name.toLowerCase() === lower)) {
            const leg = LEGACY_PLATFORM_MAP[lower] || LEGACY_PLATFORM_MAP[prompt.platform];
            commitProviderEntry(leg);
            return;
        }
        const existingCustom = store.customProviders.find((cp) => cp && (cp.name.toLowerCase() === lower || cp.id.toLowerCase() === lower));
        if (existingCustom) {
            commitProviderEntry(existingCustom);
            return;
        }
        // Create new global custom provider in one atomic Undo step with prompt assignment
        const entry = addCustomProvider(collapsed, { _deferHistory: true });
        if (entry) {
            commitProviderEntry(entry, { isNewCustom: true });
        } else {
            closeListbox(true);
        }
    };

    const renderOptions = () => {
        listbox.replaceChildren();
        renderedOptionEls = [];
        const query = isFiltering ? input.value.trim().toLowerCase() : '';
        const cardIsLegacy = Object.prototype.hasOwnProperty.call(LEGACY_PLATFORM_MAP, prompt.platform);
        const groups = _getAllProvidersGrouped({ includeLegacyId: cardIsLegacy ? prompt.platform : null });

        let optIdx = 0;
        let hasExactMatch = false;
        const collapsedTyped = String(input.value || '').trim().replace(/\s+/g, ' ').slice(0, MAX_CUSTOM_PROVIDER_NAME).trim();
        const lowerTyped = collapsedTyped.toLowerCase();

        for (const grp of groups) {
            const matched = grp.options.filter((opt) => {
                if (opt.name.toLowerCase() === lowerTyped || opt.id.toLowerCase() === lowerTyped) {
                    hasExactMatch = true;
                }
                if (!query) return true;
                return opt.name.toLowerCase().includes(query)
                    || opt.id.toLowerCase().includes(query)
                    || opt.category.toLowerCase().includes(query)
                    || opt.categoryLabel.toLowerCase().includes(query);
            });
            if (matched.length === 0) continue;

            const groupEl = document.createElement('div');
            groupEl.setAttribute('role', 'group');
            const groupLabelId = `mp-pg-${safeCardId}-${grp.id}`;
            groupEl.setAttribute('aria-labelledby', groupLabelId);

            const groupLabel = document.createElement('div');
            groupLabel.id = groupLabelId;
            groupLabel.className = 'mp-provider-group-label';
            groupLabel.setAttribute('role', 'presentation');
            groupLabel.textContent = grp.label;
            groupEl.appendChild(groupLabel);

            for (const opt of matched) {
                const optionEl = document.createElement('div');
                optionEl.id = `mp-po-${safeCardId}-${optIdx++}`;
                optionEl.className = 'mp-provider-option';
                optionEl.setAttribute('role', 'option');
                optionEl.dataset.providerId = opt.id;
                const isSelected = String(prompt.platform) === String(opt.id);
                optionEl.setAttribute('aria-selected', isSelected ? 'true' : 'false');

                const nameSpan = document.createElement('span');
                nameSpan.className = 'mp-provider-option-label';
                nameSpan.textContent = opt.name;
                optionEl.appendChild(nameSpan);

                if (opt.isCustom && !readOnly) {
                    const rmBtn = document.createElement('button');
                    rmBtn.type = 'button';
                    rmBtn.className = 'mp-provider-remove-btn';
                    rmBtn.setAttribute('aria-label', t('customProviderRemove'));
                    rmBtn.title = t('customProviderRemove');
                    rmBtn.textContent = '×';
                    rmBtn.addEventListener('pointerdown', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                    });
                    rmBtn.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        removeCustomProvider(opt.id);
                    });
                    optionEl.appendChild(rmBtn);
                }

                optionEl.addEventListener('pointerdown', (e) => {
                    if (e.target.closest('.mp-provider-remove-btn')) return;
                    e.preventDefault();
                });
                optionEl.addEventListener('click', (e) => {
                    if (e.target.closest('.mp-provider-remove-btn')) return;
                    e.stopPropagation();
                    commitProviderEntry(opt);
                });

                groupEl.appendChild(optionEl);
                renderedOptionEls.push(optionEl);
            }
            listbox.appendChild(groupEl);
        }

        if (!hasExactMatch && collapsedTyped.length >= 1 && collapsedTyped.length <= MAX_CUSTOM_PROVIDER_NAME && isFiltering) {
            const createEl = document.createElement('div');
            createEl.id = `mp-po-${safeCardId}-create`;
            createEl.className = 'mp-provider-option mp-provider-create-option';
            createEl.setAttribute('role', 'option');
            createEl.dataset.createCustom = 'true';
            createEl.dataset.rawName = collapsedTyped;
            createEl.setAttribute('aria-selected', 'false');
            createEl.textContent = t('customProviderAdd', { name: collapsedTyped });
            createEl.addEventListener('pointerdown', (e) => {
                e.preventDefault();
            });
            createEl.addEventListener('click', (e) => {
                e.stopPropagation();
                selectOrCreateFromInput(collapsedTyped);
            });
            listbox.appendChild(createEl);
            renderedOptionEls.push(createEl);
        }

        const selectedIdx = renderedOptionEls.findIndex((el) => el.getAttribute('aria-selected') === 'true');
        if (query) {
            setActiveIndex(renderedOptionEls.length > 0 ? 0 : -1);
        } else {
            setActiveIndex(selectedIdx >= 0 ? selectedIdx : (renderedOptionEls.length > 0 ? 0 : -1));
        }
    };

    const openListbox = (filtering = false) => {
        if (readOnly) return;
        if (_activeComboboxCloseFn && _activeComboboxCloseFn !== closeListbox) {
            _activeComboboxCloseFn(true);
        }
        clearTimeout(blurTimer);
        isFiltering = filtering;
        isOpen = true;
        renderOptions();
        listbox.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        toggleBtn.setAttribute('aria-expanded', 'true');
        _activeComboboxCloseFn = closeListbox;
    };

    listbox._refreshOptions = () => {
        if (isOpen) renderOptions();
    };

    if (!readOnly) {
        let _selectOnFirstClick = false;
        input.addEventListener('focus', () => {
            clearTimeout(blurTimer);
            if (!isOpen) openListbox(false);
            _selectOnFirstClick = true;
            try { input.select(); } catch (_) {}
        });
        input.addEventListener('click', (e) => {
            if (!isOpen) openListbox(false);
            if (_selectOnFirstClick || e.detail >= 2) {
                _selectOnFirstClick = false;
                try { input.select(); } catch (_) {}
            }
        });
        input.addEventListener('input', () => {
            openListbox(true);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (!isOpen) {
                    openListbox(false);
                    return;
                }
                if (renderedOptionEls.length > 0) {
                    const nextIdx = (activeIndex + 1) % renderedOptionEls.length;
                    setActiveIndex(nextIdx);
                }
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (!isOpen) {
                    openListbox(false);
                    return;
                }
                if (renderedOptionEls.length > 0) {
                    const nextIdx = activeIndex <= 0 ? renderedOptionEls.length - 1 : activeIndex - 1;
                    setActiveIndex(nextIdx);
                }
                return;
            }
            if (e.key === 'Enter') {
                if (e.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                if (isOpen && activeIndex >= 0 && renderedOptionEls[activeIndex]) {
                    const activeEl = renderedOptionEls[activeIndex];
                    if (activeEl.dataset.createCustom === 'true') {
                        selectOrCreateFromInput(activeEl.dataset.rawName || input.value);
                    } else {
                        const pid = activeEl.dataset.providerId;
                        const meta = getProviderMeta(pid);
                        commitProviderEntry(meta);
                    }
                } else {
                    selectOrCreateFromInput(input.value);
                }
                return;
            }
            if (e.key === 'Escape') {
                if (isOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeListbox(true);
                }
            }
        });
        input.addEventListener('blur', () => {
            blurTimer = setTimeout(() => {
                closeListbox(true);
            }, 120);
        });

        toggleBtn.addEventListener('pointerdown', (e) => {
            e.preventDefault();
        });
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (isOpen) {
                closeListbox(true);
            } else {
                openListbox(false);
                try { input.focus({ preventScroll: true }); } catch (_) {}
            }
        });
    }

    wrap.append(input, toggleBtn, listbox);
    return wrap;
}

function _createPanelImageSlot(prompt, slotNumber, { readOnly = false } = {}) {
    const slot = document.createElement('div');
    slot.className = 'mp-image-slot image-upload-slot';
    slot.dataset.slot = String(slotNumber);

    let renderSlotContents = () => {};
    const applyNewImage = (dataUrl) => {
        if (!dataUrl || readOnly) return;
        _ensureMoodpromptsHistoryBaseline();
        _setPromptSlotImage(prompt, slotNumber, dataUrl);
        prompt.updatedAt = Date.now();
        _recordMoodpromptsHistoryMutation();
        void saveMoodpromptsStore(false);
        renderSlotContents();
    };

    renderSlotContents = () => {
        slot.replaceChildren();
        const safeImgSrc = resolvePromptImageSrc(prompt, slotNumber);

        if (safeImgSrc) {
            const img = document.createElement('img');
            img.alt = prompt.title ? `${prompt.title} image ${slotNumber}` : `Reference image ${slotNumber}`;
            img.dataset.src = safeImgSrc;
            img.className = 'lazy-load';
            imageLazyObserver.observe(img);
            slot.appendChild(img);

            const actions = document.createElement('div');
            actions.className = 'mp-slot-actions';

            const zoomBtn = document.createElement('button');
            zoomBtn.type = 'button';
            zoomBtn.className = 'mp-slot-btn';
            zoomBtn.title = t('enlargeImage');
            zoomBtn.setAttribute('aria-label', t('enlargeImage'));
            zoomBtn.appendChild(_makeIcon('lucide:maximize-2', 13));
            zoomBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                openLightbox(safeImgSrc);
            });
            actions.appendChild(zoomBtn);

            if (!readOnly) {
                const replaceBtn = document.createElement('button');
                replaceBtn.type = 'button';
                replaceBtn.className = 'mp-slot-btn';
                replaceBtn.dataset.action = 'upload';
                replaceBtn.title = t('replaceImage');
                replaceBtn.setAttribute('aria-label', t('replaceImage'));
                replaceBtn.appendChild(_makeIcon('lucide:upload', 13));
                replaceBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    choosePromptImage(applyNewImage);
                });

                const libBtn = document.createElement('button');
                libBtn.type = 'button';
                libBtn.className = 'mp-slot-btn mp-slot-library-btn';
                libBtn.dataset.action = 'library';
                libBtn.title = t('pickFromLibrary');
                libBtn.setAttribute('aria-label', t('pickFromLibrary'));
                libBtn.appendChild(_makeIcon('lucide:folder-open', 13));
                libBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    _triggerAssetLibraryPicker(applyNewImage);
                });

                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'mp-slot-btn mp-slot-btn--danger';
                removeBtn.title = t('removeImage');
                removeBtn.setAttribute('aria-label', t('removeImage'));
                removeBtn.appendChild(_makeIcon('lucide:trash-2', 13));
                removeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    _ensureMoodpromptsHistoryBaseline();
                    _setPromptSlotImage(prompt, slotNumber, null);
                    prompt.updatedAt = Date.now();
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                    renderSlotContents();
                });

                actions.append(replaceBtn, libBtn, removeBtn);
            }

            slot.appendChild(actions);
        } else {
            const placeholder = document.createElement('div');
            placeholder.className = 'mp-slot-placeholder';
            placeholder.textContent = `+ Ref ${slotNumber}`;
            slot.appendChild(placeholder);

            if (!readOnly) {
                const actions = document.createElement('div');
                actions.className = 'mp-slot-actions';

                const uploadBtn = document.createElement('button');
                uploadBtn.type = 'button';
                uploadBtn.className = 'mp-slot-btn';
                uploadBtn.dataset.action = 'upload';
                uploadBtn.title = t('uploadImage');
                uploadBtn.setAttribute('aria-label', t('uploadImage'));
                uploadBtn.appendChild(_makeIcon('lucide:upload', 13));
                uploadBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    choosePromptImage(applyNewImage);
                });

                const libBtn = document.createElement('button');
                libBtn.type = 'button';
                libBtn.className = 'mp-slot-btn mp-slot-library-btn';
                libBtn.dataset.action = 'library';
                libBtn.title = t('pickFromLibrary');
                libBtn.setAttribute('aria-label', t('pickFromLibrary'));
                libBtn.appendChild(_makeIcon('lucide:folder-open', 13));
                libBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    _triggerAssetLibraryPicker(applyNewImage);
                });

                actions.append(uploadBtn, libBtn);
                slot.appendChild(actions);
            }
        }
    };

    renderSlotContents();

    slot.addEventListener('click', (e) => {
        if (e.target.closest('.mp-slot-btn')) return;
        if (readOnly) {
            const curSrc = resolvePromptImageSrc(prompt, slotNumber);
            if (curSrc) openLightbox(curSrc);
            return;
        }
        choosePromptImage(applyNewImage);
    });

    if (!readOnly) {
        slot.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            slot.classList.add('drag-over');
        });
        slot.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            slot.classList.remove('drag-over');
        });
        slot.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            slot.classList.remove('drag-over');
            const file = e.dataTransfer?.files?.[0];
            if (file) handleImageFile(file, applyNewImage);
        });
    }

    return slot;
}

function _movePromptRelative(promptId, direction, focusSelector) {
    const store = _ensureStore();
    const filtered = _getFilteredPrompts();
    const filteredIdx = filtered.findIndex((p) => String(p.id) === String(promptId));
    if (filteredIdx < 0) return;
    const neighborIdx = filteredIdx + direction;
    if (neighborIdx < 0 || neighborIdx >= filtered.length) return;

    const fromIndex = store.prompts.indexOf(filtered[filteredIdx]);
    const toIndex = store.prompts.indexOf(filtered[neighborIdx]);
    if (fromIndex < 0 || toIndex < 0) return;

    _ensureMoodpromptsHistoryBaseline();
    const [moved] = store.prompts.splice(fromIndex, 1);
    store.prompts.splice(toIndex, 0, moved);
    moved.updatedAt = Date.now();
    _recordMoodpromptsHistoryMutation();
    void saveMoodpromptsStore(false);
    renderMoodpromptsPanel({ focusPromptId: moved.id, focusSelector });
}

function _buildCardElement(prompt, index, { filteredTotal = 1 } = {}) {
    const store = _ensureStore();
    const ro = isShareReadOnly();
    const activeProject = _getActiveProject();
    const boardType = activeProject?.type || 'moodinfinite';

    const card = document.createElement('article');
    card.className = 'mp-card prompt-card';
    card.draggable = !ro;
    card.dataset.promptId = String(prompt.id);

    let dragBlockedByControl = false;
    const isInteractiveDragBlock = (target) => {
        if (!(target instanceof Element)) return false;
        return Boolean(target.closest('textarea, input, select, button, summary, details, .mp-image-slot, .mp-provider-combobox, .mp-tag'));
    };

    if (!ro) {
        card.addEventListener('mousedown', (e) => {
            if (isInteractiveDragBlock(e.target)) {
                dragBlockedByControl = true;
                card.draggable = false;
            } else {
                dragBlockedByControl = false;
                card.draggable = true;
            }
        });
        card.addEventListener('mouseup', () => {
            dragBlockedByControl = false;
            card.draggable = true;
        });
        card.addEventListener('mouseleave', () => {
            if (!card.classList.contains('dragging')) {
                dragBlockedByControl = false;
                card.draggable = true;
            }
        });
        card.addEventListener('dragstart', (e) => {
            if (dragBlockedByControl || isInteractiveDragBlock(e.target)) {
                e.preventDefault();
                return;
            }
            moodpromptDraggedId = String(prompt.id);
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(prompt.id));
            }
            card.classList.add('dragging');
        });
        card.addEventListener('dragend', () => {
            moodpromptDraggedId = null;
            dragBlockedByControl = false;
            card.draggable = true;
            card.classList.remove('dragging');
            clearMoodpromptDropIndicator(card.parentElement);
        });
    }

    // ── Header ──
    const header = document.createElement('div');
    header.className = 'mp-card-header';

    const titleRow = document.createElement('div');
    titleRow.className = 'mp-card-title-row';

    const dragHandle = document.createElement('span');
    dragHandle.className = 'mp-drag-handle';
    dragHandle.title = t('mpDragReorder');
    dragHandle.setAttribute('aria-hidden', 'true');
    dragHandle.hidden = ro;
    dragHandle.appendChild(_makeIcon('lucide:grip-vertical', 15));

    const reorderBtns = document.createElement('div');
    reorderBtns.className = 'mp-reorder-btns';
    reorderBtns.hidden = ro;

    const moveUpBtn = document.createElement('button');
    moveUpBtn.type = 'button';
    moveUpBtn.className = 'mp-reorder-btn mp-move-up-btn';
    moveUpBtn.title = t('moveUp');
    moveUpBtn.setAttribute('aria-label', t('moveUp'));
    moveUpBtn.disabled = index <= 0;
    moveUpBtn.appendChild(_makeIcon('lucide:arrow-up', 13));
    moveUpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        _movePromptRelative(prompt.id, -1, '.mp-move-up-btn');
    });

    const moveDownBtn = document.createElement('button');
    moveDownBtn.type = 'button';
    moveDownBtn.className = 'mp-reorder-btn mp-move-down-btn';
    moveDownBtn.title = t('moveDown');
    moveDownBtn.setAttribute('aria-label', t('moveDown'));
    moveDownBtn.disabled = index >= filteredTotal - 1;
    moveDownBtn.appendChild(_makeIcon('lucide:arrow-down', 13));
    moveDownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        _movePromptRelative(prompt.id, 1, '.mp-move-down-btn');
    });
    reorderBtns.append(moveUpBtn, moveDownBtn);

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'mp-collapse-btn';

    const indexSpan = document.createElement('span');
    indexSpan.className = 'mp-card-index';
    indexSpan.textContent = `${index + 1}.`;

    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'mp-card-title';
    titleInput.dataset.field = 'title';
    titleInput.value = prompt.title || '';
    titleInput.placeholder = ro ? '' : t('promptTitlePlaceholder');
    titleInput.setAttribute('aria-label', t('promptTitlePlaceholder'));
    titleInput.readOnly = ro;
    if (!ro) {
        const onTitleEdit = (e) => {
            _ensureMoodpromptsHistoryBaseline();
            prompt.title = e.target.value;
            prompt.updatedAt = Date.now();
            const isHist = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
            _recordMoodpromptsHistoryMutation(isHist ? null : (`mp:title:${prompt.id}`));
            void saveMoodpromptsStore(false);
        };
        titleInput.addEventListener('input', onTitleEdit);
        titleInput.addEventListener('change', onTitleEdit);
    }

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `mp-fav-btn ${prompt.favorite ? 'is-favorite' : ''}`;
    favBtn.title = t('favoritePrompt');
    favBtn.setAttribute('aria-label', t('favoritePrompt'));
    favBtn.setAttribute('aria-pressed', prompt.favorite ? 'true' : 'false');
    favBtn.disabled = ro;
    favBtn.appendChild(_makeIcon('lucide:star', 14));
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        _ensureMoodpromptsHistoryBaseline();
        prompt.favorite = !prompt.favorite;
        prompt.updatedAt = Date.now();
        favBtn.classList.toggle('is-favorite', prompt.favorite);
        favBtn.setAttribute('aria-pressed', prompt.favorite ? 'true' : 'false');
        _recordMoodpromptsHistoryMutation();
        void saveMoodpromptsStore(false);
    });

    titleRow.append(dragHandle, reorderBtns, collapseBtn, indexSpan, titleInput, favBtn);

    const controlsRow = document.createElement('div');
    controlsRow.className = 'mp-card-controls';

    const providerCombobox = _createProviderCombobox(prompt, { readOnly: ro });

    const mediaPills = document.createElement('div');
    mediaPills.className = 'mp-media-pills';
    const mediaBtnMap = new Map();
    for (const mt of MEDIA_TYPES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `mp-media-pill ${prompt.mediaType === mt.id ? 'active' : ''}`;
        btn.setAttribute('aria-pressed', prompt.mediaType === mt.id ? 'true' : 'false');
        btn.title = t(mt.key);
        btn.setAttribute('aria-label', t(mt.key));
        btn.disabled = ro;
        btn.append(_makeIcon(mt.icon, 12), ' ', document.createTextNode(t(mt.key)));
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (ro || prompt.mediaType === mt.id) return;
            _ensureMoodpromptsHistoryBaseline();
            prompt.mediaType = mt.id;
            prompt.updatedAt = Date.now();
            mediaBtnMap.forEach((b, id) => {
                const active = id === mt.id;
                b.classList.toggle('active', active);
                b.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            // Slot 1 & Slot 2 ALWAYS remain visible in expanded cards across all media modes
            imagesGrid.hidden = false;
            imagesGrid.style.display = '';
            _recordMoodpromptsHistoryMutation();
            void saveMoodpromptsStore(false);
        });
        mediaBtnMap.set(mt.id, btn);
        mediaPills.appendChild(btn);
    }

    const actionsRow = document.createElement('div');
    actionsRow.className = 'mp-card-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mp-action-btn mp-copy-btn copy-prompt-btn';
    copyBtn.dataset.action = 'copy';
    copyBtn.title = t('copyPrompt');
    copyBtn.setAttribute('aria-label', t('copyPrompt'));
    copyBtn.appendChild(_makeIcon('lucide:copy', 13));
    copyBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const { resolved } = resolveVariablesDetailed(prompt.text || '');
        const ok = await copyTextToClipboardSafe(resolved);
        const panel = _getPanelEl();
        if (panel) panel.querySelectorAll('.mp-copied-badge').forEach((n) => n.remove());
        if (ok) {
            const badge = document.createElement('span');
            badge.className = 'mp-copied-badge';
            badge.append(_makeIcon('lucide:check', 12), document.createTextNode(' Copied'));
            copyBtn.appendChild(badge);
            showToast(t('copiedToast'));
        } else {
            showToast(t('copyFailedToast'), 'error');
        }
    });

    const historyBtn = document.createElement('button');
    historyBtn.type = 'button';
    historyBtn.className = 'mp-action-btn mp-history-btn';
    historyBtn.dataset.action = 'history';
    historyBtn.hidden = ro;
    const syncHistoryBtnLabel = () => {
        const count = Array.isArray(prompt.versions) ? prompt.versions.length : 0;
        historyBtn.replaceChildren(
            _makeIcon('lucide:history', 13),
            document.createTextNode(` ${t('versionsCount', { count })}`)
        );
        historyBtn.setAttribute('aria-label', t('versionsCount', { count }));
        historyBtn.setAttribute('aria-expanded', _openHistoryCardIds.has(String(prompt.id)) ? 'true' : 'false');
    };
    syncHistoryBtnLabel();

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'mp-action-btn mp-dup-btn';
    dupBtn.title = t('duplicatePrompt');
    dupBtn.setAttribute('aria-label', t('duplicatePrompt'));
    dupBtn.hidden = ro;
    dupBtn.appendChild(_makeIcon('lucide:plus', 13));
    dupBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        _ensureMoodpromptsHistoryBaseline();
        const cloned = JSON.parse(JSON.stringify(prompt));
        cloned.id = generatePromptId();
        cloned.title = prompt.title ? `${prompt.title} (Copy)` : 'Copy';
        cloned.createdAt = Date.now();
        cloned.updatedAt = cloned.createdAt;
        const idx = store.prompts.indexOf(prompt);
        if (idx >= 0) store.prompts.splice(idx + 1, 0, cloned);
        else store.prompts.push(cloned);
        _recordMoodpromptsHistoryMutation();
        void saveMoodpromptsStore(false);
        _syncToggleBadge();
        renderMoodpromptsPanel({ focusPromptId: cloned.id, focusSelector: '.mp-card-title' });
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'mp-action-btn mp-action-btn--danger mp-delete-btn delete-prompt-btn';
    deleteBtn.dataset.action = 'delete';
    deleteBtn.title = t('deletePrompt');
    deleteBtn.setAttribute('aria-label', t('deletePrompt'));
    deleteBtn.hidden = ro;
    deleteBtn.appendChild(_makeIcon('lucide:trash-2', 13));

    const performDelete = () => {
        const idx = store.prompts.indexOf(prompt);
        if (idx < 0) return;
        _ensureMoodpromptsHistoryBaseline();
        store.prompts.splice(idx, 1);
        _recordDeletedPrompt(store, prompt.id, Date.now());
        _openHistoryCardIds.delete(String(prompt.id));
        _recordMoodpromptsHistoryMutation();
        void saveMoodpromptsStore(false);
        _syncProviderFilterOptions();
        _syncTagFilterOptions();
        updateTagsDatalist(store);
        _syncToggleBadge();
        const nextNeighbor = store.prompts[Math.min(idx, store.prompts.length - 1)];
        renderMoodpromptsPanel({
            focusPromptId: nextNeighbor ? nextNeighbor.id : null,
            focusSelector: nextNeighbor ? '.mp-collapse-btn' : '#mp-add-btn',
        });
    };

    deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        if (e.shiftKey) {
            performDelete();
            showToast(t('deletePromptConfirmMsg'));
            return;
        }
        const promptLabel = (prompt.title || 'Untitled Prompt').trim();
        openDeleteConfirmDialog({
            title: t('deletePromptConfirmTitle'),
            desc: `${t('deletePromptConfirmMsg')} ("${promptLabel}")`,
            confirmLabel: t('deleteConfirmBtn'),
            onConfirm: performDelete,
        });
    });

    actionsRow.append(copyBtn, historyBtn, dupBtn, deleteBtn);
    controlsRow.append(providerCombobox, mediaPills, actionsRow);
    header.append(titleRow, controlsRow);

    // ── Body ──
    const body = document.createElement('div');
    body.className = 'mp-card-body';

    // Version history popover
    const historyPopover = document.createElement('div');
    historyPopover.className = 'mp-history-popover';
    historyPopover.hidden = !_openHistoryCardIds.has(String(prompt.id));

    let promptText = null;
    let negTextarea = null;
    let sessionPositive = prompt.text || '';
    let sessionNegative = prompt.negativePrompt || '';

    const renderHistoryPopover = () => {
        historyPopover.replaceChildren();
        const hHeader = document.createElement('div');
        hHeader.className = 'mp-history-header';
        const hTitle = document.createElement('span');
        hTitle.textContent = t('versionHistory');
        const hClose = document.createElement('button');
        hClose.type = 'button';
        hClose.className = 'mp-action-btn';
        hClose.setAttribute('aria-label', t('close'));
        hClose.appendChild(_makeIcon('lucide:x', 12));
        hClose.addEventListener('click', () => {
            _openHistoryCardIds.delete(String(prompt.id));
            historyPopover.hidden = true;
            syncHistoryBtnLabel();
        });
        hHeader.append(hTitle, hClose);
        historyPopover.appendChild(hHeader);

        const list = document.createElement('div');
        list.className = 'mp-history-list';
        const versions = Array.isArray(prompt.versions) ? prompt.versions : [];
        if (versions.length === 0) {
            const emptyMsg = document.createElement('div');
            emptyMsg.className = 'mp-history-item';
            emptyMsg.textContent = 'No saved versions yet. Edit and blur to snapshot.';
            list.appendChild(emptyMsg);
        } else {
            const reversed = versions.slice().reverse();
            reversed.forEach((ver, revIdx) => {
                const itemEl = document.createElement('div');
                itemEl.className = 'mp-history-item mp-version-item';
                itemEl.dataset.versionIndex = String(versions.length - 1 - revIdx);

                const itemHead = document.createElement('div');
                itemHead.className = 'mp-history-item-head';
                const timeSpan = document.createElement('span');
                timeSpan.textContent = ver.savedAt ? new Date(ver.savedAt).toLocaleString() : '';

                const restoreBtn = document.createElement('button');
                restoreBtn.type = 'button';
                restoreBtn.className = 'mp-action-btn mp-restore-version-btn';
                restoreBtn.dataset.action = 'restore';
                restoreBtn.textContent = t('restoreVersion');
                restoreBtn.addEventListener('click', () => {
                    if (ro) return;
                    _ensureMoodpromptsHistoryBaseline();
                    const curPos = prompt.text || '';
                    const curNeg = prompt.negativePrompt || '';
                    if (curPos !== ver.text || curNeg !== (ver.negativePrompt || '')) {
                        if (!Array.isArray(prompt.versions)) prompt.versions = [];
                        prompt.versions.push({
                            text: curPos,
                            negativePrompt: curNeg,
                            savedAt: Date.now(),
                        });
                        if (prompt.versions.length > MAX_PROMPT_VERSIONS) {
                            prompt.versions.splice(0, prompt.versions.length - MAX_PROMPT_VERSIONS);
                        }
                    }
                    prompt.text = ver.text || '';
                    prompt.negativePrompt = ver.negativePrompt || '';
                    prompt.updatedAt = Date.now();
                    sessionPositive = prompt.text;
                    sessionNegative = prompt.negativePrompt;
                    if (promptText) promptText.value = prompt.text;
                    if (negTextarea) negTextarea.value = prompt.negativePrompt;
                    updateCounter();
                    refreshVarPreview();
                    syncHistoryBtnLabel();
                    renderHistoryPopover();
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                });
                itemHead.append(timeSpan, restoreBtn);

                const snapEl = document.createElement('div');
                snapEl.className = 'mp-version-text';
                snapEl.textContent = ver.text || '';

                const diffEl = document.createElement('div');
                diffEl.className = 'mp-history-diff';
                diffEl.appendChild(_buildDiffFragment(ver.text || '', prompt.text || ''));

                itemEl.append(itemHead, snapEl, diffEl);
                list.appendChild(itemEl);
            });
        }
        historyPopover.appendChild(list);
    };

    historyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        const pid = String(prompt.id);
        if (_openHistoryCardIds.has(pid)) {
            _openHistoryCardIds.delete(pid);
            historyPopover.hidden = true;
        } else {
            _openHistoryCardIds.add(pid);
            renderHistoryPopover();
            historyPopover.hidden = false;
        }
        syncHistoryBtnLabel();
    });
    if (!historyPopover.hidden) renderHistoryPopover();

    // Content layout: Images + Positive textarea
    const contentLayout = document.createElement('div');
    contentLayout.className = 'mp-content-layout';

    const imagesGrid = document.createElement('div');
    imagesGrid.className = 'mp-images-grid';
    // Both Slot 1 & Slot 2 ALWAYS visible when expanded (both Image & Video modes)
    imagesGrid.append(
        _createPanelImageSlot(prompt, 1, { readOnly: ro }),
        _createPanelImageSlot(prompt, 2, { readOnly: ro })
    );

    const textareaWrap = document.createElement('div');
    textareaWrap.className = 'mp-textarea-wrap';

    promptText = document.createElement('textarea');
    promptText.className = 'mp-prompt-textarea prompt-text-area';
    promptText.dataset.field = 'text';
    promptText.dataset.role = 'positive';
    promptText.placeholder = ro ? '' : t('promptTextPlaceholder');
    promptText.value = prompt.text || '';
    promptText.setAttribute('aria-label', t('mpPromptTextAria'));
    promptText.readOnly = ro;

    const counterBadge = document.createElement('div');
    counterBadge.className = 'mp-counter-badge';
    const updateCounter = () => {
        const val = promptText.value || '';
        const chars = val.length;
        const words = val.trim() ? val.trim().split(/\s+/).length : 0;
        counterBadge.textContent = `${chars} chars · ${words} words`;
    };
    updateCounter();

    let isTextExpanded = false;
    const expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'mp-expand-btn';
    expandBtn.title = t('mpExpandCollapse');
    expandBtn.setAttribute('aria-label', t('mpExpandCollapseAria'));
    expandBtn.setAttribute('aria-expanded', 'false');
    expandBtn.appendChild(_makeIcon('lucide:maximize-2', 13));
    expandBtn.addEventListener('click', () => {
        isTextExpanded = !isTextExpanded;
        expandBtn.setAttribute('aria-expanded', isTextExpanded ? 'true' : 'false');
        if (isTextExpanded) {
            promptText.style.height = 'auto';
            promptText.style.height = `${Math.max(150, promptText.scrollHeight)}px`;
        } else {
            promptText.style.height = '';
        }
    });

    textareaWrap.append(promptText, counterBadge, expandBtn);
    contentLayout.append(imagesGrid, textareaWrap);

    // Negative prompt collapsible
    const negDetails = document.createElement('details');
    negDetails.className = 'mp-details mp-negative-details';
    negDetails.open = true;
    const negSummary = document.createElement('summary');
    negSummary.textContent = t('negativePrompt');
    negTextarea = document.createElement('textarea');
    negTextarea.className = 'mp-negative-textarea prompt-negative-area';
    negTextarea.name = 'negativePrompt';
    negTextarea.dataset.field = 'negativePrompt';
    negTextarea.placeholder = ro ? '' : t('negativePromptPlaceholder');
    negTextarea.value = prompt.negativePrompt || '';
    negTextarea.setAttribute('aria-label', t('negativePrompt'));
    negTextarea.readOnly = ro;
    negDetails.append(negSummary, negTextarea);

    // Generation Params collapsible
    const paramsDetails = document.createElement('details');
    paramsDetails.className = 'mp-details mp-params-details';
    const pParams = _normalizeParams(prompt.params);
    prompt.params = pParams;
    if (Object.values(pParams).some((v) => v !== '')) paramsDetails.open = true;
    const paramsSummary = document.createElement('summary');
    paramsSummary.textContent = t('generationParams');
    const paramsGrid = document.createElement('div');
    paramsGrid.className = 'mp-params-grid';

    const paramFields = [
        { key: 'model', labelKey: 'paramModel', type: 'text', placeholder: 'flux-2-pro' },
        { key: 'seed', labelKey: 'paramSeed', type: 'text', placeholder: '424242' },
        { key: 'steps', labelKey: 'paramSteps', type: 'number', placeholder: '28' },
        { key: 'cfg', labelKey: 'paramCfg', type: 'number', step: '0.5', placeholder: '4.5' },
        { key: 'aspectRatio', labelKey: 'paramAspectRatio', type: 'text', placeholder: '16:9' },
        { key: 'sampler', labelKey: 'paramSampler', type: 'text', placeholder: 'euler' },
        { key: 'loras', labelKey: 'paramLoras', type: 'text', placeholder: 'style_v1:0.75' },
    ];
    for (const pf of paramFields) {
        const field = document.createElement('div');
        field.className = 'mp-param-field';
        const inputId = `mp-param-${String(prompt.id).replace(/[^a-zA-Z0-9_-]/g, '_')}-${pf.key}`;
        const label = document.createElement('label');
        label.setAttribute('for', inputId);
        label.textContent = t(pf.labelKey);
        const inp = document.createElement('input');
        inp.id = inputId;
        inp.type = pf.type;
        inp.name = pf.key;
        inp.dataset.param = pf.key;
        if (pf.step) inp.step = pf.step;
        inp.placeholder = pf.placeholder;
        inp.value = pParams[pf.key] === '' ? '' : String(pParams[pf.key]);
        inp.readOnly = ro;
        if (!ro) {
            const onParamEdit = (e) => {
                _ensureMoodpromptsHistoryBaseline();
                const val = e.target.value;
                if (pf.type === 'number') {
                    prompt.params[pf.key] = val === '' ? '' : (Number.isFinite(Number(val)) ? Number(val) : val);
                } else {
                    prompt.params[pf.key] = val;
                }
                prompt.updatedAt = Date.now();
                _recordMoodpromptsHistoryMutation(`mp:param:${prompt.id}:${pf.key}`);
                void saveMoodpromptsStore(false);
            };
            inp.addEventListener('input', onParamEdit);
            inp.addEventListener('change', onParamEdit);
        }
        field.append(label, inp);
        paramsGrid.appendChild(field);
    }
    paramsDetails.append(paramsSummary, paramsGrid);

    // Inline undefined variable warning pills + Live Resolved Preview
    const varWarnings = document.createElement('div');
    varWarnings.className = 'mp-var-warnings';
    varWarnings.hidden = true;

    const previewBox = document.createElement('div');
    previewBox.className = 'mp-preview-box mp-resolved-preview';
    previewBox.dataset.role = 'resolved-preview';
    previewBox.hidden = !store.uiState.showPreview;

    const refreshVarPreview = () => {
        const posRes = resolveVariablesDetailed(prompt.text || '');
        const negRes = resolveVariablesDetailed(prompt.negativePrompt || '');
        const missingAll = Array.from(new Set([...posRes.missing, ...negRes.missing]));

        varWarnings.replaceChildren();
        if (missingAll.length > 0 && !ro) {
            varWarnings.hidden = false;
            for (const varName of missingAll) {
                const pill = document.createElement('span');
                pill.className = 'mp-var-warning-pill mp-var-warning';
                pill.appendChild(_makeIcon('lucide:alert-triangle', 12));
                const txt = document.createElement('span');
                txt.textContent = t('undefinedVariable', { name: varName });
                const defineBtn = document.createElement('button');
                defineBtn.type = 'button';
                defineBtn.className = 'mp-var-define-btn';
                defineBtn.dataset.defineVar = varName;
                defineBtn.textContent = t('defineVariable');
                defineBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openVariableManager(store, { preseedKey: varName });
                });
                pill.append(txt, defineBtn);
                varWarnings.appendChild(pill);
            }
        } else {
            varWarnings.hidden = true;
        }

        const showPrev = Boolean(store.uiState.showPreview);
        previewBox.hidden = !showPrev;
        if (showPrev) {
            previewBox.replaceChildren();
            const labelEl = document.createElement('span');
            labelEl.className = 'mp-preview-label';
            labelEl.textContent = t('resolvedPreview');
            const bodyText = document.createElement('div');
            bodyText.textContent = negRes.resolved
                ? `${posRes.resolved}\n\n[${t('negativePrompt')}] ${negRes.resolved}`
                : posRes.resolved;
            previewBox.append(labelEl, bodyText);
        }
    };
    card._refreshVarPreview = refreshVarPreview;
    refreshVarPreview();

    if (!ro) {
        promptText.addEventListener('focus', () => {
            sessionPositive = prompt.text || '';
            sessionNegative = prompt.negativePrompt || '';
        });
        negTextarea.addEventListener('focus', () => {
            sessionPositive = prompt.text || '';
            sessionNegative = prompt.negativePrompt || '';
        });

        promptText.addEventListener('input', (e) => {
            _ensureMoodpromptsHistoryBaseline();
            prompt.text = e.target.value;
            prompt.updatedAt = Date.now();
            updateCounter();
            refreshVarPreview();
            const isHist = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
            _recordMoodpromptsHistoryMutation(isHist ? null : (`mp:text:${prompt.id}`));
            void saveMoodpromptsStore(false);
            if (isTextExpanded) {
                promptText.style.height = 'auto';
                promptText.style.height = `${Math.max(150, promptText.scrollHeight)}px`;
            }
        });

        negTextarea.addEventListener('input', (e) => {
            _ensureMoodpromptsHistoryBaseline();
            prompt.negativePrompt = e.target.value;
            prompt.updatedAt = Date.now();
            refreshVarPreview();
            const isHist = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
            _recordMoodpromptsHistoryMutation(isHist ? null : (`mp:neg:${prompt.id}`));
            void saveMoodpromptsStore(false);
        });

        const handleTextareaBlur = () => {
            const nextPos = promptText.value;
            const nextNeg = negTextarea.value;
            if (nextPos === sessionPositive && nextNeg === sessionNegative) return;
            if (!Array.isArray(prompt.versions)) prompt.versions = [];
            prompt.versions.push({
                text: sessionPositive,
                negativePrompt: sessionNegative,
                savedAt: Date.now(),
            });
            if (prompt.versions.length > MAX_PROMPT_VERSIONS) {
                prompt.versions.splice(0, prompt.versions.length - MAX_PROMPT_VERSIONS);
            }
            sessionPositive = nextPos;
            sessionNegative = nextNeg;
            prompt.updatedAt = Date.now();
            syncHistoryBtnLabel();
            if (!historyPopover.hidden) renderHistoryPopover();
            void saveMoodpromptsStore(false);
            // Fix M3 Advisory #1: align current HistoryManager snapshot so first Undo immediately restores text
            _alignMoodpromptsCurrentHistorySnapshot();
        };

        promptText.addEventListener('blur', handleTextareaBlur);
        negTextarea.addEventListener('blur', handleTextareaBlur);
    }

    // Tags
    const tagsWrap = document.createElement('div');
    tagsWrap.className = 'mp-tags-wrap';
    const tagsList = document.createElement('div');
    tagsList.className = 'mp-tags-list';

    const renderTags = () => {
        tagsList.replaceChildren();
        (prompt.tags || []).forEach((tag, tIndex) => {
            const tagEl = document.createElement('span');
            tagEl.className = 'mp-tag';
            const tagTxt = document.createElement('span');
            tagTxt.textContent = tag;
            tagEl.appendChild(tagTxt);
            const colors = getTagColor(tag);
            tagEl.style.background = colors.bg;
            tagEl.style.borderColor = colors.border;
            if (!ro) {
                const rmTagBtn = document.createElement('button');
                rmTagBtn.type = 'button';
                rmTagBtn.className = 'mp-tag-remove';
                rmTagBtn.setAttribute('aria-label', t('mpRemoveTagAria', { tag }));
                rmTagBtn.appendChild(_makeIcon('lucide:x', 11));
                rmTagBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    _ensureMoodpromptsHistoryBaseline();
                    prompt.tags.splice(tIndex, 1);
                    prompt.updatedAt = Date.now();
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                    renderTags();
                    _syncTagFilterOptions();
                    updateTagsDatalist(store);
                });
                tagEl.appendChild(rmTagBtn);
            }
            tagsList.appendChild(tagEl);
        });
    };
    renderTags();

    const tagInput = document.createElement('input');
    tagInput.type = 'text';
    tagInput.className = 'mp-tag-input';
    tagInput.placeholder = t('promptTagsPlaceholder');
    tagInput.setAttribute('aria-label', t('promptTagsPlaceholder'));
    tagInput.setAttribute('list', 'moodprompt-tags-list');
    tagInput.hidden = ro;
    if (!ro) {
        tagInput.addEventListener('input', (e) => {
            if (e.target.value.includes(',')) {
                const newTags = e.target.value.split(',').map((tg) => tg.trim()).filter(Boolean);
                e.target.value = '';
                _ensureMoodpromptsHistoryBaseline();
                if (addUniquePromptTags(prompt, newTags)) {
                    prompt.updatedAt = Date.now();
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                    renderTags();
                    _syncTagFilterOptions();
                    updateTagsDatalist(store);
                }
            }
        });
        tagInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                if (e.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                const val = e.target.value.trim();
                e.target.value = '';
                _ensureMoodpromptsHistoryBaseline();
                if (val && addUniquePromptTags(prompt, [val])) {
                    prompt.updatedAt = Date.now();
                    _recordMoodpromptsHistoryMutation();
                    void saveMoodpromptsStore(false);
                    renderTags();
                    _syncTagFilterOptions();
                    updateTagsDatalist(store);
                }
            }
        });
    }
    tagsWrap.append(tagsList, tagInput);

    // Context-aware Bridge Action Bar
    const bridgeBar = document.createElement('div');
    bridgeBar.className = 'mp-bridge-bar';
    const _makeFlowBtn = () => {
        const flowBtn = document.createElement('button');
        flowBtn.type = 'button';
        flowBtn.className = 'mp-bridge-btn mp-bridge-flow-btn mp-send-flow-btn';
        flowBtn.dataset.mpAction = 'send-moodflow';
        flowBtn.dataset.action = 'send-moodflow';
        flowBtn.append(_makeIcon('lucide:clapperboard', 13), document.createTextNode(` ${t('sendToMoodflow')}`));
        flowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            sendToMoodflow(prompt.id);
        });
        return flowBtn;
    };
    if (!ro && boardType === 'moodinfinite') {
        const comfyBtn = document.createElement('button');
        comfyBtn.type = 'button';
        comfyBtn.className = 'mp-bridge-btn mp-bridge-comfy-btn mp-send-gennode-btn';
        comfyBtn.dataset.mpAction = 'send-gennode';
        comfyBtn.dataset.action = 'send-to-gennode';
        comfyBtn.append(_makeIcon('lucide:sparkles', 13), document.createTextNode(` ${t('sendToComfy')}`));
        comfyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            sendToGenNode(prompt.id);
        });

        const noteBtn = document.createElement('button');
        noteBtn.type = 'button';
        noteBtn.className = 'mp-bridge-btn mp-bridge-note-btn';
        noteBtn.append(_makeIcon('lucide:sticky-note', 13), document.createTextNode(` ${t('sendToNote')}`));
        noteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            sendToNote(prompt.id);
        });

        bridgeBar.append(comfyBtn, noteBtn, _makeFlowBtn());
    } else if (!ro && boardType === 'storyflow') {
        bridgeBar.append(_makeFlowBtn());
    } else {
        bridgeBar.hidden = true;
    }

    body.append(historyPopover, contentLayout, varWarnings, previewBox, negDetails, paramsDetails, tagsWrap, bridgeBar);

    const applyCollapsedState = () => {
        const isCollapsed = Boolean(prompt.collapsed);
        card.classList.toggle('collapsed', isCollapsed);
        card.dataset.collapsed = isCollapsed ? 'true' : 'false';
        body.hidden = isCollapsed;
        collapseBtn.title = t(isCollapsed ? 'mpExpandCard' : 'mpCollapseCard');
        collapseBtn.setAttribute('aria-label', t(isCollapsed ? 'mpExpandCard' : 'mpCollapseCard'));
        collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        collapseBtn.replaceChildren(_makeIcon(isCollapsed ? 'lucide:chevron-up' : 'lucide:chevron-down', 15));
    };

    const toggleCollapsed = () => {
        prompt.collapsed = !prompt.collapsed;
        applyCollapsedState();
        _syncCollapseAllButtonLabel();
        void saveMoodpromptsStore(false, { uiOnly: true });
    };

    collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleCollapsed();
    });
    header.addEventListener('click', (e) => {
        if (e.target.closest('input, select, button, textarea, .mp-media-pills, .mp-provider-combobox, .mp-drag-handle, .mp-reorder-btns, .mp-card-actions')) {
            return;
        }
        toggleCollapsed();
    });

    applyCollapsedState();
    card.append(header, body);
    return card;
}

function _getFilteredPrompts() {
    const store = _ensureStore();
    const filterPlatform = store.uiState.filterPlatform || 'all';
    const filterTag = (store.uiState.filterTag || 'all').toLowerCase();
    const q = (store.uiState.searchQuery || '').trim().toLowerCase();
    const activeGroup = _getActiveProjectGroup();
    const projectScopedId = (store.uiState.projectScope === 'project' && activeGroup) ? String(activeGroup.id) : null;

    return store.prompts.filter((p) => {
        if (!p) return false;
        if (projectScopedId && String(p.projectGroupId || '') !== projectScopedId) return false;
        const matchesPlatform = filterPlatform === 'all' || String(p.platform) === String(filterPlatform);
        const matchesTag = filterTag === 'all'
            || (Array.isArray(p.tags) && p.tags.some((tg) => String(tg || '').trim().toLowerCase() === filterTag));
        if (!matchesPlatform || !matchesTag) return false;
        if (!q) return true;
        const provMeta = getProviderMeta(p.platform, p.platformLabel);
        return (p.title || '').toLowerCase().includes(q)
            || (p.text || '').toLowerCase().includes(q)
            || (p.negativePrompt || '').toLowerCase().includes(q)
            || provMeta.name.toLowerCase().includes(q)
            || String(p.platform || '').toLowerCase().includes(q)
            || (Array.isArray(p.tags) && p.tags.some((tg) => String(tg).toLowerCase().includes(q)));
    });
}

function _syncCollapseAllButtonLabel() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('mp-collapse-all-btn');
    if (!btn) return;
    const store = _ensureStore();
    const anyExpanded = store.prompts.some((p) => p && !p.collapsed);
    const label = anyExpanded ? t('collapseAll') : t('expandAll');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.dataset.action = anyExpanded ? 'collapse' : 'expand';
    btn.replaceChildren(
        _makeIcon(anyExpanded ? 'lucide:chevron-up' : 'lucide:chevron-down', 15),
        document.createTextNode(' '),
        (() => {
            const span = document.createElement('span');
            span.textContent = label;
            return span;
        })()
    );
}

function _syncStaticPanelControls() {
    if (typeof document === 'undefined') return;
    const store = _ensureStore();
    const searchInput = document.getElementById('mp-search-input');
    const clearBtn = document.getElementById('mp-search-clear-btn');
    const previewCb = document.getElementById('mp-preview-toggle-cb');
    const addBtn = document.getElementById('mp-add-btn');
    const scopeRow = document.getElementById('mp-scope-row');
    const scopeAllBtn = document.getElementById('mp-scope-all-btn');
    const scopeProjectBtn = document.getElementById('mp-scope-project-btn');
    const activeGroup = _getActiveProjectGroup();

    if (scopeRow) {
        scopeRow.hidden = !activeGroup;
        if (activeGroup) {
            const isProjectScope = store.uiState.projectScope === 'project';
            if (scopeAllBtn) {
                scopeAllBtn.textContent = t('projectScopeAll');
                scopeAllBtn.classList.toggle('active', !isProjectScope);
                scopeAllBtn.setAttribute('aria-pressed', isProjectScope ? 'false' : 'true');
            }
            if (scopeProjectBtn) {
                const labelText = t('projectScopeCurrent', { name: activeGroup.name || 'Project' });
                scopeProjectBtn.textContent = labelText;
                scopeProjectBtn.title = labelText;
                scopeProjectBtn.classList.toggle('active', isProjectScope);
                scopeProjectBtn.setAttribute('aria-pressed', isProjectScope ? 'true' : 'false');
            }
        }
    }

    if (searchInput && searchInput.value !== store.uiState.searchQuery) {
        searchInput.value = store.uiState.searchQuery || '';
    }
    if (clearBtn) {
        clearBtn.hidden = !(store.uiState.searchQuery && store.uiState.searchQuery.length > 0);
    }
    if (previewCb) {
        previewCb.checked = Boolean(store.uiState.showPreview);
    }
    if (addBtn) {
        addBtn.hidden = isShareReadOnly();
        const span = addBtn.querySelector('span');
        if (span) span.textContent = t('addPrompt');
    }
    _syncCollapseAllButtonLabel();
}

export function renderMoodpromptsPanel(focusOpts = null) {
    if (typeof document === 'undefined') return;
    const panel = _getPanelEl();
    const listEl = document.getElementById('mp-list');
    const emptyEl = document.getElementById('mp-empty-state');
    const countBadge = document.getElementById('mp-count-badge');
    if (!panel || !listEl) return;

    const store = _ensureStore();
    _ensureMoodpromptsHistoryBaseline();
    _syncProviderFilterOptions();
    _syncTagFilterOptions();
    updateTagsDatalist(store);
    _syncToggleBadge();
    _syncStaticPanelControls();
    updateMoodpromptsUndoRedoButtonState();

    // Capture focus location before DOM rebuild so focus never drops to document.body
    let restorePromptId = focusOpts?.focusPromptId || null;
    let restoreSelector = focusOpts?.focusSelector || null;
    let restoreCaret = null;
    const activeEl = document.activeElement;
    if (!restorePromptId && activeEl && listEl.contains(activeEl)) {
        const activeCard = activeEl.closest('.mp-card');
        if (activeCard) {
            restorePromptId = activeCard.dataset.promptId;
            if (activeEl.classList.contains('mp-card-title')) restoreSelector = '.mp-card-title';
            else if (activeEl.classList.contains('mp-prompt-textarea')) restoreSelector = '.mp-prompt-textarea';
            else if (activeEl.classList.contains('mp-negative-textarea')) restoreSelector = '.mp-negative-textarea';
            else if (activeEl.classList.contains('mp-tag-input')) restoreSelector = '.mp-tag-input';
            else if (activeEl.classList.contains('mp-provider-input')) restoreSelector = '.mp-provider-input';
            else if (activeEl.classList.contains('mp-collapse-btn')) restoreSelector = '.mp-collapse-btn';
            else if (activeEl.classList.contains('mp-move-up-btn')) restoreSelector = '.mp-move-up-btn';
            else if (activeEl.classList.contains('mp-move-down-btn')) restoreSelector = '.mp-move-down-btn';
            if (typeof activeEl.selectionStart === 'number') {
                restoreCaret = [activeEl.selectionStart, activeEl.selectionEnd];
            }
        }
    }

    const filtered = _getFilteredPrompts();
    const total = store.prompts.length;
    if (countBadge) {
        countBadge.textContent = `${filtered.length} / ${total}`;
        countBadge.setAttribute('aria-label', `${t('moodpromptsCountAria')}: ${filtered.length} / ${total}`);
    }

    listEl.replaceChildren();
    if (filtered.length > 0) {
        listEl.hidden = false;
        if (emptyEl) emptyEl.hidden = true;
        filtered.forEach((prompt, idx) => {
            listEl.appendChild(_buildCardElement(prompt, idx, { filteredTotal: filtered.length }));
        });
    } else {
        listEl.hidden = true;
        if (emptyEl) {
            emptyEl.hidden = false;
            emptyEl.replaceChildren();
            const pTitle = document.createElement('p');
            pTitle.style.fontWeight = '700';
            pTitle.textContent = total === 0 ? t('noPromptsYet') : t('noPromptsMatch');
            const pSub = document.createElement('p');
            pSub.textContent = total === 0
                ? (isShareReadOnly() ? 'No prompts.' : 'Create a prompt with {{variables}} and reference images.')
                : 'Try adjusting your search or filters.';
            emptyEl.append(pTitle, pSub);
            if (total === 0 && !isShareReadOnly()) {
                const emptyAddBtn = document.createElement('button');
                emptyAddBtn.type = 'button';
                emptyAddBtn.id = 'mp-empty-add-btn';
                emptyAddBtn.className = 'mp-primary-btn';
                emptyAddBtn.append(_makeIcon('lucide:plus', 15), document.createTextNode(` ${t('addPrompt')}`));
                emptyAddBtn.addEventListener('click', () => {
                    const created = addPrompt({});
                    if (created) renderMoodpromptsPanel({ focusPromptId: created.id, focusSelector: '.mp-card-title' });
                });
                emptyEl.appendChild(emptyAddBtn);
            }
        }
    }

    if (restorePromptId) {
        const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(String(restorePromptId))
            : String(restorePromptId).replace(/"/g, '\\"');
        const card = listEl.querySelector(`.mp-card[data-prompt-id="${escapedId}"]`);
        const target = card && restoreSelector ? (card.querySelector(restoreSelector) || card.querySelector('button, input, textarea')) : null;
        if (target && typeof target.focus === 'function') {
            try {
                target.focus({ preventScroll: true });
                if (restoreCaret && typeof target.setSelectionRange === 'function') {
                    target.setSelectionRange(restoreCaret[0], restoreCaret[1]);
                }
            } catch (_) {}
        } else if (panel && !panel.hidden) {
            const fallback = document.getElementById('mp-add-btn') || panel;
            try { fallback.focus({ preventScroll: true }); } catch (_) {}
        }
    } else if (restoreSelector && focusOpts?.focusSelector) {
        const target = panel.querySelector(restoreSelector) || document.getElementById(restoreSelector.replace(/^#/, ''));
        if (target && typeof target.focus === 'function') {
            try { target.focus({ preventScroll: true }); } catch (_) {}
        }
    }
}

function _applyMobileModality(enable) {
    const panel = _getPanelEl();
    const backdrop = _getBackdropEl();
    if (enable) {
        if (panel) {
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
        }
        if (backdrop) backdrop.hidden = false;
        if (typeof document !== 'undefined') {
            for (const id of BACKGROUND_INERT_IDS) {
                const el = document.getElementById(id);
                if (el && !el.contains(panel)) {
                    el.inert = true;
                    _inertedElements.add(el);
                }
            }
        }
    } else {
        if (panel) {
            panel.removeAttribute('role');
            panel.removeAttribute('aria-modal');
        }
        if (backdrop) backdrop.hidden = true;
        for (const el of _inertedElements) {
            if (el) el.inert = false;
        }
        _inertedElements.clear();
    }
}

function _applyPanelWidthCss(width) {
    const panel = _getPanelEl();
    const handle = typeof document !== 'undefined' ? document.getElementById('moodprompts-resize-handle') : null;
    const clamped = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(Number(width) || 400)));
    if (panel) {
        panel.style.setProperty('--mp-width', `${clamped}px`);
    }
    if (handle) {
        handle.setAttribute('aria-valuenow', String(clamped));
    }
    return clamped;
}

export function isMoodpromptsOpen() {
    const panel = _getPanelEl();
    return Boolean(panel && !panel.hidden);
}

export function openMoodprompts(opts = {}) {
    if (isShareReadOnly()) return false;
    const panel = _getPanelEl();
    if (!panel) return false;

    const activeProject = _getActiveProject();
    if (activeProject && activeProject.type === 'moodgantt' && !opts.allowOnGantt && !opts.force) {
        return false;
    }

    // Mutual exclusion with #gen-meta-panel
    if (hasHook('closeGenMetaPanel')) {
        callHook('closeGenMetaPanel');
    } else {
        const genMetaPanel = typeof document !== 'undefined' ? document.getElementById('gen-meta-panel') : null;
        if (genMetaPanel && !genMetaPanel.hidden) genMetaPanel.hidden = true;
    }

    const store = _ensureStore();
    const mobile = _isMobileViewport();
    const toggleBtn = _getToggleBtnEl();

    if (mobile) {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (!state.moodpromptsReturnFocus) {
            state.moodpromptsReturnFocus = (activeEl && activeEl !== document.body && !panel.contains(activeEl))
                ? activeEl
                : (toggleBtn || null);
        }
    } else {
        _applyPanelWidthCss(store.uiState.panelWidth);
        if (!opts.preservePreference && !opts.transient) {
            if (!store.uiState.desktopOpen) {
                store.uiState.desktopOpen = true;
                void saveMoodpromptsStore(false, { uiOnly: true });
            }
        }
    }

    panel.hidden = false;
    _applyMobileModality(mobile);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');

    renderMoodpromptsPanel();

    if (mobile || opts.focus) {
        const searchInput = typeof document !== 'undefined' ? document.getElementById('mp-search-input') : null;
        const closeBtn = typeof document !== 'undefined' ? document.getElementById('mp-close-btn') : null;
        const focusTarget = (searchInput && !searchInput.disabled) ? searchInput : closeBtn;
        if (focusTarget && typeof focusTarget.focus === 'function') {
            try { focusTarget.focus({ preventScroll: true }); } catch (_) {}
        }
    }
    if (!isShareReadOnly() && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('moodprompts:panel-opened'));
    }
    return true;
}

export function closeMoodprompts(opts = {}) {
    const panel = _getPanelEl();
    const toggleBtn = _getToggleBtnEl();
    if (_activeComboboxCloseFn) {
        _activeComboboxCloseFn(true);
    }
    const exportMenu = typeof document !== 'undefined' ? document.getElementById('mp-export-menu') : null;
    const exportBtn = typeof document !== 'undefined' ? document.getElementById('mp-export-btn') : null;
    if (exportMenu) exportMenu.hidden = true;
    if (exportBtn) exportBtn.setAttribute('aria-expanded', 'false');

    const wasOpen = Boolean(panel && !panel.hidden);
    if (panel) panel.hidden = true;
    _applyMobileModality(false);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');

    if (!_isMobileViewport() && !opts.preservePreference) {
        const store = _ensureStore();
        if (store.uiState.desktopOpen) {
            store.uiState.desktopOpen = false;
            void saveMoodpromptsStore(false, { uiOnly: true });
        }
    }

    if (wasOpen && opts.restoreFocus !== false) {
        const returnTo = state.moodpromptsReturnFocus || toggleBtn;
        state.moodpromptsReturnFocus = null;
        if (returnTo && returnTo.isConnected && !returnTo.hidden && typeof returnTo.focus === 'function') {
            try { returnTo.focus({ preventScroll: true }); } catch (_) {}
        }
    } else if (!wasOpen) {
        state.moodpromptsReturnFocus = null;
    }
    return true;
}

export function toggleMoodprompts() {
    if (isMoodpromptsOpen()) {
        closeMoodprompts({ restoreFocus: true });
        return false;
    }
    return openMoodprompts({ focus: true });
}

export function onActiveBoardChanged(project) {
    const ro = isShareReadOnly();
    const toggleBtn = _getToggleBtnEl();
    const hasBundlePrompts = ro && Boolean(
        state._sharedBundleMoodprompts
        && Array.isArray(state._sharedBundleMoodprompts.prompts)
        && state._sharedBundleMoodprompts.prompts.length > 0
    );
    const isRelevant = (!ro || hasBundlePrompts) && Boolean(project && (project.type === 'moodinfinite' || project.type === 'storyflow'));

    if (toggleBtn) {
        toggleBtn.hidden = !isRelevant;
    }

    if (!isRelevant) {
        closeMoodprompts({ preservePreference: true, restoreFocus: false });
        return;
    }

    _syncToggleBadge();
    const store = _ensureStore();
    if (!_isMobileViewport() && !ro) {
        if (store.uiState.desktopOpen) {
            openMoodprompts({ preservePreference: true });
            return;
        }
    }
    if (isMoodpromptsOpen()) {
        renderMoodpromptsPanel();
    }
}

export function closeMoodpromptsOnEscape(e = null) {
    const panel = _getPanelEl();
    if (!panel || panel.hidden) return false;

    const exportMenu = typeof document !== 'undefined' ? document.getElementById('mp-export-menu') : null;
    const exportBtn = typeof document !== 'undefined' ? document.getElementById('mp-export-btn') : null;
    if (exportMenu && !exportMenu.hidden) {
        exportMenu.hidden = true;
        if (exportBtn) {
            exportBtn.setAttribute('aria-expanded', 'false');
            try { exportBtn.focus({ preventScroll: true }); } catch (_) {}
        }
        return true;
    }

    if (_activeComboboxCloseFn) {
        _activeComboboxCloseFn(true);
        return true;
    }

    const searchInput = typeof document !== 'undefined' ? document.getElementById('mp-search-input') : null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (searchInput && activeEl === searchInput && searchInput.value) {
        const store = _ensureStore();
        searchInput.value = '';
        store.uiState.searchQuery = '';
        state.moodpromptSearchQuery = '';
        renderMoodpromptsPanel({ focusSelector: '#mp-search-input' });
        return true;
    }

    if (_isMobileViewport() || panel.getAttribute('aria-modal') === 'true') {
        closeMoodprompts({ preservePreference: true, restoreFocus: true });
        return true;
    }
    return false;
}

export function addPrompt(partial = {}) {
    if (isShareReadOnly()) return null;
    const store = _ensureStore();
    _ensureMoodpromptsHistoryBaseline();
    const seenIds = new Set(store.prompts.map((p) => String(p.id)));
    const activeGroup = _getActiveProjectGroup();
    const defaultGroupId = activeGroup ? activeGroup.id : null;
    const normalized = _normalizePrompt({
        title: 'New Prompt',
        platform: 'midjourney',
        mediaType: 'image',
        text: '',
        tags: [],
        ...partial,
        ...(partial.projectGroupId === undefined ? { projectGroupId: defaultGroupId } : {}),
        id: partial.id || generatePromptId(),
    }, {
        store,
        seenIds,
        autoRegisterForeign: true,
    });
    if (!normalized) return null;

    store.prompts.push(normalized);
    _clearDeletedPrompt(store, normalized.id);
    store.updatedAt = Date.now();
    _recordMoodpromptsHistoryMutation();
    void saveMoodpromptsStore(false);
    _syncProviderFilterOptions();
    _syncTagFilterOptions();
    updateTagsDatalist(store);
    _syncToggleBadge();

    if (isMoodpromptsOpen()) {
        renderMoodpromptsPanel();
        const panel = _getPanelEl();
        const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(String(normalized.id))
            : String(normalized.id).replace(/"/g, '\\"');
        const card = panel?.querySelector(`.mp-card[data-prompt-id="${escapedId}"]`);
        card?.scrollIntoView?.({ block: 'nearest' });
    }
    return normalized;
}

function _mapGenMetaToolToProvider(toolRaw) {
    const raw = String(toolRaw || '').trim();
    if (!raw) return 'others';
    const lower = raw.toLowerCase();
    if (lower === 'comfyui') return 'comfyui';
    if (lower === 'flow') return 'veo';
    if (lower === 'kling') return 'kling';
    if (lower === 'seedance') return 'seedance';
    if (lower === 'a1111') return 'sd';
    if (lower === 'otro' || lower === 'other') return 'others';
    const builtIn = BUILT_IN_PROVIDERS.find((p) => p.name.toLowerCase() === lower || p.id.toLowerCase() === lower);
    if (builtIn) return builtIn.id;
    const custom = addCustomProvider(raw, { _deferHistory: true });
    return custom ? custom.id : 'others';
}

export function addPromptFromGenMeta(genMeta = {}, imageId = null, item = null) {
    if (isShareReadOnly()) return null;
    const meta = genMeta && typeof genMeta === 'object' ? genMeta : {};
    const providerId = _mapGenMetaToolToProvider(meta.tool);
    const providerMeta = getProviderMeta(providerId);

    let resolvedImageRef = imageId || item?.imageId || null;
    if (!resolvedImageRef && item?.img?.src && _isSafeInlineImageDataUrl(item.img.src)) {
        resolvedImageRef = item.img.src;
    }

    const lorasStr = Array.isArray(meta.loras)
        ? meta.loras.map((l) => String(l || '').trim()).filter(Boolean).join(', ')
        : (meta.loras == null ? '' : String(meta.loras));

    const mediaType = providerMeta.category === 'video' ? 'video' : 'image';
    const title = (typeof meta.title === 'string' && meta.title.trim())
        || (typeof item?.caption === 'string' && item.caption.trim())
        || (meta.model ? `${providerMeta.name} · ${String(meta.model).slice(0, 40)}` : `${providerMeta.name} Prompt`);

    const created = addPrompt({
        title,
        platform: providerId,
        platformLabel: providerMeta.name,
        mediaType,
        text: meta.prompt == null ? '' : String(meta.prompt),
        negativePrompt: meta.negativePrompt == null ? '' : String(meta.negativePrompt),
        params: {
            model: meta.model || '',
            seed: meta.seed || '',
            loras: lorasStr,
        },
        image1Id: resolvedImageRef,
        sourceBoard: 'genMeta',
        tags: meta.tool ? [String(meta.tool).trim()] : [],
    });

    if (created) {
        showToast(t('saveToMoodpromptsSuccess'));
        if (!_isMobileViewport()) {
            openMoodprompts({ focus: false });
        }
    }
    return created;
}

function _rewriteTemplateVarTokens(text, varRewriteMap) {
    if (!text || typeof text !== 'string' || !varRewriteMap || varRewriteMap.size === 0) return text;
    return text.replace(/\{\{([^{}]+)\}\}/g, (full, rawKey) => {
        const trimmed = String(rawKey || '').trim();
        if (varRewriteMap.has(rawKey)) return `{{${varRewriteMap.get(rawKey)}}}`;
        if (varRewriteMap.has(trimmed)) return `{{${varRewriteMap.get(trimmed)}}}`;
        return full;
    });
}

export function importLegacyMoodpromptData(data, opts = {}) {
    if (!data || typeof data !== 'object') {
        return { importedToMoodprompts: true, importedCount: 0, variableCount: 0, sourceName: '' };
    }
    const payload = (data.data && Array.isArray(data.data.prompts)) ? data.data : data;
    const sourceName = String(opts.sourceName || data.name || payload.name || 'Imported Prompts').trim() || 'Imported Prompts';
    const store = _ensureStore();
    _ensureMoodpromptsHistoryBaseline();

    // Clone shallowly and strip cloud sync metadata from incoming data (M-06)
    const incomingImageMap = {
        ...(payload.globalImageCache && typeof payload.globalImageCache === 'object' ? payload.globalImageCache : {}),
        ...(data.globalImageCache && typeof data.globalImageCache === 'object' ? data.globalImageCache : {}),
        ...(opts.imageMap && typeof opts.imageMap === 'object' ? opts.imageMap : {}),
    };
    const copyObj = { ...payload };
    _stripSyncMetadata(copyObj);

    // 1. Merge incoming customProviders with case-insensitive dedup + ID remap
    const providerIdRemap = new Map();
    let customProvidersAdded = 0;
    if (Array.isArray(copyObj.customProviders)) {
        for (const rawCp of copyObj.customProviders) {
            const cp = _normalizeCustomProviderEntry(rawCp);
            if (!cp) continue;
            const existing = store.customProviders.find((e) => e && e.name.toLowerCase() === cp.name.toLowerCase());
            if (existing) {
                if (rawCp.id && rawCp.id !== existing.id) providerIdRemap.set(String(rawCp.id), existing.id);
                continue;
            }
            const builtIn = BUILT_IN_PROVIDERS.find((b) => b.name.toLowerCase() === cp.name.toLowerCase());
            if (builtIn) {
                if (rawCp.id) providerIdRemap.set(String(rawCp.id), builtIn.id);
                continue;
            }
            let targetId = cp.id;
            if (store.customProviders.some((e) => e && e.id === targetId)) {
                targetId = `custom_${_slugify(cp.name, 24) || 'provider'}_${_shortUid()}`;
                if (rawCp.id) providerIdRemap.set(String(rawCp.id), targetId);
            }
            store.customProviders.push({ ...cp, id: targetId });
            if (store.deletedCustomProviders) delete store.deletedCustomProviders[targetId];
            customProvidersAdded += 1;
        }
    }

    // 2. Merge incoming variables with conflict namespacing
    const incomingVars = (copyObj.variables && typeof copyObj.variables === 'object' && !Array.isArray(copyObj.variables))
        ? copyObj.variables
        : {};
    const varRewriteMap = new Map();
    const sourceSlug = _slugify(sourceName, 24) || 'imported';
    let variableCount = 0;
    const importNow = Date.now();

    for (const [rawKey, rawVal] of Object.entries(incomingVars)) {
        const key = String(rawKey || '').trim().replace(/[{}]/g, '');
        if (!key) continue;
        const val = rawVal == null ? '' : String(rawVal);
        if (!Object.prototype.hasOwnProperty.call(store.variables, key)) {
            store.variables[key] = val;
            _recordVariableChange(store, key, false, importNow);
            variableCount += 1;
        } else {
            const existingVal = store.variables[key] == null ? '' : String(store.variables[key]);
            if (existingVal === val) {
                // Identical value — no conflict
                continue;
            }
            if (existingVal === '' && val !== '') {
                store.variables[key] = val;
                _recordVariableChange(store, key, false, importNow);
                variableCount += 1;
                continue;
            }
            if (existingVal !== '' && val === '') {
                // Keep existing non-empty value if incoming is empty, unless distinct non-empty conflict
                continue;
            }
            // Different non-empty value -> namespace cleanly to avoid silent overwrite
            let candidateKey = `${key}_${sourceSlug}`;
            let suffix = 2;
            while (
                Object.prototype.hasOwnProperty.call(store.variables, candidateKey)
                && String(store.variables[candidateKey] ?? '') !== val
            ) {
                candidateKey = `${key}_${sourceSlug}_${suffix++}`;
            }
            if (!Object.prototype.hasOwnProperty.call(store.variables, candidateKey)) {
                store.variables[candidateKey] = val;
                _recordVariableChange(store, candidateKey, false, importNow);
                variableCount += 1;
            }
            varRewriteMap.set(key, candidateKey);
        }
    }

    // 3. Merge incoming prompts with idempotent (id + title + text) dedup + UUID collision protection
    const rawPrompts = Array.isArray(copyObj.prompts) ? copyObj.prompts : [];
    const existingIds = new Set(store.prompts.map((p) => String(p.id)));
    const existingSignatures = new Set();
    for (const p of store.prompts) {
        existingSignatures.add(`${String(p.id)}\0${String(p.title || '')}\0${String(p.text || '')}`);
    }

    let importedCount = 0;
    for (const rawPrompt of rawPrompts) {
        if (!rawPrompt || typeof rawPrompt !== 'object') continue;
        const rawId = rawPrompt.id != null ? String(rawPrompt.id).trim() : '';
        const rawTitle = rawPrompt.title == null ? '' : String(rawPrompt.title);
        const rawText = rawPrompt.text == null ? '' : String(rawPrompt.text);
        const rewrittenText = _rewriteTemplateVarTokens(rawText, varRewriteMap);

        // Idempotent check by (id + title + text) against both raw and namespaced text
        if (rawId) {
            const sigRaw = `${rawId}\0${rawTitle}\0${rawText}`;
            const sigRewritten = `${rawId}\0${rawTitle}\0${rewrittenText}`;
            if (existingSignatures.has(sigRaw) || existingSignatures.has(sigRewritten)) {
                continue;
            }
        }

        const clonedPrompt = {
            ...rawPrompt,
            text: rewrittenText,
            negativePrompt: _rewriteTemplateVarTokens(
                rawPrompt.negativePrompt == null ? '' : String(rawPrompt.negativePrompt),
                varRewriteMap
            ),
        };
        if (Array.isArray(rawPrompt.versions)) {
            clonedPrompt.versions = rawPrompt.versions.map((v) => (v && typeof v === 'object' ? {
                ...v,
                text: _rewriteTemplateVarTokens(v.text == null ? '' : String(v.text), varRewriteMap),
                negativePrompt: _rewriteTemplateVarTokens(v.negativePrompt == null ? '' : String(v.negativePrompt), varRewriteMap),
            } : v));
        }

        const normalized = _normalizePrompt(clonedPrompt, {
            store,
            seenIds: existingIds,
            imageMap: incomingImageMap,
            autoRegisterForeign: true,
            providerIdRemap,
            requireCachedKey: true,
        });
        if (!normalized) continue;

        if (!normalized.sourceBoard) normalized.sourceBoard = sourceName;
        if (opts.addSourceTag && sourceName) {
            addUniquePromptTags(normalized, [sourceName]);
        }

        store.prompts.push(normalized);
        _clearDeletedPrompt(store, normalized.id);
        existingIds.add(String(normalized.id));
        existingSignatures.add(`${String(normalized.id)}\0${String(normalized.title || '')}\0${String(normalized.text || '')}`);
        importedCount += 1;
    }

    if (importedCount > 0 || variableCount > 0 || customProvidersAdded > 0) {
        store.updatedAt = Date.now();
        _recordMoodpromptsHistoryMutation();
        if (!opts.skipSave) {
            void saveMoodpromptsStore(false);
        }
        _syncProviderFilterOptions();
        _syncTagFilterOptions();
        updateTagsDatalist(store);
        _syncToggleBadge();
        if (isMoodpromptsOpen()) {
            renderMoodpromptsPanel();
        }
        if (customProvidersAdded > 0 && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', { detail: { action: 'import' } }));
        }
    }

    if (!opts.skipOpen && !isShareReadOnly() && !_isMobileViewport()) {
        const activeProj = _getActiveProject();
        if (!activeProj || activeProj.type !== 'moodgantt') {
            openMoodprompts({ focus: false });
        }
    }
    if (!opts.skipToast && importedCount > 0) {
        showToast(t('importedFilePromptsToast', { count: importedCount, name: sourceName }));
    }

    return {
        importedToMoodprompts: true,
        importedCount,
        variableCount,
        sourceName,
    };
}

let _pendingBlurRenderBound = false;

function _scheduleRenderAfterPanelBlur() {
    if (typeof document === 'undefined' || _pendingBlurRenderBound) return;
    const panel = _getPanelEl();
    if (!panel) return;
    _pendingBlurRenderBound = true;
    const onFocusOut = () => {
        setTimeout(() => {
            const activeEl = document.activeElement;
            const stillTyping = Boolean(
                panel && !panel.hidden && activeEl && panel.contains(activeEl)
                && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
            );
            if (!stillTyping) {
                _pendingBlurRenderBound = false;
                panel.removeEventListener('focusout', onFocusOut);
                if (isMoodpromptsOpen()) {
                    renderMoodpromptsPanel();
                }
            }
        }, 0);
    };
    panel.addEventListener('focusout', onFocusOut);
}

function _promptImagesEqual(idA, idB, combinedImageMap) {
    const a = idA ? String(idA) : '';
    const b = idB ? String(idB) : '';
    if (a === b) return true;
    if (!a || !b) return false;
    const cache = state.globalImageCache || {};
    const valA = cache[a] || (combinedImageMap && combinedImageMap[a]) || '';
    const valB = cache[b] || (combinedImageMap && combinedImageMap[b]) || '';
    return Boolean(valA && valB && valA === valB);
}

function _arePromptsSemanticallyEqual(local, remote, combinedImageMap) {
    if (!local || !remote) return false;
    if (String(local.title || '') !== String(remote.title || '')) return false;
    if (String(local.platform || '') !== String(remote.platform || '')) return false;
    if (String(local.platformLabel || '') !== String(remote.platformLabel || '')) return false;
    if (String(local.mediaType || 'image') !== String(remote.mediaType || 'image')) return false;
    if (String(local.text || '') !== String(remote.text || '')) return false;
    if (String(local.negativePrompt || '') !== String(remote.negativePrompt || '')) return false;
    if (Boolean(local.favorite) !== Boolean(remote.favorite)) return false;
    if (String(local.status || 'draft') !== String(remote.status || 'draft')) return false;
    if ((local.sourceBoard || null) !== (remote.sourceBoard || null)) return false;
    if ((local.projectGroupId || null) !== (remote.projectGroupId || null)) return false;
    if (!_promptImagesEqual(local.image1Id, remote.image1Id, combinedImageMap)) return false;
    if (!_promptImagesEqual(local.image2Id, remote.image2Id, combinedImageMap)) return false;
    const localTags = Array.isArray(local.tags) ? local.tags : [];
    const remoteTags = Array.isArray(remote.tags) ? remote.tags : [];
    if (JSON.stringify(localTags) !== JSON.stringify(remoteTags)) return false;
    if (JSON.stringify(_normalizeParams(local.params)) !== JSON.stringify(_normalizeParams(remote.params))) return false;
    const localVers = Array.isArray(local.versions) ? local.versions : [];
    const remoteVers = Array.isArray(remote.versions) ? remote.versions : [];
    if (JSON.stringify(localVers) !== JSON.stringify(remoteVers)) return false;
    return true;
}

function _appendConflictVersion(winner, loserText, loserNeg, loserSavedAt) {
    const lt = loserText == null ? '' : String(loserText);
    const ln = loserNeg == null ? '' : String(loserNeg);
    if (!lt && !ln) return false;
    if (lt === (winner.text || '') && ln === (winner.negativePrompt || '')) return false;
    if (!Array.isArray(winner.versions)) winner.versions = [];
    const alreadyPresent = winner.versions.some(
        (v) => v && String(v.text || '') === lt && String(v.negativePrompt || '') === ln
    );
    if (alreadyPresent) return false;
    winner.versions.push({
        text: lt,
        negativePrompt: ln,
        savedAt: (Number.isFinite(Number(loserSavedAt)) && Number(loserSavedAt) > 0)
            ? Math.round(Number(loserSavedAt))
            : Date.now(),
    });
    if (winner.versions.length > MAX_PROMPT_VERSIONS) {
        winner.versions.splice(0, winner.versions.length - MAX_PROMPT_VERSIONS);
    }
    return true;
}

function _mergeTombstoneMaps(localMap, remoteMap, maxEntries) {
    const cleanLocal = _pruneTombstoneMap(localMap, maxEntries);
    const cleanRemote = _pruneTombstoneMap(remoteMap, maxEntries);
    const merged = { ...cleanLocal };
    for (const [k, rTs] of Object.entries(cleanRemote)) {
        const lTs = merged[k] || 0;
        if (rTs > lTs) merged[k] = rTs;
    }
    return {
        cleanLocal,
        cleanRemote,
        merged: _pruneTombstoneMap(merged, maxEntries),
    };
}

export async function mergeCloudMoodpromptsData(remoteData, opts = {}) {
    if (isShareReadOnly() || !remoteData || typeof remoteData !== 'object') {
        return {
            changedLocal: false,
            needsPush: false,
            promptCount: _ensureStore().prompts.length,
            addedFromRemote: 0,
            updatedFromRemote: 0,
            deletedFromRemote: 0,
        };
    }

    const payload = (remoteData.data && Array.isArray(remoteData.data.prompts)) ? remoteData.data : remoteData;
    const store = _ensureStore();
    const combinedImageMap = {
        ...(payload.globalImageCache && typeof payload.globalImageCache === 'object' ? payload.globalImageCache : {}),
        ...(remoteData.globalImageCache && typeof remoteData.globalImageCache === 'object' ? remoteData.globalImageCache : {}),
        ...(opts.imageMap && typeof opts.imageMap === 'object' ? opts.imageMap : {}),
    };

    const localFallbackTs = Number(store.updatedAt) || 0;
    const remoteFallbackTs = Number(payload.updatedAt) || Number(remoteData.updatedAt) || 0;
    const lastSyncTs = Number(store._cloudSavedAt) || 0;

    let changedLocal = false;
    let metaChangedLocal = false;
    let needsPush = false;
    let customProvidersChanged = false;
    let addedFromRemote = 0;
    let updatedFromRemote = 0;
    let deletedFromRemote = 0;

    // 1. Merge Custom Providers + deletedCustomProviders
    const {
        cleanLocal: localDelCps,
        cleanRemote: remoteDelCps,
        merged: mergedDeletedCps,
    } = _mergeTombstoneMaps(store.deletedCustomProviders, payload.deletedCustomProviders, 200);

    const localCps = (Array.isArray(store.customProviders) ? store.customProviders : [])
        .map(_normalizeCustomProviderEntry)
        .filter(Boolean);
    const remoteCps = (Array.isArray(payload.customProviders) ? payload.customProviders : [])
        .map(_normalizeCustomProviderEntry)
        .filter(Boolean);

    const providerIdRemap = new Map();
    const mergedCustomProviders = [];
    const cpByLowerName = new Map();
    const cpById = new Map();

    for (const cp of localCps) {
        const delTs = mergedDeletedCps[cp.id] || 0;
        if (delTs >= (cp.createdAt || 0)) {
            changedLocal = true;
            customProvidersChanged = true;
            continue;
        }
        if (delTs > 0) {
            delete mergedDeletedCps[cp.id];
            metaChangedLocal = true;
        }
        const lowerName = cp.name.toLowerCase();
        if (!cpByLowerName.has(lowerName) && !cpById.has(cp.id)) {
            mergedCustomProviders.push(cp);
            cpByLowerName.set(lowerName, cp);
            cpById.set(cp.id, cp);
        }
        if (!remoteCps.some((rcp) => rcp.id === cp.id || rcp.name.toLowerCase() === lowerName)) {
            needsPush = true;
        }
    }

    for (const rcp of remoteCps) {
        const delTs = mergedDeletedCps[rcp.id] || 0;
        if (delTs >= (rcp.createdAt || 0)) {
            if (!remoteDelCps[rcp.id] || remoteDelCps[rcp.id] < delTs) {
                needsPush = true;
            }
            continue;
        }
        if (delTs > 0) {
            delete mergedDeletedCps[rcp.id];
            metaChangedLocal = true;
            needsPush = true;
        }
        const lowerName = rcp.name.toLowerCase();
        const existingByName = cpByLowerName.get(lowerName);
        if (existingByName) {
            if (rcp.id !== existingByName.id) {
                providerIdRemap.set(rcp.id, existingByName.id);
                needsPush = true;
            }
            continue;
        }
        if (cpById.has(rcp.id)) continue;
        mergedCustomProviders.push(rcp);
        cpByLowerName.set(lowerName, rcp);
        cpById.set(rcp.id, rcp);
        changedLocal = true;
        customProvidersChanged = true;
    }

    // 2. Merge Variables + variableMeta
    const localVars = (store.variables && typeof store.variables === 'object' && !Array.isArray(store.variables))
        ? store.variables
        : {};
    const remoteVars = (payload.variables && typeof payload.variables === 'object' && !Array.isArray(payload.variables))
        ? payload.variables
        : {};
    const localVarMeta = (store.variableMeta && typeof store.variableMeta === 'object' && !Array.isArray(store.variableMeta))
        ? store.variableMeta
        : {};
    const remoteVarMeta = (payload.variableMeta && typeof payload.variableMeta === 'object' && !Array.isArray(payload.variableMeta))
        ? payload.variableMeta
        : {};

    const allVarKeys = new Set([
        ...Object.keys(localVars),
        ...Object.keys(remoteVars),
        ...Object.keys(localVarMeta),
        ...Object.keys(remoteVarMeta),
    ]);

    const mergedVars = {};
    const mergedVarMeta = {};

    for (const rawKey of allVarKeys) {
        const key = String(rawKey || '').trim();
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;

        const hasLocalVal = Object.prototype.hasOwnProperty.call(localVars, key);
        const hasRemoteVal = Object.prototype.hasOwnProperty.call(remoteVars, key);
        const lMeta = localVarMeta[key];
        const rMeta = remoteVarMeta[key];
        const lDeleted = Boolean(lMeta?.deleted) && !hasLocalVal;
        const rDeleted = Boolean(rMeta?.deleted) && !hasRemoteVal;
        const lValTs = hasLocalVal
            ? ((Number(lMeta?.updatedAt) > 0 && !lMeta?.deleted) ? Number(lMeta.updatedAt) : localFallbackTs)
            : 0;
        const rValTs = hasRemoteVal
            ? ((Number(rMeta?.updatedAt) > 0 && !rMeta?.deleted) ? Number(rMeta.updatedAt) : remoteFallbackTs)
            : 0;
        const lDelTs = lDeleted ? (Number(lMeta?.updatedAt) || localFallbackTs) : 0;
        const rDelTs = rDeleted ? (Number(rMeta?.updatedAt) || remoteFallbackTs) : 0;

        if (!hasLocalVal && !hasRemoteVal) {
            const delTs = Math.max(lDelTs, rDelTs);
            if (delTs > 0) {
                mergedVarMeta[key] = { updatedAt: delTs, deleted: true };
                if (delTs > lDelTs) metaChangedLocal = true;
                if (delTs > rDelTs) needsPush = true;
            }
            continue;
        }

        if (hasLocalVal && !hasRemoteVal) {
            if (rDeleted && rDelTs >= lValTs) {
                mergedVarMeta[key] = { updatedAt: rDelTs, deleted: true };
                changedLocal = true;
            } else {
                mergedVars[key] = localVars[key];
                const ts = lValTs || Date.now();
                mergedVarMeta[key] = { updatedAt: ts };
                if (rDeleted && ts > rDelTs) needsPush = true;
                else needsPush = true;
            }
            continue;
        }

        if (!hasLocalVal && hasRemoteVal) {
            if (lDeleted && lDelTs >= rValTs) {
                mergedVarMeta[key] = { updatedAt: lDelTs, deleted: true };
                needsPush = true;
            } else {
                mergedVars[key] = remoteVars[key];
                const ts = rValTs || Date.now();
                mergedVarMeta[key] = { updatedAt: ts };
                changedLocal = true;
            }
            continue;
        }

        // Both sides have a value
        const maxDelTs = Math.max(lDelTs, rDelTs);
        const maxValTs = Math.max(lValTs, rValTs);
        if (maxDelTs > maxValTs) {
            mergedVarMeta[key] = { updatedAt: maxDelTs, deleted: true };
            changedLocal = true;
            needsPush = true;
            continue;
        }

        const lStr = localVars[key] == null ? '' : String(localVars[key]);
        const rStr = remoteVars[key] == null ? '' : String(remoteVars[key]);
        if (lStr === rStr) {
            mergedVars[key] = localVars[key];
            if (maxValTs > 0) mergedVarMeta[key] = { updatedAt: maxValTs };
            continue;
        }

        let pickRemote = false;
        if (rValTs !== lValTs) {
            pickRemote = rValTs > lValTs;
        } else if ((lStr === '') !== (rStr === '')) {
            pickRemote = rStr !== '';
        } else {
            pickRemote = remoteFallbackTs >= localFallbackTs;
        }

        if (pickRemote) {
            mergedVars[key] = remoteVars[key];
            mergedVarMeta[key] = { updatedAt: rValTs || Date.now() };
            changedLocal = true;
        } else {
            mergedVars[key] = localVars[key];
            mergedVarMeta[key] = { updatedAt: lValTs || Date.now() };
            needsPush = true;
        }
    }

    // 3. Merge Prompts + deletedPrompts
    const {
        cleanLocal: localDelPrompts,
        cleanRemote: remoteDelPrompts,
        merged: mergedDeletedPrompts,
    } = _mergeTombstoneMaps(store.deletedPrompts, payload.deletedPrompts, 500);

    const tempProviderStore = { customProviders: mergedCustomProviders };
    const remoteSeenIds = new Set();
    const rawRemotePrompts = Array.isArray(payload.prompts) ? payload.prompts : [];
    const remoteOrder = [];
    const remoteById = new Map();

    for (const rawP of rawRemotePrompts) {
        const normalized = _normalizePrompt(rawP, {
            store: tempProviderStore,
            seenIds: remoteSeenIds,
            imageMap: combinedImageMap,
            autoRegisterForeign: true,
            providerIdRemap,
            requireCachedKey: false,
        });
        if (!normalized) continue;
        const id = String(normalized.id);
        remoteSeenIds.add(id);
        remoteOrder.push(normalized);
        remoteById.set(id, normalized);
    }

    // Include any foreign custom providers auto-registered while normalizing remote prompts
    for (const extraCp of tempProviderStore.customProviders) {
        if (!extraCp || cpById.has(extraCp.id)) continue;
        const delTs = mergedDeletedCps[extraCp.id] || 0;
        if (delTs >= (extraCp.createdAt || 0)) continue;
        const lowerName = extraCp.name.toLowerCase();
        if (cpByLowerName.has(lowerName)) continue;
        mergedCustomProviders.push(extraCp);
        cpById.set(extraCp.id, extraCp);
        cpByLowerName.set(lowerName, extraCp);
        changedLocal = true;
        customProvidersChanged = true;
    }

    const localOrder = Array.isArray(store.prompts) ? store.prompts : [];
    const localById = new Map();
    for (const lp of localOrder) {
        if (lp && lp.id != null) localById.set(String(lp.id), lp);
    }

    const mergedPrompts = [];
    const mergedIds = new Set();

    // Remote order first (updates existing prompts in-place without duplication, adds remote-only prompts)
    for (const remote of remoteOrder) {
        const id = String(remote.id);
        const local = localById.get(id);
        const delTs = mergedDeletedPrompts[id] || 0;

        if (!local) {
            if (delTs >= (Number(remote.updatedAt) || 0)) {
                // Deleted locally after remote's update -> keep deleted and push tombstone
                needsPush = true;
                continue;
            }
            if (delTs > 0) {
                delete mergedDeletedPrompts[id];
                metaChangedLocal = true;
                if (remoteDelPrompts[id]) needsPush = true;
            }
            mergedPrompts.push(remote);
            mergedIds.add(id);
            changedLocal = true;
            addedFromRemote += 1;
            continue;
        }

        const localTs = Number(local.updatedAt) || 0;
        const remoteTs = Number(remote.updatedAt) || 0;
        const maxPromptTs = Math.max(localTs, remoteTs);

        if (delTs >= maxPromptTs) {
            changedLocal = true;
            deletedFromRemote += 1;
            if (!remoteDelPrompts[id] || remoteDelPrompts[id] < delTs) {
                needsPush = true;
            }
            continue;
        }

        if (delTs > 0) {
            delete mergedDeletedPrompts[id];
            metaChangedLocal = true;
            if (remoteDelPrompts[id]) needsPush = true;
        }

        if (_arePromptsSemanticallyEqual(local, remote, combinedImageMap)) {
            local.updatedAt = maxPromptTs;
            mergedPrompts.push(local);
            mergedIds.add(id);
            continue;
        }

        const remoteWins = remoteTs !== localTs
            ? (remoteTs > localTs)
            : (remoteFallbackTs >= localFallbackTs);

        if (remoteWins) {
            const winner = { ...remote, collapsed: Boolean(local.collapsed) };
            const textDiffers = String(local.text || '') !== String(remote.text || '')
                || String(local.negativePrompt || '') !== String(remote.negativePrompt || '');
            if (textDiffers && (localTs > lastSyncTs || store._cloudDirty === true)) {
                if (_appendConflictVersion(winner, local.text, local.negativePrompt, localTs || Date.now())) {
                    needsPush = true;
                }
            }
            mergedPrompts.push(winner);
            mergedIds.add(id);
            changedLocal = true;
            updatedFromRemote += 1;
        } else {
            const winner = { ...local };
            const textDiffers = String(local.text || '') !== String(remote.text || '')
                || String(local.negativePrompt || '') !== String(remote.negativePrompt || '');
            if (textDiffers && remoteTs > lastSyncTs) {
                _appendConflictVersion(winner, remote.text, remote.negativePrompt, remoteTs || Date.now());
            }
            mergedPrompts.push(winner);
            mergedIds.add(id);
            needsPush = true;
        }
    }

    // Preserve local-only unsynced prompts (or apply remote deletions)
    for (const local of localOrder) {
        if (!local || local.id == null) continue;
        const id = String(local.id);
        if (mergedIds.has(id) || remoteById.has(id)) continue;
        const localTs = Number(local.updatedAt) || 0;
        const delTs = mergedDeletedPrompts[id] || 0;
        if (delTs >= localTs) {
            changedLocal = true;
            deletedFromRemote += 1;
            continue;
        }
        if (delTs > 0) {
            delete mergedDeletedPrompts[id];
            metaChangedLocal = true;
        }
        mergedPrompts.push(local);
        mergedIds.add(id);
        needsPush = true;
    }

    // Detect if local has tombstones or deletion updates remote lacks, or remote gave us new tombstones
    for (const [k, ts] of Object.entries(mergedDeletedPrompts)) {
        if ((localDelPrompts[k] || 0) !== ts) metaChangedLocal = true;
        if ((remoteDelPrompts[k] || 0) < ts) needsPush = true;
    }
    for (const [k, ts] of Object.entries(mergedDeletedCps)) {
        if ((localDelCps[k] || 0) !== ts) metaChangedLocal = true;
        if ((remoteDelCps[k] || 0) < ts) needsPush = true;
    }

    // Detect order difference if no additions/deletions happened
    if (!changedLocal) {
        const prevIds = localOrder.map((p) => (p && p.id != null ? String(p.id) : ''));
        const nextIds = mergedPrompts.map((p) => String(p.id));
        if (prevIds.length !== nextIds.length || prevIds.some((id, idx) => id !== nextIds[idx])) {
            changedLocal = true;
        }
    }

    store.customProviders = mergedCustomProviders;
    store.deletedCustomProviders = _pruneTombstoneMap(mergedDeletedCps, 200);
    store.variables = mergedVars;
    store.variableMeta = mergedVarMeta;
    store.prompts = mergedPrompts;
    store.deletedPrompts = _pruneTombstoneMap(mergedDeletedPrompts, 500);

    if (changedLocal || needsPush) {
        store.updatedAt = Math.max(Number(store.updatedAt) || 0, remoteFallbackTs, Date.now());
    } else if (remoteFallbackTs > (Number(store.updatedAt) || 0)) {
        store.updatedAt = remoteFallbackTs;
        metaChangedLocal = true;
    }

    if (changedLocal) {
        HistoryManager.resetScope(MOODPROMPTS_HISTORY_SCOPE, _serializeMoodpromptsStore(store));
        updateMoodpromptsUndoRedoButtonState();
        _syncProviderFilterOptions();
        _syncTagFilterOptions();
        updateTagsDatalist(store);
        _syncToggleBadge();

        if (!opts.skipRender && isMoodpromptsOpen()) {
            const panel = _getPanelEl();
            const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
            const isTypingInPanel = Boolean(
                panel && activeEl && panel.contains(activeEl)
                && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
            );
            if (isTypingInPanel) {
                _scheduleRenderAfterPanelBlur();
            } else {
                renderMoodpromptsPanel();
            }
        }
        if (customProvidersChanged && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('moodprompts:providers-changed', { detail: { action: 'sync' } }));
        }
    }

    if ((changedLocal || metaChangedLocal) && !opts.skipSave) {
        await saveMoodpromptsStore(true, { fromCloudSync: true });
    }

    return {
        changedLocal,
        needsPush,
        promptCount: store.prompts.length,
        addedFromRemote,
        updatedFromRemote,
        deletedFromRemote,
    };
}

export async function migrateLegacyMoodpromptTabs(savedProjects, opts = {}) {
    if (!Array.isArray(savedProjects)) {
        return {
            migratedCount: 0,
            promptCount: 0,
            variableCount: 0,
            createdDefaultBoard: false,
            activeProjectId: opts.activeProjectId ?? null,
        };
    }

    const legacyTabs = savedProjects.filter((p) => p && (p.type === 'moodprompt' || Array.isArray(p.data?.prompts)));
    if (legacyTabs.length === 0) {
        return {
            migratedCount: 0,
            promptCount: 0,
            variableCount: 0,
            createdDefaultBoard: false,
            activeProjectId: opts.activeProjectId ?? null,
        };
    }

    let promptCount = 0;
    let variableCount = 0;
    const addSourceTag = legacyTabs.length > 1;

    for (const tab of legacyTabs) {
        const res = importLegacyMoodpromptData(tab, {
            sourceName: tab.name || 'Moodprompt',
            addSourceTag,
            skipSave: true,
            skipOpen: true,
            skipToast: true,
        });
        promptCount += res.importedCount;
        variableCount += res.variableCount;
    }

    // Phase 1 atomic write: persist global Moodprompts store BEFORE removing legacy tabs
    await saveMoodpromptsStore(true);

    // Phase 2: remove migrated legacy tabs from savedProjects in-place
    const legacySet = new Set(legacyTabs);
    for (let i = savedProjects.length - 1; i >= 0; i--) {
        if (legacySet.has(savedProjects[i])) {
            savedProjects.splice(i, 1);
        }
    }

    let createdDefaultBoard = false;
    if (savedProjects.length === 0) {
        const defaultBoard = {
            id: Date.now(),
            type: 'moodinfinite',
            name: 'Moodboard 1',
            pinned: false,
            data: {
                items: [],
                cameraOffset: {
                    x: (typeof window !== 'undefined' ? window.innerWidth : 1280) / 2,
                    y: (typeof window !== 'undefined' ? window.innerHeight : 800) / 2,
                },
                cameraZoom: 1,
                canvasBackgroundColor: state.defaultCanvasBg,
                accentColor: state.defaultAccent,
                gridColor: state.defaultGridColor,
            },
        };
        savedProjects.push(defaultBoard);
        createdDefaultBoard = true;
    }

    let nextActiveId = opts.activeProjectId ?? null;
    if (nextActiveId == null || !savedProjects.some((p) => p && (p.id === nextActiveId || String(p.id) === String(nextActiveId)))) {
        nextActiveId = savedProjects[0]?.id ?? null;
    }

    return {
        migratedCount: legacyTabs.length,
        promptCount,
        variableCount,
        createdDefaultBoard,
        activeProjectId: nextActiveId,
    };
}

export function getReferencedImageIds() {
    const ids = new Set();
    const collectFromList = (list) => {
        if (!Array.isArray(list)) return;
        for (const p of list) {
            if (!p || typeof p !== 'object') continue;
            for (const key of ['image1Id', 'image2Id', 'image1', 'image2']) {
                const val = p[key];
                if (typeof val === 'string' && val && !val.startsWith('data:')) {
                    ids.add(val);
                }
            }
        }
    };

    const store = state.moodpromptsStore;
    if (store && Array.isArray(store.prompts)) {
        collectFromList(store.prompts);
    }

    const entry = HistoryManager.getRawScope(MOODPROMPTS_HISTORY_SCOPE);
    if (entry && Array.isArray(entry.stack)) {
        for (const snap of entry.stack) {
            if (typeof snap !== 'string') continue;
            try {
                const parsed = JSON.parse(snap);
                collectFromList(parsed?.prompts);
            } catch (_) {}
        }
    }
    return ids;
}

function _buildBridgePayload(promptId) {
    if (isShareReadOnly()) return null;
    const store = _ensureStore();
    const prompt = store.prompts.find((p) => p && String(p.id) === String(promptId));
    if (!prompt) return null;

    const posRes = resolveVariablesDetailed(prompt.text || '');
    const negRes = resolveVariablesDetailed(prompt.negativePrompt || '');
    const image1DataUrl = resolvePromptImageSrc(prompt, 1);
    const image2DataUrl = resolvePromptImageSrc(prompt, 2);
    const image1Ref = (prompt.image1Id && state.globalImageCache?.[prompt.image1Id])
        ? prompt.image1Id
        : (image1DataUrl || null);
    const image2Ref = (prompt.image2Id && state.globalImageCache?.[prompt.image2Id])
        ? prompt.image2Id
        : (image2DataUrl || null);
    const providerMeta = getProviderMeta(prompt.platform, prompt.platformLabel);

    return {
        promptId: prompt.id,
        prompt,
        title: prompt.title || '',
        text: posRes.resolved,
        promptText: posRes.resolved,
        negativePrompt: negRes.resolved,
        mediaType: prompt.mediaType || 'image',
        platform: prompt.platform || 'midjourney',
        providerName: providerMeta.name,
        params: _normalizeParams(prompt.params),
        image1Id: prompt.image1Id || null,
        image1Ref,
        image1DataUrl,
        image2Id: prompt.image2Id || null,
        image2Ref,
        image2DataUrl,
        missingVariables: Array.from(new Set([...posRes.missing, ...negRes.missing])),
    };
}

export function sendToGenNode(promptId) {
    const payload = _buildBridgePayload(promptId);
    if (!payload) return false;
    const result = callHook('sendPromptToGenNode', payload);
    if (hasHook('sendPromptToGenNode')) {
        if (result !== false && !result?.silent) {
            showToast(t('sendToComfySuccess'));
        }
        return result ?? true;
    }
    showToast('ComfyUI generator unavailable.', 'error');
    return false;
}

export function sendToNote(promptId) {
    const payload = _buildBridgePayload(promptId);
    if (!payload) return false;
    const result = callHook('sendPromptToCanvasNote', payload);
    if (hasHook('sendPromptToCanvasNote')) {
        if (result !== false && !result?.silent) {
            showToast(t('sendToNoteSuccess'));
        }
        return result ?? true;
    }
    showToast('Canvas note bridge unavailable.', 'error');
    return false;
}

export function sendToMoodflow(promptId) {
    const payload = _buildBridgePayload(promptId);
    if (!payload) return false;
    const result = callHook('sendPromptToMoodflowFrame', payload);
    if (hasHook('sendPromptToMoodflowFrame')) {
        if (result !== false && !result?.silent) {
            showToast(t('sendToMoodflowSuccess'));
        }
        return result ?? true;
    }
    showToast('Moodflow bridge unavailable.', 'error');
    return false;
}

function _triggerDownload(filename, content, mimeType) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch (_) {}
    }, 1000);
}

function _csvCell(val) {
    const str = val == null ? '' : String(val);
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
}

export async function prepareAndPrintMoodprompts() {
    if (typeof document === 'undefined') return;
    if (hasHook('prepareAndPrintMoodprompts')) {
        return callHook('prepareAndPrintMoodprompts');
    }
    const panel = _getPanelEl();
    if (!panel) return;
    const wasHidden = panel.hidden;
    if (wasHidden) panel.hidden = false;

    const nameEl = document.getElementById('print-project-name');
    const typeEl = document.getElementById('print-board-type');
    const dateEl = document.getElementById('print-date');
    if (nameEl) nameEl.textContent = t('moodpromptsTitle');
    if (typeEl) typeEl.textContent = t('moodpromptsTitle');
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString();

    document.body.dataset.printTab = 'moodprompts';

    const lazyImgs = Array.from(panel.querySelectorAll('img.lazy-load[data-src], img[data-src]'));
    lazyImgs.forEach((img) => {
        const rawSrc = img.dataset.src;
        if (rawSrc && _isSafeInlineImageDataUrl(rawSrc)) {
            img.src = rawSrc;
        }
        img.removeAttribute('data-src');
        img.classList.remove('lazy-load');
    });

    const imgsToDecode = Array.from(panel.querySelectorAll('img')).filter((img) => img.getAttribute('src'));
    if (imgsToDecode.length > 0) {
        const promises = imgsToDecode.map((img) => {
            if (typeof img.decode === 'function') return img.decode().catch(() => {});
            if (img.complete) return Promise.resolve();
            return new Promise((res) => {
                img.addEventListener('load', res, { once: true });
                img.addEventListener('error', res, { once: true });
            });
        });
        await Promise.race([
            Promise.allSettled(promises),
            new Promise((res) => setTimeout(res, 1500)),
        ]);
    }

    if (typeof window !== 'undefined') {
        const cleanup = () => {
            delete document.body.dataset.printTab;
            if (wasHidden) panel.hidden = true;
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        window.print();
    }
}

async function _handleExportAction(kind) {
    const store = _ensureStore();
    const prompts = _getFilteredPrompts();
    const listToExport = prompts.length > 0 ? prompts : store.prompts;

    if (kind === 'md') {
        const lines = [`# ${t('moodpromptsTitle')}`, ''];
        listToExport.forEach((p, idx) => {
            const prov = getProviderMeta(p.platform, p.platformLabel).name;
            const pos = resolveVariablesDetailed(p.text || '').resolved;
            const neg = resolveVariablesDetailed(p.negativePrompt || '').resolved;
            lines.push(`## ${idx + 1}. ${p.title || 'Untitled'}`);
            lines.push(`- **Provider:** ${prov} (${p.mediaType || 'image'})`);
            if (p.tags?.length) lines.push(`- **Tags:** ${p.tags.join(', ')}`);
            lines.push('');
            lines.push(pos);
            if (neg) {
                lines.push('');
                lines.push(`**Negative:** ${neg}`);
            }
            lines.push('');
        });
        _triggerDownload('moodprompts.md', lines.join('\n'), 'text/markdown;charset=utf-8');
        showToast(t('toastProjectExported'));
        return;
    }

    if (kind === 'csv') {
        const header = ['id', 'title', 'provider', 'mediaType', 'status', 'favorite', 'tags', 'text', 'resolvedText', 'negativePrompt', 'model', 'seed', 'steps', 'cfg', 'aspectRatio', 'sampler', 'loras'];
        const rows = [header.map(_csvCell).join(',')];
        for (const p of listToExport) {
            const prov = getProviderMeta(p.platform, p.platformLabel).name;
            const resolved = resolveVariablesDetailed(p.text || '').resolved;
            const prm = _normalizeParams(p.params);
            rows.push([
                p.id,
                p.title || '',
                prov,
                p.mediaType || 'image',
                p.status || 'draft',
                p.favorite ? 'true' : 'false',
                (p.tags || []).join('; '),
                p.text || '',
                resolved,
                p.negativePrompt || '',
                prm.model,
                prm.seed,
                prm.steps,
                prm.cfg,
                prm.aspectRatio,
                prm.sampler,
                prm.loras,
            ].map(_csvCell).join(','));
        }
        _triggerDownload('moodprompts.csv', rows.join('\n'), 'text/csv;charset=utf-8');
        showToast(t('toastProjectExported'));
        return;
    }

    if (kind === 'json') {
        const payload = {
            schemaVersion: 2,
            exportedAt: new Date().toISOString(),
            prompts: listToExport,
            variables: store.variables,
            customProviders: store.customProviders,
        };
        _triggerDownload('moodprompts.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
        showToast(t('toastProjectExported'));
        return;
    }

    if (kind === 'copy-all') {
        const plain = listToExport.map((p, idx) => {
            const resolved = resolveVariablesDetailed(p.text || '').resolved;
            const neg = resolveVariablesDetailed(p.negativePrompt || '').resolved;
            return `${idx + 1}. ${p.title || 'Untitled'}\n${resolved}${neg ? `\nNegative: ${neg}` : ''}`;
        }).join('\n\n');
        if (!plain.trim()) {
            showToast('No prompts to copy.', 'error');
            return;
        }
        const ok = await copyTextToClipboardSafe(plain);
        showToast(ok ? t('toastCopiedPrompts') : t('copyFailedToast'), ok ? 'success' : 'error');
        return;
    }

    if (kind === 'print') {
        await prepareAndPrintMoodprompts();
    }
}

export function renderLegacyMoodpromptShareViewer(containerOrProject, maybeProject = null) {
    if (typeof document === 'undefined') return;
    let container = null;
    let project = null;
    if (containerOrProject && typeof containerOrProject.appendChild === 'function') {
        container = containerOrProject;
        project = maybeProject;
    } else {
        project = containerOrProject;
        container = dom.shareLegacyMoodpromptViewer || document.getElementById('share-legacy-moodprompt-viewer');
    }
    if (!container || !project) return;
    if (!project.data || typeof project.data !== 'object') project.data = {};
    const prompts = Array.isArray(project.data.prompts) ? project.data.prompts : [];
    const projectCustomProviders = Array.isArray(project.data.customProviders)
        ? project.data.customProviders.map(_normalizeCustomProviderEntry).filter(Boolean)
        : [];
    const extraCache = (project.data.globalImageCache && typeof project.data.globalImageCache === 'object')
        ? project.data.globalImageCache
        : null;

    const ui = getMoodpromptUiState(project);
    let topBar = container.querySelector('.moodprompt-top-bar');
    let scrollArea = container.querySelector('.moodprompt-scroll-area');

    if (!topBar || !scrollArea) {
        container.replaceChildren();
        topBar = document.createElement('div');
        topBar.className = 'moodprompt-top-bar';

        const badge = document.createElement('span');
        badge.className = 'moodprompt-count-badge';
        badge.textContent = t('legacyShareViewerBadge');

        const filterSelect = document.createElement('select');
        filterSelect.className = 'bar-input';
        filterSelect.setAttribute('aria-label', t('filterProviderAria'));

        const searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'form-input';
        searchInput.placeholder = t('searchPromptsPlaceholder');
        searchInput.setAttribute('aria-label', t('searchPromptsAria'));
        searchInput.value = ui.searchQuery || '';

        const countSpan = document.createElement('span');
        countSpan.className = 'moodprompt-count-badge legacy-count-badge';

        const copyAllBtn = document.createElement('button');
        copyAllBtn.type = 'button';
        copyAllBtn.className = 'mp-secondary-btn';
        copyAllBtn.append(_makeIcon('lucide:copy', 14), document.createTextNode(` ${t('copyAllPrompts')}`));
        copyAllBtn.addEventListener('click', async () => {
            const allText = prompts.map((p, idx) => `${idx + 1}. ${p.title || 'Untitled'}\n${resolveTemplateString(p.text || '', project)}`).join('\n\n');
            if (!allText.trim()) return;
            const ok = await copyTextToClipboardSafe(allText);
            showToast(ok ? t('toastCopiedPrompts') : t('copyFailedToast'), ok ? 'success' : 'error');
        });

        const printBtn = document.createElement('button');
        printBtn.type = 'button';
        printBtn.className = 'mp-secondary-btn';
        printBtn.append(_makeIcon('lucide:file-text', 14), document.createTextNode(` ${t('printPrompts')}`));
        printBtn.addEventListener('click', () => {
            if (typeof window === 'undefined') return;
            document.body.dataset.printTab = 'moodprompt';
            const cleanup = () => {
                delete document.body.dataset.printTab;
                window.removeEventListener('afterprint', cleanup);
            };
            window.addEventListener('afterprint', cleanup);
            window.print();
        });

        filterSelect.addEventListener('change', (e) => {
            ui.filterPlatform = e.target.value;
            renderLegacyMoodpromptShareViewer(container, project);
        });
        searchInput.addEventListener('input', (e) => {
            ui.searchQuery = e.target.value;
            renderLegacyMoodpromptShareViewer(container, project);
        });

        topBar.append(badge, filterSelect, searchInput, countSpan, copyAllBtn, printBtn);
        scrollArea = document.createElement('div');
        scrollArea.className = 'moodprompt-scroll-area';
        const listEl = document.createElement('div');
        listEl.className = 'prompt-list';
        scrollArea.appendChild(listEl);
        container.append(topBar, scrollArea);
    }

    const filterSelect = topBar.querySelector('select.bar-input');
    if (filterSelect) {
        const usedMap = new Map();
        prompts.forEach((p) => {
            if (!p) return;
            const pid = _normalizeProviderId(p.platform);
            if (!usedMap.has(pid)) {
                usedMap.set(pid, getProviderMeta(pid, p.platformLabel, projectCustomProviders).name);
            }
        });
        filterSelect.replaceChildren();
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = t('allProviders');
        filterSelect.appendChild(allOpt);
        usedMap.forEach((label, pid) => {
            const opt = document.createElement('option');
            opt.value = pid;
            opt.textContent = label;
            filterSelect.appendChild(opt);
        });
        filterSelect.value = usedMap.has(ui.filterPlatform) ? ui.filterPlatform : 'all';
    }

    const listEl = scrollArea.querySelector('.prompt-list');
    if (!listEl) return;
    listEl.replaceChildren();

    const q = (ui.searchQuery || '').trim().toLowerCase();
    const activePlat = ui.filterPlatform || 'all';
    const filtered = prompts.filter((p) => {
        if (!p) return false;
        const pid = _normalizeProviderId(p.platform);
        if (activePlat !== 'all' && pid !== activePlat) return false;
        if (!q) return true;
        const provName = getProviderMeta(pid, p.platformLabel, projectCustomProviders).name.toLowerCase();
        return (p.title || '').toLowerCase().includes(q)
            || (p.text || '').toLowerCase().includes(q)
            || provName.includes(q)
            || (Array.isArray(p.tags) && p.tags.some((tg) => String(tg).toLowerCase().includes(q)));
    });

    const countSpan = topBar.querySelector('.legacy-count-badge');
    if (countSpan) {
        countSpan.textContent = `${filtered.length} / ${prompts.length}`;
    }

    filtered.forEach((p, idx) => {
        const card = document.createElement('article');
        card.className = 'prompt-card';

        const header = document.createElement('div');
        header.className = 'prompt-header';

        const titleText = `${idx + 1}. ${p.title || 'Untitled Prompt'}`;
        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.readOnly = true;
        titleInput.className = 'prompt-title-input';
        titleInput.value = titleText;
        titleInput.setAttribute('aria-label', p.title || `Prompt ${idx + 1}`);

        const titleSr = document.createElement('span');
        titleSr.className = 'gen-meta-visually-hidden';
        titleSr.textContent = titleText;

        const controls = document.createElement('div');
        controls.className = 'prompt-controls';
        const provBadge = document.createElement('span');
        provBadge.className = 'moodprompt-count-badge';
        provBadge.textContent = getProviderMeta(_normalizeProviderId(p.platform), p.platformLabel, projectCustomProviders).name;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'mp-action-btn';
        copyBtn.append(_makeIcon('lucide:copy', 13), document.createTextNode(` ${t('copyPrompt')}`));
        copyBtn.addEventListener('click', async () => {
            const resolved = resolveTemplateString(p.text || '', project);
            const ok = await copyTextToClipboardSafe(resolved);
            showToast(ok ? t('copiedToast') : t('copyFailedToast'), ok ? 'success' : 'error');
        });

        controls.append(provBadge, copyBtn);
        header.append(titleInput, titleSr, controls);

        const contentRow = document.createElement('div');
        contentRow.className = 'prompt-content-row';

        const img1Src = resolvePromptImageSrc(p, 1, extraCache);
        const img2Src = resolvePromptImageSrc(p, 2, extraCache);
        if (img1Src || img2Src) {
            const imagesWrap = document.createElement('div');
            imagesWrap.className = 'prompt-images';
            [img1Src, img2Src].forEach((src, sIdx) => {
                if (!src) return;
                const slot = document.createElement('div');
                slot.className = 'image-upload-slot';
                const img = document.createElement('img');
                img.src = src;
                img.alt = p.title ? `${p.title} reference ${sIdx + 1}` : `Reference ${sIdx + 1}`;
                slot.appendChild(img);
                slot.addEventListener('click', () => openLightbox(src));
                imagesWrap.appendChild(slot);
            });
            contentRow.appendChild(imagesWrap);
        }

        const textArea = document.createElement('textarea');
        textArea.readOnly = true;
        textArea.className = 'prompt-text-area';
        const resolvedText = resolveTemplateString(p.text || '', project);
        textArea.textContent = resolvedText;
        textArea.value = resolvedText;
        textArea.setAttribute('aria-label', t('mpPromptTextAria'));
        contentRow.appendChild(textArea);

        card.append(header, contentRow);

        if (Array.isArray(p.tags) && p.tags.length > 0) {
            const tagsList = document.createElement('div');
            tagsList.className = 'prompt-tags-list';
            p.tags.forEach((tg) => {
                const chip = document.createElement('span');
                chip.className = 'prompt-tag';
                chip.textContent = String(tg);
                tagsList.appendChild(chip);
            });
            card.appendChild(tagsList);
        }

        listEl.appendChild(card);
    });
}

// Compatibility bridge export
export function renderMoodpromptView(project) {
    if (isShareReadOnly() && project && project.type === 'moodprompt') {
        const viewer = dom.shareLegacyMoodpromptViewer || (typeof document !== 'undefined' ? document.getElementById('share-legacy-moodprompt-viewer') : null);
        renderLegacyMoodpromptShareViewer(viewer, project);
        return;
    }
    renderMoodpromptsPanel();
}

export function setupMoodpromptsListeners() {
    if (_listenersBound || typeof document === 'undefined') return;
    _listenersBound = true;

    const store = _ensureStore();
    _applyPanelWidthCss(store.uiState.panelWidth);
    _syncProviderFilterOptions();
    _syncTagFilterOptions();
    _syncToggleBadge();

    const toggleBtn = _getToggleBtnEl();
    if (toggleBtn) {
        toggleBtn.addEventListener('click', () => toggleMoodprompts());
    }

    const closeBtn = document.getElementById('mp-close-btn');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => closeMoodprompts({ restoreFocus: true }));
    }

    const backdrop = _getBackdropEl();
    if (backdrop) {
        backdrop.addEventListener('click', () => {
            if (_isMobileViewport() || _getPanelEl()?.getAttribute('aria-modal') === 'true') {
                closeMoodprompts({ preservePreference: true, restoreFocus: true });
            }
        });
    }

    const panel = _getPanelEl();
    if (panel) {
        // Scoped Ctrl/Cmd+Z & Ctrl/Cmd+Shift+Z inside Moodprompts (outside active text input)
        panel.addEventListener('keydown', (e) => {
            if (e.defaultPrevented || isShareReadOnly()) return;
            const mod = e.ctrlKey || e.metaKey;
            if (!mod || e.altKey) return;
            const target = e.target;
            const tag = target?.tagName?.toUpperCase?.() || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
            const key = e.key.toLowerCase();
            if (key === 'z' && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                undoMoodprompts();
            } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
                e.preventDefault();
                e.stopPropagation();
                redoMoodprompts();
            }
        });

        // Mobile swipe-right to dismiss drawer (>72px horizontal drag)
        let swipeStartX = 0;
        let swipeStartY = 0;
        let swipeTracking = false;
        panel.addEventListener('pointerdown', (e) => {
            if (!_isMobileViewport() || panel.hidden) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if (e.target.closest('input, textarea, select, [role="listbox"], #moodprompts-resize-handle')) return;
            swipeStartX = e.clientX;
            swipeStartY = e.clientY;
            swipeTracking = true;
        });
        panel.addEventListener('pointerup', (e) => {
            if (!swipeTracking) return;
            swipeTracking = false;
            const dx = e.clientX - swipeStartX;
            const dy = e.clientY - swipeStartY;
            if (dx > 72 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                closeMoodprompts({ preservePreference: true, restoreFocus: true });
            }
        });
        panel.addEventListener('pointercancel', () => {
            swipeTracking = false;
        });
    }

    // Desktop Resize Handle (pointer + keyboard ArrowLeft/ArrowRight)
    const resizeHandle = document.getElementById('moodprompts-resize-handle');
    if (resizeHandle && panel) {
        let resizing = false;
        let startX = 0;
        let startWidth = 400;

        resizeHandle.addEventListener('pointerdown', (e) => {
            if (_isMobileViewport()) return;
            e.preventDefault();
            resizing = true;
            startX = e.clientX;
            startWidth = panel.getBoundingClientRect().width || _ensureStore().uiState.panelWidth || 400;
            resizeHandle.classList.add('is-resizing');
            try { resizeHandle.setPointerCapture?.(e.pointerId); } catch (_) {}
        });

        const stopResize = () => {
            if (!resizing) return;
            resizing = false;
            resizeHandle.classList.remove('is-resizing');
            void saveMoodpromptsStore(false, { uiOnly: true });
        };

        resizeHandle.addEventListener('pointermove', (e) => {
            if (!resizing) return;
            const nextWidth = _applyPanelWidthCss(startWidth + (startX - e.clientX));
            _ensureStore().uiState.panelWidth = nextWidth;
        });
        resizeHandle.addEventListener('pointerup', stopResize);
        resizeHandle.addEventListener('pointercancel', stopResize);

        resizeHandle.addEventListener('keydown', (e) => {
            if (_isMobileViewport()) return;
            const st = _ensureStore().uiState;
            let next = null;
            if (e.key === 'ArrowLeft') next = (st.panelWidth || 400) + 20;
            else if (e.key === 'ArrowRight') next = (st.panelWidth || 400) - 20;
            else if (e.key === 'Home') next = MIN_PANEL_WIDTH;
            else if (e.key === 'End') next = MAX_PANEL_WIDTH;
            if (next !== null) {
                e.preventDefault();
                st.panelWidth = _applyPanelWidthCss(next);
                void saveMoodpromptsStore(false, { uiOnly: true });
            }
        });
    }

    // Undo / Redo / Variables / Export / Search / Filters / Add / Collapse / Live Preview
    document.getElementById('mp-undo-btn')?.addEventListener('click', () => undoMoodprompts());
    document.getElementById('mp-redo-btn')?.addEventListener('click', () => redoMoodprompts());
    document.getElementById('mp-vars-btn')?.addEventListener('click', () => openVariableManager(_ensureStore()));

    const exportBtn = document.getElementById('mp-export-btn');
    const exportMenu = document.getElementById('mp-export-menu');
    if (exportBtn && exportMenu) {
        const closeExportMenu = () => {
            exportMenu.hidden = true;
            exportBtn.setAttribute('aria-expanded', 'false');
        };
        exportBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = exportMenu.hidden;
            exportMenu.hidden = !willOpen;
            exportBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
            if (willOpen) {
                exportMenu.querySelector('[role="menuitem"]')?.focus?.({ preventScroll: true });
            }
        });
        exportMenu.addEventListener('click', (e) => {
            const itemBtn = e.target.closest('[data-mp-export]');
            if (!itemBtn) return;
            const kind = itemBtn.dataset.mpExport;
            closeExportMenu();
            void _handleExportAction(kind);
        });
        exportMenu.addEventListener('keydown', (e) => {
            const items = Array.from(exportMenu.querySelectorAll('[role="menuitem"]'));
            if (!items.length) return;
            const idx = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                items[(idx + 1) % items.length].focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                items[(idx - 1 + items.length) % items.length].focus();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeExportMenu();
                exportBtn.focus({ preventScroll: true });
            }
        });
        document.addEventListener('click', (e) => {
            if (!exportMenu.hidden && !exportMenu.contains(e.target) && !exportBtn.contains(e.target)) {
                closeExportMenu();
            }
        });
    }

    const searchInput = document.getElementById('mp-search-input');
    const clearSearchBtn = document.getElementById('mp-search-clear-btn');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const st = _ensureStore().uiState;
            st.searchQuery = e.target.value;
            state.moodpromptSearchQuery = st.searchQuery;
            renderMoodpromptsPanel();
        });
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && searchInput.value) {
                e.preventDefault();
                e.stopPropagation();
                const st = _ensureStore().uiState;
                searchInput.value = '';
                st.searchQuery = '';
                state.moodpromptSearchQuery = '';
                renderMoodpromptsPanel({ focusSelector: '#mp-search-input' });
            }
        });
    }
    if (clearSearchBtn && searchInput) {
        clearSearchBtn.addEventListener('click', () => {
            const st = _ensureStore().uiState;
            searchInput.value = '';
            st.searchQuery = '';
            state.moodpromptSearchQuery = '';
            renderMoodpromptsPanel({ focusSelector: '#mp-search-input' });
        });
    }

    const filterPlatformSelect = document.getElementById('mp-filter-platform');
    if (filterPlatformSelect) {
        filterPlatformSelect.addEventListener('change', (e) => {
            const st = _ensureStore().uiState;
            st.filterPlatform = e.target.value || 'all';
            state.moodpromptFilterPlatform = st.filterPlatform;
            void saveMoodpromptsStore(false, { uiOnly: true });
            renderMoodpromptsPanel();
        });
    }

    const filterTagSelect = document.getElementById('mp-filter-tag');
    if (filterTagSelect) {
        filterTagSelect.addEventListener('change', (e) => {
            const st = _ensureStore().uiState;
            st.filterTag = e.target.value || 'all';
            void saveMoodpromptsStore(false, { uiOnly: true });
            renderMoodpromptsPanel();
        });
    }

    const setScope = (scopeVal) => {
        const st = _ensureStore().uiState;
        st.projectScope = scopeVal === 'project' ? 'project' : 'all';
        void saveMoodpromptsStore(false, { uiOnly: true });
        renderMoodpromptsPanel();
    };
    document.getElementById('mp-scope-all-btn')?.addEventListener('click', () => setScope('all'));
    document.getElementById('mp-scope-project-btn')?.addEventListener('click', () => setScope('project'));

    document.getElementById('mp-add-btn')?.addEventListener('click', () => {
        const created = addPrompt({});
        if (created) renderMoodpromptsPanel({ focusPromptId: created.id, focusSelector: '.mp-card-title' });
    });

    document.getElementById('mp-collapse-all-btn')?.addEventListener('click', () => {
        const st = _ensureStore();
        if (!st.prompts.length) return;
        const shouldCollapse = st.prompts.some((p) => p && !p.collapsed);
        st.prompts.forEach((p) => { if (p) p.collapsed = shouldCollapse; });
        void saveMoodpromptsStore(false, { uiOnly: true });
        renderMoodpromptsPanel({ focusSelector: '#mp-collapse-all-btn' });
    });

    const previewCb = document.getElementById('mp-preview-toggle-cb');
    if (previewCb) {
        previewCb.addEventListener('change', (e) => {
            const st = _ensureStore().uiState;
            st.showPreview = Boolean(e.target.checked);
            void saveMoodpromptsStore(false, { uiOnly: true });
            _refreshLivePreviewsAndWarningsInPanel();
        });
    }

    // Drag-and-drop reorder inside #mp-list
    const listEl = document.getElementById('mp-list');
    if (listEl) {
        listEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (isShareReadOnly()) return;
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            const resolved = resolveMoodpromptDropTarget(listEl, e);
            if (!resolved) {
                clearMoodpromptDropIndicator(listEl);
                return;
            }
            const { targetCard, targetId, position } = resolved;
            listEl.querySelectorAll('.mp-card.drag-over-before, .mp-card.drag-over-after').forEach((el) => {
                el.classList.remove('drag-over-before', 'drag-over-after');
            });
            targetCard.classList.add(position === 'before' ? 'drag-over-before' : 'drag-over-after');

            let indicator = listEl.querySelector('.mp-drop-indicator');
            if (!indicator) {
                indicator = document.createElement('div');
                indicator.className = 'mp-drop-indicator';
            }
            indicator.dataset.targetId = String(targetId || '');
            indicator.dataset.position = position;
            if (position === 'before') listEl.insertBefore(indicator, targetCard);
            else listEl.insertBefore(indicator, targetCard.nextSibling);
        });

        listEl.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget || !listEl.contains(e.relatedTarget)) {
                clearMoodpromptDropIndicator(listEl);
            }
        });

        listEl.addEventListener('dragend', () => {
            moodpromptDraggedId = null;
            clearMoodpromptDropIndicator(listEl);
            listEl.querySelectorAll('.mp-card.dragging').forEach((el) => el.classList.remove('dragging'));
        });

        listEl.addEventListener('drop', (e) => {
            e.preventDefault();
            if (isShareReadOnly()) return;
            const st = _ensureStore();
            const transferId = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
            const draggedId = transferId || moodpromptDraggedId || '';
            const indicator = listEl.querySelector('.mp-drop-indicator');
            const dropCard = e.target?.closest ? e.target.closest('.mp-card') : null;

            let targetId = '';
            let position = 'before';
            if (e.clientY > 0) {
                const resolved = resolveMoodpromptDropTarget(listEl, e);
                if (resolved) {
                    targetId = resolved.targetId;
                    position = resolved.position;
                }
            } else if (indicator?.dataset?.targetId) {
                targetId = indicator.dataset.targetId;
                position = indicator.dataset.position || 'before';
            } else if (dropCard) {
                targetId = dropCard.dataset.promptId;
                position = 'before';
            } else {
                const cards = listEl.querySelectorAll('.mp-card');
                if (cards.length) {
                    targetId = cards[cards.length - 1].dataset.promptId;
                    position = 'after';
                }
            }

            clearMoodpromptDropIndicator(listEl);
            moodpromptDraggedId = null;
            if (!targetId || !draggedId) return;

            const prompts = st.prompts;
            const oldIndex = prompts.findIndex((p) => String(p.id) === String(draggedId));
            if (oldIndex < 0) return;
            if (String(prompts[oldIndex].id) === String(targetId)) {
                renderMoodpromptsPanel();
                return;
            }
            _ensureMoodpromptsHistoryBaseline();
            const [moved] = prompts.splice(oldIndex, 1);
            const newIndex = prompts.findIndex((p) => String(p.id) === String(targetId));
            if (newIndex < 0) {
                prompts.push(moved);
            } else {
                const insertIdx = position === 'after' ? newIndex + 1 : newIndex;
                prompts.splice(insertIdx, 0, moved);
            }
            moved.updatedAt = Date.now();
            _recordMoodpromptsHistoryMutation();
            void saveMoodpromptsStore(false);
            renderMoodpromptsPanel({ focusPromptId: moved.id, focusSelector: '.mp-collapse-btn' });
        });
    }

    // matchMedia listener: cleanly strip mobile modality / inert when crossing 768px threshold
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        _mobileQuery = window.matchMedia('(max-width: 768px)');
        const onViewportChange = (ev) => {
            if (!isMoodpromptsOpen()) return;
            if (!ev.matches) {
                _applyMobileModality(false);
                const activeProj = _getActiveProject();
                if (activeProj && activeProj.type === 'moodgantt') {
                    closeMoodprompts({ preservePreference: true, restoreFocus: false });
                } else {
                    _applyPanelWidthCss(_ensureStore().uiState.panelWidth);
                }
            } else {
                _applyMobileModality(true);
            }
        };
        if (typeof _mobileQuery.addEventListener === 'function') {
            _mobileQuery.addEventListener('change', onViewportChange);
        } else if (typeof _mobileQuery.addListener === 'function') {
            _mobileQuery.addListener(onViewportChange);
        }
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('moodinfinite:lang-change', () => {
            _syncProviderFilterOptions();
            _syncTagFilterOptions();
            _syncStaticPanelControls();
            if (isMoodpromptsOpen()) renderMoodpromptsPanel();
        });
    }

    updateMoodpromptsUndoRedoButtonState();
    updateUndoRedoButtonState();
}

export function focusPromptById(promptId) {
    if (!promptId) return false;
    const store = _ensureStore();
    const target = store.prompts.find((p) => p && String(p.id) === String(promptId));
    if (!target) return false;

    const activeGroup = _getActiveProjectGroup();
    if (store.uiState.projectScope === 'project' && (!activeGroup || String(target.projectGroupId || '') !== String(activeGroup.id))) {
        store.uiState.projectScope = 'all';
    }
    if (store.uiState.filterPlatform && store.uiState.filterPlatform !== 'all' && String(target.platform) !== String(store.uiState.filterPlatform)) {
        store.uiState.filterPlatform = 'all';
        state.moodpromptFilterPlatform = 'all';
    }
    if (store.uiState.filterTag && store.uiState.filterTag !== 'all') {
        const hasTag = Array.isArray(target.tags) && target.tags.some((tg) => String(tg || '').trim().toLowerCase() === String(store.uiState.filterTag).toLowerCase());
        if (!hasTag) store.uiState.filterTag = 'all';
    }
    if (store.uiState.searchQuery) {
        store.uiState.searchQuery = '';
        state.moodpromptSearchQuery = '';
    }
    if (target.collapsed) {
        target.collapsed = false;
    }

    openMoodprompts({ focus: false });
    renderMoodpromptsPanel({ focusPromptId: target.id, focusSelector: '.mp-card-title' });

    const panel = _getPanelEl();
    if (panel && typeof CSS !== 'undefined') {
        const escapedId = typeof CSS.escape === 'function'
            ? CSS.escape(String(target.id))
            : String(target.id).replace(/"/g, '\\"');
        const card = panel.querySelector(`.mp-card[data-prompt-id="${escapedId}"]`);
        if (card) {
            card.classList.add('mp-card-highlight');
            card.scrollIntoView?.({ block: 'nearest' });
            setTimeout(() => card.classList.remove('mp-card-highlight'), 1600);
        }
    }
    return true;
}

export const MoodpromptsManager = {
    BUILT_IN_PROVIDERS,
    LEGACY_PLATFORM_MAP,
    PLATFORM_ALIASES,
    PROVIDER_CATEGORIES,
    open: openMoodprompts,
    close: closeMoodprompts,
    toggle: toggleMoodprompts,
    isOpen: isMoodpromptsOpen,
    onActiveBoardChanged,
    getStore: () => _ensureStore(),
    getAllPrompts: () => _ensureStore().prompts.slice(),
    getVariables: () => {
        const store = _ensureStore();
        const activeGroup = _getActiveProjectGroup();
        return {
            ...(store.variables || {}),
            ...(activeGroup?.sharedVariables && typeof activeGroup.sharedVariables === 'object' ? activeGroup.sharedVariables : {}),
        };
    },
    getCustomProviders: () => _ensureStore().customProviders.slice(),
    resolveVariables: (text, extraVars) => resolveVariablesDetailed(text, extraVars),
    addCustomProvider: (rawName) => addCustomProvider(rawName),
    removeCustomProvider: (id) => removeCustomProvider(id),
    addPrompt: (partial) => addPrompt(partial),
    addPromptFromGenMeta: (genMeta, imageId, item) => addPromptFromGenMeta(genMeta, imageId, item),
    importLegacyMoodpromptData: (data, opts) => importLegacyMoodpromptData(data, opts),
    mergeCloudMoodpromptsData: (remoteData, opts) => mergeCloudMoodpromptsData(remoteData, opts),
    migrateLegacyMoodpromptTabs: (savedProjects, opts) => migrateLegacyMoodpromptTabs(savedProjects, opts),
    getReferencedImageIds,
    focusPromptById,
    sendToGenNode,
    sendToNote,
    sendToMoodflow,
    undo: undoMoodprompts,
    redo: redoMoodprompts,
    renderPanel: renderMoodpromptsPanel,
    renderLegacyShareViewer: renderLegacyMoodpromptShareViewer,
    openVariableManager,
    prepareAndPrint: prepareAndPrintMoodprompts,
    setupListeners: setupMoodpromptsListeners,
    getProviderMeta,
};

if (typeof window !== 'undefined') {
    window.MoodpromptsManager = MoodpromptsManager;
}
