// Collapsible Left Sidebar (GPU Overlay Drawer) & Unclipped Rail Tooltip Portal
// Keeps #left-bar at a constant width (56px on desktop) so opening/closing the expanded
// panel never resizes, shifts, or triggers ResizeObserver on the canvas.

const STORAGE_KEY = 'moodinfinite-left-sidebar-expanded';
const DESKTOP_BREAKPOINT = 1024;

let _isOpen = false;
let _bound = false;
let _activeTooltipTarget = null;
let _lastTrigger = null;
let _railObserver = null;

function isDesktopViewport() {
    return typeof window !== 'undefined' && window.innerWidth >= DESKTOP_BREAKPOINT;
}

function getElements() {
    if (typeof document === 'undefined') return {};
    return {
        leftBar: document.getElementById('left-bar'),
        drawer: document.getElementById('left-sidebar-drawer'),
        backdrop: document.getElementById('left-sidebar-backdrop'),
        toggleBtn: document.getElementById('left-sidebar-toggle-btn'),
        mobileToggleBtn: document.getElementById('mobile-tools-drawer-btn'),
        closeBtn: document.getElementById('left-sidebar-close-btn'),
        tooltip: document.getElementById('rail-tooltip-portal'),
        toolbarColorPicker: document.getElementById('toolbar-accent-color-picker'),
        sidebarColorPicker: document.getElementById('sidebar-accent-color-picker'),
    };
}

function readStoredExpanded() {
    try {
        return localStorage.getItem(STORAGE_KEY) === '1';
    } catch (_) {
        return false;
    }
}

function writeStoredExpanded(expanded) {
    try {
        localStorage.setItem(STORAGE_KEY, expanded ? '1' : '0');
    } catch (_) {
        // Ignore storage errors (private mode / quota).
    }
}

function parseLabelAndShortcut(rawTitle) {
    const clean = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (!clean) return { label: '', shortcut: '' };
    const match = clean.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    if (match && match[1]) {
        return { label: match[1].trim(), shortcut: match[2].trim() };
    }
    return { label: clean, shortcut: '' };
}

function restoreSuppressedTitle(el) {
    if (!el || !el.hasAttribute('data-suppressed-title')) return;
    const prev = el.getAttribute('data-suppressed-title');
    el.removeAttribute('data-suppressed-title');
    if (prev !== null) el.setAttribute('title', prev);
}

export function hideRailTooltip() {
    const { tooltip } = getElements();
    if (_activeTooltipTarget) {
        restoreSuppressedTitle(_activeTooltipTarget);
        _activeTooltipTarget = null;
    }
    if (!tooltip) return;
    tooltip.hidden = true;
    tooltip.textContent = '';
    tooltip.classList.remove('is-active');
}

function getTooltipTargetFromEvent(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const el = target.closest('#left-bar .tool-button, #left-bar .color-picker-input');
    if (!el) return null;
    // Do not show rail tooltip for buttons inside an open flyout menu.
    if (el.closest('.tool-group-flyout')) return null;
    return el;
}

function hasOpenFlyout() {
    if (typeof document === 'undefined') return false;
    return Boolean(document.querySelector('#left-bar .tool-group.flyout-open, #left-bar .tool-group.flyout-hover-open'));
}

function showRailTooltip(target) {
    if (!target || _isOpen || !isDesktopViewport() || hasOpenFlyout()) {
        hideRailTooltip();
        return;
    }
    const { leftBar, tooltip } = getElements();
    if (!leftBar || !tooltip) return;

    if (_activeTooltipTarget && _activeTooltipTarget !== target) {
        restoreSuppressedTitle(_activeTooltipTarget);
    }

    const rawTitle =
        target.getAttribute('title') ||
        target.getAttribute('data-suppressed-title') ||
        target.getAttribute('aria-label') ||
        '';
    const { label, shortcut } = parseLabelAndShortcut(rawTitle);
    if (!label) {
        hideRailTooltip();
        return;
    }

    if (target.hasAttribute('title')) {
        target.setAttribute('data-suppressed-title', target.getAttribute('title') || '');
        target.removeAttribute('title');
    }
    _activeTooltipTarget = target;

    const isActive =
        target.classList.contains('active') ||
        target.getAttribute('aria-pressed') === 'true' ||
        target.getAttribute('aria-expanded') === 'true';

    tooltip.textContent = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = label;
    tooltip.appendChild(textSpan);
    if (shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'rail-tooltip-kbd';
        kbd.textContent = shortcut;
        tooltip.appendChild(kbd);
    }
    tooltip.classList.toggle('is-active', isActive);
    tooltip.hidden = false;

    const leftBarRect = leftBar.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const tipW = tipRect.width || tooltip.offsetWidth || 120;
    const tipH = tipRect.height || tooltip.offsetHeight || 30;
    const pad = 8;

    const desiredLeft = Math.max(pad, Math.min(leftBarRect.right + pad, window.innerWidth - tipW - pad));
    const centeredTop = targetRect.top + (targetRect.height - tipH) / 2;
    const desiredTop = Math.max(pad, Math.min(window.innerHeight - tipH - pad, centeredTop));

    tooltip.style.left = `${Math.round(desiredLeft)}px`;
    tooltip.style.top = `${Math.round(desiredTop)}px`;
}

