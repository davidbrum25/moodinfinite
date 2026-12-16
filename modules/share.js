const BOARD_TYPE_LABELS = {
    moodinfinite: 'Moodinfinite',
    storyflow: 'Moodflow',
    moodprompt: 'Moodprompt (Legacy)',
    moodgantt: 'Moodgantt',
    moodbundle: 'Proyecto',
};

const APPROVAL_LABELS = {
    pending: 'En revisión',
    changes_requested: 'Cambios pedidos',
    approved: 'Aprobado',
};

let _initialized = false;
let _viewerBooted = false;
let _viewerAttemptedShareId = null;
let _sharesCache = [];
let _sharesFetchedAt = 0;
let _sharesInFlight = null;
const _unauthorizedTokens = new Set();
let _currentViewerShare = null;
let _activeDialogShare = null;
let _activeDialogDriveFileId = null;
let _copyFeedbackTimer = null;
let _copyRepeatToggle = false;

const SHARE_API_REMOTE_ORIGIN = 'https://moodinfinite.pages.dev';
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
let _configuredPublicBaseUrl = '';

function getAppBaseUrl() {
    const current = new URL(window.location.href);
    let p = current.pathname || '/';
    if (p.endsWith('/index.html')) {
        p = p.slice(0, -'index.html'.length);
    } else if (!p.endsWith('/')) {
        p = `${p}/`;
    }
    return new URL(p, current.origin);
}

function isLocalDevHost() {
    return LOCAL_DEV_HOSTS.has((window.location.hostname || '').toLowerCase());
}

function setConfiguredPublicBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return;
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            let pathname = parsed.pathname || '/';
            if (!pathname.endsWith('/')) pathname = `${pathname}/`;
            _configuredPublicBaseUrl = new URL(pathname, parsed.origin).toString();
        }
    } catch (_) {}
}

function buildShareUrl(shareId) {
    const url = (!isLocalDevHost() && _configuredPublicBaseUrl)
        ? new URL(_configuredPublicBaseUrl)
        : getAppBaseUrl();
    url.searchParams.set('share', String(shareId || ''));
    return url.toString();
}

function resolveShareApiUrl(apiPath) {
    const cleanPath = String(apiPath || '').replace(/^\/+/, '');
    const baseUrl = getAppBaseUrl();
    const host = (window.location.hostname || '').toLowerCase();
    const isDirectPagesHost = host === 'moodinfinite.pages.dev' || host.endsWith('.moodinfinite.pages.dev');
    if (window.location.protocol === 'https:' && !isLocalDevHost() && !isDirectPagesHost && baseUrl.pathname !== '/') {
        return new URL(`/${cleanPath}`, SHARE_API_REMOTE_ORIGIN).toString();
    }
    return new URL(cleanPath, baseUrl).toString();
}

function getStoredUnlockToken(shareId) {
    try {
        return sessionStorage.getItem(`mood_share_token_${shareId}`) || '';
    } catch (_) {
        return '';
    }
}

function setStoredUnlockToken(shareId, token) {
    try {
        if (token) sessionStorage.setItem(`mood_share_token_${shareId}`, token);
        else sessionStorage.removeItem(`mood_share_token_${shareId}`);
    } catch (_) {}
}

function showDialogWithFallback(dialog) {
    if (!dialog) return;
    if (!dialog.dataset.closedByFallbackBound) {
        dialog.dataset.closedByFallbackBound = '1';
        if (!('closedBy' in HTMLDialogElement.prototype)) {
            dialog.addEventListener('click', (e) => {
                if (e.target === dialog) dialog.close();
            });
        }
    }
    if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
    } else {
        dialog.setAttribute('open', 'open');
    }
}

function closeDialogSafely(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
    } else {
        dialog.removeAttribute('open');
    }
}

function setFieldValidationError(input, errorEl, errorId, message) {
    if (!input || !errorEl) return;
    if (message) {
        input.classList.add('user-invalid-fallback');
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', errorId);
        errorEl.textContent = message;
        errorEl.hidden = false;
    } else {
        input.classList.remove('user-invalid-fallback');
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
        errorEl.textContent = '';
        errorEl.hidden = true;
    }
}

function clearEl(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
}

function formatShortDate(iso) {
    if (!iso) return '';
    try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    } catch (_) {
        return '';
    }
}

function createStatusBadgeEl(status, round) {
    const span = document.createElement('span');
    const cleanStatus = APPROVAL_LABELS[status] ? status : 'pending';
    span.className = `share-status-pill is-${cleanStatus}`;
    const label = APPROVAL_LABELS[cleanStatus];
    const roundText = round ? ` · Ronda ${round}` : '';
    span.textContent = `${label}${roundText}`;
    return span;
}

function getActiveProject() {
    const list = window.projects || [];
    const activeId = window.activeProjectId;
    return list.find((p) => p && p.id === activeId) || null;
}

async function getQuietAuthToken() {
    if (!window.CloudSync || typeof window.CloudSync.getAccessToken !== 'function') return null;
    try {
        return await window.CloudSync.getAccessToken(false);
    } catch (_) {
        return null;
    }
}

async function apiFetch(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.token) {
        headers.set('Authorization', `Bearer ${options.token}`);
    }
    if (options.unlockToken) {
        headers.set('X-Share-Token', options.unlockToken);
    }
    if (options.jsonBody !== undefined) {
        headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(resolveShareApiUrl(path), {
        method: options.method || 'GET',
        headers,
        body: options.jsonBody !== undefined ? JSON.stringify(options.jsonBody) : options.body,
        cache: 'no-store',
    });
    const contentType = res.headers.get('Content-Type') || '';
    let payload = null;
    if (contentType.includes('application/json')) {
        payload = await res.json().catch(() => null);
        if (payload && typeof payload.publicBaseUrl === 'string' && payload.publicBaseUrl) {
            setConfiguredPublicBaseUrl(payload.publicBaseUrl);
        }
    }
    return { res, payload };
}

function isShareActive(share) {
    return Boolean(share && share.active !== false && share.active !== 0);
}

async function fetchOwnerShares(token, { force = false } = {}) {
    if (!token) {
        _sharesCache = [];
        return [];
    }
    if (!force && _unauthorizedTokens.has(token)) {
        return _sharesCache;
    }
    if (!force && _sharesInFlight) return _sharesInFlight;
    if (!force && Date.now() - _sharesFetchedAt < 4000 && Array.isArray(_sharesCache)) {
        return _sharesCache;
    }
    _sharesInFlight = (async () => {
        try {
            const { res, payload } = await apiFetch('/api/share', { token });
            if (res.ok && payload && Array.isArray(payload.shares)) {
                _unauthorizedTokens.delete(token);
                _sharesCache = payload.shares.filter(isShareActive);
                _sharesFetchedAt = Date.now();
                return _sharesCache;
            }
            if (res.status === 401) {
                _sharesCache = [];
                if (_unauthorizedTokens.size > 16) _unauthorizedTokens.clear();
                _unauthorizedTokens.add(token);
            }
            return _sharesCache;
        } catch (_) {
            return _sharesCache;
        } finally {
            _sharesInFlight = null;
        }
    })();
    return _sharesInFlight;
}

function findShareByDriveId(driveFileId) {
    if (!driveFileId || !Array.isArray(_sharesCache)) return null;
    return _sharesCache.find((s) => isShareActive(s) && s.driveFileId === driveFileId) || null;
}

function renderDriveRevokeWarning(containerEl, driveFileId, boardTitle, errorDetail = '') {
    if (!containerEl) return;
    clearEl(containerEl);
    containerEl.className = 'share-live-feedback is-error';
    containerEl.setAttribute('role', 'alert');
    containerEl.hidden = false;

    const msg = document.createElement('p');
    msg.style.margin = '0 0 8px 0';
    const detailSuffix = errorDetail ? ` (${errorDetail})` : '';
    msg.textContent = `El enlace de "${boardTitle || 'Tablero'}" fue revocado en Moodinfinite, pero no se pudo quitar el permiso público en Google Drive${detailSuffix}. El archivo en Drive puede seguir siendo accesible con su enlace directo.`;

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'share-btn share-btn--secondary share-btn--sm';
    retryBtn.dataset.retryDriveRevoke = '1';
    retryBtn.textContent = 'Reintentar quitar permiso en Drive';
    retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = 'Quitando permiso en Drive...';
        try {
            if (!window.CloudSync?.revokeFilePublicReadable) {
                throw new Error('CloudSync no disponible.');
            }
            await window.CloudSync.revokeFilePublicReadable(driveFileId);
            clearEl(containerEl);
            containerEl.className = 'share-live-feedback is-success';
            containerEl.setAttribute('role', 'status');
            containerEl.textContent = `Permiso público eliminado en Google Drive para "${boardTitle || 'Tablero'}".`;
            window.showToast?.('Permiso público eliminado en Google Drive.', 'success');
        } catch (retryErr) {
            retryBtn.disabled = false;
            retryBtn.textContent = 'Reintentar quitar permiso en Drive';
            const errSuffix = retryErr?.message ? ` (${retryErr.message})` : '';
            msg.textContent = `Sigue sin poder quitarse el permiso público en Google Drive para "${boardTitle || 'Tablero'}"${errSuffix}. Reintentá o revisá el archivo directamente en Drive.`;
            window.showToast?.('No se pudo quitar el permiso público en Google Drive.', 'error');
        }
    });

    containerEl.append(msg, retryBtn);
}

