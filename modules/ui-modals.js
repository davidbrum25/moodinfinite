// Layer 1 (Rank R11) — Native <dialog> Manager, Escape Coordinator, Modals, Toasts & Clipboard
// Imports only ./state.js (R10) and ./i18n.js (R0)

import { state, dom, callHook, _isSafeInlineImageDataUrl, resolveVariables } from './state.js';
import { t } from './i18n.js';

const _modalSessions = new WeakMap();
const _defaultCancelHandlers = new WeakMap();
const _dismissWired = new WeakSet();
const _skipNativeCloseCounts = new WeakMap();
const _finalizingDialogs = new WeakSet();
const openDialogStack = [];
const CLOUD_PROMISE_OVERLAY_IDS = new Set([
    'cloud-delete-confirm-overlay',
    'cloud-conflict-overlay',
    'cloud-picker-overlay',
]);

let _escapeCoordinatorBound = false;
let _nonModalCloseFn = null;
let _modalListenersBound = false;
let _cloudCancelListenerBound = false;

export function isDialogElement(el) {
    return Boolean(el) && typeof HTMLDialogElement !== 'undefined' && el instanceof HTMLDialogElement;
}

function _isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === 'function') {
        try { return el.checkVisibility(); } catch (_) { /* fall through */ }
    }
    return el.offsetParent !== null || (typeof getComputedStyle === 'function' && getComputedStyle(el).position === 'fixed');
}

function _isTextInputEl(el) {
    if (!el || typeof el !== 'object') return false;
    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(el.isContentEditable);
}

export function isModalOpen(el) {
    if (!el) return false;
    if (isDialogElement(el)) return el.open === true;
    const d = el.style ? el.style.display : '';
    return Boolean(d) && d !== 'none';
}

function _removeFromStack(el) {
    for (let i = openDialogStack.length - 1; i >= 0; i--) {
        if (openDialogStack[i] === el) openDialogStack.splice(i, 1);
    }
}

function _finalizeModalClose(el, rawReturnValue) {
    if (!el || _finalizingDialogs.has(el)) return;
    _removeFromStack(el);
    const rv = rawReturnValue == null ? '' : String(rawReturnValue);
    if (isDialogElement(el)) {
        try { el.returnValue = ''; } catch (_) { /* ignore */ }
    }
    const session = _modalSessions.get(el);
    if (session && session.settled) return;
    if (session) {
        session.settled = true;
    }

    _finalizingDialogs.add(el);
    try {
        const cancelled = rv === '' || rv === 'cancel';
        if (cancelled && el.id && CLOUD_PROMISE_OVERLAY_IDS.has(el.id)) {
            if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.cancelActiveModal === 'function') {
                try { window.CloudSync.cancelActiveModal(el.id); } catch (_) { /* ignore */ }
            }
        }

        const cancelFn = (session && typeof session.onCancel === 'function')
            ? session.onCancel
            : _defaultCancelHandlers.get(el);

        if (cancelled && typeof cancelFn === 'function') {
            try { cancelFn(el); } catch (err) { console.error('modal onCancel failed', err); }
        }
        if (session && typeof session.onClose === 'function') {
            try { session.onClose(rv, el); } catch (err) { console.error('modal onClose failed', err); }
        }

        if (session && (session.returnFocusTo || session.fallbackFocusEl)) {
            const focusTarget = [session.returnFocusTo, session.fallbackFocusEl]
                .find((target) => target && typeof target.focus === 'function' && _isElementVisible(target));
            if (focusTarget) {
                try { focusTarget.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
            }
        }

        if (session && session.removeOnClose && el.isConnected) {
            el.remove();
        }
    } finally {
        _finalizingDialogs.delete(el);
    }
}

function _ensureCloudCancelListener() {
    if (_cloudCancelListenerBound || typeof document === 'undefined') return;
    _cloudCancelListenerBound = true;
    document.addEventListener('cancel', (e) => {
        const el = e.target;
        if (!el || !el.id || !CLOUD_PROMISE_OVERLAY_IDS.has(el.id)) return;
        if (typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.cancelActiveModal === 'function') {
            window.CloudSync.cancelActiveModal(el.id);
        }
    }, true);
}

/**
 * Attach light-dismiss & cancel/close handling to a <dialog> (idempotent per element).
 * - Tracks BOTH pointerdown and pointerup outside dialog.getBoundingClientRect() when native
 *   closedBy is absent (Safari), preventing drag-out text selections from dismissing the modal.
 * - Ensures dialog.returnValue resets to '' on close and session cleanup runs at most once.
 */