function syncProxyButtons() {
    const { drawer, toolbarColorPicker, sidebarColorPicker } = getElements();
    if (!drawer) return;

    if (toolbarColorPicker && sidebarColorPicker && sidebarColorPicker.value !== toolbarColorPicker.value) {
        sidebarColorPicker.value = toolbarColorPicker.value;
    }

    drawer.querySelectorAll('[data-proxy-for]').forEach((proxyBtn) => {
        const targetId = proxyBtn.getAttribute('data-proxy-for');
        const target = targetId ? document.getElementById(targetId) : null;
        if (!target) return;

        const isActive =
            target.classList.contains('active') ||
            target.getAttribute('aria-pressed') === 'true';
        proxyBtn.classList.toggle('active', isActive);
        proxyBtn.setAttribute('aria-pressed', String(isActive));

        const isDisabled = Boolean(target.disabled) || target.getAttribute('aria-disabled') === 'true';
        proxyBtn.disabled = isDisabled;

        const rawTitle =
            target.getAttribute('data-suppressed-title') ||
            target.getAttribute('title') ||
            target.getAttribute('aria-label') ||
            '';
        const { label, shortcut } = parseLabelAndShortcut(rawTitle);
        const labelEl = proxyBtn.querySelector('.left-sidebar-btn-label');
        const kbdEl = proxyBtn.querySelector('.left-sidebar-btn-kbd');
        if (labelEl && label) labelEl.textContent = label;
        if (kbdEl) {
            kbdEl.textContent = shortcut;
            kbdEl.hidden = !shortcut;
        }
    });
}

export function refreshLeftSidebarLabels() {
    syncProxyButtons();
    if (_activeTooltipTarget) {
        showRailTooltip(_activeTooltipTarget);
    }
}

function applyDrawerState(open, { persist = false, manageFocus = false } = {}) {
    const { drawer, backdrop, toggleBtn, mobileToggleBtn, closeBtn } = getElements();
    if (!drawer) return;

    const desktop = isDesktopViewport();
    const nextOpen = Boolean(open);
    _isOpen = nextOpen;

    drawer.classList.toggle('is-open', nextOpen);
    drawer.setAttribute('aria-hidden', String(!nextOpen));
    if (nextOpen) {
        drawer.removeAttribute('inert');
        hideRailTooltip();
        if (typeof window !== 'undefined' && typeof window._closeAllToolGroupFlyouts === 'function') {
            window._closeAllToolGroupFlyouts();
        }
        syncProxyButtons();
    } else {
        drawer.setAttribute('inert', '');
    }

    if (desktop) {
        drawer.removeAttribute('role');
        drawer.removeAttribute('aria-modal');
        if (backdrop) backdrop.hidden = true;
    } else {
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-modal', String(nextOpen));
        if (backdrop) backdrop.hidden = !nextOpen;
    }

    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(nextOpen));
    if (mobileToggleBtn) mobileToggleBtn.setAttribute('aria-expanded', String(nextOpen));

    if (persist && desktop) {
        writeStoredExpanded(nextOpen);
    }

    if (manageFocus) {
        if (nextOpen && !desktop && closeBtn) {
            closeBtn.focus({ preventScroll: true });
        } else if (!nextOpen && _lastTrigger && typeof _lastTrigger.focus === 'function') {
            _lastTrigger.focus({ preventScroll: true });
            _lastTrigger = null;
        }
    }
}

export function isLeftSidebarOpen() {
    return _isOpen;
}

export function openLeftSidebar(opts = {}) {
    const { toggleBtn, mobileToggleBtn } = getElements();
    _lastTrigger = opts.trigger || (isDesktopViewport() ? toggleBtn : mobileToggleBtn) || null;
    applyDrawerState(true, {
        persist: opts.persist !== false,
        manageFocus: Boolean(opts.manageFocus ?? !isDesktopViewport()),
    });
}

export function closeLeftSidebar(opts = {}) {
    applyDrawerState(false, {
        persist: opts.persist !== false,
        manageFocus: Boolean(opts.manageFocus ?? !isDesktopViewport()),
    });
}

export function toggleLeftSidebar(opts = {}) {
    if (_isOpen) {
        closeLeftSidebar(opts);
    } else {
        openLeftSidebar(opts);
    }
}

function isEditableTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
}

