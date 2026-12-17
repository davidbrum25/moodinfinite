// Layer 3 (Rank R31) — Generation Metadata Side Panel, Search Filter & Share Export Dialog (<dialog>)
// Imports strictly <= R22 (state, ui-modals, storage, history, bundle). Uses callHook for canvas updates.

import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    hasHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
} from './state.js';
import {
    openModal,
    closeModal,
    isDialogElement,
    showToast,
} from './ui-modals.js';
import {
    scheduleAutoSave,
    sanitizeStoredGenMeta,
    markBoardDirty,
    ensureImageInCache,
} from './storage.js';
import { saveStateForUndo } from './history.js';
import { saveProject } from './bundle.js';

export const GEN_META_TOOLS = ['Flow', 'Kling', 'Seedance', 'ComfyUI', 'A1111', 'Otro'];

const GEN_META_TOOL_PLATFORM_MAP = {
    ComfyUI: 'comfyui',
    Flow: 'veo',
    Kling: 'kling',
    Seedance: 'seedance',
    A1111: 'sd',
    Otro: 'others',
};

export function mapGenMetaToolToPlatform(rawTool) {
    const trimmed = String(rawTool || '').trim();
    if (!trimmed) return 'others';
    if (Object.prototype.hasOwnProperty.call(GEN_META_TOOL_PLATFORM_MAP, trimmed)) {
        return GEN_META_TOOL_PLATFORM_MAP[trimmed];
    }
    if (trimmed.toLowerCase().startsWith('comfyui')) {
        return 'comfyui';
    }
    return trimmed;
}

let _genMetaListenersBound = false;

export function moodboardHasImageCard(list) {
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item) continue;
        if (item.type === 'image') return true;
        if (item.type === 'group' && moodboardHasImageCard(item.items)) return true;
    }
    return false;
}

export function syncGenMetaSearchVisibility() {
    if (typeof document === 'undefined') return;
    const form = document.getElementById('gen-meta-search');
    if (!form) return;
    const project = state.projects.find((entry) => entry && entry.id === state.activeProjectId);
    const show = !isShareReadOnly() && !!(project && project.type === 'moodinfinite' && moodboardHasImageCard(state.items));
    form.hidden = !show;
    if (!show && form.contains(document.activeElement)) {
        const fallback = document.getElementById('pointer-tools-btn') || document.getElementById('select-tool-btn');
        if (fallback && typeof fallback.focus === 'function') fallback.focus();
    }
}

export function clearGenMetaSearch() {
    state.genMetaQuery = '';
    if (typeof document !== 'undefined') {
        const input = document.getElementById('gen-meta-search-input');
        if (input && input.value) input.value = '';
    }
    callHook('requestUpdate');
}

export function focusIfVisible(el) {
    if (!el || typeof el.focus !== 'function') return false;
    if (!el.getClientRects || !el.getClientRects().length) return false;
    el.focus();
    return document.activeElement === el;
}

export function currentGenMetaItem() {
    if (state.genMetaPanelItemId == null) return null;
    return state.items.find((item) => item && item.id === state.genMetaPanelItemId) || null;
}

export function genMetaFieldValue(meta, key) {
    if (!meta) return '';
    if (key === 'loras') return Array.isArray(meta.loras) ? meta.loras.join('\n') : '';
    return meta[key] || '';
}

export function formatGenMetaText(meta) {
    if (!meta) return '';
    const lines = [];
    const add = (label, value) => {
        const text = Array.isArray(value) ? value.filter(Boolean).join(', ') : String(value || '').trim();
        if (text) lines.push(label + ': ' + text);
    };
    add('Prompt', meta.prompt);
    add('Negativo', meta.negativePrompt);
    add('Modelo', meta.model);
    add('Seed', meta.seed);
    add('LoRAs', meta.loras);
    add('Herramienta', meta.tool);
    add('Fecha', meta.date);
    add('Notas', meta.notes);
    return lines.join('\n');
}

