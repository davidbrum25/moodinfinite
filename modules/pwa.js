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

window.__moodinfinitePWA = {
    isStandalone,
    hasDeferredPrompt: () => !!deferredInstallPrompt,
    getRegistration: () => swRegistration,
};

registerServiceWorker();
setupInstallUI();
setupLaunchQueue();