function updateTopBarBadgeForProject(project) {
    const btn = document.getElementById('share-board-btn');
    if (!btn) return;
    if (window.__moodShareViewerMode) {
        btn.classList.remove('has-active-share', 'share-status-approved', 'share-status-changes', 'share-status-pending');
        return;
    }
    const fileId = project && project.data ? project.data._cloudFileId : null;
    const share = fileId ? findShareByDriveId(fileId) : null;
    btn.classList.toggle('has-active-share', Boolean(share));
    btn.classList.remove('share-status-approved', 'share-status-changes', 'share-status-pending');
    if (share && share.allowApproval) {
        if (share.approvalStatus === 'approved') btn.classList.add('share-status-approved');
        else if (share.approvalStatus === 'changes_requested') btn.classList.add('share-status-changes');
        else btn.classList.add('share-status-pending');
    }
    if (share) {
        const modeLabel = share.accessMode === 'copy' ? 'Ver y copiar' : 'Solo ver';
        const statusLabel = share.allowApproval ? ` · ${APPROVAL_LABELS[share.approvalStatus] || 'En revisión'}` : '';
        btn.title = `Compartido (${modeLabel}${statusLabel})`;
        btn.setAttribute('aria-label', `Compartir tablero (activo: ${modeLabel}${statusLabel})`);
    } else {
        const shareLabel = (typeof window !== 'undefined' && window.MoodI18n && typeof window.MoodI18n.t === 'function')
            ? window.MoodI18n.t('shareBoard')
            : 'Share Board';
        btn.title = shareLabel;
        btn.setAttribute('aria-label', shareLabel);
    }
}

async function refreshBadgeSilently() {
    if (window.__moodShareViewerMode) return;
    const activeProj = getActiveProject();
    const token = await getQuietAuthToken();
    if (!token) {
        _sharesCache = [];
        updateTopBarBadgeForProject(activeProj);
        return;
    }
    await fetchOwnerShares(token, { force: !_unauthorizedTokens.has(token) });
    updateTopBarBadgeForProject(getActiveProject());
}

function onActiveTabChanged(project) {
    if (window.__moodShareViewerMode) {
        if (_currentViewerShare) updateViewerBar(_currentViewerShare);
        return;
    }
    updateTopBarBadgeForProject(project || getActiveProject());
    void (async () => {
        const token = await getQuietAuthToken();
        if (!token) return;
        await fetchOwnerShares(token);
        updateTopBarBadgeForProject(getActiveProject());
    })();
}

async function copyShareLinkToClipboard() {
    const input = document.getElementById('share-link-url');
    const statusEl = document.getElementById('share-copy-status');
    const text = input ? input.value : '';
    if (!text) return;

    let copied = false;
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch (_) {
        copied = false;
    }
    if (!copied && input) {
        input.focus();
        input.select();
        try {
            copied = document.execCommand('copy');
        } catch (_) {
            copied = false;
        }
    }

    if (statusEl) {
        _copyRepeatToggle = !_copyRepeatToggle;
        const suffix = _copyRepeatToggle ? '\u00A0' : '';
        statusEl.textContent = (copied ? 'Copiado' : 'Seleccionado para copiar') + suffix;
        statusEl.classList.add('is-visible');
        clearTimeout(_copyFeedbackTimer);
        _copyFeedbackTimer = setTimeout(() => {
            statusEl.classList.remove('is-visible');
        }, 2000);
    }
}

function renderReviewsSection(container, share, reviews, onNewRound) {
    clearEl(container);
    if (!share) return;

    const headerRow = document.createElement('div');
    headerRow.className = 'share-reviews-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'share-reviews-title-group';
    const heading = document.createElement('h3');
    heading.className = 'share-section-title';
    heading.textContent = 'Revisiones del cliente (privado)';
    titleGroup.appendChild(heading);

    if (share.allowApproval) {
        titleGroup.appendChild(createStatusBadgeEl(share.approvalStatus, share.currentRound));
    }

    headerRow.appendChild(titleGroup);

    if (share.allowApproval && (reviews.length > 0 || share.approvalStatus !== 'pending')) {
        const newRoundBtn = document.createElement('button');
        newRoundBtn.type = 'button';
        newRoundBtn.id = 'share-new-round-btn';
        newRoundBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        newRoundBtn.textContent = 'Marcar nueva ronda';
        newRoundBtn.addEventListener('click', () => onNewRound(newRoundBtn));
        headerRow.appendChild(newRoundBtn);
    }

    container.appendChild(headerRow);

    if (!share.allowApproval) {
        const note = document.createElement('p');
        note.className = 'share-muted-note';
        note.textContent = 'La aprobación del cliente está desactivada para este enlace.';
        container.appendChild(note);
        return;
    }

    if (!Array.isArray(reviews) || reviews.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'share-muted-note';
        empty.textContent = `Todavía no hay revisiones en la Ronda ${share.currentRound || 1}.`;
        container.appendChild(empty);
        return;
    }

    const byRound = new Map();
    reviews.forEach((rev) => {
        const roundNum = Number(rev.roundNumber ?? rev.round) || 1;
        if (!byRound.has(roundNum)) byRound.set(roundNum, []);
        byRound.get(roundNum).push(rev);
    });

    const sortedRounds = Array.from(byRound.keys()).sort((a, b) => b - a);
    sortedRounds.forEach((roundNum) => {
        const groupEl = document.createElement('div');
        groupEl.className = 'share-round-group';

        const roundTitle = document.createElement('div');
        roundTitle.className = 'share-round-heading';
        roundTitle.textContent = roundNum === share.currentRound
            ? `Ronda ${roundNum} (actual)`
            : `Ronda ${roundNum}`;
        groupEl.appendChild(roundTitle);

        byRound.get(roundNum).forEach((rev) => {
            const card = document.createElement('div');
            card.className = 'share-review-item';

            const top = document.createElement('div');
            top.className = 'share-review-item-top';

            const who = document.createElement('strong');
            who.className = 'share-review-author';
            who.textContent = rev.reviewerName || 'Visitante';

            const badge = document.createElement('span');
            badge.className = `share-decision-badge ${rev.decision === 'approved' ? 'is-approved' : 'is-changes'}`;
            badge.textContent = rev.decision === 'approved' ? 'Aprobado' : 'Cambios pedidos';

            const when = document.createElement('span');
            when.className = 'share-review-date';
            when.textContent = formatShortDate(rev.createdAt);

            top.appendChild(who);
            const contactText = typeof rev.reviewerContact === 'string' ? rev.reviewerContact.trim() : '';
            if (contactText) {
                const contactEl = document.createElement('span');
                contactEl.className = 'share-review-contact share-muted-note';
                contactEl.textContent = contactText;
                top.appendChild(contactEl);
            }
            top.append(badge, when);
            card.appendChild(top);

            if (rev.comment) {
                const body = document.createElement('p');
                body.className = 'share-review-comment';
                body.textContent = rev.comment;
                card.appendChild(body);
            }
            groupEl.appendChild(card);
        });

        container.appendChild(groupEl);
    });
}

async function openShareDialog(explicitShare = null) {
    if (window.__moodShareViewerMode) return;
    const dialog = document.getElementById('share-board-dialog');
    const body = document.getElementById('share-board-body');
    if (!dialog || !body) return;

    const project = explicitShare ? null : getActiveProject();
    if (!explicitShare && !project) {
        window.showToast?.('No hay un tablero activo para compartir.', 'error');
        return;
    }

    clearEl(body);
    const loading = document.createElement('p');
    loading.className = 'share-muted-note';
    loading.textContent = 'Cargando estado de compartido...';
    body.appendChild(loading);
    showDialogWithFallback(dialog);

    const token = await getQuietAuthToken();
    if (!token) {
        clearEl(body);
        const box = document.createElement('div');
        box.className = 'share-signin-prompt';
        const p = document.createElement('p');
        p.textContent = 'Para generar un link compartido primero necesitás conectar tu Google Drive. Así el archivo .mood se guarda en tu nube y el link siempre refleja la última versión.';
        const signBtn = document.createElement('button');
        signBtn.type = 'button';
        signBtn.id = 'share-connect-drive-btn';
        signBtn.className = 'share-btn share-btn--primary';
        signBtn.textContent = 'Conectar Google Drive';
        signBtn.addEventListener('click', async () => {
            signBtn.disabled = true;
            const ok = await window.CloudSync?.signIn?.();
            if (ok) {
                await openShareDialog(explicitShare);
            } else {
                signBtn.disabled = false;
            }
        });
        box.append(p, signBtn);
        body.appendChild(box);
        return;
    }

    await fetchOwnerShares(token, { force: true });

    let existingShare = explicitShare;
    const driveFileId = explicitShare ? explicitShare.driveFileId : (project?.data?._cloudFileId || null);
    if (!existingShare && driveFileId) {
        existingShare = findShareByDriveId(driveFileId);
    }

    let reviews = [];
    if (existingShare && existingShare.id) {
        const revResp = await apiFetch(`/api/share/${encodeURIComponent(existingShare.id)}/reviews`, { token });
        if (revResp.res.ok && revResp.payload && Array.isArray(revResp.payload.reviews)) {
            reviews = revResp.payload.reviews;
        }
    }

    _activeDialogShare = existingShare || null;
    _activeDialogDriveFileId = driveFileId || null;

    renderShareDialogContent({
        dialog,
        body,
        project,
        share: existingShare,
        reviews,
        token,
    });
}