export function setupDialogDismiss(dialog, onCancel) {
    if (!dialog) return;
    _ensureCloudCancelListener();

    if (typeof onCancel === 'function') {
        _defaultCancelHandlers.set(dialog, onCancel);
        const activeSession = _modalSessions.get(dialog);
        if (activeSession && !activeSession.onCancel) {
            activeSession.onCancel = onCancel;
        }
    }

    if (!isDialogElement(dialog) || _dismissWired.has(dialog)) return;
    _dismissWired.add(dialog);

    dialog.addEventListener('close', () => {
        const skip = _skipNativeCloseCounts.get(dialog) || 0;
        if (skip > 0) {
            _skipNativeCloseCounts.set(dialog, skip - 1);
            return;
        }
        if (dialog.open) return;
        _finalizeModalClose(dialog, dialog.returnValue);
    });

    const nativeClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    if (!nativeClosedBy) {
        let downOutside = false;
        const isOutside = (ev) => {
            if (ev.target !== dialog) return false;
            const r = dialog.getBoundingClientRect();
            return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
        };
        dialog.addEventListener('pointerdown', (ev) => {
            downOutside = dialog.open && dialog.getAttribute('closedby') === 'any' && isOutside(ev);
        });
        dialog.addEventListener('pointerup', (ev) => {
            const shouldDismiss = downOutside && dialog.open && dialog.getAttribute('closedby') === 'any' && isOutside(ev);
            downOutside = false;
            if (shouldDismiss) dismissDialog(dialog);
        });
        dialog.addEventListener('pointercancel', () => {
            downOutside = false;
        });
    }
}

export function openModal(dialog, opts = {}) {
    if (!dialog) return false;
    _finalizingDialogs.delete(dialog);
    const prev = _modalSessions.get(dialog);
    const session = {
        onClose: typeof opts.onClose === 'function' ? opts.onClose : undefined,
        onCancel: typeof opts.onCancel === 'function' ? opts.onCancel : undefined,
        removeOnClose: Boolean(opts.removeOnClose),
        returnFocusTo: opts.returnFocusTo || null,
        fallbackFocusEl: opts.fallbackFocusEl || null,
        settled: false,
    };

    if (prev && !prev.settled && isModalOpen(dialog)) {
        Object.assign(prev, session);
    } else {
        _modalSessions.set(dialog, session);
    }

    if (isDialogElement(dialog)) {
        setupDialogDismiss(dialog);
        if (!dialog.open) {
            try { dialog.returnValue = ''; } catch (_) { /* ignore */ }
            try {
                dialog.showModal();
            } catch (_) {
                if (!dialog.isConnected && typeof document !== 'undefined' && document.body) {
                    document.body.appendChild(dialog);
                }
                try {
                    dialog.showModal();
                } catch (_ignored) {
                    dialog.setAttribute('open', '');
                }
            }
        }
    } else if (dialog.style) {
        dialog.style.display = opts.display || 'flex';
    }

    _removeFromStack(dialog);
    openDialogStack.push(dialog);

    if (opts.initialFocus && typeof opts.initialFocus.focus === 'function') {
        try { opts.initialFocus.focus(); } catch (_) { /* ignore */ }
    }
    return true;
}

export function closeModal(dialog, returnValue = '') {
    if (!dialog) return;
    const rv = returnValue == null ? '' : String(returnValue);
    if (isDialogElement(dialog)) {
        const wasOpen = Boolean(dialog.open);
        if (wasOpen) {
            if (typeof HTMLDialogElement !== 'undefined' && dialog instanceof HTMLDialogElement) {
                _skipNativeCloseCounts.set(dialog, (_skipNativeCloseCounts.get(dialog) || 0) + 1);
            }
            dialog.close(rv);
        }
        _finalizeModalClose(dialog, rv);
        return;
    }
    if (dialog.style) dialog.style.display = 'none';
    _finalizeModalClose(dialog, rv);
}

export function getTopOpenDialog() {
    for (let i = openDialogStack.length - 1; i >= 0; i--) {
        const el = openDialogStack[i];
        if (el && el.isConnected && isModalOpen(el)) return el;
        openDialogStack.splice(i, 1);
    }
    if (typeof document === 'undefined') return null;
    const openDialogs = Array.from(document.querySelectorAll('dialog[open]')).filter((d) => {
        try { return d.matches(':modal'); } catch (_) { return true; }
    });
    return openDialogs.length ? openDialogs[openDialogs.length - 1] : null;
}

