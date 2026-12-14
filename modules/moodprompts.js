// Layer 2 (Rank R21) — Moodprompt Board View, Prompt Cards, Variable Manager (<dialog>) & Undo/Redo Wiring
// Imports only R0 (color-utils, i18n) and R1 (state, ui-modals, storage, history). Zero upward imports.

import { getTagColor } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    resolveVariables,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
} from './state.js';
import {
    openModal,
    closeModal,
    openConfirmationModal,
    openLightbox,
    copyTextToClipboardSafe,
    copyBoardPlainText,
    showToast,
} from './ui-modals.js';
import {
    imageLazyObserver,
    handleImageFile,
    saveToBrowser,
    scheduleAutoSave,
    markBoardDirty,
} from './storage.js';
import {
    HistoryManager,
    serializeBoardForHistory,
    updateUndoRedoButtonState,
} from './history.js';

export const genericIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>`;

export const platformData = {
    midjourney: { name: 'Midjourney', icon: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m8 3l4 8l5-5l5 15H2z"/></svg>` },
    dalle3: { name: 'DALL-E 3', icon: genericIcon },
    chatgpt: { name: 'ChatGPT', icon: genericIcon },
    sd3: { name: 'Stable Diffusion 3', icon: genericIcon },
    flux: { name: 'Flux', icon: genericIcon },
    runway: { name: 'Runway Gen-3', icon: genericIcon },
    luma: { name: 'Luma Dream Machine', icon: genericIcon },
    kling: { name: 'Kling AI', icon: genericIcon },
    sora: { name: 'OpenAI Sora', icon: genericIcon },
    minimax: { name: 'Hailuo Minimax', icon: genericIcon },
    pika: { name: 'Pika', icon: genericIcon },
    veo: { name: 'Google Veo', icon: genericIcon },
    leonardo: { name: 'Leonardo AI', icon: genericIcon },
    hunyuan: { name: 'Hunyuan Video', icon: genericIcon },
    wanvideo: { name: 'Wan Video', icon: genericIcon },
    ltk: { name: 'LTK', icon: genericIcon },
    mochi: { name: 'Mochi', icon: genericIcon },
    nanobanana2: { name: 'Nano banana 2', icon: genericIcon },
    seedream: { name: 'Seedream', icon: genericIcon },
    haiper: { name: 'Haiper', icon: genericIcon },
    genmo: { name: 'Genmo', icon: genericIcon },
    others: { name: '- Others', icon: genericIcon },
};

export let moodpromptDraggedId = null;
export let _promptIdSeq = 0;

function _serializeMoodpromptProject(project) {
    return JSON.stringify({
        prompts: (project && project.data && Array.isArray(project.data.prompts)) ? project.data.prompts : [],
        variables: (project && project.data && project.data.variables && typeof project.data.variables === 'object') ? project.data.variables : {},
    });
}

function _ensurePromptHistoryBaseline(project) {
    if (isShareReadOnly() || !project || project.id == null) return;
    HistoryManager.ensureScope('board:' + String(project.id), _serializeMoodpromptProject(project));
}

function _recordPromptHistoryMutation(project, coalesceKey = null) {
    if (isShareReadOnly() || !project || project.id == null) return;
    HistoryManager.record('board:' + String(project.id), _serializeMoodpromptProject(project), { coalesceKey });
    markBoardDirty(project.id);
    updateUndoRedoButtonState();
}

export function applyMoodpromptSnapshot(project, snapStr) {
    moodpromptDraggedId = null;
    if (!project || typeof project !== 'object') return;
    if (!project.data) project.data = {};
    try {
        const parsed = JSON.parse(snapStr);
        project.data.prompts = Array.isArray(parsed?.prompts) ? parsed.prompts : [];
        project.data.variables = (parsed?.variables && typeof parsed.variables === 'object') ? parsed.variables : {};
    } catch (err) {
        console.error('Failed to restore moodprompt history snapshot', err);
        return;
    }
    renderMoodpromptView(project);
    markBoardDirty(project.id);
    scheduleAutoSave();
}

HistoryManager.registerScopeHandler('moodprompt', {
    serialize: _serializeMoodpromptProject,
    apply: applyMoodpromptSnapshot,
});