function renderShareDialogContent({ dialog, body, project, share, reviews, token }) {
    clearEl(body);
    const titleEl = document.getElementById('share-board-dialog-title');
    const boardTitle = share ? share.boardTitle : (project?.name || 'Tablero sin título');
    const boardType = share ? share.boardType : (project?.type || 'moodinfinite');
    if (titleEl) titleEl.textContent = `Compartir: ${boardTitle}`;

    const metaRow = document.createElement('div');
    metaRow.className = 'share-dialog-meta';
    const typePill = document.createElement('span');
    typePill.className = 'share-viewer-pill';
    typePill.textContent = BOARD_TYPE_LABELS[boardType] || boardType;
    metaRow.appendChild(typePill);

    const statePill = document.createElement('span');
    statePill.className = `share-viewer-pill ${share ? 'is-live' : ''}`;
    statePill.textContent = share ? 'Link activo' : 'Sin link activo';
    metaRow.appendChild(statePill);

    if (share && share.allowApproval) {
        metaRow.appendChild(createStatusBadgeEl(share.approvalStatus, share.currentRound));
    }
    body.appendChild(metaRow);

    const liveStatus = document.createElement('div');
    liveStatus.id = 'share-dialog-status';
    liveStatus.className = 'share-live-feedback';
    liveStatus.setAttribute('role', 'status');
    liveStatus.setAttribute('aria-live', 'polite');
    liveStatus.hidden = true;
    body.appendChild(liveStatus);

    const announceStatus = (msg, variant = false) => {
        const isError = variant === 'error' || variant === true;
        const isSuccess = variant === 'success';
        liveStatus.textContent = msg;
        liveStatus.classList.toggle('is-error', isError);
        liveStatus.classList.toggle('is-success', isSuccess);
        liveStatus.hidden = !msg;
    };

    if (share && share.id) {
        const linkSection = document.createElement('div');
        linkSection.className = 'share-link-box';

        const linkLabel = document.createElement('label');
        linkLabel.htmlFor = 'share-link-url';
        linkLabel.className = 'share-field-label';
        linkLabel.textContent = 'Enlace para compartir';

        const copyRow = document.createElement('div');
        copyRow.className = 'share-copy-row';

        const linkInput = document.createElement('input');
        linkInput.id = 'share-link-url';
        linkInput.type = 'text';
        linkInput.className = 'share-link-input';
        linkInput.readOnly = true;
        linkInput.value = buildShareUrl(share.id);

        const copyBtn = document.createElement('button');
        copyBtn.id = 'share-copy-link-btn';
        copyBtn.type = 'button';
        copyBtn.className = 'share-btn share-btn--secondary';
        copyBtn.setAttribute('command', '--copy');
        copyBtn.setAttribute('commandfor', 'share-link-url');
        copyBtn.textContent = 'Copiar link';

        if ('CommandEvent' in window && 'commandForElement' in HTMLButtonElement.prototype) {
            linkInput.addEventListener('command', (e) => {
                if (e.command === '--copy') void copyShareLinkToClipboard();
            });
        } else {
            copyBtn.addEventListener('click', () => void copyShareLinkToClipboard());
        }

        const copyStatus = document.createElement('span');
        copyStatus.id = 'share-copy-status';
        copyStatus.className = 'share-copy-status';
        copyStatus.setAttribute('role', 'status');
        copyStatus.setAttribute('aria-live', 'polite');

        copyRow.append(linkInput, copyBtn, copyStatus);

        const cacheRow = document.createElement('div');
        cacheRow.className = 'share-cache-row';
        const cacheHint = document.createElement('span');
        cacheHint.id = 'share-cache-hint';
        cacheHint.className = 'share-cache-hint';
        const ttlMinutes = Math.max(1, Math.round((Number(share.cacheTtlSeconds) || 600) / 60));
        cacheHint.textContent = `Caché del archivo: ${ttlMinutes} min. Resetealo para mostrar cambios recientes al instante.`;

        const resetCacheBtn = document.createElement('button');
        resetCacheBtn.id = 'share-reset-cache-btn';
        resetCacheBtn.type = 'button';
        resetCacheBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        resetCacheBtn.setAttribute('aria-describedby', 'share-cache-hint');
        resetCacheBtn.textContent = 'Resetear caché';
        resetCacheBtn.addEventListener('click', async () => {
            resetCacheBtn.disabled = true;
            resetCacheBtn.textContent = 'Reseteando...';
            announceStatus('');
            try {
                const shareSyncOpts = { optimizeForShare: Boolean(document.getElementById('share-optimize-media')?.checked) };
                if (project && typeof window.CloudSync?.ensureSyncedForShare === 'function') {
                    announceStatus('Sincronizando últimos cambios con Google Drive...');
                    await window.CloudSync.ensureSyncedForShare(project, shareSyncOpts);
                }
                announceStatus('Reseteando caché del enlace...');
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'PATCH',
                    token,
                    jsonBody: { action: 'reset_cache' },
                });
                if (!res.ok) {
                    throw new Error(payload?.error || 'No se pudo resetear el caché.');
                }
                if (payload?.share) {
                    _activeDialogShare = payload.share;
                    Object.assign(share, payload.share);
                }
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                announceStatus('Caché reseteado. Los clientes verán la última versión al abrir el link.', 'success');
                window.showToast?.('Caché reseteado. El link ya sirve la última versión.', 'success');
            } catch (err) {
                announceStatus(err?.message || 'No se pudo resetear el caché.', 'error');
            } finally {
                resetCacheBtn.textContent = 'Resetear caché';
                resetCacheBtn.disabled = false;
            }
        });
        cacheRow.append(cacheHint, resetCacheBtn);

        const previewActions = document.createElement('div');
        previewActions.className = 'share-link-subactions';
        const previewLink = document.createElement('a');
        previewLink.id = 'share-open-preview-link';
        previewLink.className = 'share-inline-link';
        previewLink.href = buildShareUrl(share.id);
        previewLink.target = '_blank';
        previewLink.rel = 'noopener noreferrer';
        previewLink.textContent = 'Abrir vista de revisión en pestaña nueva';
        previewActions.appendChild(previewLink);

        linkSection.append(linkLabel, copyRow, cacheRow, previewActions);
        body.appendChild(linkSection);
    }

    const form = document.createElement('form');
    form.id = 'share-config-form';
    form.className = 'share-form';
    form.noValidate = true;

    const modeField = document.createElement('fieldset');
    modeField.className = 'share-fieldset';
    const modeLegend = document.createElement('legend');
    modeLegend.className = 'share-field-label';
    modeLegend.textContent = 'Permisos del enlace';
    modeField.appendChild(modeLegend);

    const buildModeOption = (value, titleText, descText, checked) => {
        const lbl = document.createElement('label');
        lbl.className = 'share-radio-card';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'accessMode';
        radio.value = value;
        radio.checked = checked;
        const copyWrap = document.createElement('span');
        copyWrap.className = 'share-radio-copy';
        const strong = document.createElement('strong');
        strong.textContent = titleText;
        const small = document.createElement('small');
        small.textContent = descText;
        copyWrap.append(strong, small);
        lbl.append(radio, copyWrap);
        return lbl;
    };

    const currentMode = share ? share.accessMode : 'view';
    modeField.append(
        buildModeOption(
            'view',
            'Solo ver',
            'Pueden navegar, reproducir video/animatic, copiar colores/prompts y exportar PNG/PDF. No pueden editar ni bajar .mood.',
            currentMode !== 'copy',
        ),
        buildModeOption(
            'copy',
            'Ver y permitir copia',
            'Igual vista protegida, con el botón "Hacer copia editable" para clonar una copia independiente en su navegador.',
            currentMode === 'copy',
        ),
    );
    form.appendChild(modeField);

    const approvalLabel = document.createElement('label');
    approvalLabel.className = 'share-checkbox-row';
    const approvalCb = document.createElement('input');
    approvalCb.type = 'checkbox';
    approvalCb.id = 'share-allow-approval';
    approvalCb.checked = share ? Boolean(share.allowApproval) : true;
    const approvalText = document.createElement('span');
    approvalText.textContent = 'Permitir aprobación y comentarios de revisión del cliente';
    approvalLabel.append(approvalCb, approvalText);
    form.appendChild(approvalLabel);

    const optimizeLabel = document.createElement('label');
    optimizeLabel.className = 'share-checkbox-row share-checkbox-row--subtle';
    const optimizeCb = document.createElement('input');
    optimizeCb.type = 'checkbox';
    optimizeCb.id = 'share-optimize-media';
    optimizeCb.checked = false;
    const optimizeText = document.createElement('span');
    optimizeText.textContent = 'Optimizar imágenes al compartir (WebP máx. 2048px)';
    optimizeLabel.append(optimizeCb, optimizeText);
    form.appendChild(optimizeLabel);

    const pinGroup = document.createElement('div');
    pinGroup.className = 'share-field';
    const pinLabel = document.createElement('label');
    pinLabel.htmlFor = 'share-config-pin';
    pinLabel.className = 'share-field-label';
    pinLabel.textContent = share && share.hasPasscode ? 'PIN / Clave (activo)' : 'PIN / Clave opcional';

    const pinInput = document.createElement('input');
    pinInput.id = 'share-config-pin';
    pinInput.type = 'password';
    pinInput.className = 'share-text-input';
    pinInput.autocomplete = 'new-password';
    pinInput.maxLength = 64;
    pinInput.placeholder = share && share.hasPasscode
        ? 'Dejar vacío para mantener el PIN actual'
        : 'Opcional (4 a 64 caracteres)';

    const pinErr = document.createElement('span');
    pinErr.id = 'share-config-pin-error';
    pinErr.className = 'share-field-error';
    pinErr.hidden = true;

    pinGroup.append(pinLabel, pinInput, pinErr);

    let clearPinCb = null;
    if (share && share.hasPasscode) {
        const clearLabel = document.createElement('label');
        clearLabel.className = 'share-checkbox-row share-checkbox-row--subtle';
        clearPinCb = document.createElement('input');
        clearPinCb.type = 'checkbox';
        clearPinCb.id = 'share-clear-pin';
        const clearSpan = document.createElement('span');
        clearSpan.textContent = 'Quitar PIN actual y dejar el enlace sin clave';
        clearLabel.append(clearPinCb, clearSpan);
        clearPinCb.addEventListener('change', () => {
            pinInput.disabled = clearPinCb.checked;
            if (clearPinCb.checked) {
                pinInput.value = '';
                setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', '');
            }
        });
        pinGroup.appendChild(clearLabel);
    }

    pinInput.addEventListener('blur', () => {
        const val = pinInput.value.trim();
        if (val && (val.length < 4 || val.length > 64)) {
            setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', 'El PIN debe tener entre 4 y 64 caracteres.');
        } else {
            setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', '');
        }
    });
    pinInput.addEventListener('input', () => {
        const val = pinInput.value.trim();
        if (!val || (val.length >= 4 && val.length <= 64)) {
            setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', '');
        }
    });

    form.appendChild(pinGroup);

    const footerActions = document.createElement('div');
    footerActions.className = 'share-dialog-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.id = 'share-save-btn';
    saveBtn.className = 'share-btn share-btn--primary';
    saveBtn.textContent = share ? 'Guardar cambios' : 'Crear link compartido';
    footerActions.appendChild(saveBtn);

    if (share && share.id) {
        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.id = 'share-revoke-btn';
        revokeBtn.className = 'share-btn share-btn--danger';
        revokeBtn.textContent = 'Revocar link';
        revokeBtn.addEventListener('click', async () => {
            revokeBtn.disabled = true;
            saveBtn.disabled = true;
            announceStatus('Revocando enlace...');
            try {
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'DELETE',
                    token,
                });
                if (!res.ok) {
                    throw new Error(payload?.error || 'No se pudo revocar el link.');
                }
                let driveRevokeFailed = false;
                let driveRevokeError = '';
                if (share.driveFileId && window.CloudSync?.revokeFilePublicReadable) {
                    try {
                        await window.CloudSync.revokeFilePublicReadable(share.driveFileId);
                    } catch (driveErr) {
                        driveRevokeFailed = true;
                        driveRevokeError = driveErr?.message || '';
                    }
                }
                _sharesCache = _sharesCache.filter((item) => item.id !== share.id);
                updateTopBarBadgeForProject(getActiveProject());
                if (driveRevokeFailed) {
                    window.showToast?.(
                        'Link revocado en Moodinfinite, pero no se pudo quitar el permiso público en Google Drive.',
                        'error'
                    );
                    if (project) {
                        renderShareDialogContent({
                            dialog,
                            body,
                            project,
                            share: null,
                            reviews: [],
                            token,
                        });
                        const nextStatus = document.getElementById('share-dialog-status');
                        renderDriveRevokeWarning(nextStatus, share.driveFileId, boardTitle, driveRevokeError);
                    } else {
                        renderDriveRevokeWarning(liveStatus, share.driveFileId, boardTitle, driveRevokeError);
                        revokeBtn.disabled = true;
                        saveBtn.disabled = true;
                    }
                } else {
                    window.showToast?.('Link revocado.', 'info');
                    if (project) {
                        renderShareDialogContent({
                            dialog,
                            body,
                            project,
                            share: null,
                            reviews: [],
                            token,
                        });
                    } else {
                        closeDialogSafely(dialog);
                    }
                }
            } catch (err) {
                announceStatus(err.message || 'Error al revocar el enlace.', true);
                revokeBtn.disabled = false;
                saveBtn.disabled = false;
            }
        });
        footerActions.appendChild(revokeBtn);
    }

    form.appendChild(footerActions);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        announceStatus('');
        const modeVal = form.querySelector('input[name="accessMode"]:checked')?.value === 'copy' ? 'copy' : 'view';
        const allowApprovalVal = approvalCb.checked;
        const rawPin = pinInput.value.trim();

        let passcodePayload;
        if (clearPinCb && clearPinCb.checked) {
            passcodePayload = null;
        } else if (rawPin.length > 0) {
            if (rawPin.length < 4 || rawPin.length > 64) {
                setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', 'El PIN debe tener entre 4 y 64 caracteres.');
                announceStatus('Revisá el largo del PIN antes de guardar.', true);
                pinInput.focus();
                return;
            }
            passcodePayload = rawPin;
        }

        saveBtn.disabled = true;
        try {
            if (share && share.id) {
                announceStatus('Guardando configuración...');
                const bodyPayload = {
                    boardTitle: project ? (project.name || share.boardTitle) : share.boardTitle,
                    boardType: project ? (project.type || share.boardType) : share.boardType,
                    accessMode: modeVal,
                    allowApproval: allowApprovalVal,
                };
                if (passcodePayload !== undefined) bodyPayload.passcode = passcodePayload;
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'PATCH',
                    token,
                    jsonBody: bodyPayload,
                });
                if (!res.ok) throw new Error(payload?.error || 'Error al guardar cambios.');
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                window.showToast?.('Configuración actualizada.', 'success');
                renderShareDialogContent({
                    dialog,
                    body,
                    project,
                    share: payload.share,
                    reviews: payload.reviews || reviews,
                    token,
                });
            } else {
                const shareSyncOpts = { optimizeForShare: Boolean(optimizeCb && optimizeCb.checked) };
                announceStatus('Sincronizando tablero en Google Drive...');
                const syncInfo = project?.isProjectBundle
                    ? await window.CloudSync.ensureBundleSyncedForShare(project.groupId, shareSyncOpts)
                    : await window.CloudSync.ensureSyncedForShare(project, shareSyncOpts);
                await window.CloudSync.setFilePublicReadable(syncInfo.fileId);
                announceStatus('Generando enlace...');
                const postBody = {
                    driveFileId: syncInfo.fileId,
                    boardTitle: project.name || syncInfo.name || 'Moodboard',
                    boardType: project.type || syncInfo.type || 'moodinfinite',
                    accessMode: modeVal,
                    allowApproval: allowApprovalVal,
                };
                if (passcodePayload !== undefined) postBody.passcode = passcodePayload;
                const { res, payload } = await apiFetch('/api/share', {
                    method: 'POST',
                    token,
                    jsonBody: postBody,
                });
                if (!res.ok) throw new Error(payload?.error || 'No se pudo crear el link.');
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                window.MoodMetrics?.track?.('share_create', { boardType: postBody.boardType });
                window.showToast?.('Link compartido listo.', 'success');
                renderShareDialogContent({
                    dialog,
                    body,
                    project,
                    share: payload.share,
                    reviews: payload.reviews || [],
                    token,
                });
            }
        } catch (err) {
            announceStatus(err.message || 'No se pudo completar la operación.', true);
            saveBtn.disabled = false;
        }
    });

    body.appendChild(form);

    if (share && share.id) {
        const reviewsContainer = document.createElement('div');
        reviewsContainer.id = 'share-reviews-section';
        reviewsContainer.className = 'share-reviews-section';
        renderReviewsSection(reviewsContainer, share, reviews, async (btn) => {
            btn.disabled = true;
            const shareSyncOpts = { optimizeForShare: Boolean(optimizeCb && optimizeCb.checked) };
            try {
                if (share.boardType === 'moodbundle' && typeof window.CloudSync?.ensureBundleSyncedForShare === 'function') {
                    const targetGroup = project?.isProjectBundle
                        ? { id: project.groupId }
                        : (window.projectGroups || []).find((g) => g && g._cloudBundleFileId === share.driveFileId);
                    if (targetGroup) {
                        announceStatus('Sincronizando paquete .moodbundle con Google Drive...');
                        await window.CloudSync.ensureBundleSyncedForShare(targetGroup.id, shareSyncOpts);
                    }
                } else {
                    const targetProject = project
                        || (share.driveFileId
                            ? (window.projects || []).find((p) => p && p.data && p.data._cloudFileId === share.driveFileId)
                            : null);
                    if (targetProject && typeof window.CloudSync?.ensureSyncedForShare === 'function') {
                        announceStatus('Sincronizando últimos cambios con Google Drive...');
                        await window.CloudSync.ensureSyncedForShare(targetProject, shareSyncOpts);
                    }
                }
                announceStatus('Abriendo nueva ronda de revisión...');
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'PATCH',
                    token,
                    jsonBody: { action: 'new_round' },
                });
                if (!res.ok) throw new Error(payload?.error || 'Error al abrir nueva ronda.');
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                renderShareDialogContent({
                    dialog,
                    body,
                    project,
                    share: payload.share,
                    reviews: payload.reviews || reviews,
                    token,
                });
            } catch (err) {
                announceStatus(err.message || 'No se pudo iniciar una nueva ronda.', true);
                btn.disabled = false;
            }
        });
        body.appendChild(reviewsContainer);
    }
}