export function hasOpenModalDialog() {
    if (getTopOpenDialog()) return true;
    if (typeof document === 'undefined') return false;
    const legacyOverlayIds = [
        'confirmation-modal-overlay',
        'close-board-modal-overlay',
        'delete-group-modal-overlay',
        'input-modal-overlay',
        'note-editor-overlay',
        'help-modal-overlay',
        'asset-library-overlay',
        'gantt-workers-modal-overlay',
        'gen-share-overlay',
        'cloud-conflict-overlay',
        'cloud-delete-confirm-overlay',
        'cloud-picker-overlay',
        'image-lightbox-overlay',
        'variable-manager-dialog',
    ];
    for (const id of legacyOverlayIds) {
        const el = document.getElementById(id);
        if (el && !isDialogElement(el) && isModalOpen(el)) return true;
    }
    return false;
}

export function dismissDialog(dialog) {
    if (!dialog) return;
    if (dialog.id && CLOUD_PROMISE_OVERLAY_IDS.has(dialog.id) && typeof window !== 'undefined' && window.CloudSync && typeof window.CloudSync.cancelActiveModal === 'function') {
        window.CloudSync.cancelActiveModal(dialog.id);
        if (isModalOpen(dialog)) closeModal(dialog, '');
        return;
    }
    if (isDialogElement(dialog)) {
        let proceed = true;
        try {
            proceed = dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
        } catch (_) {
            proceed = true;
        }
        if (proceed && dialog.open) {
            closeModal(dialog, '');
        }
        return;
    }
    closeModal(dialog, '');
}