export function generatePromptId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return 'prompt_' + crypto.randomUUID();
    }
    _promptIdSeq += 1;
    return `prompt_${Date.now()}_${_promptIdSeq}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getMoodpromptUiState(project) {
    if (!project) return { filterPlatform: 'all', searchQuery: '' };
    if (!project.uiState || typeof project.uiState !== 'object') {
        project.uiState = { filterPlatform: 'all', searchQuery: '' };
    }
    if (typeof project.uiState.filterPlatform !== 'string') project.uiState.filterPlatform = 'all';
    if (typeof project.uiState.searchQuery !== 'string') project.uiState.searchQuery = '';
    return project.uiState;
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
    const scope = listEl || document;
    scope.querySelectorAll('.prompt-drop-indicator').forEach((el) => el.remove());
    scope.querySelectorAll('.prompt-card.drag-over-before, .prompt-card.drag-over-after').forEach((el) => {
        el.classList.remove('drag-over-before', 'drag-over-after');
    });
}

export function resolveMoodpromptDropTarget(promptList, e) {
    const cards = Array.from(promptList.querySelectorAll('.prompt-card'));
    if (!cards.length) return null;
    const directCard = e.target && e.target.closest ? e.target.closest('.prompt-card') : null;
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

export function openVariableManager(project) {
    if (isShareReadOnly() || !project || !project.data || typeof document === 'undefined') return;
    if (!project.data.variables) project.data.variables = {};
    _ensurePromptHistoryBaseline(project);

    const existing = document.getElementById('variable-manager-overlay');
    if (existing) {
        if (typeof HTMLDialogElement !== 'undefined' && existing instanceof HTMLDialogElement && existing.open) {
            closeModal(existing, '');
        }
        if (existing.isConnected) existing.remove();
    }

    const overlay = document.createElement('dialog');
    overlay.id = 'variable-manager-overlay';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('closedby', 'any');
    overlay.setAttribute('aria-labelledby', 'variable-manager-title');
    document.body.appendChild(overlay);

    let currentListEl = null;
    let closeBtnEl = null;

    const updateVars = () => {
        if (!currentListEl) return;
        const newVars = {};
        currentListEl.querySelectorAll('.var-row').forEach((row) => {
            const kInput = row.querySelector('.var-key');
            const vInput = row.querySelector('.var-val');
            const k = (kInput?.value || '').trim().replace(/[{}]/g, '');
            if (k) newVars[k] = vInput?.value ?? '';
        });
        const prevJson = JSON.stringify(project.data.variables || {});
        const nextJson = JSON.stringify(newVars);
        if (prevJson !== nextJson) {
            _ensurePromptHistoryBaseline(project);
            project.data.variables = newVars;
            _recordPromptHistoryMutation(project);
            saveToBrowser();
        }
    };

    const renderContent = () => {
        overlay.innerHTML = '';
        const modal = document.createElement('div');
        modal.className = 'app-modal';
        modal.style.cssText = 'width: 500px; max-width: 90vw;';

        const title = document.createElement('h2');
        title.id = 'variable-manager-title';
        title.textContent = t('variableManagerTitle');

        const desc = document.createElement('p');
        desc.style.cssText = 'color: var(--text-color-light); font-size: 0.9rem; margin-bottom: 1rem;';
        desc.textContent = t('variableManagerDesc');

        const listEl = document.createElement('div');
        listEl.id = 'var-list';
        listEl.style.cssText = 'display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; max-height: 300px; overflow-y: auto;';
        currentListEl = listEl;

        Object.entries(project.data.variables).forEach(([key, val]) => {
            const row = document.createElement('div');
            row.className = 'var-row';
            row.style.cssText = 'display: flex; gap: 0.5rem;';

            const keyInput = document.createElement('input');
            keyInput.type = 'text';
            keyInput.className = 'form-input var-key';
            keyInput.value = key;
            keyInput.placeholder = 'Name (e.g. subject)';
            keyInput.style.width = '30%';
            keyInput.onchange = updateVars;

            const valInput = document.createElement('input');
            valInput.type = 'text';
            valInput.className = 'form-input var-val';
            valInput.value = val ?? '';
            valInput.placeholder = 'Value';
            valInput.style.flexGrow = '1';
            valInput.onchange = updateVars;

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'modal-button cancel delete-var-btn';
            delBtn.style.padding = '0.5rem';
            delBtn.setAttribute('aria-label', 'Delete variable');
            delBtn.textContent = '×';
            delBtn.onclick = () => {
                _ensurePromptHistoryBaseline(project);
                const currentKey = keyInput.value.trim().replace(/[{}]/g, '');
                delete project.data.variables[currentKey];
                delete project.data.variables[key];
                _recordPromptHistoryMutation(project);
                saveToBrowser();
                renderContent();
            };

            row.append(keyInput, valInput, delBtn);
            listEl.appendChild(row);
        });

        const addBtn = document.createElement('button');
        addBtn.id = 'add-var-btn';
        addBtn.type = 'button';
        addBtn.className = 'modal-button';
        addBtn.style.cssText = 'width: 100%; margin-bottom: 1rem;';
        addBtn.innerHTML = `<iconify-icon icon="lucide:plus"></iconify-icon> ${t('addVariable')}`;
        addBtn.onclick = () => {
            _ensurePromptHistoryBaseline(project);
            let idx = 1;
            while (`var${idx}` in project.data.variables) idx++;
            project.data.variables[`var${idx}`] = '';
            _recordPromptHistoryMutation(project);
            saveToBrowser();
            renderContent();
        };

        const btns = document.createElement('div');
        btns.className = 'modal-buttons';
        const closeBtn = document.createElement('button');
        closeBtn.id = 'close-var-btn';
        closeBtn.type = 'button';
        closeBtn.className = 'modal-button confirm';
        closeBtn.textContent = t('noteEditorDone');
        closeBtn.onclick = () => { closeModal(overlay, 'confirm'); };
        closeBtnEl = closeBtn;
        btns.appendChild(closeBtn);

        modal.append(title, desc, listEl, addBtn, btns);
        overlay.appendChild(modal);
    };

    renderContent();
    openModal(overlay, {
        removeOnClose: true,
        initialFocus: closeBtnEl,
        onClose: () => {
            updateVars();
        },
    });
}

export function updateTagsDatalist(project) {
    if (typeof document === 'undefined') return;
    let datalist = document.getElementById('moodprompt-tags-list');
    if (!datalist) {
        datalist = document.createElement('datalist');
        datalist.id = 'moodprompt-tags-list';
        document.body.appendChild(datalist);
    }
    const allTags = new Set();
    if (project && project.data && project.data.prompts) {
        project.data.prompts.forEach((p) => {
            if (p.tags) p.tags.forEach((tag) => allTags.add(tag));
        });
    }
    datalist.innerHTML = '';
    Array.from(allTags).sort().forEach((tag) => {
        const option = document.createElement('option');
        option.value = tag;
        datalist.appendChild(option);
    });
}

export function renderMoodpromptView(project) {
    if (!project || !dom.moodpromptContainer) return;
    if (!project.data || typeof project.data !== 'object') project.data = {};
    if (!Array.isArray(project.data.prompts)) project.data.prompts = [];
    _ensurePromptHistoryBaseline(project);
    updateTagsDatalist(project);

    const ro = isShareReadOnly();
    const uiState = getMoodpromptUiState(project);
    state.moodpromptFilterPlatform = uiState.filterPlatform;
    state.moodpromptSearchQuery = uiState.searchQuery;

    let topBar = dom.moodpromptContainer.querySelector('.moodprompt-top-bar');
    let scrollArea = dom.moodpromptContainer.querySelector('.moodprompt-scroll-area');

    if (!topBar || !scrollArea) {
        dom.moodpromptContainer.innerHTML = '';

        topBar = document.createElement('div');
        topBar.className = 'moodprompt-top-bar';

        const addBtnItem = document.createElement('div');
        addBtnItem.id = 'moodprompt-add-btn';
        addBtnItem.className = 'stats-item';
        addBtnItem.style.cursor = 'pointer';
        addBtnItem.innerHTML = `<iconify-icon icon="lucide:plus-circle" width="16" height="16"></iconify-icon> <span>Add New Prompt</span>`;
        addBtnItem.onclick = () => {
            if (isShareReadOnly()) return;
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            _ensurePromptHistoryBaseline(currentProject);
            currentProject.data.prompts.push({
                id: generatePromptId(),
                title: 'New Prompt',
                platform: 'midjourney',
                mediaType: 'image',
                image1: null,
                image2: null,
                text: '',
                tags: [],
            });
            _recordPromptHistoryMutation(currentProject);
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        const filterItem = document.createElement('div');
        filterItem.className = 'stats-item';
        filterItem.innerHTML = `<iconify-icon icon="lucide:layers" width="16" height="16"></iconify-icon>`;
        const filterSelect = document.createElement('select');
        filterSelect.className = 'bar-input';
        const allOption = document.createElement('option');
        allOption.value = 'all';
        allOption.textContent = 'All Providers';
        filterSelect.appendChild(allOption);
        Object.keys(platformData).forEach((key) => {
            const option = document.createElement('option');
            option.value = key;
            option.textContent = platformData[key].name;
            filterSelect.appendChild(option);
        });
        filterSelect.value = uiState.filterPlatform;
        filterSelect.onchange = (e) => {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.filterPlatform = e.target.value;
            state.moodpromptFilterPlatform = st.filterPlatform;
            renderMoodpromptView(currentProject);
        };
        filterItem.appendChild(filterSelect);

        const searchItem = document.createElement('div');
        searchItem.className = 'stats-item';
        searchItem.innerHTML = `<iconify-icon icon="lucide:search" width="16" height="16"></iconify-icon>`;
        const searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.className = 'bar-input';
        searchInput.placeholder = 'Search prompts...';
        searchInput.value = uiState.searchQuery;
        searchInput.oninput = (e) => {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.searchQuery = e.target.value;
            state.moodpromptSearchQuery = st.searchQuery;
            renderMoodpromptView(currentProject);
        };
        searchInput.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || !searchInput.value) return;
            e.preventDefault();
            e.stopPropagation();
            searchInput.value = '';
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            const st = getMoodpromptUiState(currentProject);
            st.searchQuery = '';
            state.moodpromptSearchQuery = '';
            renderMoodpromptView(currentProject);
        });
        searchItem.appendChild(searchInput);

        const countItem = document.createElement('div');
        countItem.className = 'moodprompt-count-badge stats-item';
        countItem.id = 'moodprompt-count-badge';

        const copyAllBtnItem = document.createElement('div');
        copyAllBtnItem.id = 'moodprompt-copy-all-btn';
        copyAllBtnItem.className = 'stats-item';
        copyAllBtnItem.style.cursor = 'pointer';
        copyAllBtnItem.innerHTML = `<iconify-icon icon="lucide:copy" width="16" height="16"></iconify-icon> <span>Copy All</span>`;
        copyAllBtnItem.onclick = () => {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            copyBoardPlainText(currentProject);
        };

        const collapseAllBtnItem = document.createElement('button');
        collapseAllBtnItem.type = 'button';
        collapseAllBtnItem.id = 'moodprompt-collapse-all-btn';
        collapseAllBtnItem.className = 'stats-item moodprompt-collapse-all-btn';
        collapseAllBtnItem.style.cursor = 'pointer';
        collapseAllBtnItem.title = 'Collapse all';
        collapseAllBtnItem.setAttribute('aria-label', 'Collapse all');
        collapseAllBtnItem.innerHTML = `<iconify-icon icon="lucide:chevrons-up" width="16" height="16"></iconify-icon> <span>Collapse all</span>`;
        collapseAllBtnItem.onclick = () => {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            if (!currentProject || !currentProject.data || !Array.isArray(currentProject.data.prompts)) return;
            currentProject.data.prompts.forEach((p) => { p.collapsed = true; });
            markBoardDirty(currentProject.id);
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        const expandAllBtnItem = document.createElement('button');
        expandAllBtnItem.type = 'button';
        expandAllBtnItem.id = 'moodprompt-expand-all-btn';
        expandAllBtnItem.className = 'stats-item moodprompt-expand-all-btn';
        expandAllBtnItem.style.cursor = 'pointer';
        expandAllBtnItem.title = 'Expand all';
        expandAllBtnItem.setAttribute('aria-label', 'Expand all');
        expandAllBtnItem.innerHTML = `<iconify-icon icon="lucide:chevrons-down" width="16" height="16"></iconify-icon> <span>Expand all</span>`;
        expandAllBtnItem.onclick = () => {
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            if (!currentProject || !currentProject.data || !Array.isArray(currentProject.data.prompts)) return;
            currentProject.data.prompts.forEach((p) => { p.collapsed = false; });
            markBoardDirty(currentProject.id);
            renderMoodpromptView(currentProject);
            saveToBrowser();
        };

        const varBtnItem = document.createElement('div');
        varBtnItem.id = 'moodprompt-vars-btn';
        varBtnItem.className = 'stats-item';
        varBtnItem.style.cursor = 'pointer';
        varBtnItem.style.marginLeft = 'auto';
        varBtnItem.innerHTML = `<iconify-icon icon="lucide:braces" width="16" height="16"></iconify-icon> <span>Variables</span>`;
        varBtnItem.onclick = () => {
            if (isShareReadOnly()) return;
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            openVariableManager(currentProject);
        };

        topBar.append(addBtnItem, filterItem, searchItem, countItem, copyAllBtnItem, collapseAllBtnItem, expandAllBtnItem, varBtnItem);
        dom.moodpromptContainer.appendChild(topBar);

        scrollArea = document.createElement('div');
        scrollArea.className = 'moodprompt-scroll-area';
        dom.moodpromptContainer.appendChild(scrollArea);
    }

    const mpAddBtn = topBar.querySelector('#moodprompt-add-btn');
    if (mpAddBtn) mpAddBtn.hidden = ro;
    const mpVarsBtn = topBar.querySelector('#moodprompt-vars-btn');
    if (mpVarsBtn) mpVarsBtn.hidden = ro;

    let promptList = scrollArea.querySelector('.prompt-list');
    if (!promptList) {
        promptList = document.createElement('div');
        promptList.className = 'prompt-list';
        scrollArea.appendChild(promptList);

        promptList.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (isShareReadOnly()) return;
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            const resolved = resolveMoodpromptDropTarget(promptList, e);
            if (!resolved) {
                clearMoodpromptDropIndicator(promptList);
                return;
            }
            const { targetCard, targetId, position } = resolved;
            promptList.querySelectorAll('.prompt-card.drag-over-before, .prompt-card.drag-over-after').forEach((el) => {
                el.classList.remove('drag-over-before', 'drag-over-after');
            });
            targetCard.classList.add(position === 'before' ? 'drag-over-before' : 'drag-over-after');

            let indicator = promptList.querySelector('.prompt-drop-indicator');
            if (!indicator) {
                indicator = document.createElement('div');
                indicator.className = 'prompt-drop-indicator';
            }
            indicator.dataset.targetId = String(targetId || '');
            indicator.dataset.position = position;
            if (position === 'before') {
                promptList.insertBefore(indicator, targetCard);
            } else {
                promptList.insertBefore(indicator, targetCard.nextSibling);
            }
        });

        promptList.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget || !promptList.contains(e.relatedTarget)) {
                clearMoodpromptDropIndicator(promptList);
            }
        });

        promptList.addEventListener('dragend', () => {
            moodpromptDraggedId = null;
            clearMoodpromptDropIndicator(promptList);
            promptList.querySelectorAll('.prompt-card.dragging').forEach((el) => el.classList.remove('dragging'));
        });

        promptList.addEventListener('drop', (e) => {
            e.preventDefault();
            if (isShareReadOnly()) return;
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            const transferId = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
            const draggedId = transferId || moodpromptDraggedId || '';
            const indicator = promptList.querySelector('.prompt-drop-indicator');
            const dropTargetCard = e.target && e.target.closest ? e.target.closest('.prompt-card') : null;

            let targetId = '';
            let position = 'before';

            if (e.clientY > 0) {
                const resolved = resolveMoodpromptDropTarget(promptList, e);
                if (resolved) {
                    targetId = resolved.targetId;
                    position = resolved.position;
                }
            } else if (indicator && indicator.dataset.targetId) {
                targetId = indicator.dataset.targetId;
                position = indicator.dataset.position || 'before';
            } else if (dropTargetCard) {
                targetId = dropTargetCard.dataset.promptId;
                position = 'before';
            } else {
                const cards = promptList.querySelectorAll('.prompt-card');
                if (cards.length) {
                    targetId = cards[cards.length - 1].dataset.promptId;
                    position = 'after';
                }
            }

            clearMoodpromptDropIndicator(promptList);
            moodpromptDraggedId = null;

            if (!targetId || !draggedId) return;
            const prompts = currentProject.data.prompts;
            const oldIndex = prompts.findIndex((p) => String(p.id) === String(draggedId));
            if (oldIndex < 0) return;
            if (String(prompts[oldIndex].id) === String(targetId)) {
                renderMoodpromptView(currentProject);
                return;
            }
            _ensurePromptHistoryBaseline(currentProject);
            const [movedPrompt] = prompts.splice(oldIndex, 1);
            const newIndex = prompts.findIndex((p) => String(p.id) === String(targetId));
            if (newIndex < 0) {
                prompts.push(movedPrompt);
            } else {
                const insertIndex = position === 'after' ? newIndex + 1 : newIndex;
                prompts.splice(insertIndex, 0, movedPrompt);
            }
            _recordPromptHistoryMutation(currentProject);
            renderMoodpromptView(currentProject);
            saveToBrowser();
        });
    }

    const mpFilterSelect = topBar.querySelector('select.bar-input');
    if (mpFilterSelect && mpFilterSelect.value !== uiState.filterPlatform) {
        mpFilterSelect.value = uiState.filterPlatform;
    }
    const mpSearchInput = topBar.querySelector('input.bar-input');
    if (mpSearchInput && mpSearchInput.value !== uiState.searchQuery) {
        mpSearchInput.value = uiState.searchQuery;
    }

    promptList.innerHTML = '';
    const activePlatformFilter = uiState.filterPlatform;
    const normalizedQuery = uiState.searchQuery.trim().toLowerCase();
    const filteredPrompts = project.data.prompts.filter((p) => {
        const matchesPlatform = activePlatformFilter === 'all' || p.platform === activePlatformFilter;
        const platformName = (platformData[p.platform] && platformData[p.platform].name || '').toLowerCase();
        const matchesSearch = !normalizedQuery
            || (p.title || '').toLowerCase().includes(normalizedQuery)
            || (p.text || '').toLowerCase().includes(normalizedQuery)
            || platformName.includes(normalizedQuery)
            || (p.tags && p.tags.some((tag) => String(tag).toLowerCase().includes(normalizedQuery)));
        return matchesPlatform && matchesSearch;
    });

    const countBadgeEl = document.getElementById('moodprompt-count-badge');
    if (countBadgeEl) {
        countBadgeEl.textContent = `${filteredPrompts.length} prompt${filteredPrompts.length === 1 ? '' : 's'}`;
    }

    filteredPrompts.forEach((prompt, index) => {
        if (!prompt.id) prompt.id = generatePromptId();
        promptList.appendChild(createPromptCard(project, prompt, index));
    });

    if (!filteredPrompts.length) {
        const empty = document.createElement('div');
        empty.id = 'moodprompt-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        const detail = document.createElement('p');
        if (!project.data.prompts.length) {
            title.textContent = t('noPromptsYet');
            detail.textContent = ro ? 'No prompt cards yet.' : 'Add a prompt card to write and organize a generation prompt.';
            empty.append(title, detail);
            if (!ro) {
                const addBtn = document.createElement('button');
                addBtn.id = 'moodprompt-empty-add';
                addBtn.type = 'button';
                addBtn.textContent = 'Add a prompt';
                addBtn.onclick = () => {
                    const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
                    _ensurePromptHistoryBaseline(currentProject);
                    currentProject.data.prompts.push({
                        id: generatePromptId(),
                        title: 'New Prompt',
                        platform: 'midjourney',
                        mediaType: 'image',
                        image1: null,
                        image2: null,
                        text: '',
                        tags: [],
                    });
                    _recordPromptHistoryMutation(currentProject);
                    renderMoodpromptView(currentProject);
                    saveToBrowser();
                };
                empty.append(addBtn);
            }
        } else {
            title.textContent = t('noPromptsMatch');
            detail.textContent = 'Nothing matches this provider or tag search.';
            empty.append(title, detail);
        }
        promptList.appendChild(empty);
    }
}

export function createPromptCard(project, prompt, index) {
    const ro = isShareReadOnly();
    const card = document.createElement('div');
    card.className = 'prompt-card';
    card.draggable = !ro;
    card.dataset.promptId = String(prompt.id);

    let dragBlockedByControl = false;
    const isInteractiveDragBlock = (target) => {
        if (!(target instanceof Element)) return false;
        return !!target.closest('textarea, input, select, button, .image-upload-slot, .prompt-tag');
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

    const header = document.createElement('div');
    header.className = 'prompt-header';
    const titleContainer = document.createElement('div');
    titleContainer.style.display = 'flex';
    titleContainer.style.alignItems = 'center';
    titleContainer.style.width = '100%';
    titleContainer.style.minWidth = '0';

    const dragHandle = document.createElement('span');
    dragHandle.className = 'prompt-drag-handle';
    dragHandle.title = 'Drag to reorder';
    dragHandle.setAttribute('aria-hidden', 'true');
    dragHandle.hidden = ro;
    dragHandle.innerHTML = `<iconify-icon icon="lucide:grip-vertical" width="16" height="16"></iconify-icon>`;

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'tab-add-btn prompt-collapse-btn';

    const numberSpan = document.createElement('span');
    numberSpan.className = 'prompt-number';
    numberSpan.textContent = `${index + 1}.`;
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'prompt-title-input';
    titleInput.value = prompt.title;
    titleInput.readOnly = ro;
    const rememberTitle = (e) => {
        if (ro) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        _ensurePromptHistoryBaseline(currentProject);
        prompt.title = e.target.value;
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordPromptHistoryMutation(currentProject, isHistoryInput ? null : ('mp:title:' + String(prompt.id)));
        scheduleAutoSave();
    };
    titleInput.addEventListener('input', rememberTitle);
    titleInput.addEventListener('change', rememberTitle);
    titleContainer.append(dragHandle, collapseBtn, numberSpan, titleInput);

    const controls = document.createElement('div');
    controls.className = 'prompt-controls';
    const platformSelectWrapper = document.createElement('div');
    platformSelectWrapper.className = 'platform-select-wrapper';
    const platformSelect = document.createElement('select');
    platformSelect.className = 'platform-select';
    platformSelect.disabled = ro;
    Object.keys(platformData).forEach((key) => {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = platformData[key].name;
        if (key === prompt.platform) option.selected = true;
        platformSelect.appendChild(option);
    });
    const updateIcon = () => {
        if (platformData[platformSelect.value]) {
            platformSelectWrapper.style.setProperty('--icon-url', `url('data:image/svg+xml;utf8,${encodeURIComponent(platformData[platformSelect.value].icon)}')`);
        }
    };
    updateIcon();
    platformSelect.onchange = (e) => {
        if (ro) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        _ensurePromptHistoryBaseline(currentProject);
        prompt.platform = e.target.value;
        updateIcon();
        _recordPromptHistoryMutation(currentProject);
        scheduleAutoSave();
    };
    platformSelectWrapper.appendChild(platformSelect);

    const mediaToggle = document.createElement('div');
    mediaToggle.className = 'media-type-toggle';
    const imgBtn = document.createElement('button');
    imgBtn.textContent = 'Image';
    imgBtn.className = `media-type-btn ${prompt.mediaType === 'image' ? 'active' : ''}`;
    imgBtn.disabled = ro;
    const vidBtn = document.createElement('button');
    vidBtn.textContent = 'Video';
    vidBtn.className = `media-type-btn ${prompt.mediaType === 'video' ? 'active' : ''}`;
    vidBtn.disabled = ro;
    mediaToggle.append(imgBtn, vidBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'tab-add-btn prompt-delete-btn';
    deleteBtn.title = 'Delete Prompt';
    deleteBtn.hidden = ro;
    deleteBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="18" height="18"></iconify-icon>`;
    deleteBtn.onclick = () => {
        if (ro) return;
        const promptLabel = (prompt.title || 'Untitled Prompt').trim();
        openConfirmationModal({
            title: 'Delete Prompt?',
            message: `Are you sure you want to delete "${promptLabel}"? This action cannot be undone.`,
            confirmLabel: t('deleteConfirmBtn'),
            onConfirm: () => {
                const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
                const idx = currentProject.data.prompts.indexOf(prompt);
                if (idx < 0) return;
                _ensurePromptHistoryBaseline(currentProject);
                currentProject.data.prompts.splice(idx, 1);
                _recordPromptHistoryMutation(currentProject);
                renderMoodpromptView(currentProject);
                scheduleAutoSave();
            },
        });
    };

    const previousBtn = document.createElement('button');
    previousBtn.type = 'button';
    previousBtn.className = 'prompt-previous-btn';
    previousBtn.textContent = 'Previous';
    previousBtn.title = 'Put back the previous prompt text';
    previousBtn.hidden = ro || prompt.previous == null;

    const duplicateBtn = document.createElement('button');
    duplicateBtn.type = 'button';
    duplicateBtn.className = 'tab-add-btn prompt-duplicate-btn';
    duplicateBtn.title = 'Duplicate Prompt';
    duplicateBtn.hidden = ro;
    duplicateBtn.innerHTML = `<iconify-icon icon="lucide:copy-plus" width="18" height="18"></iconify-icon>`;
    duplicateBtn.onclick = () => {
        if (ro) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        _ensurePromptHistoryBaseline(currentProject);
        const cloned = JSON.parse(JSON.stringify(prompt));
        cloned.id = generatePromptId();
        cloned.title = prompt.title ? `${prompt.title} (Copy)` : 'Copy';
        const targetIdx = currentProject.data.prompts.indexOf(prompt);
        if (targetIdx !== -1) {
            currentProject.data.prompts.splice(targetIdx + 1, 0, cloned);
        } else {
            currentProject.data.prompts.push(cloned);
        }
        _recordPromptHistoryMutation(currentProject);
        renderMoodpromptView(currentProject);
        scheduleAutoSave();
    };

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'tab-add-btn prompt-copy-btn';
    copyBtn.title = 'Copy Prompt';
    copyBtn.innerHTML = `<iconify-icon icon="lucide:copy" width="18" height="18"></iconify-icon>`;
    copyBtn.onclick = async () => {
        const finalPrompt = resolveVariables(prompt.text, project);
        const markCopied = () => {
            document.querySelectorAll('.prompt-copied').forEach((node) => node.remove());
            const tag = document.createElement('span');
            tag.className = 'prompt-copied';
            tag.textContent = 'Copied';
            copyBtn.appendChild(tag);
        };
        const ok = await copyTextToClipboardSafe(finalPrompt);
        if (ok) {
            markCopied();
            showToast(t('toastCopiedClipboard'));
        } else {
            document.querySelectorAll('.prompt-copied').forEach((node) => node.remove());
            showToast('Failed to copy prompt to clipboard.', 'error');
        }
    };

    const body = document.createElement('div');
    body.className = 'prompt-body';
    const imagesContainer = document.createElement('div');
    imagesContainer.className = 'prompt-images';
    const imgSlot1 = createImageSlot(project, prompt, 1);
    const imgSlot2 = createImageSlot(project, prompt, 2);
    imagesContainer.append(imgSlot1, imgSlot2);

    const promptText = document.createElement('textarea');
    promptText.className = 'prompt-text-area';
    promptText.placeholder = ro ? '' : 'Enter your AI prompt here...';
    promptText.value = prompt.text;
    promptText.style.height = '150px';
    promptText.readOnly = ro;

    const textWrapper = document.createElement('div');
    textWrapper.style.position = 'relative';
    textWrapper.style.flexGrow = '1';
    textWrapper.style.display = 'flex';
    textWrapper.style.flexDirection = 'column';

    const expandBtn = document.createElement('button');
    expandBtn.className = 'tab-add-btn';
    expandBtn.style.position = 'absolute';
    expandBtn.style.bottom = '10px';
    expandBtn.style.right = '10px';
    expandBtn.style.background = '#24201B';
    expandBtn.style.padding = '4px 6px';
    expandBtn.title = 'Expand/Collapse';
    expandBtn.innerHTML = `<iconify-icon icon="lucide:maximize-2" width="16" height="16"></iconify-icon>`;

    let isExpanded = false;
    expandBtn.onclick = () => {
        isExpanded = !isExpanded;
        if (isExpanded) {
            promptText.style.height = 'auto';
            promptText.style.height = promptText.scrollHeight + 'px';
            expandBtn.innerHTML = `<iconify-icon icon="lucide:minimize-2" width="16" height="16"></iconify-icon>`;
        } else {
            promptText.style.height = '150px';
            expandBtn.innerHTML = `<iconify-icon icon="lucide:maximize-2" width="16" height="16"></iconify-icon>`;
        }
    };

    let sessionText = prompt.text || '';
    promptText.addEventListener('focus', () => {
        sessionText = prompt.text || '';
    });
    promptText.oninput = (e) => {
        if (ro) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        _ensurePromptHistoryBaseline(currentProject);
        prompt.text = e.target.value;
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordPromptHistoryMutation(currentProject, isHistoryInput ? null : ('mp:text:' + String(prompt.id)));
        scheduleAutoSave();
        if (isExpanded) {
            promptText.style.height = 'auto';
            promptText.style.height = promptText.scrollHeight + 'px';
        }
    };
    promptText.addEventListener('blur', () => {
        if (ro) return;
        const next = promptText.value;
        if (next === sessionText) return;
        prompt.previous = sessionText;
        sessionText = next;
        previousBtn.hidden = false;
        markBoardDirty(project.id);
        scheduleAutoSave();
    });

    const counterBadge = document.createElement('div');
    counterBadge.className = 'prompt-counter-badge';
    const updateCounter = () => {
        const text = promptText.value || '';
        const chars = text.length;
        const words = text.trim() ? text.trim().split(/\s+/).length : 0;
        counterBadge.textContent = `${chars} chars · ${words} words`;
    };
    updateCounter();
    promptText.addEventListener('input', updateCounter);

    previousBtn.onclick = () => {
        if (ro || prompt.previous == null) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        _ensurePromptHistoryBaseline(currentProject);
        const current = prompt.text || '';
        prompt.text = prompt.previous;
        prompt.previous = current;
        sessionText = prompt.text || '';
        promptText.value = prompt.text || '';
        previousBtn.hidden = false;
        updateCounter();
        _recordPromptHistoryMutation(currentProject);
        scheduleAutoSave();
    };

    textWrapper.append(promptText, counterBadge, expandBtn);

    const setMediaType = (type, persist) => {
        if (ro && persist) return;
        const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
        if (persist) _ensurePromptHistoryBaseline(currentProject);
        prompt.mediaType = type;
        imgBtn.classList.toggle('active', type === 'image');
        vidBtn.classList.toggle('active', type === 'video');
        imgSlot2.style.display = 'flex';
        if (persist) {
            _recordPromptHistoryMutation(currentProject);
            scheduleAutoSave();
        }
    };
    imgBtn.onclick = () => setMediaType('image', true);
    vidBtn.onclick = () => setMediaType('video', true);
    setMediaType(prompt.mediaType, false);

    const tagsWrapper = document.createElement('div');
    tagsWrapper.className = 'prompt-tags-wrapper';

    const tagsList = document.createElement('div');
    tagsList.className = 'prompt-tags-list';

    const renderTags = () => {
        tagsList.innerHTML = '';
        const tags = prompt.tags || [];
        tags.forEach((tag, tIndex) => {
            const tagEl = document.createElement('span');
            tagEl.className = 'prompt-tag';
            tagEl.textContent = tag;
            const colors = getTagColor(tag);
            tagEl.style.background = colors.bg;
            tagEl.style.borderColor = colors.border;
            if (!ro) {
                const removeBtn = document.createElement('iconify-icon');
                removeBtn.setAttribute('icon', 'lucide:x');
                removeBtn.style.cursor = 'pointer';
                removeBtn.onclick = () => {
                    const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
                    _ensurePromptHistoryBaseline(currentProject);
                    prompt.tags.splice(tIndex, 1);
                    _recordPromptHistoryMutation(currentProject);
                    scheduleAutoSave();
                    renderTags();
                    updateTagsDatalist(currentProject);
                };
                tagEl.appendChild(removeBtn);
            }
            tagsList.appendChild(tagEl);
        });
    };
    renderTags();

    const tagInput = document.createElement('input');
    tagInput.type = 'text';
    tagInput.className = 'prompt-tag-input';
    tagInput.placeholder = 'Add tag... (comma separated)';
    tagInput.setAttribute('list', 'moodprompt-tags-list');
    tagInput.hidden = ro;
    tagInput.oninput = (e) => {
        if (ro) return;
        if (e.target.value.includes(',')) {
            const newTags = e.target.value.split(',').map((tag) => tag.trim()).filter(Boolean);
            e.target.value = '';
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            _ensurePromptHistoryBaseline(currentProject);
            if (addUniquePromptTags(prompt, newTags)) {
                _recordPromptHistoryMutation(currentProject);
                scheduleAutoSave();
                renderTags();
                updateTagsDatalist(currentProject);
            }
        }
    };
    tagInput.onkeydown = (e) => {
        if (ro) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            if (e.isComposing || e.keyCode === 229) return;
            const val = e.target.value.trim();
            e.target.value = '';
            const currentProject = state.projects.find((p) => p.id === state.activeProjectId) || project;
            _ensurePromptHistoryBaseline(currentProject);
            if (val && addUniquePromptTags(prompt, [val])) {
                _recordPromptHistoryMutation(currentProject);
                scheduleAutoSave();
                renderTags();
                updateTagsDatalist(currentProject);
            }
        }
    };

    tagsWrapper.append(tagsList, tagInput);

    controls.append(platformSelectWrapper, mediaToggle, previousBtn, duplicateBtn, copyBtn, deleteBtn);
    header.append(titleContainer, controls);

    body.style.flexDirection = 'column';
    const contentRow = document.createElement('div');
    contentRow.className = 'prompt-content-row';
    contentRow.append(imagesContainer, textWrapper);

    body.append(contentRow, tagsWrapper);

    const applyCollapsedState = () => {
        const isCollapsed = !!prompt.collapsed;
        card.classList.toggle('collapsed', isCollapsed);
        card.dataset.collapsed = isCollapsed ? 'true' : 'false';
        body.hidden = isCollapsed;
        body.style.display = isCollapsed ? 'none' : 'flex';
        collapseBtn.title = isCollapsed ? 'Expand card' : 'Collapse card';
        collapseBtn.setAttribute('aria-label', isCollapsed ? 'Expand card' : 'Collapse card');
        collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        collapseBtn.innerHTML = `<iconify-icon icon="${isCollapsed ? 'lucide:chevron-right' : 'lucide:chevron-down'}" width="18" height="18"></iconify-icon>`;
    };
    const toggleCollapsed = () => {
        prompt.collapsed = !prompt.collapsed;
        applyCollapsedState();
        markBoardDirty(project.id);
        saveToBrowser();
    };
    collapseBtn.onclick = (e) => {
        e.stopPropagation();
        toggleCollapsed();
    };
    header.addEventListener('click', (e) => {
        if (e.target.closest('input, select, button, textarea, .media-type-toggle, .platform-select-wrapper, .prompt-drag-handle')) return;
        toggleCollapsed();
    });
    applyCollapsedState();

    card.append(header, body);
    return card;
}