async function openSharesManager() {
    if (window.__moodShareViewerMode) return;
    const dialog = document.getElementById('share-manager-dialog');
    const listEl = document.getElementById('share-manager-list');
    const statusEl = document.getElementById('share-manager-status');
    if (!dialog || !listEl) return;

    clearEl(listEl);
    if (statusEl) {
        statusEl.textContent = '';
        statusEl.hidden = true;
    }
    const loading = document.createElement('p');
    loading.className = 'share-muted-note';
    loading.textContent = 'Cargando links compartidos...';
    listEl.appendChild(loading);
    showDialogWithFallback(dialog);

    const token = await getQuietAuthToken();
    if (!token) {
        clearEl(listEl);
        const prompt = document.createElement('div');
        prompt.className = 'share-signin-prompt';
        const p = document.createElement('p');
        p.textContent = 'Conectá Google Drive para ver y administrar tus links compartidos.';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'share-btn share-btn--primary';
        btn.textContent = 'Conectar Google Drive';
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            const ok = await window.CloudSync?.signIn?.();
            if (ok) await openSharesManager();
            else btn.disabled = false;
        });
        prompt.append(p, btn);
        listEl.appendChild(prompt);
        return;
    }

    const shares = await fetchOwnerShares(token, { force: true });
    renderSharesManagerList(dialog, listEl, statusEl, shares, token);
}