function _runNonModalEscapeCascade(e) {
    if (typeof document === 'undefined') return false;
    let closed = false;

    const ganttCtx = document.getElementById('gantt-context-menu');
    const cloudUserMenu = document.getElementById('cloud-user-menu');
    const isVisibleEl = (el) => Boolean(el && typeof getComputedStyle === 'function' && getComputedStyle(el).display !== 'none');

    if (isVisibleEl(dom.contextMenu)) {
        dom.contextMenu.style.display = 'none';
        closed = true;
    }
    if (isVisibleEl(dom.tabContextMenu)) {
        dom.tabContextMenu.style.display = 'none';
        closed = true;
    }
    if (isVisibleEl(dom.sfContextMenu)) {
        dom.sfContextMenu.style.display = 'none';
        closed = true;
    }
    if (isVisibleEl(ganttCtx)) {
        ganttCtx.style.display = 'none';
        closed = true;
    }
    if (dom.mobileTabsPopup && dom.mobileTabsPopup.style.display === 'block') {
        dom.mobileTabsPopup.style.display = 'none';
        if (dom.mobileTabsBtn) dom.mobileTabsBtn.focus();
        closed = true;
    }
    if (dom.palettePanel && dom.palettePanel.classList.contains('open')) {
        callHook('closePalettePopup', true);
        closed = true;
    }
    if (dom.newBoardPanel && dom.newBoardPanel.classList.contains('open')) {
        callHook('closeNewBoardPanel', true);
        closed = true;
    }
    if (dom.iconPickerPanel && dom.iconPickerPanel.style.display === 'flex') {
        dom.iconPickerPanel.style.display = 'none';
        closed = true;
    }
    if (cloudUserMenu && cloudUserMenu.classList.contains('open')) {
        cloudUserMenu.classList.remove('open');
        const loginBtn = document.getElementById('cloud-login-btn');
        if (loginBtn) loginBtn.setAttribute('aria-expanded', 'false');
        closed = true;
    }

    const imageLightbox = document.getElementById('image-lightbox-overlay');
    const storyflowLightbox = document.getElementById('storyflow-lightbox');
    const deleteGroupModal = document.getElementById('delete-group-modal-overlay');
    const ganttWorkersModal = document.getElementById('gantt-workers-modal-overlay');
    const cloudPickerOverlay = document.getElementById('cloud-picker-overlay');
    const cloudConflictOverlay = document.getElementById('cloud-conflict-overlay');
    const cloudDeleteOverlay = document.getElementById('cloud-delete-confirm-overlay');
    const ganttDetailPanel = document.getElementById('gantt-detail-panel');

    if (imageLightbox && !isDialogElement(imageLightbox) && imageLightbox.style.display === 'flex') {
        closeModal(imageLightbox, '');
        closed = true;
    }
    if (storyflowLightbox && storyflowLightbox.classList.contains('open')) {
        if (typeof window !== 'undefined' && typeof window.closeStoryLightbox === 'function') {
            window.closeStoryLightbox();
        } else if (typeof window !== 'undefined' && typeof window.closeLightbox === 'function') {
            window.closeLightbox();
        } else {
            storyflowLightbox.classList.remove('open');
        }
        closed = true;
    }
    if (dom.helpModalOverlay && !isDialogElement(dom.helpModalOverlay) && dom.helpModalOverlay.style.display === 'flex') {
        dom.helpModalOverlay.style.display = 'none';
        closed = true;
    }
    if (dom.assetLibraryOverlay && !isDialogElement(dom.assetLibraryOverlay) && dom.assetLibraryOverlay.style.display === 'flex') {
        dom.assetLibraryOverlay.style.display = 'none';
        closed = true;
    }
    const variableManagerOverlay = document.getElementById('variable-manager-dialog') || document.getElementById('variable-manager-overlay');
    if (variableManagerOverlay && !isDialogElement(variableManagerOverlay) && variableManagerOverlay.style.display === 'flex') {
        variableManagerOverlay.style.display = 'none';
        closed = true;
    }
    if (dom.inputModalOverlay && !isDialogElement(dom.inputModalOverlay) && dom.inputModalOverlay.style.display === 'flex') {
        callHook('hideLinkInputModal');
        closed = true;
    }
    if (dom.confirmationModalOverlay && !isDialogElement(dom.confirmationModalOverlay) && dom.confirmationModalOverlay.style.display === 'flex') {
        hideConfirmationModal();
        closed = true;
    }
    if (dom.closeBoardModalOverlay && !isDialogElement(dom.closeBoardModalOverlay) && dom.closeBoardModalOverlay.style.display === 'flex') {
        callHook('hideCloseBoardModal');
        closed = true;
    }
    if (deleteGroupModal && !isDialogElement(deleteGroupModal) && deleteGroupModal.style.display === 'flex') {
        deleteGroupModal.style.display = 'none';
        closed = true;
    }
    if (ganttWorkersModal && !isDialogElement(ganttWorkersModal) && ganttWorkersModal.style.display === 'flex') {
        ganttWorkersModal.style.display = 'none';
        closed = true;
    }
    if (cloudDeleteOverlay && !isDialogElement(cloudDeleteOverlay) && cloudDeleteOverlay.style.display !== 'none') {
        if (window.CloudSync?.cancelActiveModal) {
            window.CloudSync.cancelActiveModal('cloud-delete-confirm-overlay');
        } else {
            document.getElementById('cloud-delete-cancel-btn')?.click();
            cloudDeleteOverlay.style.display = 'none';
        }
        closed = true;
    } else if (cloudConflictOverlay && !isDialogElement(cloudConflictOverlay) && cloudConflictOverlay.style.display !== 'none') {
        if (window.CloudSync?.cancelActiveModal) {
            window.CloudSync.cancelActiveModal('cloud-conflict-overlay');
        } else {
            document.getElementById('cloud-conflict-cancel')?.click();
            cloudConflictOverlay.style.display = 'none';
        }
        closed = true;
    } else if (cloudPickerOverlay && !isDialogElement(cloudPickerOverlay) && cloudPickerOverlay.style.display !== 'none') {
        if (window.CloudSync?.cancelActiveModal) {
            window.CloudSync.cancelActiveModal('cloud-picker-overlay');
        } else {
            document.getElementById('cloud-picker-cancel')?.click();
            cloudPickerOverlay.style.display = 'none';
        }
        closed = true;
    }
    if (dom.noteEditorOverlay && !isDialogElement(dom.noteEditorOverlay) && dom.noteEditorOverlay.style.display === 'flex') {
        callHook('cancelNoteEditing');
        closed = true;
    }
    if (ganttDetailPanel && ganttDetailPanel.classList.contains('open')) {
        callHook('ganttCloseDetail');
        closed = true;
    }
    const genMetaPanel = document.getElementById('gen-meta-panel');
    if (genMetaPanel && !genMetaPanel.hidden) {
        callHook('closeGenMetaPanel');
        closed = true;
    }
    if (!closed && callHook('closeMoodpromptsOnEscape', e)) {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        }
        return true;
    }
    const genShareOverlay = document.getElementById('gen-share-overlay');
    if (!closed && genShareOverlay && !isDialogElement(genShareOverlay) && genShareOverlay.style.display !== 'none') {
        callHook('closeGenShareDialog');
        closed = true;
    }
    const genSearchInput = document.getElementById('gen-meta-search-input');
    const activeEl = document.activeElement;
    const isTextEntry = callHook('isTextEntryTarget', activeEl);
    const inTextEntry = isTextEntry !== undefined ? Boolean(isTextEntry) : _isTextInputEl(activeEl);
    if (!closed && state.genMetaQuery && genSearchInput && (activeEl === genSearchInput || !inTextEntry)) {
        callHook('clearGenMetaSearch');
        closed = true;
    }

    if (closed && e) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    }
    return closed;
}