export function setupLeftSidebar() {
    if (_bound || typeof document === 'undefined') return;
    const {
        leftBar,
        drawer,
        backdrop,
        toggleBtn,
        mobileToggleBtn,
        closeBtn,
        toolbarColorPicker,
        sidebarColorPicker,
    } = getElements();
    if (!leftBar || !drawer) return;
    _bound = true;

    if (typeof window !== 'undefined') {
        window._hideRailTooltip = hideRailTooltip;
        window._refreshLeftSidebarLabels = refreshLeftSidebarLabels;
        window.toggleLeftSidebar = toggleLeftSidebar;
        window.isLeftSidebarOpen = isLeftSidebarOpen;
    }

    // Restore desktop preference; always start closed (stage-first) below 1024px.
    if (isDesktopViewport() && readStoredExpanded()) {
        applyDrawerState(true, { persist: false, manageFocus: false });
    } else {
        applyDrawerState(false, { persist: false, manageFocus: false });
    }

    if (toggleBtn) {
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            hideRailTooltip();
            toggleLeftSidebar({ trigger: toggleBtn, persist: true, manageFocus: false });
        });
    }

    if (mobileToggleBtn) {
        mobileToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            hideRailTooltip();
            toggleLeftSidebar({ trigger: mobileToggleBtn, persist: false, manageFocus: true });
        });
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeLeftSidebar({ persist: true, manageFocus: true });
        });
    }

    if (backdrop) {
        backdrop.addEventListener('click', () => {
            closeLeftSidebar({ persist: false, manageFocus: true });
        });
    }

    // Proxy drawer actions cleanly to the real controls inside #left-bar.
    drawer.addEventListener('click', (e) => {
        const proxyBtn = e.target.closest('[data-proxy-for]');
        if (!proxyBtn || proxyBtn.disabled) return;
        const targetId = proxyBtn.getAttribute('data-proxy-for');
        const target = targetId ? document.getElementById(targetId) : null;
        if (!target) return;
        target.click();
        syncProxyButtons();
        if (!isDesktopViewport()) {
            closeLeftSidebar({ persist: false, manageFocus: false });
        }
    });

    if (sidebarColorPicker && toolbarColorPicker) {
        const syncToToolbar = () => {
            toolbarColorPicker.value = sidebarColorPicker.value;
            toolbarColorPicker.dispatchEvent(new Event('input', { bubbles: true }));
            toolbarColorPicker.dispatchEvent(new Event('change', { bubbles: true }));
        };
        sidebarColorPicker.addEventListener('input', syncToToolbar);
        sidebarColorPicker.addEventListener('change', syncToToolbar);

        toolbarColorPicker.addEventListener('input', () => {
            sidebarColorPicker.value = toolbarColorPicker.value;
        });
        toolbarColorPicker.addEventListener('change', () => {
            sidebarColorPicker.value = toolbarColorPicker.value;
        });
    }

    // Unclipped tooltip portal for collapsed desktop rail.
    leftBar.addEventListener('mouseover', (e) => {
        const target = getTooltipTargetFromEvent(e.target);
        if (target) showRailTooltip(target);
    });
    leftBar.addEventListener('mouseout', (e) => {
        const target = getTooltipTargetFromEvent(e.target);
        if (!target) return;
        const next = e.relatedTarget;
        if (next && target.contains(next)) return;
        hideRailTooltip();
    });
    leftBar.addEventListener('focusin', (e) => {
        const target = getTooltipTargetFromEvent(e.target);
        if (target) showRailTooltip(target);
    });
    leftBar.addEventListener('focusout', (e) => {
        const target = getTooltipTargetFromEvent(e.target);
        if (target) hideRailTooltip();
    });
    leftBar.addEventListener('scroll', hideRailTooltip, { passive: true });
    leftBar.addEventListener('pointerdown', hideRailTooltip, { passive: true });

    // Mirror active/disabled/i18n states from #left-bar into #left-sidebar-drawer.
    if (typeof MutationObserver !== 'undefined') {
        _railObserver = new MutationObserver(() => {
            if (_isOpen) syncProxyButtons();
        });
        _railObserver.observe(leftBar, {
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'disabled', 'aria-disabled', 'aria-pressed', 'title', 'aria-label'],
        });
    }

    // Global keyboard shortcut (\) and Escape dismissal.
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (_activeTooltipTarget) {
                hideRailTooltip();
            }
            if (_isOpen && !isDesktopViewport()) {
                closeLeftSidebar({ persist: false, manageFocus: true });
            } else if (_isOpen && drawer.contains(document.activeElement)) {
                closeLeftSidebar({ persist: true, manageFocus: true });
            }
            return;
        }
        if (e.key === '\\' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
            if (isEditableTarget(e.target)) return;
            if (document.body && document.body.classList.contains('share-viewer-mode')) return;
            e.preventDefault();
            toggleLeftSidebar({ persist: true, manageFocus: !isDesktopViewport() });
        }
    });

    // Keep desktop/mobile modality clean when resizing across 1024px.
    if (typeof window !== 'undefined') {
        let wasDesktop = isDesktopViewport();
        window.addEventListener('resize', () => {
            const nowDesktop = isDesktopViewport();
            hideRailTooltip();
            if (nowDesktop !== wasDesktop) {
                wasDesktop = nowDesktop;
                if (!nowDesktop) {
                    applyDrawerState(false, { persist: false, manageFocus: false });
                } else {
                    applyDrawerState(readStoredExpanded(), { persist: false, manageFocus: false });
                }
            }
        });
    }

    syncProxyButtons();
}