function renderSharesManagerList(dialog, listEl, statusEl, shares, token) {
    clearEl(listEl);
    const activeShares = Array.isArray(shares) ? shares.filter(isShareActive) : [];
    if (activeShares.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'share-muted-note';
        empty.textContent = 'Todavía no tenés tableros compartidos activos.';
        listEl.appendChild(empty);
        return;
    }

    activeShares.forEach((share) => {
        const row = document.createElement('div');
        row.className = 'share-manager-row';
        row.dataset.shareId = share.id;

        const info = document.createElement('div');
        info.className = 'share-manager-info';

        const titleLine = document.createElement('div');
        titleLine.className = 'share-manager-title-line';
        const title = document.createElement('strong');
        title.textContent = share.boardTitle || 'Tablero';
        const typePill = document.createElement('span');
        typePill.className = 'share-viewer-pill';
        typePill.textContent = BOARD_TYPE_LABELS[share.boardType] || share.boardType;
        const modePill = document.createElement('span');
        modePill.className = 'share-viewer-pill';
        modePill.textContent = share.accessMode === 'copy' ? 'Ver y copiar' : 'Solo ver';
        titleLine.append(title, typePill, modePill);

        if (share.hasPasscode) {
            const pinPill = document.createElement('span');
            pinPill.className = 'share-viewer-pill';
            pinPill.textContent = 'PIN';
            titleLine.appendChild(pinPill);
        }

        const subLine = document.createElement('div');
        subLine.className = 'share-manager-subline';
        if (share.allowApproval) {
            subLine.appendChild(createStatusBadgeEl(share.approvalStatus, share.currentRound));
        }
        const countSpan = document.createElement('span');
        countSpan.className = 'share-review-count';
        const countNum = Number(share.reviewCount) || 0;
        countSpan.textContent = countNum === 1 ? '1 revisión' : `${countNum} revisiones`;
        subLine.appendChild(countSpan);

        info.append(titleLine, subLine);

        const actions = document.createElement('div');
        actions.className = 'share-manager-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        copyBtn.textContent = 'Copiar';
        copyBtn.addEventListener('click', async () => {
            try {
                await navigator.clipboard?.writeText(buildShareUrl(share.id));
            } catch (_) {}
            if (statusEl) {
                statusEl.textContent = `Link de "${share.boardTitle}" copiado.`;
                statusEl.hidden = false;
            }
            window.showToast?.('Link copiado.', 'success');
        });

        const manageBtn = document.createElement('button');
        manageBtn.type = 'button';
        manageBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        manageBtn.textContent = 'Administrar';
        manageBtn.addEventListener('click', () => {
            closeDialogSafely(dialog);
            void openShareDialog(share);
        });

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'share-btn share-btn--danger share-btn--sm';
        revokeBtn.textContent = 'Revocar';
        revokeBtn.addEventListener('click', async () => {
            revokeBtn.disabled = true;
            const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                method: 'DELETE',
                token,
            });
            if (!res.ok) {
                if (statusEl) {
                    statusEl.textContent = payload?.error || 'Error al revocar.';
                    statusEl.hidden = false;
                }
                revokeBtn.disabled = false;
                return;
            }
            let driveRevokeFailed = false;
            let driveRevokeError = '';
            if (share.driveFileId && window.CloudSync?.revokeFilePublicReadable) {
                try {
                    await window.CloudSync.revokeFilePublicReadable(share.driveFileId);
                } catch (driveErr) {
                    driveRevokeFailed = true;
                    driveRevokeError = driveErr?.message || '';
                }
            }
            const refreshed = await fetchOwnerShares(token, { force: true });
            updateTopBarBadgeForProject(getActiveProject());
            renderSharesManagerList(dialog, listEl, statusEl, refreshed, token);
            if (driveRevokeFailed) {
                window.showToast?.(
                    'Link revocado en Moodinfinite, pero no se pudo quitar el permiso público en Google Drive.',
                    'error'
                );
                if (statusEl) {
                    renderDriveRevokeWarning(statusEl, share.driveFileId, share.boardTitle || 'Tablero', driveRevokeError);
                }
            } else if (statusEl) {
                clearEl(statusEl);
                statusEl.className = 'share-live-feedback is-success';
                statusEl.setAttribute('role', 'status');
                statusEl.textContent = `Link de "${share.boardTitle}" revocado.`;
                statusEl.hidden = false;
            }
        });

        actions.append(copyBtn, manageBtn, revokeBtn);
        row.append(info, actions);
        listEl.appendChild(row);
    });
}

function renderViewerGateCard(titleText, descText, extraEl = null) {
    const gate = document.getElementById('share-viewer-gate');
    if (!gate) return;
    clearEl(gate);
    gate.hidden = false;

    const card = document.createElement('div');
    card.className = 'share-gate-card';

    const brand = document.createElement('div');
    brand.className = 'share-gate-brand';
    brand.textContent = 'Moodinfinite';

    const title = document.createElement('h1');
    title.className = 'share-gate-title';
    title.textContent = titleText;

    const desc = document.createElement('p');
    desc.className = 'share-gate-desc';
    desc.textContent = descText;

    card.append(brand, title, desc);
    if (extraEl) card.appendChild(extraEl);
    gate.appendChild(card);
}

function showRevokedOrMissingGate(message = 'Este link compartible ya no está disponible o fue revocado por su autor.') {
    const link = document.createElement('a');
    link.href = getAppBaseUrl().toString();
    link.className = 'share-btn share-btn--secondary';
    link.textContent = 'Ir a Moodinfinite';
    renderViewerGateCard('Link no disponible', message, link);
}