export function createImageSlot(project, prompt, slotNumber) {
    const ro = isShareReadOnly();
    const slot = document.createElement('div');
    slot.className = 'image-upload-slot';
    const prop = `image${slotNumber}`;
    const resolvedImg = (typeof prompt[prop] === 'string' && state.globalImageCache[prompt[prop]])
        ? state.globalImageCache[prompt[prop]]
        : prompt[prop];
    const hasValidImg = _isSafeInlineImageDataUrl(resolvedImg);
    if (hasValidImg) {
        const safeImgSrc = resolvedImg.trim();
        const img = document.createElement('img');
        img.alt = prompt.title ? `Image for ${prompt.title}` : `Slot ${slotNumber} image`;
        img.dataset.src = safeImgSrc;
        img.className = 'lazy-load';
        imageLazyObserver.observe(img);
        slot.appendChild(img);

        const zoomBtn = document.createElement('div');
        zoomBtn.className = 'slot-action-btn zoom-btn';
        zoomBtn.title = 'Zoom';
        zoomBtn.innerHTML = '<iconify-icon icon="lucide:zoom-in"></iconify-icon>';
        zoomBtn.onclick = (e) => { e.stopPropagation(); openLightbox(safeImgSrc); };

        const replaceBtn = document.createElement('div');
        replaceBtn.className = 'slot-action-btn replace-btn';
        replaceBtn.title = 'Replace Image';
        replaceBtn.hidden = ro;
        replaceBtn.innerHTML = '<iconify-icon icon="lucide:refresh-cw"></iconify-icon>';
        replaceBtn.onclick = (e) => {
            e.stopPropagation();
            if (ro) return;
            choosePromptImage((dataUrl) => {
                _ensurePromptHistoryBaseline(project);
                prompt[prop] = dataUrl;
                _recordPromptHistoryMutation(project);
                renderMoodpromptView(project);
                saveToBrowser();
            });
        };

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'slot-action-btn remove-btn';
        removeBtn.title = 'Remove Image';
        removeBtn.setAttribute('aria-label', 'Remove Image');
        removeBtn.hidden = ro;
        removeBtn.innerHTML = '<iconify-icon icon="lucide:trash-2"></iconify-icon>';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (ro) return;
            _ensurePromptHistoryBaseline(project);
            prompt[prop] = null;
            _recordPromptHistoryMutation(project);
            renderMoodpromptView(project);
            saveToBrowser();
        };

        slot.appendChild(zoomBtn);
        slot.appendChild(replaceBtn);
        slot.appendChild(removeBtn);
    } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'placeholder';
        placeholder.textContent = ro ? `Image ${slotNumber}` : `+ Add Image ${slotNumber}`;
        slot.appendChild(placeholder);
    }

    slot.onclick = (e) => {
        if (e.target.closest('.slot-action-btn')) return;
        if (ro) {
            if (hasValidImg) openLightbox(resolvedImg.trim());
            return;
        }
        choosePromptImage((dataUrl) => {
            _ensurePromptHistoryBaseline(project);
            prompt[prop] = dataUrl;
            _recordPromptHistoryMutation(project);
            renderMoodpromptView(project);
            saveToBrowser();
        });
    };

    slot.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (ro) return;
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
        if (ro) return;
        const file = e.dataTransfer.files[0];
        handleImageFile(file, (dataUrl) => {
            _ensurePromptHistoryBaseline(project);
            prompt[prop] = dataUrl;
            _recordPromptHistoryMutation(project);
            renderMoodpromptView(project);
            saveToBrowser();
        });
    });

    return slot;
}

export function choosePromptImage(onData) {
    if (!dom.promptImageInput) return;
    dom.promptImageInput.value = '';
    dom.promptImageInput.onchange = (ev) => {
        const file = ev.target.files && ev.target.files[0];
        dom.promptImageInput.value = '';
        dom.promptImageInput.onchange = null;
        handleImageFile(file, onData);
    };
    dom.promptImageInput.click();
}