export function initGlobalEscapeCoordinator(nonModalCloseFn) {
    if (typeof nonModalCloseFn === 'function') {
        _nonModalCloseFn = nonModalCloseFn;
    }
    if (_escapeCoordinatorBound || typeof document === 'undefined') return;
    _escapeCoordinatorBound = true;
    _ensureCloudCancelListener();

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' && e.key !== 'Esc') return;
        const topDialog = getTopOpenDialog();
        if (topDialog) {
            // Trusted Escape lets the browser native CloseWatcher close ONLY the topmost modal <dialog>.
            if (e.isTrusted === true) {
                return;
            }
            // Synthetic Escape (e.g. tests dispatching KeyboardEvent) must dismiss topDialog cleanly.
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            dismissDialog(topDialog);
            return;
        }
        let handledByCustom = false;
        if (typeof _nonModalCloseFn === 'function') {
            try {
                handledByCustom = Boolean(_nonModalCloseFn(e));
            } catch (err) {
                console.error('nonModalCloseFn error', err);
            }
        }
        const closed = _runNonModalEscapeCascade(e);
        if (handledByCustom && !closed) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        }
    }, true);
}

export function openDeleteConfirmDialog({ title, desc, confirmLabel, onConfirm, onCancel } = {}) {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('delete-group-modal-overlay');
    if (!overlay) {
        if (typeof onConfirm === 'function') onConfirm();
        return;
    }
    const titleEl = document.getElementById('delete-modal-title') || overlay.querySelector('h2');
    const descEl = document.getElementById('delete-modal-desc') || overlay.querySelector('p');
    if (titleEl && title != null) titleEl.textContent = title;
    if (descEl && desc != null) descEl.textContent = desc;

    const confirmBtn = document.getElementById('confirm-delete-group-btn');
    const cancelBtn = document.getElementById('cancel-delete-group-btn');
    if (confirmBtn && confirmLabel != null) confirmBtn.textContent = confirmLabel;

    const handleConfirm = () => {
        closeModal(overlay, 'confirm');
        if (typeof onConfirm === 'function') onConfirm();
    };
    const handleCancel = () => {
        closeModal(overlay, 'cancel');
    };

    if (confirmBtn) confirmBtn.onclick = handleConfirm;
    if (cancelBtn) cancelBtn.onclick = handleCancel;

    openModal(overlay, {
        initialFocus: cancelBtn || null,
        onCancel: typeof onCancel === 'function' ? onCancel : undefined,
        onClose: () => {
            if (confirmBtn && confirmBtn.onclick === handleConfirm) confirmBtn.onclick = null;
            if (cancelBtn && cancelBtn.onclick === handleCancel) cancelBtn.onclick = null;
        },
    });
}

export const MoodModals = {
    openModal,
    closeModal,
    setupDialogDismiss,
    isModalOpen,
    isDialogElement,
    getTopOpenDialog,
    hasOpenModalDialog,
    dismissDialog,
    initGlobalEscapeCoordinator,
    openDeleteConfirmDialog,
    openConfirmationModal,
};

export async function copyTextToClipboardSafe(text) {
    const str = String(text ?? '');
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(str);
            return true;
        } catch (_) {
            return false;
        }
    }
    if (typeof document === 'undefined') return false;
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = str;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none;';
    document.body.appendChild(field);
    field.select();
    try {
        return Boolean(document.execCommand('copy'));
    } catch (_) {
        return false;
    } finally {
        field.remove();
        if (previousFocus && typeof previousFocus.focus === 'function') {
            try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
        }
    }
}