export function syncGenMetaEmptyState() {
    if (typeof document === 'undefined') return;
    const empty = document.getElementById('gen-meta-empty');
    if (!empty) return;
    const item = currentGenMetaItem();
    const clean = item && item.genMeta && typeof window !== 'undefined' && window.GenMeta
        ? window.GenMeta.sanitizeGenMeta(item.genMeta)
        : (item && item.genMeta);
    const has = !!clean;
    empty.hidden = has;
}

export function fillGenMetaPanel(item) {
    if (typeof document === 'undefined') return;
    const meta = (item && item.genMeta) || {};
    const prompt = document.getElementById('gen-meta-prompt');
    const negative = document.getElementById('gen-meta-negative');
    const model = document.getElementById('gen-meta-model');
    const seed = document.getElementById('gen-meta-seed');
    const loras = document.getElementById('gen-meta-loras');
    const date = document.getElementById('gen-meta-date');
    const notes = document.getElementById('gen-meta-notes');
    const tool = document.getElementById('gen-meta-tool');
    if (prompt) prompt.value = genMetaFieldValue(meta, 'prompt');
    if (negative) negative.value = genMetaFieldValue(meta, 'negativePrompt');
    if (model) model.value = genMetaFieldValue(meta, 'model');
    if (seed) seed.value = genMetaFieldValue(meta, 'seed');
    if (loras) loras.value = genMetaFieldValue(meta, 'loras');
    if (date) date.value = genMetaFieldValue(meta, 'date');
    if (notes) notes.value = genMetaFieldValue(meta, 'notes');
    if (tool) {
        const value = genMetaFieldValue(meta, 'tool');
        const known = GEN_META_TOOLS.indexOf(value) !== -1 || value === '';
        Array.from(tool.options).forEach((option) => {
            if (option.dataset && option.dataset.extra === '1') option.remove();
        });
        if (!known && value) {
            const extra = document.createElement('option');
            extra.value = value;
            extra.textContent = value;
            extra.dataset.extra = '1';
            tool.appendChild(extra);
        }
        tool.value = value;
    }
    syncGenMetaEmptyState();
}

export function readGenMetaDraft() {
    const lorasEl = document.getElementById('gen-meta-loras');
    const loras = lorasEl
        ? lorasEl.value.split(/\n+/).map((line) => line.trim()).filter(Boolean)
        : [];
    return {
        prompt: document.getElementById('gen-meta-prompt') ? document.getElementById('gen-meta-prompt').value : '',
        negativePrompt: document.getElementById('gen-meta-negative') ? document.getElementById('gen-meta-negative').value : '',
        model: document.getElementById('gen-meta-model') ? document.getElementById('gen-meta-model').value : '',
        seed: document.getElementById('gen-meta-seed') ? document.getElementById('gen-meta-seed').value : '',
        loras,
        tool: document.getElementById('gen-meta-tool') ? document.getElementById('gen-meta-tool').value : '',
        date: document.getElementById('gen-meta-date') ? document.getElementById('gen-meta-date').value : '',
        notes: document.getElementById('gen-meta-notes') ? document.getElementById('gen-meta-notes').value : '',
    };
}

export function capGenMetaField(el, max) {
    if (!el || el.value.length <= max) return;
    const pos = el.selectionStart;
    el.value = el.value.slice(0, max);
    if (typeof pos === 'number' && el.setSelectionRange) {
        el.setSelectionRange(Math.min(pos, max), Math.min(pos, max));
    }
}

export function commitGenMetaFromPanel(recordUndo = true) {
    const item = currentGenMetaItem();
    if (!item || typeof window === 'undefined' || !window.GenMeta) return;
    capGenMetaField(document.getElementById('gen-meta-prompt'), 4000);
    capGenMetaField(document.getElementById('gen-meta-negative'), 4000);
    capGenMetaField(document.getElementById('gen-meta-notes'), 2000);
    capGenMetaField(document.getElementById('gen-meta-model'), 200);
    capGenMetaField(document.getElementById('gen-meta-tool'), 200);
    capGenMetaField(document.getElementById('gen-meta-seed'), 40);
    capGenMetaField(document.getElementById('gen-meta-date'), 40);
    const clean = window.GenMeta.sanitizeGenMeta(readGenMetaDraft());
    if (clean) item.genMeta = clean;
    else delete item.genMeta;
    syncGenMetaEmptyState();
    if (recordUndo) {
        saveStateForUndo();
    } else {
        callHook('syncActiveMoodboard');
        if (state.activeProjectId != null) markBoardDirty(state.activeProjectId);
        scheduleAutoSave();
    }
}

