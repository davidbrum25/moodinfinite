const _st = (key, params, fallback) => {
    const fn = typeof window !== 'undefined' ? window.MoodI18n?.t : null;
    if (typeof fn === 'function') {
        const res = fn(key, params);
        if (res && res !== key) return res;
    }
    if (fallback && params) {
        return Object.entries(params).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), fallback);
    }
    return fallback || key;
};

const VALID_APPROVAL_STATUSES = new Set(['pending', 'changes_requested', 'approved']);

function getBoardTypeLabel(type) {
    if (type === 'moodinfinite') return 'Moodinfinite';
    if (type === 'storyflow') return 'Moodflow';
    if (type === 'moodprompt') return 'Moodprompt (Legacy)';
    if (type === 'moodgantt') return 'Moodgantt';
    if (type === 'moodbundle') return _st('shareTypeMoodbundle', null, 'Project');
    return type || '';
}

function getApprovalLabel(status) {
    if (status === 'approved') return _st('shareStatusApproved', null, 'Approved');
    if (status === 'changes_requested') return _st('shareStatusChangesRequested', null, 'Changes requested');
    return _st('shareStatusPending', null, 'In review');
}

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
    const cleanStatus = VALID_APPROVAL_STATUSES.has(status) ? status : 'pending';
    span.className = `share-status-pill is-${cleanStatus}`;
    const label = getApprovalLabel(cleanStatus);
    span.textContent = round
        ? _st('shareRoundPill', { status: label, round }, `${label} · Round ${round}`)
        : label;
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

    const safeTitle = boardTitle || _st('shareDefaultBoard', null, 'Board');
    const msg = document.createElement('p');
    msg.style.margin = '0 0 8px 0';
    const detailSuffix = errorDetail ? ` (${errorDetail})` : '';
    msg.textContent = _st(
        'shareRevokedDriveWarning',
        { title: safeTitle, detail: detailSuffix },
        `The link for "${safeTitle}" was revoked in Moodinfinite, but public permission could not be removed from Google Drive${detailSuffix}. The Drive file may still be accessible via direct link.`,
    );

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'share-btn share-btn--secondary share-btn--sm';
    retryBtn.dataset.retryDriveRevoke = '1';
    retryBtn.textContent = _st('shareRetryDriveRevoke', null, 'Retry removing Drive permission');
    retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = _st('shareRemovingDrivePerm', null, 'Removing Drive permission...');
        try {
            if (!window.CloudSync?.revokeFilePublicReadable) {
                throw new Error(_st('shareCloudSyncUnavailable', null, 'CloudSync is not available.'));
            }
            await window.CloudSync.revokeFilePublicReadable(driveFileId);
            clearEl(containerEl);
            containerEl.className = 'share-live-feedback is-success';
            containerEl.setAttribute('role', 'status');
            containerEl.textContent = _st('shareDrivePermissionRemoved', { title: safeTitle }, `Public permission removed from Google Drive for "${safeTitle}".`);
            window.showToast?.(_st('shareDrivePermissionRemovedToast', null, 'Public permission removed from Google Drive.'), 'success');
        } catch (retryErr) {
            retryBtn.disabled = false;
            retryBtn.textContent = _st('shareRetryDriveRevoke', null, 'Retry removing Drive permission');
            const errSuffix = retryErr?.message ? ` (${retryErr.message})` : '';
            msg.textContent = _st(
                'shareDrivePermissionFailed',
                { title: safeTitle, detail: errSuffix },
                `Still could not remove public permission from Google Drive for "${safeTitle}"${errSuffix}. Retry or inspect the file in Drive.`,
            );
            window.showToast?.(_st('shareDrivePermissionFailedToast', null, 'Could not remove public permission from Google Drive.'), 'error');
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
        const modeLabel = share.accessMode === 'copy'
            ? _st('shareViewAndCopyShort', null, 'View & copy')
            : _st('shareViewOnly', null, 'View only');
        const statusLabel = share.allowApproval ? ` · ${getApprovalLabel(share.approvalStatus)}` : '';
        btn.title = _st('shareSharedBadgeTitle', { mode: modeLabel, status: statusLabel }, `Shared (${modeLabel}${statusLabel})`);
        btn.setAttribute('aria-label', _st('shareBtnAriaActive', { mode: modeLabel, status: statusLabel }, `Share board (active: ${modeLabel}${statusLabel})`));
    } else {
        const shareLabel = _st('shareBoard', null, 'Share Board');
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
        statusEl.textContent = _st(copied ? 'shareCopied' : 'shareSelectedToCopy', null, copied ? 'Copied' : 'Selected to copy') + suffix;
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
    heading.textContent = _st('shareReviewsHeading', null, 'Client reviews (private)');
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
        newRoundBtn.textContent = _st('shareMarkNewRound', null, 'Start new round');
        newRoundBtn.addEventListener('click', () => onNewRound(newRoundBtn));
        headerRow.appendChild(newRoundBtn);
    }

    container.appendChild(headerRow);

    if (!share.allowApproval) {
        const note = document.createElement('p');
        note.className = 'share-muted-note';
        note.textContent = _st('shareApprovalDisabledNote', null, 'Client approval is disabled for this link.');
        container.appendChild(note);
        return;
    }

    if (!Array.isArray(reviews) || reviews.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'share-muted-note';
        empty.textContent = _st('shareNoReviewsRound', { round: share.currentRound || 1 }, `No reviews yet in Round ${share.currentRound || 1}.`);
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
            ? _st('shareRoundCurrent', { round: roundNum }, `Round ${roundNum} (current)`)
            : _st('shareRoundLabel', { round: roundNum }, `Round ${roundNum}`);
        groupEl.appendChild(roundTitle);

        byRound.get(roundNum).forEach((rev) => {
            const card = document.createElement('div');
            card.className = 'share-review-item';

            const top = document.createElement('div');
            top.className = 'share-review-item-top';

            const who = document.createElement('strong');
            who.className = 'share-review-author';
            who.textContent = rev.reviewerName || _st('shareVisitorDefault', null, 'Visitor');

            const badge = document.createElement('span');
            badge.className = `share-decision-badge ${rev.decision === 'approved' ? 'is-approved' : 'is-changes'}`;
            badge.textContent = rev.decision === 'approved'
                ? _st('shareStatusApproved', null, 'Approved')
                : _st('shareStatusChangesRequested', null, 'Changes requested');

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
        window.showToast?.(_st('shareNoActiveBoard', null, 'There is no active board to share.'), 'error');
        return;
    }

    clearEl(body);
    const loading = document.createElement('p');
    loading.className = 'share-muted-note';
    loading.textContent = _st('shareLoadingState', null, 'Loading sharing settings...');
    body.appendChild(loading);
    showDialogWithFallback(dialog);

    const token = await getQuietAuthToken();
    if (!token) {
        clearEl(body);
        const box = document.createElement('div');
        box.className = 'share-signin-prompt';
        const p = document.createElement('p');
        p.textContent = _st('shareConnectDrivePrompt', null, 'Connect your Google Drive first to create a share link. Your .mood file stays in your cloud and the link always reflects the latest version.');
        const signBtn = document.createElement('button');
        signBtn.type = 'button';
        signBtn.id = 'share-connect-drive-btn';
        signBtn.className = 'share-btn share-btn--primary';
        signBtn.textContent = _st('shareConnectDriveBtn', null, 'Connect Google Drive');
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
    const boardTitle = share ? share.boardTitle : (project?.name || _st('shareUntitledBoard', null, 'Untitled Board'));
    const boardType = share ? share.boardType : (project?.type || 'moodinfinite');
    if (titleEl) titleEl.textContent = _st('shareDialogHeading', { title: boardTitle }, `Share: ${boardTitle}`);

    const metaRow = document.createElement('div');
    metaRow.className = 'share-dialog-meta';
    const typePill = document.createElement('span');
    typePill.className = 'share-viewer-pill';
    typePill.textContent = getBoardTypeLabel(boardType) || boardType;
    metaRow.appendChild(typePill);

    const statePill = document.createElement('span');
    statePill.className = `share-viewer-pill ${share ? 'is-live' : ''}`;
    statePill.textContent = share
        ? _st('shareStateActive', null, 'Link active')
        : _st('shareStateInactive', null, 'No active link');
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
        linkLabel.textContent = _st('shareCopyLinkLabel', null, 'Share link');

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
        copyBtn.textContent = _st('shareCopyLink', null, 'Copy link');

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
        cacheHint.textContent = _st('shareCacheHint', { minutes: ttlMinutes }, `File cache: ${ttlMinutes} min. Reset it to show recent changes immediately.`);

        const resetCacheBtn = document.createElement('button');
        resetCacheBtn.id = 'share-reset-cache-btn';
        resetCacheBtn.type = 'button';
        resetCacheBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        resetCacheBtn.setAttribute('aria-describedby', 'share-cache-hint');
        resetCacheBtn.textContent = _st('shareResetCache', null, 'Reset cache');
        resetCacheBtn.addEventListener('click', async () => {
            resetCacheBtn.disabled = true;
            resetCacheBtn.textContent = _st('shareResettingCacheBtn', null, 'Resetting...');
            announceStatus('');
            try {
                const shareSyncOpts = { optimizeForShare: Boolean(document.getElementById('share-optimize-media')?.checked) };
                if (project && typeof window.CloudSync?.ensureSyncedForShare === 'function') {
                    announceStatus(_st('shareSyncingLatest', null, 'Syncing latest changes with Google Drive...'));
                    await window.CloudSync.ensureSyncedForShare(project, shareSyncOpts);
                }
                announceStatus(_st('shareResettingCache', null, 'Resetting link cache...'));
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'PATCH',
                    token,
                    jsonBody: { action: 'reset_cache' },
                });
                if (!res.ok) {
                    throw new Error(payload?.error || _st('shareResetCacheError', null, 'Could not reset cache.'));
                }
                if (payload?.share) {
                    _activeDialogShare = payload.share;
                    Object.assign(share, payload.share);
                }
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                announceStatus(_st('shareResetCacheSuccess', null, 'Cache reset. Clients will see the latest version when opening the link.'), 'success');
                window.showToast?.(_st('shareResetCacheToast', null, 'Cache reset. The link now serves the latest version.'), 'success');
            } catch (err) {
                announceStatus(err?.message || _st('shareResetCacheError', null, 'Could not reset cache.'), 'error');
            } finally {
                resetCacheBtn.textContent = _st('shareResetCache', null, 'Reset cache');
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
        previewLink.textContent = _st('shareOpenPreviewTab', null, 'Open review view in a new tab');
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
    modeLegend.textContent = _st('sharePermissionsLegend', null, 'Link permissions');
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
            _st('shareModeViewTitle', null, 'View only'),
            _st('shareModeViewDesc', null, 'Client can view, zoom, and review on screen, without cloning or downloading the file.'),
            currentMode !== 'copy',
        ),
        buildModeOption(
            'copy',
            _st('shareModeCopyTitle', null, 'View and make editable copy'),
            _st('shareModeCopyDesc', null, 'Protected view plus a "Make editable copy" button to clone an independent copy in their browser.'),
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
    approvalText.textContent = _st('shareAllowApproval', null, 'Allow client approval & review comments');
    approvalLabel.append(approvalCb, approvalText);
    form.appendChild(approvalLabel);

    const optimizeLabel = document.createElement('label');
    optimizeLabel.className = 'share-checkbox-row share-checkbox-row--subtle';
    const optimizeCb = document.createElement('input');
    optimizeCb.type = 'checkbox';
    optimizeCb.id = 'share-optimize-media';
    optimizeCb.checked = false;
    const optimizeText = document.createElement('span');
    optimizeText.textContent = _st('shareOptimizeImages', null, 'Optimize images when sharing (WebP max 2048px)');
    optimizeLabel.append(optimizeCb, optimizeText);
    form.appendChild(optimizeLabel);

    const pinGroup = document.createElement('div');
    pinGroup.className = 'share-field';
    const pinLabel = document.createElement('label');
    pinLabel.htmlFor = 'share-config-pin';
    pinLabel.className = 'share-field-label';
    pinLabel.textContent = share && share.hasPasscode
        ? _st('sharePinActiveLabel', null, 'PIN / Passcode (active)')
        : _st('sharePinOptionalLabel', null, 'Optional PIN / Passcode');

    const pinInput = document.createElement('input');
    pinInput.id = 'share-config-pin';
    pinInput.type = 'password';
    pinInput.className = 'share-text-input';
    pinInput.autocomplete = 'new-password';
    pinInput.maxLength = 64;
    pinInput.placeholder = share && share.hasPasscode
        ? _st('shareKeepPinPlaceholder', null, 'Leave blank to keep current PIN')
        : _st('shareSetPinPlaceholder', null, 'Min. 4 characters (optional)');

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
        clearSpan.textContent = _st('shareClearPinLabel', null, 'Remove current PIN and leave the link unlocked');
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
            setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', _st('sharePinRangeError', null, 'PIN must be between 4 and 64 characters.'));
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
    saveBtn.textContent = share
        ? _st('shareSaveChanges', null, 'Save changes')
        : _st('shareCreateLink', null, 'Create share link');
    footerActions.appendChild(saveBtn);

    if (share && share.id) {
        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.id = 'share-revoke-btn';
        revokeBtn.className = 'share-btn share-btn--danger';
        revokeBtn.textContent = _st('shareRevokeLink', null, 'Revoke link');
        revokeBtn.addEventListener('click', async () => {
            revokeBtn.disabled = true;
            saveBtn.disabled = true;
            announceStatus(_st('shareRevokingLink', null, 'Revoking link...'));
            try {
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'DELETE',
                    token,
                });
                if (!res.ok) {
                    throw new Error(payload?.error || _st('shareRevokeError', null, 'Error revoking link.'));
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
                        _st('shareRevokedLinkDriveWarn', null, 'Link revoked in Moodinfinite, but public permission could not be removed from Google Drive.'),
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
                    window.showToast?.(_st('shareLinkRevokedToast', null, 'Link revoked.'), 'info');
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
                announceStatus(err.message || _st('shareRevokeError', null, 'Error revoking link.'), true);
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
                setFieldValidationError(pinInput, pinErr, 'share-config-pin-error', _st('sharePinRangeError', null, 'PIN must be between 4 and 64 characters.'));
                announceStatus(_st('shareCheckPinLength', null, 'Check the PIN length before saving.'), true);
                pinInput.focus();
                return;
            }
            passcodePayload = rawPin;
        }

        saveBtn.disabled = true;
        try {
            if (share && share.id) {
                announceStatus(_st('shareSavingSettings', null, 'Saving settings...'));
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
                if (!res.ok) throw new Error(payload?.error || _st('shareSaveError', null, 'Could not save settings.'));
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                window.showToast?.(_st('shareSettingsUpdated', null, 'Settings updated.'), 'success');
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
                announceStatus(_st('shareSyncingBoardDrive', null, 'Syncing board with Google Drive...'));
                const syncInfo = project?.isProjectBundle
                    ? await window.CloudSync.ensureBundleSyncedForShare(project.groupId, shareSyncOpts)
                    : await window.CloudSync.ensureSyncedForShare(project, shareSyncOpts);
                await window.CloudSync.setFilePublicReadable(syncInfo.fileId);
                announceStatus(_st('shareGeneratingLink', null, 'Generating link...'));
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
                if (!res.ok) throw new Error(payload?.error || _st('shareCreateError', null, 'Could not create the share link.'));
                await fetchOwnerShares(token, { force: true });
                updateTopBarBadgeForProject(getActiveProject());
                window.MoodMetrics?.track?.('share_create', { boardType: postBody.boardType });
                window.showToast?.(_st('shareLinkCreated', null, 'Share link created.'), 'success');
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
            announceStatus(err.message || _st('shareOperationFailed', null, 'Could not complete the operation.'), true);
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
                        announceStatus(_st('shareSyncingBundleDrive', null, 'Syncing project with Google Drive...'));
                        await window.CloudSync.ensureBundleSyncedForShare(targetGroup.id, shareSyncOpts);
                    }
                } else {
                    const targetProject = project
                        || (share.driveFileId
                            ? (window.projects || []).find((p) => p && p.data && p.data._cloudFileId === share.driveFileId)
                            : null);
                    if (targetProject && typeof window.CloudSync?.ensureSyncedForShare === 'function') {
                        announceStatus(_st('shareSyncingLatest', null, 'Syncing latest changes with Google Drive...'));
                        await window.CloudSync.ensureSyncedForShare(targetProject, shareSyncOpts);
                    }
                }
                announceStatus(_st('shareOpeningNewRound', null, 'Opening new review round...'));
                const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                    method: 'PATCH',
                    token,
                    jsonBody: { action: 'new_round' },
                });
                if (!res.ok) throw new Error(payload?.error || _st('shareNewRoundError', null, 'Could not start a new round.'));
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
                announceStatus(err.message || _st('shareNewRoundFailed', null, 'Could not start a new round.'), true);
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
    loading.textContent = _st('shareLoadingLinks', null, 'Loading shared links...');
    listEl.appendChild(loading);
    showDialogWithFallback(dialog);

    const token = await getQuietAuthToken();
    if (!token) {
        clearEl(listEl);
        const prompt = document.createElement('div');
        prompt.className = 'share-signin-prompt';
        const p = document.createElement('p');
        p.textContent = _st('shareConnectDriveManager', null, 'Connect Google Drive to view and manage your shared links.');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'share-btn share-btn--primary';
        btn.textContent = _st('shareConnectDriveBtn', null, 'Connect Google Drive');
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
        empty.textContent = _st('shareNoActiveShares', null, 'You have no active shared boards yet.');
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
        title.textContent = share.boardTitle || _st('shareDefaultBoard', null, 'Board');
        const typePill = document.createElement('span');
        typePill.className = 'share-viewer-pill';
        typePill.textContent = getBoardTypeLabel(share.boardType) || share.boardType;
        const modePill = document.createElement('span');
        modePill.className = 'share-viewer-pill';
        modePill.textContent = share.accessMode === 'copy'
            ? _st('shareViewAndCopyShort', null, 'View & copy')
            : _st('shareViewOnly', null, 'View only');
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
        countSpan.textContent = countNum === 1
            ? _st('shareReviewsOne', null, '1 review')
            : _st('shareReviewsMany', { count: countNum }, `${countNum} reviews`);
        subLine.appendChild(countSpan);

        info.append(titleLine, subLine);

        const actions = document.createElement('div');
        actions.className = 'share-manager-actions';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        copyBtn.textContent = _st('shareCopy', null, 'Copy');
        copyBtn.addEventListener('click', async () => {
            try {
                await navigator.clipboard?.writeText(buildShareUrl(share.id));
            } catch (_) {}
            if (statusEl) {
                statusEl.textContent = _st('shareLinkCopiedNamed', { title: share.boardTitle }, `Link for "${share.boardTitle}" copied.`);
                statusEl.hidden = false;
            }
            window.showToast?.(_st('shareLinkCopiedToast', null, 'Link copied.'), 'success');
        });

        const manageBtn = document.createElement('button');
        manageBtn.type = 'button';
        manageBtn.className = 'share-btn share-btn--secondary share-btn--sm';
        manageBtn.textContent = _st('shareManage', null, 'Manage');
        manageBtn.addEventListener('click', () => {
            closeDialogSafely(dialog);
            void openShareDialog(share);
        });

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'share-btn share-btn--danger share-btn--sm';
        revokeBtn.textContent = _st('shareRevoke', null, 'Revoke');
        revokeBtn.addEventListener('click', async () => {
            revokeBtn.disabled = true;
            const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(share.id)}`, {
                method: 'DELETE',
                token,
            });
            if (!res.ok) {
                if (statusEl) {
                    statusEl.textContent = payload?.error || _st('shareRevokeErrorShort', null, 'Error revoking.');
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
                    _st('shareRevokedLinkDriveWarn', null, 'Link revoked in Moodinfinite, but public permission could not be removed from Google Drive.'),
                    'error'
                );
                if (statusEl) {
                    renderDriveRevokeWarning(statusEl, share.driveFileId, share.boardTitle || _st('shareDefaultBoard', null, 'Board'), driveRevokeError);
                }
            } else if (statusEl) {
                clearEl(statusEl);
                statusEl.className = 'share-live-feedback is-success';
                statusEl.setAttribute('role', 'status');
                statusEl.textContent = _st('shareRevokedNamed', { title: share.boardTitle }, `Link for "${share.boardTitle}" revoked.`);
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

function showRevokedOrMissingGate(message = null) {
    const link = document.createElement('a');
    link.href = getAppBaseUrl().toString();
    link.className = 'share-btn share-btn--secondary';
    link.textContent = _st('shareGoHome', null, 'Go to Moodinfinite');
    renderViewerGateCard(
        _st('shareLinkUnavailableTitle', null, 'Link unavailable'),
        message || _st('shareRevokedDefaultMsg', null, 'This share link is no longer available or was revoked by its author.'),
        link,
    );
}

function showPasscodeGate(shareId, boardTitle) {
    const form = document.createElement('form');
    form.id = 'share-pin-form';
    form.className = 'share-pin-form';
    form.noValidate = true;

    const label = document.createElement('label');
    label.htmlFor = 'share-pin-input';
    label.className = 'share-field-label';
    label.textContent = _st('sharePinAccessLabel', null, 'Access PIN');

    const input = document.createElement('input');
    input.id = 'share-pin-input';
    input.type = 'password';
    input.className = 'share-text-input';
    input.style.userSelect = 'text';
    input.placeholder = _st('sharePinPlaceholder', null, 'Enter shared PIN');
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
    submitBtn.textContent = _st('shareUnlockBtn', null, 'Unlock board');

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
        boardTitle
            ? _st('shareProtectedBoardTitle', { title: boardTitle }, `Protected board: ${boardTitle}`)
            : _st('shareProtectedPinTitle', null, 'PIN-protected board'),
        _st('sharePinPromptDesc', null, 'The author protected this link. Enter the PIN to view it.'),
        form,
    );
    setTimeout(() => input.focus(), 20);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const passcode = input.value.trim();
        if (!passcode) {
            setFieldValidationError(input, errorEl, 'share-pin-error', _st('shareEnterPinError', null, 'Enter the PIN to continue.'));
            input.focus();
            return;
        }
        submitBtn.disabled = true;
        liveStatus.textContent = _st('shareVerifyingPin', null, 'Verifying...');
        liveStatus.hidden = false;

        try {
            const { res, payload } = await apiFetch(`/api/share/${encodeURIComponent(shareId)}/unlock`, {
                method: 'POST',
                jsonBody: { passcode },
            });
            if (res.status === 429) {
                const msg = _st('shareTooManyAttempts', null, 'Too many failed attempts. Wait a few minutes and try again.');
                setFieldValidationError(input, errorEl, 'share-pin-error', msg);
                liveStatus.textContent = msg;
                submitBtn.disabled = false;
                return;
            }
            if (!res.ok || !payload?.unlockToken) {
                const msg = payload?.error || _st('shareIncorrectPin', null, 'Incorrect PIN.');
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
            const msg = err.message || _st('sharePinConnError', null, 'Connection error while verifying the PIN.');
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

    if (titleEl) titleEl.textContent = share.boardTitle || _st('shareSharedBoardTitle', null, 'Shared Board');
    if (typePill) typePill.textContent = getBoardTypeLabel(share.boardType) || 'Board';
    if (modePill) {
        modePill.textContent = share.accessMode === 'copy'
            ? _st('shareViewAndCopy', null, 'View only · Copy enabled')
            : _st('shareViewOnly', null, 'View only');
    }

    if (statusPill) {
        if (share.allowApproval) {
            statusPill.hidden = false;
            const st = VALID_APPROVAL_STATUSES.has(share.approvalStatus) ? share.approvalStatus : 'pending';
            const stLabel = getApprovalLabel(st);
            statusPill.className = `share-status-pill is-${st}`;
            statusPill.textContent = _st('shareRoundPill', { status: stLabel, round: share.currentRound || 1 }, `${stLabel} · Round ${share.currentRound || 1}`);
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
                const pdfTitle = _st('shareExportPdfTitle', null, 'Export PDF');
                exportBtn.title = pdfTitle;
                exportBtn.setAttribute('aria-label', pdfTitle);
            } else {
                if (exportIcon) exportIcon.setAttribute('icon', 'lucide:image-down');
                if (exportLabel) exportLabel.textContent = 'PNG';
                const pngTitle = _st('shareExportPngTitle', null, 'Export PNG');
                exportBtn.title = pngTitle;
                exportBtn.setAttribute('aria-label', pngTitle);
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
                tabBtn.textContent = b.name || getBoardTypeLabel(b.type) || b.type || _st('shareDefaultBoard', null, 'Board');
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
    retryBtn.textContent = _st('shareRetry', null, 'Retry');
    retryBtn.addEventListener('click', () => {
        _viewerBooted = false;
        void bootViewer(shareId, { retry: true });
    });

    const homeLink = document.createElement('a');
    homeLink.href = getAppBaseUrl().toString();
    homeLink.className = 'share-btn share-btn--secondary';
    homeLink.textContent = _st('shareGoHome', null, 'Go to Moodinfinite');

    actions.append(retryBtn, homeLink);
    renderViewerGateCard(_st('shareLoadErrorTitle', null, 'Error loading board'), message, actions);
}

async function bootViewer(shareId, opts = {}) {
    if (!shareId) return;
    if (!opts.retry && (_viewerBooted || _viewerAttemptedShareId === shareId)) return;
    _viewerAttemptedShareId = shareId;
    _viewerBooted = true;

    try {
        renderViewerGateCard(
            _st('shareLoadingBoardTitle', null, 'Loading shared board...'),
            _st('shareLoadingBoardDesc', null, 'Fetching file from Google Drive.'),
        );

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
                metaResp.payload?.error || _st('shareFetchMetaFailed', { status: metaResp.res.status }, `Could not fetch share link details (HTTP ${metaResp.res.status}).`)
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
                _st('shareDownloadFileFailed', { status: fileRes.status }, `Could not download the shared file from Google Drive (HTTP ${fileRes.status}).`)
            );
            return;
        }

        const blob = await fileRes.blob();
        if (typeof window.loadSharedProjectFromBlob !== 'function') {
            _viewerBooted = false;
            showRetryableViewerError(shareId, _st('shareViewerInitError', null, 'Could not initialize the board viewer.'));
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
            _st('shareLoadBoardFailed', { detail }, `Could not load shared board${detail}. Check your connection and try again.`)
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
                window.showToast?.(_st('shareEditableCopySaved', null, 'Editable copy saved in your workspace.'), 'success');
                void refreshBadgeSilently();
            } catch (err) {
                window.showToast?.(err?.message || _st('shareCopyFailed', null, 'Could not copy the board.'), 'error');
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
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', _st('shareEnterNameError', null, 'Enter your name.'));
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
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', _st('shareNeedChangesError', null, 'Tell us what changes you need.'));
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
                setFieldValidationError(nameInput, nameErr, 'share-review-name-error', _st('shareEnterNameError', null, 'Enter your name.'));
                hasErr = true;
            }
            if (decision === 'changes_requested' && !comment) {
                setFieldValidationError(commentInput, commentErr, 'share-review-comment-error', _st('shareCommentRequiredError', null, 'A comment is required when requesting changes.'));
                hasErr = true;
            }
            if (hasErr) {
                if (feedback) {
                    feedback.textContent = _st('shareCheckHighlightedFields', null, 'Check the highlighted fields before submitting.');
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
                    throw new Error(payload?.error || _st('shareSubmitReviewFailed', null, 'Could not submit your review.'));
                }
                if (contactInput) contactInput.value = '';
                _currentViewerShare.approvalStatus = payload.approvalStatus;
                _currentViewerShare.currentRound = payload.currentRound;
                updateViewerBar(_currentViewerShare);
                window.MoodMetrics?.track?.('share_review', { boardType: _currentViewerShare?.boardType });

                if (feedback) {
                    feedback.textContent = decision === 'approved'
                        ? _st('shareThanksApproved', { name: reviewerName, round: payload.currentRound }, `Thanks, ${reviewerName}! Your approval was recorded (Round ${payload.currentRound}).`)
                        : _st('shareThanksChanges', { name: reviewerName, round: payload.currentRound }, `Thanks, ${reviewerName}! Your change notes were sent to the creator (Round ${payload.currentRound}).`);
                    feedback.className = 'share-live-feedback is-success';
                    feedback.hidden = false;
                }
                window.showToast?.(_st('shareReviewSentToast', null, 'Review submitted.'), 'success');
                const meta = document.getElementById('share-review-meta');
                if (meta) {
                    clearEl(meta);
                    meta.appendChild(createStatusBadgeEl(payload.approvalStatus, payload.currentRound));
                }
            } catch (err) {
                if (feedback) {
                    feedback.textContent = err.message || _st('shareSubmitReviewFailed', null, 'Could not submit your review.');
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
    window.addEventListener('moodinfinite:lang-change', () => {
        updateTopBarBadgeForProject(getActiveProject());
        if (_currentViewerShare) updateViewerBar(_currentViewerShare);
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
        window.showToast?.(_st('shareProjectNotFoundToast', null, 'Project not found.'), 'error');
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