export function openLightbox(src) {
    if (typeof document === 'undefined' || !_isSafeInlineImageDataUrl(src)) return;
    const existing = document.getElementById('image-lightbox-overlay');
    if (existing) {
        if (isModalOpen(existing)) {
            closeModal(existing, '');
        }
        if (existing.isConnected) existing.remove();
    }

    const dialog = document.createElement('dialog');
    dialog.id = 'image-lightbox-overlay';
    dialog.className = 'modal-overlay';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', t('enlargedImagePreviewAria'));
    dialog.innerHTML = `
        <div id="image-lightbox-modal" class="app-modal" style="width: auto; max-width: 90vw; height: auto; max-height: 90vh; padding: 1rem; position: relative;">
            <button type="button" id="close-lightbox-btn" class="modal-button cancel" aria-label="Close image preview" style="position: absolute; top: -10px; right: -10px; width: 30px; height: 30px; padding: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center; z-index: 10;">&times;</button>
            <img id="lightbox-img" src="" alt="Enlarged image preview" style="max-width: 100%; max-height: calc(90vh - 2rem); object-fit: contain; display: block;">
        </div>
    `;
    document.body.appendChild(dialog);

    const img = dialog.querySelector('#lightbox-img');
    const closeBtn = dialog.querySelector('#close-lightbox-btn');
    if (img) img.src = src.trim();
    if (closeBtn) closeBtn.onclick = () => closeModal(dialog, 'cancel');

    openModal(dialog, {
        removeOnClose: true,
        initialFocus: closeBtn || null,
        onClose: () => {
            if (img) img.src = '';
        },
    });
}

export function showAndPositionMenu(menu, event) {
    if (!menu || !event) return;
    menu.style.display = 'block';
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const screenWidth = window.innerWidth;
    const screenHeight = window.innerHeight;
    const padding = 8;
    let left = event.clientX;
    let top = event.clientY;
    if (left + menuWidth > screenWidth - padding) left = screenWidth - menuWidth - padding;
    if (top + menuHeight > screenHeight - padding) top = screenHeight - menuHeight - padding;
    left = Math.max(padding, left);
    top = Math.max(padding, top);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
}

export function openConfirmationModal({ title, message, confirmLabel, onConfirm, onCancel, onClose } = {}) {
    if (!dom.confirmationModalOverlay) {
        if (typeof onConfirm === 'function') onConfirm();
        return;
    }
    const h2 = dom.confirmationModalOverlay.querySelector('h2');
    const p = dom.confirmationModalOverlay.querySelector('p');
    if (h2) h2.textContent = title || 'Are you sure?';
    if (p) p.textContent = message || 'Are you sure you want to continue?';
    if (dom.confirmNewBtn) dom.confirmNewBtn.textContent = confirmLabel || t('confirm');
    state._activeConfirmCallback = typeof onConfirm === 'function' ? onConfirm : null;

    openModal(dom.confirmationModalOverlay, {
        initialFocus: dom.cancelNewBtn || null,
        onCancel: () => {
            state._activeConfirmCallback = null;
            if (typeof onCancel === 'function') onCancel();
        },
        onClose: typeof onClose === 'function' ? onClose : undefined,
    });
}

export function showConfirmationModal() {
    openConfirmationModal({
        title: t('confirmNewTitle'),
        message: t('confirmNewDesc'),
        confirmLabel: t('confirmNewBtn'),
        onConfirm: () => callHook('resetBoard'),
    });
}

export function hideConfirmationModal() {
    state._activeConfirmCallback = null;
    if (dom.confirmationModalOverlay) {
        closeModal(dom.confirmationModalOverlay, 'cancel');
    }
}

export function boardPlainText(project) {
    if (!project || !project.data) return '';
    if (project.type === 'moodprompt') {
        const prompts = project.data.prompts || [];
        return prompts.map((p, i) => `${i + 1}. ${p.title || 'Untitled'}\n${resolveVariables(p.text, project)}`).join('\n\n');
    }
    if (project.type === 'moodgantt') {
        return (project.data.groups || []).map((group) => {
            const rows = (group.tasks || []).map((task) => `- ${task.name || 'Untitled'} (${task.startDate || ''} to ${task.endDate || ''})${task.status ? ' ' + task.status : ''}`).join('\n');
            return `${group.name || 'Group'}${rows ? '\n' + rows : ''}`;
        }).join('\n\n');
    }
    return '';
}

