let swRegistration = null;
let deferredInstallPrompt = null;

const pendingLaunchFiles = [];
let launchFlushScheduled = false;

function isStandalone() {
    if (typeof window === 'undefined') return false;
    return (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches ||
        window.navigator.standalone === true
    );
}

function getInstallElements() {
    return {
        installBtn: document.getElementById('install-app-btn'),
        installStatus: document.getElementById('pwa-install-status'),
    };
}

function setInstallStatus(message) {
    const { installStatus } = getInstallElements();
    if (installStatus) installStatus.textContent = message;
}

function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (!window.isSecureContext && !isLocalHost) return;

    const doRegister = () => {
        navigator.serviceWorker
            .register('./sw.js', { scope: './' })
            .then((reg) => {
                swRegistration = reg;
                if (reg.waiting && navigator.serviceWorker.controller) {
                    showUpdateBanner(reg.waiting);
                }
                reg.addEventListener('updatefound', () => {
                    const installing = reg.installing;
                    if (!installing) return;
                    installing.addEventListener('statechange', () => {
                        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                            showUpdateBanner(reg.waiting || installing);
                        }
                    });
                });
            })
            .catch(() => {});
    };

    if (document.readyState === 'complete') {
        doRegister();
    } else {
        window.addEventListener('load', doRegister, { once: true });
    }
}

function setupInstallUI() {
    const { installBtn } = getInstallElements();
    const supportsWebInstall =
        typeof Navigator !== 'undefined' && typeof Navigator.prototype.install === 'function';

    const syncVisibility = () => {
        if (!installBtn) return;
        if (isStandalone()) {
            installBtn.hidden = true;
            return;
        }
        if (supportsWebInstall || deferredInstallPrompt) {
            installBtn.hidden = false;
        }
    };

    if (supportsWebInstall && !isStandalone() && installBtn) {
        installBtn.hidden = false;
    }

    window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        deferredInstallPrompt = event;
        if (!supportsWebInstall && !isStandalone() && installBtn) {
            installBtn.hidden = false;
        }
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        if (installBtn) installBtn.hidden = true;
        setInstallStatus('Moodinfinite instalada correctamente.');
        if (typeof window.showToast === 'function') {
            window.showToast('Moodinfinite instalada correctamente.', 'success');
        }
    });

    const standaloneQuery = window.matchMedia('(display-mode: standalone)');
    if (typeof standaloneQuery.addEventListener === 'function') {
        standaloneQuery.addEventListener('change', syncVisibility);
    }

    if (installBtn) {
        installBtn.addEventListener('click', async () => {
            if (installBtn.getAttribute('aria-disabled') === 'true') return;
            installBtn.setAttribute('aria-disabled', 'true');

            try {
                if (supportsWebInstall) {
                    await navigator.install();
                    setInstallStatus('Moodinfinite instalada o abierta.');
                    installBtn.hidden = true;
                } else if (deferredInstallPrompt) {
                    const promptEvent = deferredInstallPrompt;
                    deferredInstallPrompt = null;
                    await promptEvent.prompt();
                    const { outcome } = await promptEvent.userChoice;
                    setInstallStatus(
                        outcome === 'accepted'
                            ? 'Moodinfinite instalada correctamente.'
                            : 'Instalación cancelada.'
                    );
                    if (!deferredInstallPrompt) {
                        installBtn.hidden = true;
                    }
                }
            } catch (error) {
                if (error && error.name === 'AbortError') {
                    setInstallStatus('Instalación cancelada.');
                } else {
                    setInstallStatus('No se pudo iniciar la instalación.');
                    console.error(error);
                }
            } finally {
                installBtn.removeAttribute('aria-disabled');
            }
        });
    }
}

async function flushLaunchFiles() {
    if (!window.__moodinfiniteBootReady || typeof window.loadFileFromObject !== 'function') {
        return;
    }
    while (pendingLaunchFiles.length > 0) {
        const entry = pendingLaunchFiles.shift();
        try {
            const file = entry && typeof entry.getFile === 'function' ? await entry.getFile() : entry;
            if (file) {
                await window.loadFileFromObject(file);
            }
        } catch (err) {
            console.error('Failed to open launched .mood file:', err);
        }
    }
}

function setupLaunchQueue() {
    if (!('launchQueue' in window) || typeof window.launchQueue.setConsumer !== 'function') {
        return;
    }
    window.launchQueue.setConsumer((launchParams) => {
        if (!launchParams || !Array.isArray(launchParams.files) || launchParams.files.length === 0) {
            return;
        }
        pendingLaunchFiles.push(...launchParams.files);
        if (window.__moodinfiniteBootReady) {
            flushLaunchFiles();
        } else if (!launchFlushScheduled) {
            launchFlushScheduled = true;
            window.addEventListener('moodinfinite:ready', () => {
                flushLaunchFiles();
            }, { once: true });
        }
    });
}

let _updateReloadBound = false;

export function showUpdateBanner(waitingWorker) {
    if (typeof document === 'undefined' || !document.body) return null;
    let banner = document.getElementById('pwa-update-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'pwa-update-banner';
        banner.className = 'pwa-update-banner';
        banner.dataset.pwaUpdateBanner = '1';
        banner.setAttribute('role', 'status');
        banner.setAttribute('aria-live', 'polite');

        const textSpan = document.createElement('span');
        textSpan.className = 'pwa-update-text';
        textSpan.textContent = 'A new version of Moodinfinite is ready.';

        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.id = 'pwa-update-apply-btn';
        applyBtn.className = 'pwa-update-apply-btn';
        applyBtn.dataset.action = 'apply-update';
        applyBtn.textContent = 'Update';

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.id = 'pwa-update-dismiss-btn';
        dismissBtn.className = 'pwa-update-dismiss-btn';
        dismissBtn.dataset.action = 'dismiss-update';
        dismissBtn.setAttribute('aria-label', 'Dismiss update');
        dismissBtn.innerHTML = '&times;';

        banner.append(textSpan, applyBtn, dismissBtn);
        document.body.appendChild(banner);
    }

    const applyBtn = banner.querySelector('#pwa-update-apply-btn');
    const dismissBtn = banner.querySelector('#pwa-update-dismiss-btn');
    if (applyBtn) {
        applyBtn.onclick = () => {
            if (waitingWorker && typeof waitingWorker.postMessage === 'function') {
                waitingWorker.postMessage({ type: 'SKIP_WAITING' });
            }
            banner.remove();
            if (
                typeof navigator !== 'undefined' &&
                'serviceWorker' in navigator &&
                navigator.serviceWorker.controller &&
                waitingWorker instanceof Object &&
                swRegistration &&
                waitingWorker === swRegistration.waiting &&
                !_updateReloadBound
            ) {
                _updateReloadBound = true;
                navigator.serviceWorker.addEventListener('controllerchange', () => {
                    window.location.reload();
                }, { once: true });
            }
        };
    }
    if (dismissBtn) {
        dismissBtn.onclick = () => banner.remove();
    }
    return banner;
}

window.__moodinfinitePWA = {
    isStandalone,
    hasDeferredPrompt: () => !!deferredInstallPrompt,
    getRegistration: () => swRegistration,
    showUpdateBanner,
};

registerServiceWorker();
setupInstallUI();
setupLaunchQueue();