function showPasscodeGate(shareId, boardTitle) {
    const form = document.createElement('form');
    form.id = 'share-pin-form';
    form.className = 'share-pin-form';
    form.noValidate = true;

    const label = document.createElement('label');
    label.htmlFor = 'share-pin-input';
    label.className = 'share-field-label';
    label.textContent = 'PIN de acceso';

    const input = document.createElement('input');
    input.id = 'share-pin-input';
    input.type = 'password';
    input.className = 'share-text-input';
    input.style.userSelect = 'text';
    input.placeholder = 'Ingresá el PIN compartido';
    input.required = true;
    input.minLength = 4;
    input.maxLength = 64;
    input.autocomplete = 'current-password';

    const errorEl = document.createElement('span');
    errorEl.id = 'share-pin-error';
    errorEl.className = 'share-field-error';
    errorEl.hidden = true;

    const liveStatus = document.createElement('div');
    liveStatus.id = 'share-pin-status';
    liveStatus.className = 'share-live-feedback';
    liveStatus.setAttribute('role', 'status');
    liveStatus.setAttribute('aria-live', 'polite');
    liveStatus.hidden = true;

    const submitBtn = document.createElement('button');
    submitBtn.id = 'share-pin-submit-btn';
    submitBtn.type = 'submit';
    submitBtn.className = 'share-btn share-btn--primary';
    submitBtn.textContent = 'Desbloquear tablero';

    let selectAllOnNextClick = false;
    input.addEventListener('mousedown', (ev) => {
        if (selectAllOnNextClick || ev.detail >= 3) {
            ev.preventDefault();
            selectAllOnNextClick = false;
            input.focus();
            input.select();
        }
    });
    input.addEventListener('click', (ev) => {
        if (ev.detail >= 2 || selectAllOnNextClick) {
            selectAllOnNextClick = false;
            input.select();
        }
    });
    input.addEventListener('keydown', () => {
        selectAllOnNextClick = false;
    });
    input.addEventListener('input', () => {
        if (input.value.trim().length > 0) {
            setFieldValidationError(input, errorEl, 'share-pin-error', '');
        }
    });

    form.append(label, input, errorEl, liveStatus, submitBtn);

    renderViewerGateCard(
        boardTitle ? `Tablero protegido: ${boardTitle}` : 'Tablero protegido con PIN',
        'El autor protegió este enlace. Ingresá el PIN para verlo.',
        form,
    );
    setTimeout(() => input.focus(), 20);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const passcode = input.value.trim();
        if (!passcode) {
            setFieldValidationError(input, errorEl, 'share-pin-error', 'Ingresá el PIN para continuar.');
            input.focus();
            return;
        }
        submitBtn.disabled = true;
        liveStatus.textContent = 'Verificando...';
        liveStatus.hidden = false;

        try {
            const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(shareId)}/unlock`, {
                method: 'POST',
                jsonBody: { passcode },
            });
            if (res.status === 429) {
                const msg = 'Demasiados intentos fallidos. Esperá unos minutos e intentá de nuevo.';
                setFieldValidationError(input, errorEl, 'share-pin-error', msg);
                liveStatus.textContent = msg;
                submitBtn.disabled = false;
                return;
            }
            if (!res.ok || !payload?.unlockToken) {
                const msg = payload?.error || 'PIN incorrecto.';
                setFieldValidationError(input, errorEl, 'share-pin-error', msg);
                liveStatus.textContent = msg;
                selectAllOnNextClick = true;
                input.select();
                input.focus();
                submitBtn.disabled = false;
                return;
            }
            setStoredUnlockToken(shareId, payload.unlockToken);
            _viewerBooted = false;
            await bootViewer(shareId, { retry: true });
        } catch (err) {
            const msg = err.message || 'Error de conexión al verificar el PIN.';
            setFieldValidationError(input, errorEl, 'share-pin-error', msg);
            liveStatus.textContent = msg;
            submitBtn.disabled = false;
        }
    });
}

function updateViewerBar(share) {
    const bar = document.getElementById('share-viewer-bar');
    if (!bar || !share) return;

    const titleEl = document.getElementById('share-viewer-title');
    const typePill = document.getElementById('share-viewer-type-pill');
    const modePill = document.getElementById('share-viewer-mode-pill');
    const statusPill = document.getElementById('share-viewer-status-pill');
    const fitBtn = document.getElementById('share-viewer-fit-btn');
    const reviewBtn = document.getElementById('share-viewer-review-btn');
    const cloneBtn = document.getElementById('share-viewer-clone-btn');

    if (titleEl) titleEl.textContent = share.boardTitle || 'Tablero compartido';
    if (typePill) typePill.textContent = BOARD_TYPE_LABELS[share.boardType] || share.boardType || 'Board';
    if (modePill) {
        modePill.textContent = share.accessMode === 'copy'
            ? 'Solo ver · Copia habilitada'
            : 'Solo ver';
    }

    if (statusPill) {
        if (share.allowApproval) {
            statusPill.hidden = false;
            const st = APPROVAL_LABELS[share.approvalStatus] ? share.approvalStatus : 'pending';
            statusPill.className = `share-status-pill is-${st}`;
            statusPill.textContent = `${APPROVAL_LABELS[st]} · Ronda ${share.currentRound || 1}`;
        } else {
            statusPill.hidden = true;
        }
    }

    const activeProj = getActiveProject();
    const effectiveBoardType = (activeProj && activeProj.type) ? activeProj.type : share.boardType;
    const isLegacyMoodprompt = effectiveBoardType === 'moodprompt';

    if (fitBtn) {
        fitBtn.hidden = effectiveBoardType !== 'moodinfinite';
    }
    const presentBtn = document.getElementById('share-viewer-present-btn');
    if (presentBtn) {
        presentBtn.hidden = effectiveBoardType !== 'moodinfinite';
    }
    const laserBtn = document.getElementById('share-viewer-laser-btn');
    if (laserBtn) {
        laserBtn.hidden = effectiveBoardType !== 'moodinfinite';
        const isLaserActive = window.getCurrentTool?.() === 'laser';
        laserBtn.classList.toggle('active', isLaserActive);
        laserBtn.setAttribute('aria-pressed', isLaserActive ? 'true' : 'false');
    }
    const bookmarksViewerBtn = document.getElementById('share-viewer-bookmarks-btn');
    if (bookmarksViewerBtn) {
        bookmarksViewerBtn.hidden = effectiveBoardType !== 'moodinfinite';
    }
    const commentPinBtn = document.getElementById('share-viewer-comment-pin-btn');
    if (commentPinBtn) {
        commentPinBtn.hidden = effectiveBoardType !== 'moodinfinite';
        const isCommentActive = window.getCurrentTool?.() === 'shareComment';
        commentPinBtn.classList.toggle('active', isCommentActive);
        commentPinBtn.setAttribute('aria-pressed', isCommentActive ? 'true' : 'false');
    }

    const exportBtn = document.getElementById('share-viewer-png-btn');
    if (exportBtn) {
        if (isLegacyMoodprompt) {
            exportBtn.hidden = true;
        } else {
            exportBtn.hidden = false;
            const isStoryflow = effectiveBoardType === 'storyflow';
            const exportIcon = exportBtn.querySelector('iconify-icon');
            const exportLabel = exportBtn.querySelector('span');
            if (isStoryflow) {
                if (exportIcon) exportIcon.setAttribute('icon', 'lucide:file-text');
                if (exportLabel) exportLabel.textContent = 'PDF';
                exportBtn.title = 'Exportar PDF';
                exportBtn.setAttribute('aria-label', 'Exportar PDF');
            } else {
                if (exportIcon) exportIcon.setAttribute('icon', 'lucide:image-down');
                if (exportLabel) exportLabel.textContent = 'PNG';
                exportBtn.title = 'Exportar PNG';
                exportBtn.setAttribute('aria-label', 'Exportar PNG');
            }
        }
    }

    const printBtn = document.getElementById('share-viewer-print-btn');
    if (printBtn) {
        printBtn.hidden = false;
    }

    if (reviewBtn) reviewBtn.hidden = !share.allowApproval;
    if (cloneBtn) cloneBtn.hidden = share.accessMode !== 'copy';

    const bundleTabsEl = document.getElementById('share-viewer-bundle-tabs');
    if (bundleTabsEl) {
        const allBoards = Array.isArray(window.projects) ? window.projects : [];
        const isMultiBundle = share.boardType === 'moodbundle' || allBoards.length > 1;
        if (isMultiBundle && allBoards.length > 0) {
            bundleTabsEl.hidden = false;
            bundleTabsEl.replaceChildren();
            allBoards.forEach((b) => {
                if (!b) return;
                const tabBtn = document.createElement('div');
                tabBtn.setAttribute('role', 'tab');
                tabBtn.tabIndex = 0;
                tabBtn.className = 'share-bundle-tab';
                const isActive = String(b.id) === String(window.activeProjectId);
                if (isActive) tabBtn.classList.add('active');
                tabBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
                tabBtn.dataset.boardId = String(b.id);
                tabBtn.dataset.boardType = String(b.type || 'moodinfinite');
                tabBtn.textContent = b.name || BOARD_TYPE_LABELS[b.type] || b.type || 'Tablero';
                const activateBundleTab = () => {
                    if (typeof window.switchTab === 'function') {
                        window.switchTab(b.id, { force: true });
                        updateViewerBar(_currentViewerShare);
                    }
                };
                tabBtn.addEventListener('click', activateBundleTab);
                tabBtn.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault();
                        activateBundleTab();
                    }
                });
                bundleTabsEl.appendChild(tabBtn);
            });
        } else {
            bundleTabsEl.hidden = true;
            bundleTabsEl.replaceChildren();
        }
    }

    bar.hidden = false;
}

function showRetryableViewerError(shareId, message) {
    const actions = document.createElement('div');
    actions.className = 'share-dialog-actions';
    actions.style.justifyContent = 'center';

    const retryBtn = document.createElement('button');
    retryBtn.id = 'share-viewer-retry-btn';
    retryBtn.type = 'button';
    retryBtn.className = 'share-btn share-btn--primary';
    retryBtn.textContent = 'Reintentar';
    retryBtn.addEventListener('click', () => {
        _viewerBooted = false;
        void bootViewer(shareId, { retry: true });
    });

    const homeLink = document.createElement('a');
    homeLink.href = getAppBaseUrl().toString();
    homeLink.className = 'share-btn share-btn--secondary';
    homeLink.textContent = 'Ir a Moodinfinite';

    actions.append(retryBtn, homeLink);
    renderViewerGateCard('Error al cargar el tablero', message, actions);
}

async function bootViewer(shareId, opts = {}) {
    if (!shareId) return;
    if (!opts.retry && (_viewerBooted || _viewerAttemptedShareId === shareId)) return;
    _viewerAttemptedShareId = shareId;
    _viewerBooted = true;

    try {
        renderViewerGateCard('Cargando tablero compartido...', 'Obteniendo el archivo desde Google Drive.');

        const unlockToken = getStoredUnlockToken(shareId);
        const metaResp = await apiFetch(`/api/share/${encodeURIComponent(shareId)}`, {
            unlockToken,
        });

        if (metaResp.res.status === 404) {
            showRevokedOrMissingGate();
            return;
        }
        if (!metaResp.res.ok || !metaResp.payload?.share) {
            _viewerBooted = false;
            showRetryableViewerError(
                shareId,
                metaResp.payload?.error || `No pudimos obtener la información del enlace compartido (HTTP ${metaResp.res.status}).`
            );
            return;
        }

        const share = metaResp.payload.share;
        _currentViewerShare = share;

        if (share.hasPasscode && !share.unlocked) {
            showPasscodeGate(share.id, share.boardTitle);
            return;
        }

        const fileHeaders = new Headers();
        if (unlockToken) fileHeaders.set('X-Share-Token', unlockToken);
        const fileRes = await fetch(resolveShareApiUrl(`/api/share/${encodeURIComponent(share.id)}/file`), {
            headers: fileHeaders,
            cache: 'no-store',
        });

        if (fileRes.status === 401) {
            setStoredUnlockToken(share.id, '');
            showPasscodeGate(share.id, share.boardTitle);
            return;
        }
        if (fileRes.status === 404) {
            showRevokedOrMissingGate();
            return;
        }
        if (!fileRes.ok) {
            _viewerBooted = false;
            showRetryableViewerError(
                shareId,
                `No pudimos descargar el archivo del tablero desde Google Drive (HTTP ${fileRes.status}).`
            );
            return;
        }

        const blob = await fileRes.blob();
        if (typeof window.loadSharedProjectFromBlob !== 'function') {
            _viewerBooted = false;
            showRetryableViewerError(shareId, 'Error al inicializar el visor de tableros.');
            return;
        }

        await window.loadSharedProjectFromBlob(blob, share);
        window.MoodMetrics?.track?.('board_view', { boardType: share?.boardType, projectId: share?.id });

        const gate = document.getElementById('share-viewer-gate');
        if (gate) gate.hidden = true;

        updateViewerBar(share);
        window.MoodProductivity?.refreshShareComments?.();
    } catch (err) {
        _viewerBooted = false;
        console.error('[MoodShare] bootViewer failed:', err);
        const detail = err?.message ? ` (${err.message})` : '';
        showRetryableViewerError(
            shareId,
            `No se pudo cargar el tablero compartido${detail}. Revisá tu conexión e intentá nuevamente.`
        );
    }
}

function openClientReviewDialog() {
    const share = _currentViewerShare;
    const dialog = document.getElementById('share-review-dialog');
    const form = document.getElementById('share-review-form');
    const meta = document.getElementById('share-review-meta');
    const nameInput = document.getElementById('share-review-name');
    const nameErr = document.getElementById('share-review-name-error');
    const commentInput = document.getElementById('share-review-comment');
    const commentErr = document.getElementById('share-review-comment-error');
    const feedback = document.getElementById('share-review-feedback');
    const submitBtn = document.getElementById('share-review-submit-btn');

    if (!share || !dialog || !form) return;

    form.reset();
    const approveRadio = form.querySelector('input[name="decision"][value="approved"]');
    if (approveRadio) approveRadio.checked = true;
    setFieldValidationError(nameInput, nameErr, 'share-review-name-error', '');
    setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', '');
    if (feedback) {
        feedback.textContent = '';
        feedback.hidden = true;
        feedback.classList.remove('is-error', 'is-success');
    }
    if (submitBtn) submitBtn.disabled = false;

    if (meta) {
        clearEl(meta);
        meta.appendChild(createStatusBadgeEl(share.approvalStatus, share.currentRound));
    }

    showDialogWithFallback(dialog);
    setTimeout(() => nameInput?.focus(), 20);
}

function wireStaticListeners() {
    document.getElementById('share-board-btn')?.addEventListener('click', () => {
        void openShareDialog(null);
    });

    document.getElementById('cloud-menu-shares')?.addEventListener('click', () => {
        document.getElementById('cloud-user-menu')?.classList.remove('open');
        void openSharesManager();
    });

    document.getElementById('share-dialog-close-btn')?.addEventListener('click', () => {
        closeDialogSafely(document.getElementById('share-board-dialog'));
    });

    document.getElementById('share-manager-close-btn')?.addEventListener('click', () => {
        closeDialogSafely(document.getElementById('share-manager-dialog'));
    });

    document.getElementById('share-review-close-btn')?.addEventListener('click', () => {
        closeDialogSafely(document.getElementById('share-review-dialog'));
    });
    document.getElementById('share-review-cancel-btn')?.addEventListener('click', () => {
        closeDialogSafely(document.getElementById('share-review-dialog'));
    });

    document.getElementById('share-viewer-fit-btn')?.addEventListener('click', () => {
        window.focusOnSelection?.();
    });
    document.getElementById('share-viewer-present-btn')?.addEventListener('click', () => {
        if (window.LayersFramesManager?.enterPresentationMode) {
            window.LayersFramesManager.enterPresentationMode(0);
        } else {
            window.enterPresentationMode?.(0);
        }
    });
    document.getElementById('share-viewer-laser-btn')?.addEventListener('click', () => {
        const nextTool = window.getCurrentTool?.() === 'laser' ? null : 'laser';
        window.setCurrentTool?.(nextTool);
    });
    document.getElementById('share-viewer-bookmarks-btn')?.addEventListener('click', () => {
        window.MoodProductivity?.toggleBookmarksPanel?.();
    });
    document.getElementById('share-viewer-comment-pin-btn')?.addEventListener('click', () => {
        window.MoodProductivity?.toggleShareCommentTool?.();
    });
    document.getElementById('share-viewer-png-btn')?.addEventListener('click', () => {
        window.saveAsPng?.();
    });
    document.getElementById('share-viewer-print-btn')?.addEventListener('click', () => {
        window.prepareAndPrint?.();
    });
    document.getElementById('share-viewer-review-btn')?.addEventListener('click', () => {
        openClientReviewDialog();
    });

    const cloneBtn = document.getElementById('share-viewer-clone-btn');
    if (cloneBtn) {
        cloneBtn.addEventListener('click', async () => {
            if (typeof window.cloneSharedBoardToLocalWorkspace !== 'function') return;
            cloneBtn.disabled = true;
            try {
                await window.cloneSharedBoardToLocalWorkspace();
                window.MoodMetrics?.track?.('share_copy', { boardType: _currentViewerShare?.boardType });
                window.showToast?.('Copia editable guardada en tu workspace.', 'success');
                void refreshBadgeSilently();
            } catch (err) {
                window.showToast?.(err?.message || 'No se pudo copiar el tablero.', 'error');
                cloneBtn.disabled = false;
            }
        });
    }

    const reviewForm = document.getElementById('share-review-form');
    if (reviewForm) {
        const nameInput = document.getElementById('share-review-name');
        const nameErr = document.getElementById('share-review-name-error');
        const contactInput = document.getElementById('share-review-contact');
        const commentInput = document.getElementById('share-review-comment');
        const commentErr = document.getElementById('share-review-comment-error');
        const feedback = document.getElementById('share-review-feedback');
        const submitBtn = document.getElementById('share-review-submit-btn');

        nameInput?.addEventListener('blur', () => {
            if (!nameInput.value.trim()) {
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', 'Ingresá tu nombre.');
            } else {
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', '');
            }
        });
        nameInput?.addEventListener('input', () => {
            if (nameInput.value.trim()) {
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', '');
            }
        });

        commentInput?.addEventListener('blur', () => {
            const dec = reviewForm.querySelector('input[name="decision"]:checked')?.value;
            if (dec === 'changes_requested' && !commentInput.value.trim()) {
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', 'Contanos qué cambios necesitás.');
            } else {
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', '');
            }
        });
        commentInput?.addEventListener('input', () => {
            if (commentInput.value.trim()) {
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', '');
            }
        });

        reviewForm.addEventListener('change', (e) => {
            if (e.target && e.target.name === 'decision') {
                const dec = e.target.value;
                if (commentInput) commentInput.required = dec === 'changes_requested';
                if (dec === 'approved') {
                    setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', '');
                }
            }
        });

        reviewForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const share = _currentViewerShare;
            if (!share) return;

            const reviewerName = (nameInput?.value || '').trim();
            const reviewerContact = (contactInput?.value || '').trim().slice(0, 120);
            const decision = reviewForm.querySelector('input[name="decision"]:checked')?.value === 'changes_requested'
                ? 'changes_requested'
                : 'approved';
            const comment = (commentInput?.value || '').trim();

            let hasErr = false;
            if (!reviewerName) {
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', 'Ingresá tu nombre.');
                hasErr = true;
            }
            if (decision === 'changes_requested' && !comment) {
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', 'El comentario es obligatorio si pedís cambios.');
                hasErr = true;
            }
            if (hasErr) {
                if (feedback) {
                    feedback.textContent = 'Revisá los campos marcados antes de enviar.';
                    feedback.className = 'share-live-feedback is-error';
                    feedback.hidden = false;
                }
                return;
            }

            const reviewPayload = { reviewerName, decision, comment };
            if (reviewerContact) reviewPayload.reviewerContact = reviewerContact;

            if (submitBtn) submitBtn.disabled = true;
            try {
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}/reviews`, {
                    method: 'POST',
                    unlockToken: getStoredUnlockToken(share.id),
                    jsonBody: reviewPayload,
                });
                if (!res.ok || !payload) {
                    throw new Error(payload?.error || 'No se pudo enviar tu revisión.');
                }
                if (contactInput) contactInput.value = '';
                _currentViewerShare.approvalStatus = payload.approvalStatus;
                _currentViewerShare.currentRound = payload.currentRound;
                updateViewerBar(_currentViewerShare);
                window.MoodMetrics?.track?.('share_review', { boardType: _currentViewerShare?.boardType });

                if (feedback) {
                    feedback.textContent = decision === 'approved'
                        ? `¡Gracias, ${reviewerName}! Tu aprobación quedó registrada (Ronda ${payload.currentRound}).`
                        : `¡Gracias, ${reviewerName}! Tus comentarios de cambios quedaron enviados al autor (Ronda ${payload.currentRound}).`;
                    feedback.className = 'share-live-feedback is-success';
                    feedback.hidden = false;
                }
                window.showToast?.('Revisión enviada.', 'success');
                const meta = document.getElementById('share-review-meta');
                if (meta) {
                    clearEl(meta);
                    meta.appendChild(createStatusBadgeEl(payload.approvalStatus, payload.currentRound));
                }
            } catch (err) {
                if (feedback) {
                    feedback.textContent = err.message || 'No se pudo enviar tu revisión.';
                    feedback.className = 'share-live-feedback is-error';
                    feedback.hidden = false;
                }
                if (submitBtn) submitBtn.disabled = false;
            }
        });
    }

    window.addEventListener('cloudsync:auth-changed', () => {
        void refreshBadgeSilently();
    });
}