export function copyBoardPlainText(project) {
    const text = boardPlainText(project);
    if (!text.trim()) {
        showToast(project && project.type === 'moodprompt' ? 'No prompts to copy.' : 'Board is empty, nothing to copy.', 'error');
        return;
    }
    try {
        const pending = typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText(text);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) {}
    showToast(project && project.type === 'moodprompt' ? t('toastCopiedPrompts') : 'Copied to clipboard.');
}

export function showToast(e, type = 'success') {
    if (!state.showNotifications || typeof document === 'undefined') return;
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast-notification ${type}`;
    if (type === 'success') {
        toast.innerHTML = `<iconify-icon icon="lucide:check-circle" width="20" height="20" class="icon"></iconify-icon>`;
    } else if (type === 'error') {
        toast.innerHTML = `<iconify-icon icon="lucide:alert-circle" width="20" height="20" class="icon"></iconify-icon>`;
    }
    const span = document.createElement('span');
    span.textContent = String(e ?? '');
    toast.appendChild(span);
    container.appendChild(toast);
    setTimeout(() => { toast.remove(); }, 3000);
}

export function setupModalListeners() {
    initGlobalEscapeCoordinator();
    if (_modalListenersBound || typeof document === 'undefined') return;
    _modalListenersBound = true;

    if (dom.confirmNewBtn) {
        dom.confirmNewBtn.addEventListener('click', () => {
            const cb = state._activeConfirmCallback || (() => callHook('resetBoard'));
            state._activeConfirmCallback = null;
            if (dom.confirmationModalOverlay) closeModal(dom.confirmationModalOverlay, 'confirm');
            cb();
        });
    }
    if (dom.cancelNewBtn) {
        dom.cancelNewBtn.addEventListener('click', hideConfirmationModal);
    }
    if (dom.confirmationModalOverlay) {
        setupDialogDismiss(dom.confirmationModalOverlay, () => {
            state._activeConfirmCallback = null;
        });
        if (!isDialogElement(dom.confirmationModalOverlay)) {
            dom.confirmationModalOverlay.addEventListener('click', (e) => {
                if (e.target === dom.confirmationModalOverlay) hideConfirmationModal();
            });
        }
    }

    if (dom.openHelpBtn && dom.helpModalOverlay) {
        dom.openHelpBtn.addEventListener('click', () => {
            openModal(dom.helpModalOverlay, {
                initialFocus: dom.closeHelpBtn || null,
            });
        });
    }
    if (dom.closeHelpBtn && dom.helpModalOverlay) {
        dom.closeHelpBtn.addEventListener('click', () => {
            closeModal(dom.helpModalOverlay, 'cancel');
        });
    }
    if (dom.helpModalOverlay) {
        setupDialogDismiss(dom.helpModalOverlay);
        if (!isDialogElement(dom.helpModalOverlay)) {
            dom.helpModalOverlay.addEventListener('click', (e) => {
                if (e.target === dom.helpModalOverlay) closeModal(dom.helpModalOverlay, 'cancel');
            });
        }
    }

    if (dom.assetLibraryOverlay) {
        setupDialogDismiss(dom.assetLibraryOverlay);
    }
    if (dom.closeBoardModalOverlay) {
        setupDialogDismiss(dom.closeBoardModalOverlay, () => {
            state.projectPendingClose = null;
        });
    }
    const deleteGroupOverlay = document.getElementById('delete-group-modal-overlay');
    if (deleteGroupOverlay) {
        setupDialogDismiss(deleteGroupOverlay);
    }
    const ganttWorkersOverlay = document.getElementById('gantt-workers-modal-overlay');
    if (ganttWorkersOverlay) {
        setupDialogDismiss(ganttWorkersOverlay);
    }
    for (const cloudId of CLOUD_PROMISE_OVERLAY_IDS) {
        const el = document.getElementById(cloudId);
        if (el) setupDialogDismiss(el);
    }
    if (dom.inputModalOverlay) {
        setupDialogDismiss(dom.inputModalOverlay, () => {
            callHook('hideLinkInputModal');
        });
    }
    if (dom.noteEditorOverlay) {
        setupDialogDismiss(dom.noteEditorOverlay, () => {
            if (state.currentlyEditingText) callHook('cancelNoteEditing');
        });
    }
    const genShareOverlay = document.getElementById('gen-share-overlay');
    if (genShareOverlay) {
        setupDialogDismiss(genShareOverlay);
    }
}