export function openGenMetaPanel(item, opener) {
    if (isShareReadOnly()) return;
    if (!item || item.type !== 'image' || typeof document === 'undefined') return;
    const panel = document.getElementById('gen-meta-panel');
    if (!panel) return;
    if (hasHook('closeMoodprompts')) {
        callHook('closeMoodprompts', { preservePreference: true });
    } else if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager.close === 'function') {
        window.MoodpromptsManager.close({ preservePreference: true });
    }
    state.genMetaPanelItemId = item.id;
    state.genMetaReturnFocus = opener || document.activeElement;
    sanitizeStoredGenMeta(item);
    fillGenMetaPanel(item);
    panel.hidden = false;
    const prompt = document.getElementById('gen-meta-prompt');
    if (prompt) prompt.focus();
}

export function saveCurrentGenMetaToMoodprompts() {
    if (isShareReadOnly()) return null;
    const draft = readGenMetaDraft();
    const item = currentGenMetaItem();
    const platform = mapGenMetaToolToPlatform(draft.tool);

    let imageId = (item && typeof item.imageId === 'string' && item.imageId.trim()) ? item.imageId.trim() : null;
    const imgSrc = item && item.img && typeof item.img.src === 'string' ? item.img.src.trim() : '';
    if (!imageId && imgSrc && _isSafeImageRenderSrc(imgSrc)) {
        imageId = ensureImageInCache(imgSrc);
    } else if (
        imageId
        && imgSrc
        && _isSafeImageRenderSrc(imgSrc)
        && state.globalImageCache
        && !Object.prototype.hasOwnProperty.call(state.globalImageCache, imageId)
    ) {
        state.globalImageCache[imageId] = imgSrc;
    }

    const titleCandidate = [item?.caption, item?.label, draft.model]
        .find((val) => typeof val === 'string' && val.trim());
    const genMetaPayload = {
        title: titleCandidate ? titleCandidate.trim() : 'Saved Prompt',
        platform,
        text: draft.prompt || '',
        negativePrompt: draft.negativePrompt || '',
        params: {
            model: draft.model || '',
            seed: draft.seed || '',
            loras: Array.isArray(draft.loras) ? draft.loras.slice() : [],
        },
    };

    let result = null;
    if (hasHook('addPromptFromGenMeta')) {
        result = callHook('addPromptFromGenMeta', genMetaPayload, imageId, item);
    } else if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager.addPromptFromGenMeta === 'function') {
        result = window.MoodpromptsManager.addPromptFromGenMeta(genMetaPayload, imageId, item);
    }

    closeGenMetaPanel();

    const isDesktop = typeof window === 'undefined' || window.innerWidth > 768;
    if (isDesktop) {
        if (hasHook('openMoodprompts')) {
            callHook('openMoodprompts');
        } else if (typeof window !== 'undefined' && window.MoodpromptsManager && typeof window.MoodpromptsManager.open === 'function') {
            window.MoodpromptsManager.open();
        }
    }

    return result;
}

export function closeGenMetaPanel() {
    if (typeof document === 'undefined') return;
    const panel = document.getElementById('gen-meta-panel');
    const wasOpen = Boolean(panel && !panel.hidden);
    if (wasOpen) commitGenMetaFromPanel();
    state.genMetaPanelItemId = null;
    if (panel) panel.hidden = true;
    const opener = state.genMetaReturnFocus;
    state.genMetaReturnFocus = null;
    if (wasOpen) {
        if (!focusIfVisible(opener)) {
            const search = document.getElementById('gen-meta-search-input');
            if (search) search.focus();
        }
    }
}

export function copyGenMetaText(text) {
    if (!text) {
        showToast(t('nothingToCopy'), 'error');
        return;
    }
    const done = () => showToast(t('copiedShort'));
    const fallback = () => {
        if (typeof document === 'undefined') return;
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        try {
            document.execCommand('copy');
            done();
        } catch (_err) {
            showToast(t('copyFailed'), 'error');
        }
        area.remove();
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
        fallback();
    }
}