function init() {
    if (_initialized) return;
    _initialized = true;
    wireStaticListeners();
    if (window.__pendingShareId && !_viewerBooted) {
        void bootViewer(window.__pendingShareId);
    } else {
        void refreshBadgeSilently();
    }
}

async function notifyDriveFileSaved(driveFileId) {
    if (!driveFileId || window.__moodShareViewerMode) return false;
    try {
        const token = await getQuietAuthToken();
        if (!token) return false;
        let share = findShareByDriveId(driveFileId);
        if (!share) {
            await fetchOwnerShares(token);
            share = findShareByDriveId(driveFileId);
        }
        if (!share || !share.id) return false;
        const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
            method: 'PATCH',
            token,
            jsonBody: { action: 'reset_cache' },
        });
        if (res.ok && payload?.share) {
            const idx = _sharesCache.findIndex((s) => s && s.id === share.id);
            if (idx >= 0) _sharesCache[idx] = payload.share;
            updateTopBarBadgeForProject(getActiveProject());
            return true;
        }
        return false;
    } catch (_) {
        return false;
    }
}

async function openBundleShareDialog(groupId) {
    const dialog = document.getElementById('share-board-dialog');
    const body = document.getElementById('share-board-body');
    if (!dialog || !body) return;
    const group = window.getProjectGroup?.(groupId)
        || (Array.isArray(window.projectGroups) ? window.projectGroups.find((g) => g && String(g.id) === String(groupId)) : null);
    if (!group) {
        window.showToast?.('Proyecto no encontrado.', 'error');
        return;
    }

    const token = await getQuietAuthToken();
    if (!token) {
        if (typeof window.CloudSync?.signIn === 'function') {
            try {
                await window.CloudSync.signIn();
            } catch (_) {}
        }
        const retryToken = await getQuietAuthToken();
        if (!retryToken) {
            await openShareDialog(null);
            return;
        }
    }

    const activeToken = token || await getQuietAuthToken();
    if (typeof window.openModal === 'function') {
        window.openModal(dialog);
    } else if (typeof dialog.showModal === 'function' && !dialog.open) {
        dialog.showModal();
    }

    if (activeToken) {
        await fetchOwnerShares(activeToken);
    }
    const driveFileId = group._cloudBundleFileId || null;
    const existingShare = driveFileId ? findShareByDriveId(driveFileId) : null;
    let reviews = [];
    if (existingShare && existingShare.id && activeToken) {
        const revResp = await apiFetch(`/api/share/${encodeURIComponent(existingShare.id)}/reviews`, { token: activeToken });
        if (revResp.res.ok && revResp.payload && Array.isArray(revResp.payload.reviews)) {
            reviews = revResp.payload.reviews;
        }
    }

    _activeDialogShare = existingShare || null;
    _activeDialogDriveFileId = driveFileId;

    renderShareDialogContent({
        dialog,
        body,
        project: {
            isProjectBundle: true,
            groupId: group.id,
            id: group.id,
            name: group.name,
            type: 'moodbundle',
            data: { _cloudFileId: driveFileId },
        },
        share: existingShare,
        reviews,
        token: activeToken,
    });
}