export function copyGenMetaField(key) {
    const item = currentGenMetaItem();
    const meta = (item && item.genMeta) || {};
    if (key === 'all') {
        copyGenMetaText(formatGenMetaText(meta));
        return;
    }
    copyGenMetaText(genMetaFieldValue(meta, key));
}

export function openGenShareDialog(opener) {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('gen-share-overlay');
    if (!overlay) return;
    const returnFocusEl = opener || document.activeElement;
    state.genShareReturnFocus = returnFocusEl;
    const box = document.getElementById('gen-share-include');
    if (box) box.checked = false;
    const optBox = document.getElementById('gen-share-optimize');
    if (optBox) optBox.checked = false;
    const ctxMenu = dom.contextMenu || document.getElementById('context-menu');
    if (ctxMenu) ctxMenu.style.display = 'none';
    const fallbackEl = document.getElementById('save-project-btn');
    const cancelBtn = document.getElementById('gen-share-cancel');
    openModal(overlay, {
        returnFocusTo: returnFocusEl,
        fallbackFocusEl: fallbackEl,
        initialFocus: cancelBtn,
        onClose: () => {
            state.genShareReturnFocus = null;
        },
    });
}

export function closeGenShareDialog(returnValue = 'cancel') {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('gen-share-overlay');
    const opener = state.genShareReturnFocus;
    state.genShareReturnFocus = null;
    if (overlay) {
        closeModal(overlay, returnValue);
    }
    if (opener || !overlay) {
        if (!focusIfVisible(opener)) {
            const saveBtn = document.getElementById('save-project-btn');
            if (saveBtn) saveBtn.focus();
        }
    }
}

export function exportProjectForShare(includeGenMeta, optimizeForShare = false) {
    saveProject({
        genMetaExport: true,
        includeGenMeta: includeGenMeta === true,
        optimizeForShare: optimizeForShare === true,
    });
}

export function setupGenMetaUi() {
    if (_genMetaListenersBound || typeof document === 'undefined') return;
    _genMetaListenersBound = true;

    const searchForm = document.getElementById('gen-meta-search');
    if (searchForm) {
        searchForm.addEventListener('submit', (e) => {
            e.preventDefault();
        });
    }

    const openBtn = document.getElementById('gen-meta-open-btn');
    if (openBtn) {
        openBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const item = state.selectedItems.length === 1 ? state.selectedItems[0] : null;
            const ctxMenu = dom.contextMenu || document.getElementById('context-menu');
            if (ctxMenu) ctxMenu.style.display = 'none';
            openGenMetaPanel(item, ev.currentTarget);
        });
    }
    const closeBtn = document.getElementById('gen-meta-close');
    if (closeBtn) closeBtn.addEventListener('click', () => closeGenMetaPanel());
    const savePromptBtn = document.getElementById('gen-meta-save-prompt');
    if (savePromptBtn) savePromptBtn.addEventListener('click', () => saveCurrentGenMetaToMoodprompts());
    const copyAll = document.getElementById('gen-meta-copy-all');
    if (copyAll) copyAll.addEventListener('click', () => copyGenMetaField('all'));
    document.querySelectorAll('.gen-meta-copy').forEach((button) => {
        button.addEventListener('click', () => copyGenMetaField(button.getAttribute('data-copy')));
    });

    const panel = document.getElementById('gen-meta-panel');
    if (panel) {
        panel.addEventListener('input', (ev) => {
            const target = ev.target;
            if (!target || !panel.contains(target)) return;
            if (target.id === 'gen-meta-prompt' || target.id === 'gen-meta-negative') capGenMetaField(target, 4000);
            else if (target.id === 'gen-meta-notes') capGenMetaField(target, 2000);
            else if (target.id === 'gen-meta-model') capGenMetaField(target, 200);
            else if (target.id === 'gen-meta-seed' || target.id === 'gen-meta-date') capGenMetaField(target, 40);
            else if (target.id === 'gen-meta-loras') {
                const lines = target.value.split('\n');
                const capped = lines.slice(0, 20).map((line) => line.slice(0, 200));
                const next = capped.join('\n');
                if (next !== target.value) target.value = next;
            }
            commitGenMetaFromPanel(false);
        });
        panel.addEventListener('change', (ev) => {
            if (ev.target && panel.contains(ev.target)) commitGenMetaFromPanel(true);
        });
    }

    const searchInput = document.getElementById('gen-meta-search-input');
    const searchField = document.getElementById('gen-meta-search-field');
    const searchClear = document.getElementById('gen-meta-search-clear');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            state.genMetaQuery = searchInput.value;
            callHook('requestUpdate');
        });
        searchInput.addEventListener('keydown', (ev) => {
            if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
            if (!searchInput.value && !state.genMetaQuery) return;
            ev.preventDefault();
            ev.stopPropagation();
            clearGenMetaSearch();
        });
    }
    if (searchField) {
        searchField.addEventListener('change', () => {
            state.genMetaField = searchField.value || 'all';
            callHook('requestUpdate');
        });
    }
    if (searchClear) {
        searchClear.addEventListener('click', () => {
            clearGenMetaSearch();
            if (searchInput) searchInput.focus();
        });
    }

    const shareBtn = document.getElementById('export-share-mood-btn');
    if (shareBtn) {
        shareBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openGenShareDialog(ev.currentTarget);
        });
    }
    const shareCancel = document.getElementById('gen-share-cancel');
    const shareConfirm = document.getElementById('gen-share-confirm');
    const shareOverlay = document.getElementById('gen-share-overlay');
    if (shareCancel) shareCancel.addEventListener('click', () => closeGenShareDialog('cancel'));
    if (shareConfirm) {
        shareConfirm.addEventListener('click', () => {
            const box = document.getElementById('gen-share-include');
            const include = !!(box && box.checked);
            const optBox = document.getElementById('gen-share-optimize');
            const optimize = !!(optBox && optBox.checked);
            closeGenShareDialog('confirm');
            exportProjectForShare(include, optimize);
        });
    }
    if (shareOverlay && !isDialogElement(shareOverlay)) {
        shareOverlay.addEventListener('click', (ev) => {
            if (ev.target === shareOverlay) closeGenShareDialog('cancel');
        });
    }
    syncGenMetaSearchVisibility();

    // ComfyUI integration wires: Canvas Gen Node
    const aiGenBtn = document.getElementById('ai-generate-btn');
    if (aiGenBtn) {
        aiGenBtn.addEventListener('click', () => {
            if (window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createGenNodeAtCenter();
            }
        });
    }

    const aiEditBtn = document.getElementById('context-ai-edit-btn');
    if (aiEditBtn) {
        aiEditBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const ctxMenu = dom.contextMenu || document.getElementById('context-menu');
            if (ctxMenu) ctxMenu.style.display = 'none';
            const item = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image' ? state.selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createNodeFromImage(item, 'edit');
            }
        });
    }

    const aiRemoveBgBtn = document.getElementById('context-ai-remove-bg-btn');
    if (aiRemoveBgBtn) {
        aiRemoveBgBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const ctxMenu = dom.contextMenu || document.getElementById('context-menu');
            if (ctxMenu) ctxMenu.style.display = 'none';
            const item = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image' ? state.selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.createNodeFromImage(item, 'removeBg');
            }
        });
    }

    const aiRegenerateBtn = document.getElementById('context-ai-regenerate-btn');
    if (aiRegenerateBtn) {
        aiRegenerateBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const ctxMenu = dom.contextMenu || document.getElementById('context-menu');
            if (ctxMenu) ctxMenu.style.display = 'none';
            const item = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image' ? state.selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.regenerateImage(item);
            }
        });
    }

    // Selection toolbar regenerate button
    const selRegenBtn = document.getElementById('sel-ai-regenerate-btn');
    if (selRegenBtn) {
        selRegenBtn.addEventListener('click', () => {
            const item = state.selectedItems.length === 1 && state.selectedItems[0].type === 'image' ? state.selectedItems[0] : null;
            if (item && window.ComfyGenNodeManager) {
                window.ComfyGenNodeManager.regenerateImage(item);
            }
        });
    }
}