function getActiveShareContext() {
    if (_currentViewerShare && _currentViewerShare.id) {
        return {
            shareId: _currentViewerShare.id,
            share: _currentViewerShare,
            unlockToken: getStoredUnlockToken(_currentViewerShare.id),
            isViewer: true,
            getOwnerToken: getQuietAuthToken,
            resolveApiUrl: resolveShareApiUrl,
        };
    }
    const activeProj = getActiveProject();
    if (!activeProj) return null;
    let driveFileId = activeProj.data?._cloudFileId || null;
    let found = driveFileId ? findShareByDriveId(driveFileId) : null;
    if (!found && activeProj.groupId && window.state?.projectGroups) {
        const grp = window.state.projectGroups.find((g) => g && String(g.id) === String(activeProj.groupId));
        if (grp?._cloudBundleFileId) {
            found = findShareByDriveId(grp._cloudBundleFileId);
        }
    }
    if (!found || !found.id) return null;
    return {
        shareId: found.id,
        share: found,
        unlockToken: '',
        isViewer: false,
        getOwnerToken: getQuietAuthToken,
        resolveApiUrl: resolveShareApiUrl,
    };
}

window.MoodShare = {
    bootViewer,
    openShareDialog,
    openBundleShareDialog,
    openSharesManager,
    onActiveTabChanged,
    refreshBadgeSilently,
    notifyDriveFileSaved,
    getActiveShareContext,
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
    init();
}
