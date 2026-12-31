/**
 * Moodinfinite: Google Drive Cloud Sync
 * =======================================
 * Uses Google Identity Services (token-based flow) + Drive REST API v3.
 * Requires a GCP Client ID embedded below (public / non-secret for browser flows).
 *
 * SETUP: Replace GOOGLE_CLIENT_ID with your own OAuth 2.0 Client ID from
 *        https://console.cloud.google.com/  (no backend required).
 */

const CloudSync = (() => {

    // ─── CONFIGURATION ──────────────────────────────────────────────────────
    const GOOGLE_CLIENT_ID = '437663034251-o3spsku9k6ud9p6un3og7s97vklt9vas.apps.googleusercontent.com';
    const DRIVE_API = 'https://www.googleapis.com/drive/v3';
    const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
    const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email profile';
    const FOLDER_NAME = 'Moodinfinite';

    const BOARD_TYPE_LABELS = {
        'moodinfinite': 'Moodboard',
        'colorseeker': 'Moodtone (Legacy)',
        'storyflow': 'Moodflow',
        'moodgantt': 'Moodgantt',
        'moodlist': 'Moodlist (Legacy)',
        'moodprompt': 'Moodprompt (Legacy)',
        'moodprompts_global': 'Moodprompts (Global)',
        'moodbundle': 'Project',
        'unknown': 'Unknown Board'
    };

    function _ct(key, params = null, fallback = '') {
        if (typeof window !== 'undefined' && window.MoodI18n && typeof window.MoodI18n.t === 'function') {
            return window.MoodI18n.t(key, params);
        }
        return fallback || key;
    }

    const BOARD_TYPE_ICONS = {
        'moodinfinite': 'lucide:image',
        'colorseeker': 'lucide:swatch-book',
        'storyflow': 'lucide:clapperboard',
        'moodgantt': 'lucide:gantt-chart',
        'moodlist': 'lucide:list-check',
        'moodprompt': 'lucide:pen-tool',
        'moodprompts_global': 'lucide:sparkles',
        'moodbundle': 'lucide:folder-kanban',
        'unknown': 'lucide:help-circle'
    };

    const BOARD_TYPE_COLORS = {
        'moodinfinite': '#D4A359',
        'colorseeker': '#ec4899',
        'storyflow': '#eab308',
        'moodgantt': '#10b981',
        'moodlist': '#8b5cf6',
        'moodprompt': '#f97316',
        'moodprompts_global': '#D4A359',
        'moodbundle': '#2589BD',
        'unknown': '#B8AFA0'
    };

    // ─── LIFECYCLE / QUOTA CONSTANTS ────────────────────────────────────────
    const HIDDEN_SUSPEND_DELAY_MS = 60_000;
    const IDLE_SUSPEND_DELAY_MS = 180_000;
    const WAKE_CHECK_COOLDOWN_MS = 60_000;
    const POLL_INTERVALS_MS = [120_000, 180_000, 300_000];
    const BACKOFF_BASE_MS = 120_000;
    const BACKOFF_MAX_MS = 1_800_000;
    const STORAGE_CACHE_TTL_MS = 300_000;
    const ACTIVITY_THROTTLE_MS = 10_000;
    const MP_AUTOSYNC_DEBOUNCE_MS = 4000;
    const MP_REMOTE_PRECHECK_TTL_MS = 30_000;
    const MP_PANEL_OPEN_CHECK_COOLDOWN_MS = 60_000;
    const SESSION_STORAGE_KEY = 'moodinfinite_cloud_session'; // Legacy read-only key for automatic migration
    const SESSION_HINT_KEY = 'moodinfinite_cloud_session_hint'; // Non-sensitive boolean hint ('1')
    const TOKEN_CACHE_KEY = 'moodinfinite_cloud_token_cache';
    const AUTH_API_REMOTE_ORIGIN = 'https://moodinfinite.pages.dev';
    const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

    // ─── STATE ──────────────────────────────────────────────────────────────
    let _tokenClient = null;
    let _codeClient = null;
    let _persistentAuthCapable = null;
    let _refreshInFlight = null;
    let _accessToken = null;
    let _tokenExpiry = 0;          // epoch ms
    let _userInfo = null;       // { name, email, picture }
    let _folderId = null;       // Drive folder ID (cached)
    let _ready = false;      // GIS script loaded
    let _syncTimer = null;         // Timeout for adaptive background sync polling
    let _hiddenTimer = null;       // Grace timer before suspending hidden tab
    let _idleTimer = null;         // Inactivity timer before suspending idle tab
    let _isSuspended = false;
    let _suspendReason = null;     // 'hidden' | 'idle' | 'offline' | null
    let _lastCheckTime = 0;        // Last time we checked for remote updates
    let _pollStep = 0;
    let _backoffAttempts = 0;
    let _backoffUntil = 0;
    let _isCheckingRemote = false;
    let _openFromDriveInFlight = false;
    let _isAutoSaving = false;
    let _pendingAutoSave = false;
    let _storageCache = null;      // { data, fetchedAt, email }
    let _storageInFlight = null;
    let _lastActivityReport = 0;
    let _lifecycleWired = false;
    let _mpSyncInFlight = null;
    let _mpAutoSyncTimer = null;
    let _mpSyncState = 'signed-out';
    let _mpBootstrappedForEmail = null;
    let _lastMpRemoteCheckAt = 0;
    let _mpPendingResync = false;
    const _webpBlobCache = window._webpBlobCache || {};     // Share the in-memory cache with script.js

    // Pending callback queues after auth
    let _pendingAuthQueue = [];
    // Active modal cancellation handlers for clean Escape dismissal (M-15)
    const _activeModalCancels = new Map();

    // ─── HELPERS ────────────────────────────────────────────────────────────
    function _resolveAuthApiUrl(apiPath) {
        const cleanPath = String(apiPath || '').replace(/^\/+/, '');
        const current = new URL(window.location.href);
        let p = current.pathname || '/';
        if (p.endsWith('/index.html')) {
            p = p.slice(0, -'index.html'.length);
        } else if (!p.endsWith('/')) {
            p = `${p}/`;
        }
        const baseUrl = new URL(p, current.origin);
        const host = (current.hostname || '').toLowerCase();
        const isLocal = LOCAL_DEV_HOSTS.has(host);
        const isDirectPagesHost = host === 'moodinfinite.pages.dev' || host.endsWith('.moodinfinite.pages.dev');
        if (current.protocol === 'https:' && !isLocal && !isDirectPagesHost && baseUrl.pathname !== '/') {
            return new URL(`/${cleanPath}`, AUTH_API_REMOTE_ORIGIN).toString();
        }
        return new URL(cleanPath, baseUrl).toString();
    }

    function _getLegacySessionToken() {
        try {
            const raw = (localStorage.getItem(SESSION_STORAGE_KEY) || '').trim();
            if (!raw) return '';
            if (raw.startsWith('{')) {
                try {
                    const parsed = JSON.parse(raw);
                    return typeof parsed?.sessionToken === 'string' ? parsed.sessionToken.trim() : '';
                } catch (_) {
                    return '';
                }
            }
            return raw;
        } catch (_) {
            return '';
        }
    }

    function _clearLegacySessionToken() {
        try {
            localStorage.removeItem(SESSION_STORAGE_KEY);
        } catch (_) {}
    }

    function _hasSessionHint() {
        try {
            return Boolean(localStorage.getItem(SESSION_HINT_KEY) === '1' || _getLegacySessionToken());
        } catch (_) {
            return false;
        }
    }

    function _setSessionHint(active) {
        try {
            if (active) {
                localStorage.setItem(SESSION_HINT_KEY, '1');
                localStorage.removeItem(SESSION_STORAGE_KEY);
            } else {
                localStorage.removeItem(SESSION_HINT_KEY);
                localStorage.removeItem(SESSION_STORAGE_KEY);
            }
        } catch (_) {}
    }

    function _saveTokenCache(token, expiry) {
        try {
            if (token && expiry > Date.now() + 60_000) {
                sessionStorage.setItem(TOKEN_CACHE_KEY, JSON.stringify({ token, expiry }));
            }
        } catch (_) {}
    }

    function _loadTokenCache() {
        try {
            const raw = sessionStorage.getItem(TOKEN_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.token === 'string' && parsed.token && Number(parsed.expiry) > Date.now() + 60_000) {
                return { token: parsed.token, expiry: Number(parsed.expiry) };
            }
            sessionStorage.removeItem(TOKEN_CACHE_KEY);
        } catch (_) {}
        return null;
    }

    function _clearTokenCache() {
        try {
            sessionStorage.removeItem(TOKEN_CACHE_KEY);
        } catch (_) {}
    }

    function _isTokenValid() {
        return _accessToken && Date.now() < _tokenExpiry - 60_000; // 1-min buffer
    }

    function _driveHeaders() {
        return {
            Authorization: `Bearer ${_accessToken}`,
            'Content-Type': 'application/json',
        };
    }

    function _createDriveError(status, message, retryAfterSec = null) {
        const err = new Error(message);
        err.status = status;
        err.isRateLimit = status === 429;
        err.isTransient = status === 429 || (status >= 500 && status < 600);
        err.retryAfterSec = retryAfterSec;
        return err;
    }

    function _parseRetryAfter(res) {
        const raw = res?.headers?.get?.('Retry-After');
        if (!raw) return null;
        const sec = parseInt(raw, 10);
        return Number.isFinite(sec) && sec >= 0 ? sec : null;
    }

    async function _fetchDrive(url, options = {}) {
        const { retry = true, ...fetchOptions } = options;
        const maxAttempts = retry ? 3 : 1;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const res = await fetch(url, fetchOptions);
            if (res.ok) return res;

            const text = await res.text().catch(() => '');
            const retryAfterSec = _parseRetryAfter(res);
            const err = _createDriveError(res.status, `Drive API error ${res.status}: ${text}`, retryAfterSec);

            if (err.isTransient && attempt < maxAttempts - 1) {
                const jitter = Math.floor(Math.random() * 250);
                const delay = (retryAfterSec !== null && retryAfterSec <= 10)
                    ? retryAfterSec * 1000
                    : (1000 * Math.pow(2, attempt) + jitter);
                await new Promise(r => setTimeout(r, delay));
                continue;
            }
            throw err;
        }
    }

    async function _fetchJSON(url, options = {}) {
        const res = await _fetchDrive(url, options);
        return res.json();
    }

    function _getActiveLinkedProject() {
        const activeProject = window.projects?.find(p => p && String(p.id) === String(window.activeProjectId));
        return activeProject?.data?._cloudFileId ? activeProject : null;
    }

    function _getActiveProjectGroup() {
        const activeProject = window.projects?.find(p => p && String(p.id) === String(window.activeProjectId));
        if (!activeProject?.groupId) return null;
        return window.getProjectGroup?.(activeProject.groupId)
            || (Array.isArray(window.projectGroups) ? window.projectGroups.find(g => g && String(g.id) === String(activeProject.groupId)) : null)
            || null;
    }

    function _getActiveLinkedProjectGroup() {
        const grp = _getActiveProjectGroup();
        return grp?._cloudBundleFileId ? grp : null;
    }

    function _isProjectGroupBundleDirty(group) {
        if (!group?._cloudBundleFileId) return false;
        if (group._bundleDirty) return true;
        const savedAt = Number(group._cloudBundleSaved) || 0;
        if ((Number(group.updatedAt) || 0) > savedAt) return true;
        const boards = window.getBoardsInGroup?.(group.id)
            || (Array.isArray(window.projects) ? window.projects.filter(p => p && String(p.groupId) === String(group.id)) : []);
        return boards.some(b => Boolean(b?.data?._isDirty) || (Number(b?.data?._localModified) || 0) > savedAt);
    }

    function _hasSyncableContext() {
        return Boolean(_userInfo && (_isTokenValid() || _hasSessionHint()) && (_getActiveLinkedProject() || _getActiveLinkedProjectGroup() || _getLinkedMoodpromptsFileId()) && navigator.onLine !== false);
    }

    function _clearSyncTimer() {
        if (_syncTimer) {
            clearTimeout(_syncTimer);
            _syncTimer = null;
        }
    }

    function _invalidateStorageCache() {
        _storageCache = null;
        _storageInFlight = null;
    }

    function _resolvePendingAuth(token) {
        const queue = _pendingAuthQueue.splice(0);
        queue.forEach(entry => entry.resolve(token));
    }

    function _rejectPendingAuth(err) {
        const queue = _pendingAuthQueue.splice(0);
        queue.forEach(entry => entry.reject(err));
    }

    function _escapeHTML(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // ─── PERSISTENT OAUTH HELPERS ────────────────────────────────────────────
    async function _isPersistentAuthEnabled() {
        if (typeof window.google?.accounts?.oauth2?.initCodeClient !== 'function') {
            return false;
        }
        if (_persistentAuthCapable !== null) return _persistentAuthCapable;
        try {
            const res = await fetch(_resolveAuthApiUrl('/api/auth/status'), {
                credentials: 'include',
                headers: { 'X-Requested-With': 'XmlHttpRequest' },
                cache: 'no-store',
            });
            if (!res.ok) return false;
            const data = await res.json().catch(() => null);
            _persistentAuthCapable = Boolean(data?.persistentAuth);
            return _persistentAuthCapable;
        } catch (_) {
            return false;
        }
    }

    async function _refreshFromSession({ silent = false, force = false } = {}) {
        const legacyToken = _getLegacySessionToken();
        if (!force && !_hasSessionHint()) return null;
        if (_refreshInFlight) return _refreshInFlight;

        _refreshInFlight = (async () => {
            try {
                const headers = {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                };
                if (legacyToken) {
                    headers['X-Auth-Session'] = legacyToken;
                }
                const res = await fetch(_resolveAuthApiUrl('/api/auth/refresh'), {
                    method: 'POST',
                    credentials: 'include',
                    headers,
                    body: '{}',
                    cache: 'no-store',
                });
                const data = await res.json().catch(() => null);
                if (res.ok && data && typeof data.accessToken === 'string' && data.accessToken) {
                    const hadUser = Boolean(_userInfo);
                    _accessToken = data.accessToken;
                    _tokenExpiry = Date.now() + ((Number(data.expiresIn) || 3600) * 1000);
                    _saveTokenCache(_accessToken, _tokenExpiry);
                    // Upgrade legacy localStorage session to HttpOnly cookie + non-sensitive hint
                    _setSessionHint(true);
                    if (data.user && (data.user.email || data.user.name)) {
                        _userInfo = {
                            name: data.user.name || '',
                            email: data.user.email || '',
                            picture: data.user.picture || '',
                        };
                        try {
                            localStorage.setItem('moodinfinite_cloud_user', JSON.stringify(_userInfo));
                        } catch (_) {}
                        _updateUI_loggedIn();
                    } else if (!hadUser) {
                        updateBottomLeftIndicator();
                    }
                    if (_hasSyncableContext() && !_isSuspended) {
                        _scheduleNextPoll();
                    }
                    window.dispatchEvent(new CustomEvent('cloudsync:auth-changed', { detail: { loggedIn: true } }));
                    _bootstrapMoodpromptsSyncIfReady();
                    return _accessToken;
                }
                if (res.status === 401) {
                    _setSessionHint(false);
                    _clearTokenCache();
                    _accessToken = null;
                    _tokenExpiry = 0;
                    _refreshMoodpromptsSyncIndicator();
                    return null;
                }
                if (!silent) {
                    throw new Error(data?.error || `Failed to refresh session (HTTP ${res.status})`);
                }
                return null;
            } catch (err) {
                if (!silent) throw err;
                return null;
            } finally {
                _refreshInFlight = null;
            }
        })();

        return _refreshInFlight;
    }

    async function _handleCodeResponse(response) {
        if (!response || response.error || !response.code) {
            _handleTokenError(response || { error: 'no_code' });
            return;
        }
        try {
            const res = await fetch(_resolveAuthApiUrl('/api/auth/exchange'), {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XmlHttpRequest',
                },
                body: JSON.stringify({ code: response.code }),
                cache: 'no-store',
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data || typeof data.accessToken !== 'string' || !data.accessToken) {
                const err = new Error(data?.error || `OAuth code exchange failed (${res.status})`);
                err.status = res.status;
                err.code = data?.code || null;
                err.googleError = data?.googleError || null;
                throw err;
            }
            const hadUser = Boolean(_userInfo);
            _accessToken = data.accessToken;
            _tokenExpiry = Date.now() + ((Number(data.expiresIn) || 3600) * 1000);
            _saveTokenCache(_accessToken, _tokenExpiry);
            if (data.persistent || data.cookieSet || data.sessionToken) {
                _setSessionHint(true);
            } else {
                _clearLegacySessionToken();
            }
            _userInfo = {
                name: data.user?.name || '',
                email: data.user?.email || '',
                picture: data.user?.picture || '',
            };
            try {
                localStorage.setItem('moodinfinite_cloud_user', JSON.stringify(_userInfo));
            } catch (_) {}
            _updateUI_loggedIn();
            if (!hadUser) {
                showCloudToast('Signed in to Google Drive ✓', 'success');
            }
            if (_hasSyncableContext() && !_isSuspended) {
                _scheduleNextPoll();
            }
            window.dispatchEvent(new CustomEvent('cloudsync:auth-changed', { detail: { loggedIn: true } }));
            _bootstrapMoodpromptsSyncIfReady();
            _resolvePendingAuth(_accessToken);
        } catch (err) {
            console.error('[CloudSync] Failed to exchange OAuth code:', err?.message || err, {
                status: err?.status || null,
                code: err?.code || null,
                googleError: err?.googleError || null,
            });
            const serverMisconfigured = err?.googleError === 'invalid_client'
                || err?.code === 'AUTH_NOT_CONFIGURED'
                || (typeof err?.status === 'number' && err.status >= 500);
            if (serverMisconfigured) {
                _persistentAuthCapable = false;
                showCloudToast('Persistent sign-in unavailable. Click again to sign in.', 'error');
            } else {
                showCloudToast('Sign-in failed. Please try again.', 'error');
            }
            _rejectPendingAuth(err);
        }
    }

    // ─── GIS INIT ───────────────────────────────────────────────────────────
    function _initGIS() {
        if (!window.google?.accounts?.oauth2) {
            console.warn('[CloudSync] Google Identity Services not yet loaded.');
            return;
        }
        _tokenClient = window.google.accounts.oauth2.initTokenClient({
            client_id: GOOGLE_CLIENT_ID,
            scope: SCOPES,
            callback: _handleTokenResponse,
            error_callback: _handleTokenError,
        });
        if (typeof window.google.accounts.oauth2.initCodeClient === 'function') {
            _codeClient = window.google.accounts.oauth2.initCodeClient({
                client_id: GOOGLE_CLIENT_ID,
                scope: SCOPES,
                ux_mode: 'popup',
                callback: _handleCodeResponse,
                error_callback: _handleTokenError,
            });
        }
        _ready = true;
        void _isPersistentAuthEnabled();

        // ── Restore UI from cached session ──
        const cached = localStorage.getItem('moodinfinite_cloud_user');
        if (cached) {
            try {
                _userInfo = JSON.parse(cached);
                _updateUI_loggedIn();
            } catch (e) {
                localStorage.removeItem('moodinfinite_cloud_user');
            }
        }

        const cachedToken = _loadTokenCache();
        if (cachedToken) {
            _accessToken = cachedToken.token;
            _tokenExpiry = cachedToken.expiry;
        }

        if (_hasSessionHint()) {
            if (_isTokenValid()) {
                window.dispatchEvent(new CustomEvent('cloudsync:auth-changed', { detail: { loggedIn: true } }));
                if (_hasSyncableContext() && !_isSuspended) {
                    _scheduleNextPoll();
                }
                _bootstrapMoodpromptsSyncIfReady();
            } else {
                void _refreshFromSession({ silent: true });
            }
        }
    }

    function _handleTokenResponse(response) {
        if (response.error) {
            _handleTokenError(response);
            return;
        }
        const hadUser = Boolean(_userInfo);
        _accessToken = response.access_token;
        _tokenExpiry = Date.now() + (response.expires_in * 1000);
        _saveTokenCache(_accessToken, _tokenExpiry);

        // Fetch user profile
        fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${_accessToken}` }
        })
            .then(r => {
                if (!r.ok) throw new Error(`UserInfo HTTP ${r.status}`);
                return r.json();
            })
            .then(info => {
                _userInfo = { name: info.name, email: info.email, picture: info.picture };
                // Persist so UI survives page refresh
                localStorage.setItem('moodinfinite_cloud_user', JSON.stringify(_userInfo));
                _updateUI_loggedIn();
                if (!hadUser) {
                    showCloudToast('Signed in to Google Drive ✓', 'success');
                }
                if (_hasSyncableContext() && !_isSuspended) {
                    _scheduleNextPoll();
                }
                window.dispatchEvent(new CustomEvent('cloudsync:auth-changed', { detail: { loggedIn: true } }));
                _bootstrapMoodpromptsSyncIfReady();
                _resolvePendingAuth(_accessToken);
            })
            .catch(err => {
                console.error('[CloudSync] Failed to fetch user info:', err);
                _rejectPendingAuth(err);
            });
    }

    function _handleTokenError(err) {
        console.warn('[CloudSync] Auth error:', err);
        _accessToken = null;
        _clearTokenCache();
        showCloudToast('Sign-in cancelled or failed.', 'error');
        _rejectPendingAuth(err);
    }

    // ─── AUTH FLOW ──────────────────────────────────────────────────────────
    /**
     * Requests an access token. Resolves immediately if token is valid,
     * refreshes silently if a persistent session exists, otherwise opens the
     * Google sign-in popup.
     */
    async function _ensureAuth() {
        if (_isTokenValid()) return _accessToken;

        if (_hasSessionHint()) {
            const refreshed = await _refreshFromSession({ silent: false });
            if (refreshed) return refreshed;
        }

        if (!_ready) {
            await new Promise((resolve, reject) => {
                const deadline = Date.now() + 8000;
                const waitPoll = setInterval(() => {
                    if (_ready) {
                        clearInterval(waitPoll);
                        resolve();
                    } else if (Date.now() >= deadline) {
                        clearInterval(waitPoll);
                        reject(new Error('Google Identity Services not loaded. Refresh and try again.'));
                    }
                }, 150);
            });
        }

        const useCodeFlow = Boolean(_codeClient) && await _isPersistentAuthEnabled();

        return new Promise((resolve, reject) => {
            if (_isTokenValid()) return resolve(_accessToken);

            const alreadyWaiting = _pendingAuthQueue.length > 0;
            _pendingAuthQueue.push({ resolve, reject });
            if (!alreadyWaiting) {
                if (useCodeFlow) {
                    _codeClient.requestCode();
                } else {
                    _tokenClient.requestAccessToken({
                        prompt: _userInfo ? '' : 'select_account',
                        ...(_userInfo?.email ? { hint: _userInfo.email } : {}),
                    });
                }
            }
        });
    }

    // ─── DRIVE FOLDER ───────────────────────────────────────────────────────
    async function _ensureFolder() {
        if (_folderId) return _folderId;

        // Search for existing Moodinfinite folder
        const q = encodeURIComponent(
            `mimeType='application/vnd.google-apps.folder' and name='${FOLDER_NAME}' and trashed=false`
        );
        const result = await _fetchJSON(
            `${DRIVE_API}/files?q=${q}&fields=files(id,name)`,
            { headers: _driveHeaders() }
        );

        if (result.files && result.files.length > 0) {
            _folderId = result.files[0].id;
            return _folderId;
        }

        // Create the folder
        const created = await _fetchJSON(`${DRIVE_API}/files`, {
            method: 'POST',
            headers: _driveHeaders(),
            body: JSON.stringify({
                name: FOLDER_NAME,
                mimeType: 'application/vnd.google-apps.folder',
            }),
        });
        _folderId = created.id;
        return _folderId;
    }

    // ─── LIST DRIVE FILES ───────────────────────────────────────────────────
    async function listFiles() {
        await _ensureAuth();
        // With drive.file scope the parent folder ID is unreliable across sessions,
        // so we search all accessible files and filter folders client-side by mimeType.
        // Drive API v3 `name contains` matches token prefixes, so '.mood' does NOT match '.moodbundle'.
        const q = encodeURIComponent(
            `(name contains '.mood' or name contains '.moodbundle' or name contains '.zip') and trashed=false`
        );
        const byId = new Map();
        const unnamed = [];
        let pageToken = null;
        do {
            const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const result = await _fetchJSON(
                `${DRIVE_API}/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size,createdTime,appProperties)&orderBy=modifiedTime desc${pageParam}`,
                { headers: _driveHeaders() }
            );
            for (const f of (result.files || [])) {
                if (!f || f.mimeType === 'application/vnd.google-apps.folder') continue;
                if (f.id) {
                    if (!byId.has(f.id)) byId.set(f.id, f);
                } else {
                    unnamed.push(f);
                }
            }
            pageToken = result.nextPageToken || null;
        } while (pageToken);
        return [...byId.values(), ...unnamed];
    }

    // ─── DRIVE STORAGE INFO ────────────────────────────────────────────────
    /**
     * Returns { appBytes, totalBytes, usedBytes } for the storage meter.
     */
    async function getDriveStorageInfo() {
        await _ensureAuth();
        const about = await _fetchJSON(
            `${DRIVE_API}/about?fields=storageQuota`,
            { headers: _driveHeaders() }
        );
        const quota = about.storageQuota || {};
        const totalBytes = parseInt(quota.limit || 0, 10);
        const usedBytes = parseInt(quota.usage || 0, 10);

        let appBytes = 0;
        try {
            const files = await listFiles();
            appBytes = files.reduce((sum, f) => sum + (parseInt(f.size || 0, 10)), 0);
        } catch (_) { }

        return { appBytes, totalBytes, usedBytes };
    }

    function _fmtBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(1024));
        return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
    }

    // ─── UPLOAD FILE ────────────────────────────────────────────────────────
    /**
     * Uploads a Blob to Drive. Uses a single PATCH when existingFileId is known;
     * otherwise resolves the folder/file by name and checks for conflicts.
     * Returns { id, modifiedTime, version, keptDrive? } or null if cancelled.
     */
    async function uploadFile(blob, fileName, boardType, isAutoSave = false, existingFileId = null, needsConflictPrompt = false, existingModifiedTime = null) {
        if (isAutoSave) {
            if (!_isTokenValid()) {
                console.warn('[CloudSync] Autosave cancelled: Google token expired or invalid.');
                return null;
            }
        } else {
            await _ensureAuth();
        }

        // Fast path: 1 request when file ID is already linked
        if (existingFileId) {
            if (needsConflictPrompt && !isAutoSave) {
                const driveDate = existingModifiedTime ? new Date(existingModifiedTime).toLocaleString() : 'Unknown';
                const choice = await _showConflictDialog(fileName, driveDate);
                if (choice === 'cancel') return null;
                if (choice === 'keep-drive') return { id: existingFileId, keptDrive: true };
            }
            try {
                return await _patchFile(existingFileId, blob);
            } catch (err) {
                // If file was deleted remotely, fall back to folder lookup / create
                if (err.status !== 404) throw err;
            }
        }

        const fId = await _ensureFolder();

        // Check if file already exists by name
        const escapedName = String(fileName || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const q = encodeURIComponent(
            `name='${escapedName}' and '${fId}' in parents and trashed=false`
        );
        const existing = await _fetchJSON(
            `${DRIVE_API}/files?q=${q}&fields=files(id,name,modifiedTime,version,appProperties)`,
            { headers: _driveHeaders() }
        );

        if (existing.files && existing.files.length > 0) {
            const driveFile = existing.files[0];
            const driveDate = new Date(driveFile.modifiedTime).toLocaleString();

            let choice = 'keep-local';
            if (!isAutoSave) {
                choice = await _showConflictDialog(fileName, driveDate);
            }
            if (choice === 'cancel') return null;
            if (choice === 'keep-drive') {
                return {
                    id: driveFile.id,
                    modifiedTime: driveFile.modifiedTime,
                    version: driveFile.version,
                    keptDrive: true,
                };
            }
            // choice === 'keep-local' → overwrite below
            const patched = await _patchFile(driveFile.id, blob);
            if (boardType && driveFile.appProperties?.boardType !== boardType) {
                await _updateMetadata(driveFile.id, boardType);
            }
            return patched;
        }

        // New file upload
        return await _createFile(blob, fileName, boardType, fId);
    }

    async function _createFile(blob, fileName, boardType, folderId) {
        const metadata = {
            name: fileName,
            parents: [folderId]
        };
        if (boardType) {
            metadata.appProperties = { boardType: boardType };
        }
        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
        form.append('file', blob);

        const res = await _fetchDrive(`${UPLOAD_API}/files?uploadType=multipart&fields=id,modifiedTime,version`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${_accessToken}` },
            body: form,
        });
        const json = await res.json();
        return {
            id: json.id,
            modifiedTime: json.modifiedTime,
            version: json.version,
        };
    }

    async function _patchFile(fileId, blob) {
        const res = await _fetchDrive(`${UPLOAD_API}/files/${fileId}?uploadType=media&fields=id,modifiedTime,version`, {
            method: 'PATCH',
            headers: {
                Authorization: `Bearer ${_accessToken}`,
                'Content-Type': blob.type || 'application/octet-stream',
            },
            body: blob,
        });
        const json = await res.json();
        return {
            id: json.id,
            modifiedTime: json.modifiedTime,
            version: json.version,
        };
    }

    async function _updateMetadata(fileId, boardType) {
        if (!boardType) return;
        try {
            const metadata = {
                appProperties: {
                    boardType: boardType
                }
            };
            await _fetchDrive(`${DRIVE_API}/files/${fileId}`, {
                method: 'PATCH',
                headers: _driveHeaders(),
                body: JSON.stringify(metadata),
            });
        } catch (err) {
            console.warn(`[CloudSync] Error updating metadata for file ${fileId}:`, err);
        }
    }

    async function _renameDriveFile(fileId, newName) {
        if (!fileId || !newName) return;
        try {
            await _fetchDrive(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
                method: 'PATCH',
                headers: _driveHeaders(),
                body: JSON.stringify({ name: newName }),
            });
        } catch (err) {
            console.warn(`[CloudSync] Error renaming file ${fileId}:`, err);
        }
    }

    // ─── DOWNLOAD FILE ──────────────────────────────────────────────────────
    async function downloadFile(fileId) {
        await _ensureAuth();
        const res = await _fetchDrive(`${DRIVE_API}/files/${fileId}?alt=media`, {
            headers: { Authorization: `Bearer ${_accessToken}` },
        });
        return res.blob();
    }

    // ─── DELETE FILE ────────────────────────────────────────────────────────
    async function deleteFile(fileId) {
        await _ensureAuth();
        await _fetchDrive(`${DRIVE_API}/files/${fileId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${_accessToken}` },
        });
        return true;
    }

    function _openCloudDialog(overlay, initialFocus, onCancel) {
        if (!overlay) return;
        if (window.MoodModals && typeof window.MoodModals.openModal === 'function') {
            window.MoodModals.openModal(overlay, {
                initialFocus: initialFocus || null,
                onCancel,
            });
            return;
        }
        if (typeof HTMLDialogElement !== 'undefined' && overlay instanceof HTMLDialogElement) {
            if (!overlay.open) {
                try { overlay.returnValue = ''; } catch (_) {}
                overlay.showModal();
            }
            if (initialFocus && typeof initialFocus.focus === 'function') {
                try { initialFocus.focus(); } catch (_) {}
            }
            return;
        }
        overlay.style.display = 'flex';
    }

    function _closeCloudDialog(overlay, returnValue = 'cancel') {
        if (!overlay) return;
        if (window.MoodModals && typeof window.MoodModals.closeModal === 'function') {
            window.MoodModals.closeModal(overlay, returnValue);
            return;
        }
        if (typeof HTMLDialogElement !== 'undefined' && overlay instanceof HTMLDialogElement) {
            if (overlay.open) overlay.close(returnValue);
            return;
        }
        overlay.style.display = 'none';
    }

    // ─── CONFLICT DIALOG ────────────────────────────────────────────────────
    function _showConflictDialog(fileName, driveDate) {
        return new Promise(resolve => {
            const overlay = document.getElementById('cloud-conflict-overlay');
            const fileNameEl = document.getElementById('cloud-conflict-filename');
            const driveDateEl = document.getElementById('cloud-conflict-drivedate');
            const keepLocalBtn = document.getElementById('cloud-conflict-keep-local');
            const keepDriveBtn = document.getElementById('cloud-conflict-keep-drive');
            const cancelBtn = document.getElementById('cloud-conflict-cancel');

            fileNameEl.textContent = fileName;
            driveDateEl.textContent = driveDate;

            let settled = false;
            function cleanup(returnValue) {
                keepLocalBtn.removeEventListener('click', onLocal);
                keepDriveBtn.removeEventListener('click', onDrive);
                cancelBtn.removeEventListener('click', onCancel);
                _activeModalCancels.delete('cloud-conflict-overlay');
                _closeCloudDialog(overlay, returnValue);
            }
            function finish(val, returnValue) {
                if (settled) return;
                settled = true;
                cleanup(returnValue);
                resolve(val);
            }
            function onLocal() { finish('keep-local', 'confirm'); }
            function onDrive() { finish('keep-drive', 'confirm'); }
            function onCancel() { finish('cancel', 'cancel'); }

            _activeModalCancels.set('cloud-conflict-overlay', onCancel);
            keepLocalBtn.addEventListener('click', onLocal);
            keepDriveBtn.addEventListener('click', onDrive);
            cancelBtn.addEventListener('click', onCancel);
            _openCloudDialog(overlay, cancelBtn, onCancel);
        });
    }

    // ─── DELETE CONFIRM DIALOG ───────────────────────────────────────────────
    function _showDeleteConfirmDialog(fileName) {
        return new Promise(resolve => {
            const overlay     = document.getElementById('cloud-delete-confirm-overlay');
            const descEl      = document.getElementById('cloud-delete-confirm-desc');
            const confirmBtn  = document.getElementById('cloud-delete-confirm-btn');
            const cancelBtn   = document.getElementById('cloud-delete-cancel-btn');

            if (descEl) descEl.textContent = _ct('cloudDeleteConfirm', { name: fileName }, `Are you sure you want to permanently delete "${fileName}" from Google Drive? This action cannot be undone.`);

            const isNativeDialog = typeof HTMLDialogElement !== 'undefined' && overlay instanceof HTMLDialogElement;
            let settled = false;
            function cleanup(returnValue) {
                confirmBtn.removeEventListener('click', onConfirm);
                cancelBtn.removeEventListener('click', onCancel);
                if (!isNativeDialog) overlay.removeEventListener('click', onOverlay);
                _activeModalCancels.delete('cloud-delete-confirm-overlay');
                _closeCloudDialog(overlay, returnValue);
            }
            function finish(val, returnValue) {
                if (settled) return;
                settled = true;
                cleanup(returnValue);
                resolve(val);
            }
            function onConfirm() { finish(true, 'confirm'); }
            function onCancel()  { finish(false, 'cancel'); }
            function onOverlay(e) { if (e.target === overlay) finish(false, 'cancel'); }

            _activeModalCancels.set('cloud-delete-confirm-overlay', onCancel);
            confirmBtn.addEventListener('click', onConfirm);
            cancelBtn.addEventListener('click', onCancel);
            if (!isNativeDialog) overlay.addEventListener('click', onOverlay);
            _openCloudDialog(overlay, cancelBtn, onCancel);
        });
    }

    function cancelActiveModal(overlayId) {
        if (overlayId) {
            const cancelFn = _activeModalCancels.get(overlayId);
            if (typeof cancelFn === 'function') {
                cancelFn();
                return true;
            }
            const el = document.getElementById(overlayId);
            const isOpen = Boolean(el && (
                (window.MoodModals && typeof window.MoodModals.isModalOpen === 'function')
                    ? window.MoodModals.isModalOpen(el)
                    : (el.open || (el.style && el.style.display && el.style.display !== 'none'))
            ));
            if (isOpen) _closeCloudDialog(el, 'cancel');
            return false;
        }
        const order = ['cloud-delete-confirm-overlay', 'cloud-conflict-overlay', 'cloud-picker-overlay'];
        for (const id of order) {
            const cancelFn = _activeModalCancels.get(id);
            if (typeof cancelFn === 'function') {
                cancelFn();
                return true;
            }
        }
        return false;
    }

    // ─── SIGN OUT ────────────────────────────────────────────────────────────
    function _revokeServerSession(hadPersistentHint = null, legacyTokenOverride = null) {
        const hadHint = hadPersistentHint !== null ? Boolean(hadPersistentHint) : _hasSessionHint();
        const legacyToken = legacyTokenOverride !== null ? legacyTokenOverride : _getLegacySessionToken();
        _setSessionHint(false);
        _clearTokenCache();
        if (!hadHint && !legacyToken) return;
        const headers = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XmlHttpRequest',
        };
        if (legacyToken) {
            headers['X-Auth-Session'] = legacyToken;
        }
        fetch(_resolveAuthApiUrl('/api/auth/logout'), {
            method: 'POST',
            credentials: 'include',
            headers,
            body: '{}',
            keepalive: true,
        }).catch(() => {});
    }

    function signOut() {
        const hadPersistentSession = _hasSessionHint();
        const legacyToken = _getLegacySessionToken();
        // Do NOT revoke Google access token client-side when a persistent backend session is active,
        // so logging out on Device 1 never kills Device 2's refresh grant at Google (M-21).
        if (_accessToken && !hadPersistentSession) {
            window.google?.accounts?.oauth2?.revoke(_accessToken, () => { });
        }
        _accessToken = null;
        _tokenExpiry = 0;
        _userInfo = null;
        _folderId = null;
        _clearSyncTimer();
        _clearMpAutoSyncTimer();
        _mpBootstrappedForEmail = null;
        _lastMpRemoteCheckAt = 0;
        _mpPendingResync = false;
        _invalidateStorageCache();
        _backoffAttempts = 0;
        _backoffUntil = 0;
        _pollStep = 0;
        _pendingAutoSave = false;
        _revokeServerSession(hadPersistentSession, legacyToken);
        // Clear persisted session
        localStorage.removeItem('moodinfinite_cloud_user');
        _updateUI_loggedOut();
        _setMoodpromptsSyncState('signed-out');
        window.dispatchEvent(new CustomEvent('cloudsync:auth-changed', { detail: { loggedIn: false } }));
        showCloudToast('Signed out from Google Drive.', 'success');
    }

    // ─── SWITCH ACCOUNT ─────────────────────────────────────────────────────
    async function switchAccount() {
        const hadPersistentSession = _hasSessionHint();
        const legacyToken = _getLegacySessionToken();
        if (_accessToken && !hadPersistentSession) {
            window.google?.accounts?.oauth2?.revoke(_accessToken, () => { });
        }
        _accessToken = null;
        _tokenExpiry = 0;
        _userInfo = null;
        _folderId = null;
        _clearSyncTimer();
        _clearMpAutoSyncTimer();
        _mpBootstrappedForEmail = null;
        _lastMpRemoteCheckAt = 0;
        _mpPendingResync = false;
        _invalidateStorageCache();
        _backoffAttempts = 0;
        _backoffUntil = 0;
        _pollStep = 0;
        _pendingAutoSave = false;
        _revokeServerSession(hadPersistentSession, legacyToken);
        // Clear persisted session so we show the account picker freshly
        localStorage.removeItem('moodinfinite_cloud_user');
        _updateUI_loggedOut();
        _setMoodpromptsSyncState('signed-out');
        if (!_ready || !_tokenClient) {
            showCloudToast('Google sign-in is still loading. Try again in a moment.', 'error');
            return;
        }
        const useCodeFlow = Boolean(window.google?.accounts?.oauth2?.initCodeClient) && await _isPersistentAuthEnabled();
        if (useCodeFlow) {
            const switcher = window.google.accounts.oauth2.initCodeClient({
                client_id: GOOGLE_CLIENT_ID,
                scope: SCOPES,
                ux_mode: 'popup',
                select_account: true,
                callback: _handleCodeResponse,
                error_callback: _handleTokenError,
            });
            switcher.requestCode();
            return;
        }
        // Force account picker on next request
        _tokenClient.requestAccessToken({ prompt: 'select_account' });
    }

    // ─── PUBLIC SAVE & LOAD ─────────────────────────────────────────────────
    function _applySavedProjectMeta(project, result) {
        if (!project) return;
        if (!project.data) project.data = {};
        project.data._cloudSaved = Date.now();
        project.data._cloudFileId = result.id;
        if (result.modifiedTime) project.data._cloudModifiedTime = result.modifiedTime;
        if (result.version) project.data._cloudVersion = result.version;
        project.data._isDirty = false;
        project.data._needsMergeOrReload = false;
    }

    /**
     * Called when the user triggers "Save to Drive".
     * Serialises the current active project into a .mood blob and uploads it.
     */
    async function saveCurrentProject(isAutoSave = false, blobOptions = null) {
        try {
            setCloudStatus('syncing');

            if (!isAutoSave) {
                await _ensureAuth();
            } else if (!_isTokenValid()) {
                setCloudStatus('idle');
                return;
            }

            showCloudToast('Saving to Google Drive…', 'info');

            const activeProject = window.projects?.find(p => p.id === window.activeProjectId);
            const blob = await _buildProjectBlob(activeProject, blobOptions);
            if (!blob) { setCloudStatus('idle'); return; }

            const fileName = `${(activeProject?.name || 'moodboard').replace(/[^a-z0-9 _-]/gi, '_')}.mood`;
            const existingFileId = activeProject?.data?._cloudFileId || null;
            const needsConflict = Boolean(activeProject?.data?._needsMergeOrReload);
            const existingModifiedTime = activeProject?.data?._cloudModifiedTime || null;

            const result = await uploadFile(
                blob,
                fileName,
                activeProject?.type || 'moodinfinite',
                isAutoSave,
                existingFileId,
                needsConflict,
                existingModifiedTime
            );

            if (result?.keptDrive) {
                if (activeProject?.data?._needsMergeOrReload && result.id) {
                    const meta = (result.modifiedTime && result.version)
                        ? result
                        : await _fetchJSON(`${DRIVE_API}/files/${result.id}?fields=modifiedTime,version`, { headers: _driveHeaders() });
                    await _reloadActiveProject(result.id, meta, activeProject.id);
                } else {
                    setCloudStatus('synced');
                }
                return;
            }

            if (result?.id) {
                _applySavedProjectMeta(activeProject, result);
                _invalidateStorageCache();
                _pollStep = 0;
                _backoffAttempts = 0;
                _backoffUntil = 0;
                _lastCheckTime = Date.now();

                showCloudToast(`Saved "${fileName}" to Drive ✓`, 'success');
                setCloudStatus('synced');
                _scheduleNextPoll();
                window.MoodMetrics?.track?.('drive_sync');
                window.MoodShare?.notifyDriveFileSaved?.(result.id);
            } else {
                setCloudStatus('idle');
            }
        } catch (err) {
            console.error('[CloudSync] Save error:', err);
            showCloudToast('Failed to save to Drive.', 'error');
            setCloudStatus('error');
        }
    }

    async function saveProjectBundle(groupId, isAutoSave = false, options = {}) {
        try {
            if (!isAutoSave) setCloudStatus('syncing');
            if (!isAutoSave) {
                await _ensureAuth();
            } else if (!_isTokenValid()) {
                return null;
            }

            const group = window.getProjectGroup?.(groupId)
                || (Array.isArray(window.projectGroups) ? window.projectGroups.find((g) => g && String(g.id) === String(groupId)) : null);
            if (!group || typeof window.buildProjectBundleBlob !== 'function') {
                if (!isAutoSave) {
                    showCloudToast(_ct('cloudBundleSyncError', null, 'Could not sync the .moodbundle project with Google Drive.'), 'error');
                    updateBottomLeftIndicator();
                }
                return null;
            }

            if (!isAutoSave) {
                showCloudToast('Saving project bundle to Google Drive…', 'info');
            }

            const blob = await window.buildProjectBundleBlob(group.id, {
                includeGenMeta: options?.includeGenMeta !== false,
                includeMoodprompts: options?.includeMoodprompts !== false,
                optimizeForShare: Boolean(options && options.optimizeForShare),
            });
            if (!blob) {
                if (!isAutoSave) {
                    showCloudToast(_ct('cloudBundleSyncError', null, 'Could not sync the .moodbundle project with Google Drive.'), 'error');
                    updateBottomLeftIndicator();
                }
                return null;
            }

            const fileName = `${(group.name || 'project').replace(/[^a-z0-9 _-]/gi, '_').trim() || 'project'}.moodbundle`;
            const existingFileId = group._cloudBundleFileId || null;
            const needsConflict = Boolean(group._needsMergeOrReload);
            const existingModifiedTime = group._cloudBundleModifiedTime || null;

            const result = await uploadFile(
                blob,
                fileName,
                'moodbundle',
                isAutoSave,
                existingFileId,
                needsConflict,
                existingModifiedTime
            );

            if (result?.keptDrive) {
                if (result.id) {
                    group._cloudBundleFileId = result.id;
                    const meta = (result.modifiedTime && result.version)
                        ? result
                        : await _fetchJSON(`${DRIVE_API}/files/${encodeURIComponent(result.id)}?fields=id,name,modifiedTime,version`, { headers: _driveHeaders() });
                    await _reloadActiveProjectBundle(result.id, meta, group.id);
                    return { fileId: result.id, name: group.name, type: 'moodbundle', group, keptDrive: true };
                }
                updateBottomLeftIndicator();
                return null;
            }

            if (result?.id) {
                if (existingFileId && result.id === existingFileId && group._cloudBundleFileName && group._cloudBundleFileName !== fileName) {
                    await _renameDriveFile(result.id, fileName);
                }

                const groupBoards = window.getBoardsInGroup?.(group.id)
                    || (Array.isArray(window.projects) ? window.projects.filter((p) => p && String(p.groupId) === String(group.id)) : []);
                const maxBoardMod = groupBoards.reduce((m, b) => Math.max(m, Number(b?.data?._localModified) || 0), 0);

                group._cloudBundleFileId = result.id;
                group._cloudBundleFileName = fileName;
                group._cloudBundleModifiedTime = result.modifiedTime || group._cloudBundleModifiedTime || null;
                group._cloudBundleVersion = result.version || group._cloudBundleVersion || null;
                group._cloudBundleSaved = Math.max(Date.now(), Number(group.updatedAt) || 0, maxBoardMod);
                group._bundleDirty = false;
                group._needsMergeOrReload = false;

                for (const b of groupBoards) {
                    if (b?.data && !b.data._cloudFileId) {
                        b.data._isDirty = false;
                    }
                }

                if (typeof window.markMetaDirty === 'function') {
                    window.markMetaDirty('project_groups');
                    window.markMetaDirty('workspace');
                }
                if (typeof window.saveToBrowser === 'function') await window.saveToBrowser({ metaOnly: true });
                if (typeof window.renderTabs === 'function') window.renderTabs();

                _invalidateStorageCache();
                _pollStep = 0;
                _backoffAttempts = 0;
                _backoffUntil = 0;
                _lastCheckTime = Date.now();

                if (!isAutoSave) {
                    showCloudToast(
                        _ct('toastBundleSyncedDriveNamed', { name: group.name }, `Saved "${fileName}" to Drive ✓`),
                        'success'
                    );
                }
                updateBottomLeftIndicator();
                _scheduleNextPoll();
                window.MoodMetrics?.track?.('drive_sync', { boardType: 'moodbundle' });
                window.MoodShare?.notifyDriveFileSaved?.(result.id);
                return { fileId: result.id, name: group.name, type: 'moodbundle', group };
            }
            updateBottomLeftIndicator();
            return null;
        } catch (err) {
            console.error('[CloudSync] saveProjectBundle error:', err);
            if (!isAutoSave) {
                showCloudToast('Failed to save project bundle to Drive.', 'error');
                setCloudStatus('error');
            }
            return null;
        }
    }

    async function saveActiveTarget(isAutoSave = false, options = null) {
        const activeGroup = _getActiveProjectGroup();
        if (activeGroup) {
            return saveProjectBundle(activeGroup.id, isAutoSave, options || {});
        }
        return saveCurrentProject(isAutoSave, options);
    }

    async function ensureBundleSyncedForShare(groupId, options = {}) {
        const group = window.getProjectGroup?.(groupId)
            || (Array.isArray(window.projectGroups) ? window.projectGroups.find((g) => g && String(g.id) === String(groupId)) : null);
        if (!group) throw new Error('Project group not found for Share');
        const synced = await saveProjectBundle(group.id, false, options);
        const fileId = synced?.fileId || group._cloudBundleFileId;
        if (!fileId) throw new Error(_ct('cloudBundleSyncError', null, 'Could not sync the .moodbundle project with Google Drive.'));
        return { fileId, name: group.name, type: 'moodbundle', driveFileId: fileId, boardTitle: group.name, boardType: 'moodbundle' };
    }

    /**
     * Opens a Drive file picker dialog showing files in the Moodinfinite folder,
     * then loads the selected file into the app.
     */
    async function openFromDrive() {
        if (_openFromDriveInFlight) return null;
        _openFromDriveInFlight = true;
        try {
            try {
                setCloudStatus('syncing');
                const files = await listFiles();

                if (files.length === 0) {
                    showCloudToast('No projects found in your Moodinfinite Drive folder.', 'error');
                    setCloudStatus('idle');
                    return;
                }

                const fileId = await _showDriveFilePicker(files);
                if (!fileId) { setCloudStatus('idle'); return; }

                showCloudToast('Loading project from Drive…', 'info');

                // Get metadata first to store version/modifiedTime
                const meta = await _fetchJSON(`${DRIVE_API}/files/${fileId}?fields=id,name,modifiedTime,version,appProperties`, { headers: _driveHeaders() });

                const blob = await downloadFile(fileId);
                const file = new File([blob], meta.name || 'project.mood');

                const isGlobalSyncFile = meta?.appProperties?.boardType === 'moodprompts_global'
                    || /^moodprompts(?:_global)?\.mood$/i.test(String(meta?.name || ''));

                // Reuse the existing loadFileFromObject function (returns Promise<project | importResult>)
                const newProj = await window.loadFileFromObject(file, {
                    silentToast: true,
                    mergeGlobalSync: isGlobalSyncFile,
                });
                if (!newProj) {
                    throw new Error('Failed to unpack loaded project');
                }

                if (newProj.importedToMoodprompts) {
                    const mpStore = window.MoodpromptsManager?.getStore?.();
                    if (isGlobalSyncFile && mpStore && typeof mpStore === 'object') {
                        mpStore._cloudFileId = fileId;
                        if (meta.modifiedTime) mpStore._cloudModifiedTime = meta.modifiedTime;
                        if (meta.version) mpStore._cloudVersion = meta.version;
                        mpStore._cloudFileName = meta.name || 'moodprompts.mood';
                        const acctEmail = _getCurrentAccountEmail();
                        if (acctEmail) mpStore._cloudAccountEmail = acctEmail;
                        mpStore._cloudSaved = true;
                        if (newProj.mergeResult?.needsPush) {
                            const mpBlob = await _buildMoodpromptsBlob();
                            if (mpBlob) {
                                const patchRes = await _patchFile(fileId, mpBlob);
                                if (patchRes?.modifiedTime) mpStore._cloudModifiedTime = patchRes.modifiedTime;
                                if (patchRes?.version) mpStore._cloudVersion = patchRes.version;
                            }
                        }
                        mpStore._cloudDirty = false;
                        mpStore._cloudSavedAt = Number(mpStore.updatedAt) || Date.now();
                        await window.MoodStorage?.saveMoodpromptsStore?.(true, { fromCloudSync: true });
                        _lastMpRemoteCheckAt = Date.now();
                        _setMoodpromptsSyncState('synced');
                    }
                    _pollStep = 0;
                    _backoffAttempts = 0;
                    _backoffUntil = 0;
                    _lastCheckTime = Date.now();
                    const toastMsg = window.MoodI18n?.t?.('importedDrivePromptsToast', { count: newProj.importedCount });
                    showCloudToast(
                        toastMsg && toastMsg !== 'importedDrivePromptsToast'
                            ? toastMsg
                            : `Imported ${newProj.importedCount} prompts from Drive into Moodprompts.`,
                        'success'
                    );
                    updateBottomLeftIndicator();
                    if (isGlobalSyncFile) _scheduleNextPoll();
                    setCloudStatus('synced');
                    return newProj;
                }

                if (newProj.importedProjectBundle && newProj.group) {
                    const boardsList = Array.isArray(newProj.boards) ? newProj.boards : [];
                    const maxBoardMod = boardsList.reduce((m, b) => Math.max(m, Number(b?.data?._localModified) || 0), 0);
                    newProj.group._cloudBundleFileId = fileId;
                    newProj.group._cloudBundleFileName = meta.name || `${newProj.group.name || 'project'}.moodbundle`;
                    newProj.group._cloudBundleModifiedTime = meta.modifiedTime || null;
                    newProj.group._cloudBundleVersion = meta.version || null;
                    newProj.group._cloudBundleSaved = Math.max(Date.now(), Number(newProj.group.updatedAt) || 0, maxBoardMod);
                    newProj.group._bundleDirty = false;
                    newProj.group._needsMergeOrReload = false;
                    for (const b of boardsList) {
                        if (b?.data && !b.data._cloudFileId) b.data._isDirty = false;
                    }
                    if (typeof window.markMetaDirty === 'function') {
                        window.markMetaDirty('project_groups');
                        window.markMetaDirty('workspace');
                    }
                    if (typeof window.saveToBrowser === 'function') await window.saveToBrowser({ metaOnly: true });
                    if (typeof window.renderTabs === 'function') window.renderTabs();
                    if (!meta.appProperties || meta.appProperties.boardType !== 'moodbundle') {
                        _updateMetadata(fileId, 'moodbundle');
                    }
                    _pollStep = 0;
                    _backoffAttempts = 0;
                    _backoffUntil = 0;
                    _lastCheckTime = Date.now();
                    updateBottomLeftIndicator();
                    _scheduleNextPoll();
                    showCloudToast(
                        window.MoodI18n?.t?.('toastBundleImported', { name: newProj.group.name, count: boardsList.length })
                            || `Loaded project bundle "${newProj.group.name}" from Drive.`,
                        'success'
                    );
                    return newProj;
                }

                if (!newProj.data) newProj.data = {};
                newProj.data._cloudFileId = fileId;
                newProj.data._cloudModifiedTime = meta.modifiedTime;
                newProj.data._cloudVersion = meta.version;
                newProj.data._cloudSaved = Date.now();
                newProj.data._isDirty = false;
                newProj.data._needsMergeOrReload = false;
                _pollStep = 0;
                _backoffAttempts = 0;
                _backoffUntil = 0;
                _lastCheckTime = Date.now();
                updateBottomLeftIndicator();
                _scheduleNextPoll();

                // If boardType is not set in Drive metadata, update it now
                if (newProj.type && (!meta.appProperties || !meta.appProperties.boardType)) {
                    _updateMetadata(fileId, newProj.type);
                }

                setCloudStatus('synced');
            } catch (err) {
                console.error('[CloudSync] Load error:', err);
                showCloudToast('Failed to load from Drive.', 'error');
                setCloudStatus('error');
            }
        } finally {
            _openFromDriveInFlight = false;
        }
    }

    function _inferBoardType(file) {
        const rawProp = file?.appProperties?.boardType;
        if (rawProp && Object.prototype.hasOwnProperty.call(BOARD_TYPE_LABELS, rawProp)) {
            return rawProp;
        }
        const name = String(file?.name || '').toLowerCase();
        if (name.endsWith('.moodbundle')) return 'moodbundle';
        if (/^moodprompts(?:_global)?\.mood$/i.test(name)) return 'moodprompts_global';
        return 'unknown';
    }

    // ─── DRIVE FILE PICKER ───────────────────────────────────────────────────
    function _showDriveFilePicker(files) {
        return new Promise(resolve => {
            const overlay    = document.getElementById('cloud-picker-overlay');
            const list       = document.getElementById('cloud-picker-list');
            const cancelBtn  = document.getElementById('cloud-picker-cancel');
            const sortSel    = document.getElementById('cloud-picker-sort');
            const storageEl  = document.getElementById('cloud-picker-storage');

            let currentFiles = [...files];
            let currentSort = sortSel?.value || 'modified-desc';

            // ── Compute app storage directly from the files list (no extra API call) ──
            function _updateStorageLabel() {
                const totalAppBytes = currentFiles.reduce((s, f) => s + parseInt(f.size || 0, 10), 0);
                if (storageEl) {
                    const count = currentFiles.length;
                    const projectsWord = _ct(count === 1 ? 'projectSingular' : 'projectPlural', null, count === 1 ? 'project' : 'projects');
                    storageEl.textContent = _ct(
                        'storageSummary',
                        { count, projectsWord, size: _fmtBytes(totalAppBytes) },
                        `${count} ${projectsWord} · ${_fmtBytes(totalAppBytes)} used by Moodinfinite`
                    );
                }
            }
            _updateStorageLabel();

            function _sortFiles(arr, key) {
                const sorted = [...arr];
                switch (key) {
                    case 'modified-desc': sorted.sort((a, b) => new Date(b.modifiedTime) - new Date(a.modifiedTime)); break;
                    case 'modified-asc':  sorted.sort((a, b) => new Date(a.modifiedTime) - new Date(b.modifiedTime)); break;
                    case 'created-desc':  sorted.sort((a, b) => new Date(b.createdTime)  - new Date(a.createdTime));  break;
                    case 'size-desc':     sorted.sort((a, b) => parseInt(b.size || 0) - parseInt(a.size || 0));        break;
                    case 'size-asc':      sorted.sort((a, b) => parseInt(a.size || 0) - parseInt(b.size || 0));        break;
                    case 'name-asc':      sorted.sort((a, b) => a.name.localeCompare(b.name));                         break;
                    case 'name-desc':     sorted.sort((a, b) => b.name.localeCompare(a.name));                         break;
                    case 'type-asc':
                        sorted.sort((a, b) => {
                            const typeA = BOARD_TYPE_LABELS[_inferBoardType(a)] || BOARD_TYPE_LABELS['unknown'];
                            const typeB = BOARD_TYPE_LABELS[_inferBoardType(b)] || BOARD_TYPE_LABELS['unknown'];
                            const cmp = typeA.localeCompare(typeB);
                            if (cmp !== 0) return cmp;
                            return a.name.localeCompare(b.name);
                        });
                        break;
                    case 'type-desc':
                        sorted.sort((a, b) => {
                            const typeA = BOARD_TYPE_LABELS[_inferBoardType(a)] || BOARD_TYPE_LABELS['unknown'];
                            const typeB = BOARD_TYPE_LABELS[_inferBoardType(b)] || BOARD_TYPE_LABELS['unknown'];
                            const cmp = typeB.localeCompare(typeA);
                            if (cmp !== 0) return cmp;
                            return a.name.localeCompare(b.name);
                        });
                        break;
                }
                return sorted;
            }

            function _renderList(arr) {
                list.innerHTML = '';
                const sorted = _sortFiles(arr, currentSort);
                if (sorted.length === 0) {
                    list.innerHTML = `<div class="cloud-picker-empty"><span>No projects found</span></div>`;
                    return;
                }
                sorted.forEach(f => {
                    const item = document.createElement('div');
                    item.className = 'cloud-picker-item';
                    const date = new Date(f.modifiedTime).toLocaleDateString();
                    const sizeStr = _fmtBytes(parseInt(f.size || 0, 10));

                    const boardType = _inferBoardType(f);
                    const typeLabel = BOARD_TYPE_LABELS[boardType] || BOARD_TYPE_LABELS['unknown'];
                    const typeIcon  = BOARD_TYPE_ICONS[boardType] || BOARD_TYPE_ICONS['unknown'];
                    const typeColor = BOARD_TYPE_COLORS[boardType] || BOARD_TYPE_COLORS['unknown'];

                    item.innerHTML = `
                        <iconify-icon class="cloud-picker-icon" icon="${_escapeHTML(typeIcon)}" style="color: ${_escapeHTML(typeColor)}; font-size: 18px; width: 18px; height: 18px;" width="18" height="18"></iconify-icon>
                        <div class="cloud-picker-info">
                            <span class="cloud-picker-name">${_escapeHTML(f.name)}</span>
                            <span class="cloud-picker-meta">${_escapeHTML(date)} · ${_escapeHTML(sizeStr)} · ${_escapeHTML(typeLabel)}</span>
                        </div>
                        <button class="cloud-picker-delete-btn"><iconify-icon icon="lucide:trash-2"></iconify-icon></button>
                    `;
                    item.addEventListener('click', (e) => {
                        if (!e.target.closest('.cloud-picker-delete-btn')) {
                            finishSelection(f.id);
                        }
                    });
                    item.querySelector('.cloud-picker-delete-btn').addEventListener('click', async (e) => {
                        e.stopPropagation();
                        if (await _showDeleteConfirmDialog(f.name)) {
                            try {
                                await deleteFile(f.id);
                                currentFiles = currentFiles.filter(itemFile => itemFile.id !== f.id);
                                _invalidateStorageCache();
                                _updateStorageLabel();
                                _renderList(currentFiles);
                            } catch (err) {
                                console.error('[CloudSync] Delete error:', err);
                                showCloudToast('Failed to delete file from Drive.', 'error');
                            }
                        }
                    });
                    list.appendChild(item);
                });
            }

            let settled = false;
            function cleanup(returnValue) {
                cancelBtn.onclick = null;
                _activeModalCancels.delete('cloud-picker-overlay');
                _closeCloudDialog(overlay, returnValue);
            }
            function finishSelection(fileId) {
                if (settled) return;
                settled = true;
                cleanup('confirm');
                resolve(fileId);
            }
            function onCancel() {
                if (settled) return;
                settled = true;
                cleanup('cancel');
                resolve(null);
            }

            _renderList(currentFiles);
            if (sortSel) sortSel.onchange = () => { currentSort = sortSel.value; _renderList(currentFiles); };
            _activeModalCancels.set('cloud-picker-overlay', onCancel);
            cancelBtn.onclick = onCancel;
            _openCloudDialog(overlay, cancelBtn, onCancel);
        });
    }

    function _stripCloudSyncKeys(dataObj) {
        if (!dataObj || typeof dataObj !== 'object') return;
        if (typeof window._stripSyncMetadata === 'function') {
            window._stripSyncMetadata(dataObj);
            return;
        }
        delete dataObj.globalImageCache;
        delete dataObj.globalVideoCache;
        delete dataObj._cloudFileId;
        delete dataObj._cloudFileName;
        delete dataObj._cloudModifiedTime;
        delete dataObj._cloudVersion;
        delete dataObj._cloudSaved;
        delete dataObj._cloudSavedAt;
        delete dataObj._cloudAccountEmail;
        delete dataObj._cloudDirty;
        delete dataObj._cloudSynced;
        delete dataObj._localModified;
        delete dataObj._isDirty;
        delete dataObj._needsMergeOrReload;
        delete dataObj._shareId;
    }

    function _parseDataImageUri(dataUrl) {
        if (typeof dataUrl !== 'string') return null;
        const match = /^data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
        if (!match) return null;
        const subtype = match[1].toLowerCase();
        const extMap = {
            png: 'png',
            jpeg: 'jpg',
            jpg: 'jpg',
            webp: 'webp',
            gif: 'gif',
            avif: 'avif',
            bmp: 'bmp',
            'svg+xml': 'svg',
        };
        return {
            ext: extMap[subtype] || 'png',
            base64: match[2].replace(/\s+/g, ''),
        };
    }

    // ─── BUILD PROJECT BLOB ──────────────────────────────────────────────────
    /**
     * Replicates the zip-building logic from saveProject() but returns a Blob
     * instead of triggering a download.
     */
    function _buildProjectBlob(t, options = null) {
        return new Promise((resolve, reject) => {
            if (!t) { resolve(null); return; }
            const maxDim = (options && options.optimizeForShare) ? 2048 : 0;
            const webpQuality = maxDim > 0 ? 0.84 : 0.9;

            if (t.type === 'moodinfinite' && t.id === window.activeProjectId && typeof window.syncActiveMoodboard === 'function') {
                window.syncActiveMoodboard();
            }

            const zip = new window.JSZip();
            const folderName = t.name.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'moodboard';
            const rootDir = zip.folder(folderName);

            const _packImageEntryForDrive = (imgFolder, id, rawVal, localCache, sourceCacheKey = null) => new Promise((res) => {
                const lookupId = sourceCacheKey || id;
                const b64 = rawVal;
                const cachedBlob = (typeof window !== 'undefined' && window.MoodStorage && typeof window.MoodStorage.getMediaBlob === 'function')
                    ? (window.MoodStorage.getMediaBlob(lookupId) || window.MoodStorage.getMediaBlob(id))
                    : null;
                const srcStr = typeof b64 === 'string' ? b64.trim() : '';
                const isDataImg = srcStr.startsWith('data:image');
                const isBlobImg = srcStr.startsWith('blob:');
                if (!isDataImg && !isBlobImg && !cachedBlob) {
                    if (b64 !== undefined) localCache[id] = b64;
                    return res();
                }

                if (isDataImg) {
                    const parsed = _parseDataImageUri(srcStr);
                    if (parsed && (parsed.ext === 'gif' || parsed.ext === 'svg')) {
                        imgFolder.file(`${id}.${parsed.ext}`, parsed.base64, { base64: true });
                        localCache[id] = `images/${id}.${parsed.ext}`;
                        return res();
                    }
                } else if (cachedBlob && (cachedBlob.type === 'image/gif' || cachedBlob.type === 'image/svg+xml')) {
                    const ext = cachedBlob.type === 'image/gif' ? 'gif' : 'svg';
                    imgFolder.file(`${id}.${ext}`, cachedBlob);
                    localCache[id] = `images/${id}.${ext}`;
                    return res();
                }

                if (!maxDim && (_webpBlobCache[lookupId] || _webpBlobCache[id])) {
                    imgFolder.file(`${id}.webp`, _webpBlobCache[lookupId] || _webpBlobCache[id]);
                    localCache[id] = `images/${id}.webp`;
                    return res();
                }

                let objectUrlForBlob = '';
                const loadSrc = (isDataImg || isBlobImg)
                    ? srcStr
                    : ((typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && cachedBlob)
                        ? (objectUrlForBlob = URL.createObjectURL(cachedBlob))
                        : '');
                const cleanup = () => {
                    if (objectUrlForBlob && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                        try { URL.revokeObjectURL(objectUrlForBlob); } catch (_) {}
                    }
                };
                const fallbackToDataUrl = () => {
                    if (isDataImg) {
                        localCache[id] = b64;
                        return res();
                    }
                    const tryBlobFetch = isBlobImg && typeof fetch === 'function'
                        ? fetch(srcStr).then((r) => r.blob()).then((blob) => {
                            if (!blob || !blob.size) return '';
                            const ext = blob.type === 'image/jpeg' ? 'jpg'
                                : blob.type === 'image/png' ? 'png'
                                    : blob.type === 'image/gif' ? 'gif'
                                        : blob.type === 'image/svg+xml' ? 'svg' : 'webp';
                            imgFolder.file(`${id}.${ext}`, blob);
                            return `images/${id}.${ext}`;
                        }).catch(() => '')
                        : Promise.resolve('');
                    tryBlobFetch.then((packedRel) => {
                        if (packedRel) {
                            localCache[id] = packedRel;
                            return res();
                        }
                        const resolver = typeof window !== 'undefined' && window.MoodStorage && typeof window.MoodStorage.resolveImageDataUrl === 'function'
                            ? window.MoodStorage.resolveImageDataUrl(lookupId)
                            : Promise.resolve('');
                        Promise.resolve(resolver).then((url) => {
                            if (url) localCache[id] = url;
                            else if (b64 !== undefined && !isBlobImg) localCache[id] = b64;
                            res();
                        }).catch(() => res());
                    });
                };
                if (!loadSrc) return fallbackToDataUrl();

                const img = new Image();
                img.onload = () => {
                    const rawW = img.width || 1;
                    const rawH = img.height || 1;
                    const scale = (maxDim > 0 && Math.max(rawW, rawH) > maxDim)
                        ? (maxDim / Math.max(rawW, rawH))
                        : 1;
                    const c = document.createElement('canvas');
                    c.width = Math.max(1, Math.round(rawW * scale));
                    c.height = Math.max(1, Math.round(rawH * scale));
                    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                    c.toBlob((blob) => {
                        cleanup();
                        if (blob) {
                            if (!maxDim) _webpBlobCache[lookupId] = blob;
                            imgFolder.file(`${id}.webp`, blob);
                            localCache[id] = `images/${id}.webp`;
                            res();
                        } else {
                            fallbackToDataUrl();
                        }
                    }, 'image/webp', webpQuality);
                };
                img.onerror = () => {
                    cleanup();
                    fallbackToDataUrl();
                };
                img.src = loadSrc;
            });

            if (t.type === 'moodinfinite') {
                const items = t.data.items;
                const imgFolder = rootDir.folder('images');
                const canvasSettings = (typeof window.getCanvasSettings === 'function' ? window.getCanvasSettings() : {}) || {};
                const eJSON = {
                    items: window.serializeItems(items),
                    bookmarks: Array.isArray(t.data.bookmarks) ? t.data.bookmarks : [],
                    snapshots: Array.isArray(t.data.snapshots) ? t.data.snapshots : [],
                    cameraOffset: t.data.cameraOffset,
                    cameraZoom: t.data.cameraZoom,
                    canvasBackgroundColor: t.data.canvasBackgroundColor,
                    accentColor: t.data.accentColor,
                    gridColor: t.data.gridColor,
                    showGrid: t.data.showGrid ?? canvasSettings.showGrid ?? true,
                    snapToGrid: t.data.snapToGrid ?? canvasSettings.snapToGrid ?? true,
                    showDropShadow: t.data.showDropShadow ?? canvasSettings.showDropShadow ?? true,
                    gridSize: t.data.gridSize ?? canvasSettings.gridSize ?? 50,
                    gridOpacity: t.data.gridOpacity ?? canvasSettings.gridOpacity ?? 0.05,
                };

                const cache = window.globalImageCache || {};
                const videoCache = window.globalVideoCache || {};
                const usedIds = new Set();
                const usedVideoIds = new Set();
                const usedFileIds = new Set();
                const extractIds = arr => arr?.forEach(i => {
                    if (!i || typeof i !== 'object') return;
                    if (i.type === 'image' && i.imageId) usedIds.add(i.imageId);
                    if (i.type === 'video' && i.videoId) usedVideoIds.add(i.videoId);
                    if ((i.type === 'pdf' || i.type === 'audio') && i.fileId) usedFileIds.add(i.fileId);
                    if (i.type === 'grid' && i.cells && typeof i.cells === 'object') {
                        Object.values(i.cells).forEach(cell => {
                            if (cell && cell.imageId) usedIds.add(cell.imageId);
                        });
                    }
                    if (i.type === 'group' && i.items) extractIds(i.items);
                });
                extractIds(items);
                if (Array.isArray(t.data.snapshots)) {
                    t.data.snapshots.forEach((snap) => extractIds(snap?.items));
                }

                const localCache = {};
                const localVideoCache = {};
                const localFileCache = {};
                const promises = Array.from(usedIds).map((id) =>
                    _packImageEntryForDrive(imgFolder, id, cache[id], localCache, id)
                );

                const videoFolder = rootDir.folder('videos');
                const videoPromises = Array.from(usedVideoIds).map(id => new Promise(res => {
                    const videoData = videoCache[id];
                    if (!videoData) return res();
                    if (videoData instanceof Blob) {
                        videoFolder.file(`${id}.bin`, videoData);
                        localVideoCache[id] = `videos/${id}.bin`;
                        res();
                    } else {
                        localVideoCache[id] = videoData;
                        res();
                    }
                }));

                const fileFolder = rootDir.folder('files');
                const fileMetaGetter = typeof window !== 'undefined' ? window.MoodStorage?.getFileMeta : null;
                Array.from(usedFileIds).forEach((fid) => {
                    const fEntry = (typeof fileMetaGetter === 'function' ? fileMetaGetter(fid) : null) || window.globalFileCache?.[fid];
                    const fBlob = fEntry?.blob || (fEntry instanceof Blob ? fEntry : null);
                    if (!fBlob) return;
                    const mime = String(fEntry?.mime || fBlob.type || 'application/octet-stream');
                    const ext = mime.includes('pdf') ? 'pdf'
                        : (mime.includes('webm') ? 'webm'
                            : (mime.includes('ogg') ? 'ogg'
                                : (mime.includes('mpeg') ? 'mp3'
                                    : (mime.includes('wav') ? 'wav' : 'bin'))));
                    fileFolder.file(`${fid}.${ext}`, fBlob);
                    localFileCache[fid] = {
                        path: `files/${fid}.${ext}`,
                        name: fEntry?.name || `${fid}.${ext}`,
                        mime,
                        size: Number(fEntry?.size) || fBlob.size || 0,
                    };
                });

                Promise.all([...promises, ...videoPromises]).then(() => {
                    _stripCloudSyncKeys(eJSON);
                    eJSON.globalImageCache = localCache;
                    eJSON.globalVideoCache = localVideoCache;
                    eJSON.globalFileCache = localFileCache;
                    rootDir.file('data.json', JSON.stringify(eJSON, null, 2));
                    zip.generateAsync({ type: 'blob' }).then(resolve).catch(reject);
                }).catch(reject);

            } else if (t.type === 'storyflow' || t.type === 'moodgantt') {
                const cleanData = JSON.parse(JSON.stringify(t.data || {}));
                _stripCloudSyncKeys(cleanData);
                const cache = window.globalImageCache || {};
                const imgFolder = rootDir.folder('images');
                const localCache = {};
                const packPromises = [];
                const queuedIds = new Set();
                const assignedBySrc = new Map();
                let inlineIdx = 0;

                const resolveDriveMediaRef = (rawRef, fallbackPrefix) => {
                    const trimmed = typeof rawRef === 'string' ? rawRef.trim() : '';
                    if (!trimmed) return null;
                    if (Object.prototype.hasOwnProperty.call(cache, trimmed) && cache[trimmed]) {
                        return { cacheId: trimmed, srcVal: cache[trimmed], sourceCacheKey: trimmed };
                    }
                    const reverseKey = Object.keys(cache).find((k) => cache[k] === trimmed);
                    if (reverseKey) {
                        return { cacheId: reverseKey, srcVal: cache[reverseKey], sourceCacheKey: reverseKey };
                    }
                    const existingBlob = (typeof window !== 'undefined' && window.MoodStorage && typeof window.MoodStorage.getMediaBlob === 'function')
                        ? window.MoodStorage.getMediaBlob(trimmed)
                        : null;
                    if (existingBlob) {
                        return { cacheId: trimmed, srcVal: '', sourceCacheKey: trimmed };
                    }
                    if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
                        if (assignedBySrc.has(trimmed)) {
                            return assignedBySrc.get(trimmed);
                        }
                        const cacheId = `${fallbackPrefix}_${Date.now()}_${inlineIdx++}`;
                        const info = { cacheId, srcVal: trimmed, sourceCacheKey: null };
                        assignedBySrc.set(trimmed, info);
                        return info;
                    }
                    return null;
                };

                const queuePack = (info) => {
                    if (!info || !info.cacheId || queuedIds.has(info.cacheId)) return;
                    queuedIds.add(info.cacheId);
                    packPromises.push(
                        _packImageEntryForDrive(imgFolder, info.cacheId, info.srcVal, localCache, info.sourceCacheKey)
                    );
                };

                if (t.type === 'storyflow' && Array.isArray(cleanData.frames)) {
                    for (const frame of cleanData.frames) {
                        if (!frame || typeof frame !== 'object') continue;
                        const rawRef = (typeof frame.image === 'string' && frame.image.trim())
                            || (typeof frame.imageId === 'string' && frame.imageId.trim())
                            || '';
                        const info = resolveDriveMediaRef(rawRef, 'sf_img');
                        if (info) {
                            frame.image = info.cacheId;
                            frame.imageId = info.cacheId;
                            queuePack(info);
                        }
                    }
                } else if (t.type === 'moodgantt' && Array.isArray(cleanData.groups)) {
                    for (const g of cleanData.groups) {
                        for (const task of g?.tasks || []) {
                            if (!task || typeof task.attachment !== 'string' || !task.attachment.trim()) continue;
                            const info = resolveDriveMediaRef(task.attachment, 'gantt_att');
                            if (info) {
                                task.attachment = info.cacheId;
                                queuePack(info);
                            }
                        }
                    }
                }

                Promise.all(packPromises).then(() => {
                    if (Object.keys(localCache).length > 0) {
                        cleanData.globalImageCache = localCache;
                    }
                    rootDir.file('data.json', JSON.stringify(cleanData, null, 2));
                    zip.generateAsync({ type: 'blob' }).then(resolve).catch(reject);
                }).catch(reject);
            } else {
                resolve(null);
            }
        });
    }

    async function _buildMoodpromptsBlob() {
        const store = window.MoodpromptsManager?.getStore?.();
        if (!store || typeof window.JSZip !== 'function') return null;

        const zip = new window.JSZip();
        const rootDir = zip.folder('moodprompts');
        const imgFolder = rootDir.folder('images');

        const payload = JSON.parse(JSON.stringify({
            format: 'moodprompts_global',
            schemaVersion: 2,
            updatedAt: Number(store.updatedAt) || Date.now(),
            prompts: Array.isArray(store.prompts) ? store.prompts : [],
            variables: (store.variables && typeof store.variables === 'object') ? store.variables : {},
            variableMeta: (store.variableMeta && typeof store.variableMeta === 'object') ? store.variableMeta : {},
            customProviders: Array.isArray(store.customProviders) ? store.customProviders : [],
            deletedPrompts: (store.deletedPrompts && typeof store.deletedPrompts === 'object') ? store.deletedPrompts : {},
            deletedCustomProviders: (store.deletedCustomProviders && typeof store.deletedCustomProviders === 'object') ? store.deletedCustomProviders : {},
        }));
        _stripCloudSyncKeys(payload);

        const cache = window.globalImageCache || {};
        const localCache = {};
        const usedIds = new Set();
        let inlineIdx = 0;

        for (const p of payload.prompts) {
            if (!p || typeof p !== 'object') continue;
            for (const key of ['image1Id', 'image2Id', 'image1', 'image2']) {
                const ref = p[key];
                if (typeof ref !== 'string' || !ref.trim()) continue;
                const cleanRef = ref.trim();
                if (cache[cleanRef] && typeof cache[cleanRef] === 'string') {
                    usedIds.add(cleanRef);
                } else if (/^data:image\//i.test(cleanRef)) {
                    const existingKey = Object.keys(cache).find(k => cache[k] === cleanRef);
                    const targetKey = existingKey || `mp_inline_${Date.now()}_${inlineIdx++}`;
                    if (!localCache[targetKey]) {
                        const parsed = _parseDataImageUri(cleanRef);
                        if (parsed) {
                            imgFolder.file(`${targetKey}.${parsed.ext}`, parsed.base64, { base64: true });
                            localCache[targetKey] = `images/${targetKey}.${parsed.ext}`;
                        }
                    }
                    p[key] = targetKey;
                }
            }
        }

        const packTasks = Array.from(usedIds).map((id) => new Promise((res) => {
            const b64 = cache[id];
            const cachedBlob = (typeof window !== 'undefined' && window.MoodStorage && typeof window.MoodStorage.getMediaBlob === 'function')
                ? window.MoodStorage.getMediaBlob(id)
                : null;
            const srcStr = typeof b64 === 'string' ? b64.trim() : '';
            const isDataImg = srcStr.startsWith('data:image');
            const isBlobImg = srcStr.startsWith('blob:');
            if (!isDataImg && !isBlobImg && !cachedBlob) {
                if (b64 !== undefined) localCache[id] = b64;
                return res();
            }

            const parsed = isDataImg ? _parseDataImageUri(srcStr) : null;
            if (parsed && (parsed.ext === 'gif' || parsed.ext === 'svg')) {
                imgFolder.file(`${id}.${parsed.ext}`, parsed.base64, { base64: true });
                localCache[id] = `images/${id}.${parsed.ext}`;
                return res();
            }
            if (!isDataImg && cachedBlob && (cachedBlob.type === 'image/gif' || cachedBlob.type === 'image/svg+xml')) {
                const ext = cachedBlob.type === 'image/gif' ? 'gif' : 'svg';
                imgFolder.file(`${id}.${ext}`, cachedBlob);
                localCache[id] = `images/${id}.${ext}`;
                return res();
            }

            if (_webpBlobCache[id]) {
                imgFolder.file(`${id}.webp`, _webpBlobCache[id]);
                localCache[id] = `images/${id}.webp`;
                return res();
            }

            const fallbackUnpacked = () => {
                if (parsed) {
                    imgFolder.file(`${id}.${parsed.ext}`, parsed.base64, { base64: true });
                    localCache[id] = `images/${id}.${parsed.ext}`;
                    return res();
                }
                const resolver = typeof window !== 'undefined' && window.MoodStorage && typeof window.MoodStorage.resolveImageDataUrl === 'function'
                    ? window.MoodStorage.resolveImageDataUrl(id)
                    : Promise.resolve('');
                Promise.resolve(resolver).then((url) => {
                    if (url) localCache[id] = url;
                    else if (b64 !== undefined && !isBlobImg) localCache[id] = b64;
                    res();
                }).catch(() => res());
            };

            let objectUrlForBlob = '';
            const loadSrc = (isDataImg || isBlobImg)
                ? srcStr
                : ((typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && cachedBlob)
                    ? (objectUrlForBlob = URL.createObjectURL(cachedBlob))
                    : '');

            if (!loadSrc || typeof Image === 'undefined' || typeof document === 'undefined') {
                return fallbackUnpacked();
            }

            const cleanup = () => {
                if (objectUrlForBlob && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                    try { URL.revokeObjectURL(objectUrlForBlob); } catch (_) {}
                }
            };

            const img = new Image();
            img.onload = () => {
                try {
                    const c = document.createElement('canvas');
                    c.width = img.width || 1;
                    c.height = img.height || 1;
                    const cctx = c.getContext('2d');
                    if (!cctx || typeof c.toBlob !== 'function') {
                        cleanup();
                        return fallbackUnpacked();
                    }
                    cctx.drawImage(img, 0, 0);
                    c.toBlob((blob) => {
                        cleanup();
                        if (blob) {
                            _webpBlobCache[id] = blob;
                            imgFolder.file(`${id}.webp`, blob);
                            localCache[id] = `images/${id}.webp`;
                            res();
                        } else {
                            fallbackUnpacked();
                        }
                    }, 'image/webp', 0.9);
                } catch (_) {
                    cleanup();
                    fallbackUnpacked();
                }
            };
            img.onerror = () => {
                cleanup();
                fallbackUnpacked();
            };
            img.src = loadSrc;
        }));

        await Promise.all(packTasks);
        payload.globalImageCache = localCache;
        rootDir.file('data.json', JSON.stringify(payload, null, 2));
        return zip.generateAsync({ type: 'blob' });
    }

    const MP_SYNC_FALLBACK_LABELS = {
        'signed-out': 'Sign in to sync Moodprompts with Google Drive',
        'synced': 'Moodprompts synced with Google Drive',
        'syncing': 'Syncing Moodprompts with Google Drive…',
        'pending': 'Unsaved Moodprompts changes, syncing to Drive…',
        'offline': 'Offline. Moodprompts changes saved locally and queued for Drive',
        'error': 'Moodprompts Drive sync error, click to retry',
    };

    const MP_SYNC_I18N_KEYS = {
        'signed-out': 'mpSyncSignedOut',
        'synced': 'mpSyncSynced',
        'syncing': 'mpSyncSyncing',
        'pending': 'mpSyncPending',
        'offline': 'mpSyncOffline',
        'error': 'mpSyncError',
    };

    const MP_SYNC_ICONS = {
        'signed-out': 'lucide:cloud-off',
        'synced': 'lucide:cloud',
        'syncing': 'lucide:cloud-sync',
        'pending': 'lucide:cloud',
        'offline': 'lucide:cloud-off',
        'error': 'lucide:cloud-alert',
    };

    function _getCurrentAccountEmail() {
        return String(_userInfo?.email || '').trim().toLowerCase();
    }

    function _hasLocalMoodpromptsContent(store) {
        if (!store || typeof store !== 'object') return false;
        if (Array.isArray(store.prompts) && store.prompts.length > 0) return true;
        if (store.variables && typeof store.variables === 'object' && Object.keys(store.variables).length > 0) return true;
        if (Array.isArray(store.customProviders) && store.customProviders.length > 0) return true;
        if (store.deletedPrompts && typeof store.deletedPrompts === 'object' && Object.keys(store.deletedPrompts).length > 0) return true;
        if (store.deletedCustomProviders && typeof store.deletedCustomProviders === 'object' && Object.keys(store.deletedCustomProviders).length > 0) return true;
        return false;
    }

    function _reconcileMoodpromptsAccount(store) {
        if (!store || typeof store !== 'object') return false;
        const currentEmail = _getCurrentAccountEmail();
        if (!currentEmail) return false;
        const prevEmail = typeof store._cloudAccountEmail === 'string'
            ? store._cloudAccountEmail.trim().toLowerCase()
            : '';
        if (prevEmail && prevEmail !== currentEmail) {
            delete store._cloudFileId;
            delete store._cloudModifiedTime;
            delete store._cloudVersion;
            delete store._cloudSavedAt;
            store._cloudSaved = false;
            store._cloudAccountEmail = currentEmail;
            if (_hasLocalMoodpromptsContent(store)) {
                store._cloudDirty = true;
            }
            return true;
        }
        if (!prevEmail) {
            store._cloudAccountEmail = currentEmail;
        }
        return false;
    }

    function _getLinkedMoodpromptsFileId() {
        const store = window.MoodpromptsManager?.getStore?.();
        if (!store || typeof store._cloudFileId !== 'string' || !store._cloudFileId) return null;
        const currentEmail = _getCurrentAccountEmail();
        const linkedEmail = typeof store._cloudAccountEmail === 'string'
            ? store._cloudAccountEmail.trim().toLowerCase()
            : '';
        if (linkedEmail && currentEmail && linkedEmail !== currentEmail) return null;
        return store._cloudFileId;
    }

    function _isMoodpromptsDirty(store) {
        if (!store || typeof store !== 'object') return false;
        if (store._cloudDirty === true) return true;
        const mpUpdated = Number(store.updatedAt) || 0;
        if (store._cloudSavedAt == null && store._cloudSaved === true) {
            store._cloudSavedAt = mpUpdated;
        }
        const mpSavedAt = Number(store._cloudSavedAt) || 0;
        if (mpUpdated > mpSavedAt) return true;
        if (!_getLinkedMoodpromptsFileId() && _hasLocalMoodpromptsContent(store)) return true;
        return false;
    }

    function _clearMpAutoSyncTimer() {
        if (_mpAutoSyncTimer) {
            clearTimeout(_mpAutoSyncTimer);
            _mpAutoSyncTimer = null;
        }
    }

    function _setMoodpromptsSyncState(nextState) {
        const validState = Object.prototype.hasOwnProperty.call(MP_SYNC_ICONS, nextState) ? nextState : 'signed-out';
        _mpSyncState = validState;
        const btn = document.getElementById('mp-drive-sync-btn');
        if (!btn) return;
        if (window.__moodShareViewerMode) {
            btn.hidden = true;
            return;
        }
        btn.hidden = false;
        btn.dataset.syncState = validState;
        btn.setAttribute('aria-busy', validState === 'syncing' ? 'true' : 'false');
        const key = MP_SYNC_I18N_KEYS[validState];
        const translated = window.MoodI18n?.t?.(key);
        const label = (translated && translated !== key) ? translated : MP_SYNC_FALLBACK_LABELS[validState];
        btn.title = label;
        btn.setAttribute('aria-label', label);
        const iconEl = document.getElementById('mp-drive-sync-icon');
        if (iconEl) {
            iconEl.setAttribute('icon', MP_SYNC_ICONS[validState]);
        }
    }

    function _refreshMoodpromptsSyncIndicator() {
        if (window.__moodShareViewerMode) {
            const btn = document.getElementById('mp-drive-sync-btn');
            if (btn) btn.hidden = true;
            return;
        }
        if (_mpSyncInFlight) {
            _setMoodpromptsSyncState('syncing');
            return;
        }
        if (!_userInfo || (!_isTokenValid() && !_hasSessionHint())) {
            _setMoodpromptsSyncState('signed-out');
            return;
        }
        if (navigator.onLine === false) {
            _setMoodpromptsSyncState('offline');
            return;
        }
        const store = window.MoodpromptsManager?.getStore?.();
        if (store && _isMoodpromptsDirty(store)) {
            _setMoodpromptsSyncState('pending');
            return;
        }
        _setMoodpromptsSyncState('synced');
    }

    function _scheduleMoodpromptsAutoSync(delayMs = MP_AUTOSYNC_DEBOUNCE_MS) {
        _clearMpAutoSyncTimer();
        if (window.__moodShareViewerMode) return;
        _mpAutoSyncTimer = setTimeout(() => {
            _mpAutoSyncTimer = null;
            void reconcileMoodpromptsWithDrive({ reason: 'edit', interactive: false });
        }, Math.max(250, delayMs));
    }

    async function _findDriveMoodpromptsFile() {
        const q = encodeURIComponent("name='moodprompts.mood' and trashed=false");
        const res = await _fetchJSON(
            `${DRIVE_API}/files?q=${q}&fields=files(id,name,modifiedTime,version,appProperties)&orderBy=modifiedTime desc`,
            { headers: _driveHeaders() }
        );
        const files = Array.isArray(res?.files) ? res.files : [];
        if (!files.length) return null;
        return files.find((f) => f && f.appProperties?.boardType === 'moodprompts_global') || files[0];
    }

    function _bootstrapMoodpromptsSyncIfReady() {
        if (window.__moodShareViewerMode || window.__moodinfiniteBootReady !== true) return;
        if (!_userInfo || (!_isTokenValid() && !_hasSessionHint())) {
            _refreshMoodpromptsSyncIndicator();
            return;
        }
        if (!_isTokenValid()) return;
        const email = _getCurrentAccountEmail() || '__signed_in__';
        if (_mpBootstrappedForEmail === email) return;
        _mpBootstrappedForEmail = email;
        void reconcileMoodpromptsWithDrive({ reason: 'bootstrap', interactive: false });
    }

    async function reconcileMoodpromptsWithDrive({ reason = 'auto', interactive = false, skipRemotePrecheck = false, prefetchedMeta = null } = {}) {
        if (window.__moodShareViewerMode) return null;
        if (_mpSyncInFlight) {
            if (reason === 'edit' || reason === 'manual' || reason === 'resume') {
                _mpPendingResync = true;
            }
            if (!interactive) {
                return _mpSyncInFlight;
            }
            await _mpSyncInFlight.catch(() => null);
        }

        const run = (async () => {
            try {
                if (interactive) {
                    setCloudStatus('syncing');
                    await _ensureAuth();
                    showCloudToast('Syncing Moodprompts to Google Drive…', 'info');
                } else {
                    if (!_userInfo) {
                        _setMoodpromptsSyncState('signed-out');
                        return null;
                    }
                    if (navigator.onLine === false) {
                        _setMoodpromptsSyncState('offline');
                        return null;
                    }
                    if (!_isTokenValid()) {
                        if (_hasSessionHint()) {
                            const refreshed = await _refreshFromSession({ silent: true });
                            if (!refreshed) {
                                _setMoodpromptsSyncState('signed-out');
                                return null;
                            }
                        } else {
                            const curStore = window.MoodpromptsManager?.getStore?.();
                            _setMoodpromptsSyncState((curStore && _isMoodpromptsDirty(curStore)) ? 'pending' : 'signed-out');
                            return null;
                        }
                    }
                }

                const store = window.MoodpromptsManager?.getStore?.();
                if (!store) {
                    if (interactive) setCloudStatus('idle');
                    return null;
                }

                _reconcileMoodpromptsAccount(store);
                const currentEmail = _getCurrentAccountEmail();
                _setMoodpromptsSyncState('syncing');

                const _applySavedMeta = (meta, syncStartUpdatedAt) => {
                    store._cloudFileId = meta.id;
                    if (meta.modifiedTime) store._cloudModifiedTime = meta.modifiedTime;
                    if (meta.version) store._cloudVersion = meta.version;
                    store._cloudFileName = meta.name || 'moodprompts.mood';
                    if (currentEmail) store._cloudAccountEmail = currentEmail;
                    store._cloudSaved = true;
                    if ((Number(store.updatedAt) || 0) <= syncStartUpdatedAt) {
                        store._cloudDirty = false;
                        store._cloudSavedAt = Number(store.updatedAt) || Date.now();
                    } else {
                        store._cloudDirty = true;
                        _mpPendingResync = true;
                    }
                };

                // Fast 1-PATCH path for explicit autosave ticks when already linked
                if (skipRemotePrecheck && store._cloudFileId) {
                    const syncStartUpdatedAt = Number(store.updatedAt) || 0;
                    const blob = await _buildMoodpromptsBlob();
                    if (!blob) {
                        _setMoodpromptsSyncState(_isMoodpromptsDirty(store) ? 'pending' : 'error');
                        if (interactive) setCloudStatus('idle');
                        return null;
                    }
                    try {
                        const patchRes = await _patchFile(store._cloudFileId, blob);
                        if (patchRes?.id) {
                            _applySavedMeta(patchRes, syncStartUpdatedAt);
                            await window.MoodStorage?.saveMoodpromptsStore?.(true, { fromCloudSync: true });
                            _invalidateStorageCache();
                            _lastMpRemoteCheckAt = Date.now();
                            _setMoodpromptsSyncState(store._cloudDirty ? 'pending' : 'synced');
                            if (interactive) {
                                setCloudStatus('synced');
                                showCloudToast('Synced Moodprompts to Drive ✓', 'success');
                                window.MoodMetrics?.track?.('drive_sync');
                            }
                            return patchRes;
                        }
                    } catch (patchErr) {
                        if (patchErr.status !== 404) throw patchErr;
                        delete store._cloudFileId;
                        delete store._cloudModifiedTime;
                        delete store._cloudVersion;
                    }
                }

                // Resolve remote metadata
                let remoteMeta = null;
                if (prefetchedMeta && prefetchedMeta.id && !prefetchedMeta.trashed) {
                    remoteMeta = prefetchedMeta;
                    _lastMpRemoteCheckAt = Date.now();
                } else if (store._cloudFileId) {
                    const canReuseRecentMeta = reason === 'edit'
                        && Boolean(store._cloudModifiedTime)
                        && (Date.now() - _lastMpRemoteCheckAt < MP_REMOTE_PRECHECK_TTL_MS);
                    if (canReuseRecentMeta) {
                        remoteMeta = {
                            id: store._cloudFileId,
                            name: store._cloudFileName || 'moodprompts.mood',
                            modifiedTime: store._cloudModifiedTime,
                            version: store._cloudVersion,
                        };
                    } else {
                        try {
                            remoteMeta = await _fetchJSON(
                                `${DRIVE_API}/files/${encodeURIComponent(store._cloudFileId)}?fields=id,name,modifiedTime,version,trashed,appProperties`,
                                { headers: _driveHeaders(), retry: false }
                            );
                        } catch (metaErr) {
                            if (metaErr.status === 404) {
                                remoteMeta = null;
                            } else {
                                throw metaErr;
                            }
                        }
                        if (!remoteMeta || remoteMeta.trashed) {
                            delete store._cloudFileId;
                            delete store._cloudModifiedTime;
                            delete store._cloudVersion;
                            remoteMeta = await _findDriveMoodpromptsFile();
                        }
                        _lastMpRemoteCheckAt = Date.now();
                    }
                } else {
                    remoteMeta = await _findDriveMoodpromptsFile();
                    _lastMpRemoteCheckAt = Date.now();
                }

                if (remoteMeta && remoteMeta.id) {
                    const needsRemoteMerge = !store._cloudFileId
                        || remoteMeta.id !== store._cloudFileId
                        || remoteMeta.modifiedTime !== store._cloudModifiedTime;

                    if (needsRemoteMerge) {
                        const driveBlob = await downloadFile(remoteMeta.id);
                        const unpacked = await window.unpackMoodpromptsBlob?.(driveBlob);
                        if (!unpacked || !unpacked.data) {
                            throw new Error('Failed to unpack Moodprompts Drive file');
                        }
                        const mergeRes = await window.MoodpromptsManager?.mergeCloudMoodpromptsData?.(
                            unpacked.data,
                            { imageMap: unpacked.imageMap, skipSave: true }
                        );

                        store._cloudFileId = remoteMeta.id;
                        if (remoteMeta.modifiedTime) store._cloudModifiedTime = remoteMeta.modifiedTime;
                        if (remoteMeta.version) store._cloudVersion = remoteMeta.version;
                        store._cloudFileName = remoteMeta.name || 'moodprompts.mood';
                        if (currentEmail) store._cloudAccountEmail = currentEmail;
                        store._cloudSaved = true;

                        if (mergeRes?.needsPush) {
                            const pushStartUpdatedAt = Number(store.updatedAt) || 0;
                            const mergedBlob = await _buildMoodpromptsBlob();
                            if (mergedBlob) {
                                const patchRes = await _patchFile(remoteMeta.id, mergedBlob);
                                if (patchRes?.id) {
                                    _applySavedMeta(patchRes, pushStartUpdatedAt);
                                    _invalidateStorageCache();
                                    _lastMpRemoteCheckAt = Date.now();
                                }
                            }
                        } else {
                            store._cloudDirty = false;
                            store._cloudSavedAt = Number(store.updatedAt) || Date.now();
                        }

                        await window.MoodStorage?.saveMoodpromptsStore?.(true, { fromCloudSync: true });
                        _setMoodpromptsSyncState(store._cloudDirty ? 'pending' : 'synced');

                        if (interactive) {
                            setCloudStatus('synced');
                            if (mergeRes?.needsPush) {
                                showCloudToast('Synced Moodprompts to Drive ✓', 'success');
                                window.MoodMetrics?.track?.('drive_sync');
                            } else {
                                showCloudToast('Loaded Moodprompts from Drive ✓', 'success');
                            }
                        } else if (mergeRes && (mergeRes.addedFromRemote > 0 || mergeRes.updatedFromRemote > 0 || mergeRes.deletedFromRemote > 0)) {
                            const msg = window.MoodI18n?.t?.('mpSyncedFromDriveToast');
                            showCloudToast((msg && msg !== 'mpSyncedFromDriveToast') ? msg : 'Moodprompts synced from Google Drive ✓', 'success');
                        }

                        return {
                            id: store._cloudFileId,
                            modifiedTime: store._cloudModifiedTime,
                            version: store._cloudVersion,
                            merged: mergeRes,
                        };
                    }

                    // Drive file unchanged since last sync -> push if dirty or manual sync
                    if (_isMoodpromptsDirty(store) || interactive) {
                        const syncStartUpdatedAt = Number(store.updatedAt) || 0;
                        const blob = await _buildMoodpromptsBlob();
                        if (!blob) {
                            _setMoodpromptsSyncState(_isMoodpromptsDirty(store) ? 'pending' : 'error');
                            if (interactive) setCloudStatus('idle');
                            return null;
                        }
                        const patchRes = await _patchFile(store._cloudFileId, blob);
                        if (patchRes?.id) {
                            _applySavedMeta(patchRes, syncStartUpdatedAt);
                            await window.MoodStorage?.saveMoodpromptsStore?.(true, { fromCloudSync: true });
                            _invalidateStorageCache();
                            _lastMpRemoteCheckAt = Date.now();
                            _setMoodpromptsSyncState(store._cloudDirty ? 'pending' : 'synced');
                            if (interactive) {
                                setCloudStatus('synced');
                                showCloudToast('Synced Moodprompts to Drive ✓', 'success');
                                window.MoodMetrics?.track?.('drive_sync');
                            }
                            return patchRes;
                        }
                    }

                    _setMoodpromptsSyncState('synced');
                    if (interactive) {
                        setCloudStatus('synced');
                        const upMsg = window.MoodI18n?.t?.('mpUpToDateToast');
                        showCloudToast((upMsg && upMsg !== 'mpUpToDateToast') ? upMsg : 'Moodprompts is already up to date ✓', 'success');
                    }
                    return {
                        id: store._cloudFileId,
                        modifiedTime: store._cloudModifiedTime,
                        version: store._cloudVersion,
                        upToDate: true,
                    };
                }

                // No moodprompts.mood exists on Drive yet
                if (_hasLocalMoodpromptsContent(store) || interactive) {
                    const syncStartUpdatedAt = Number(store.updatedAt) || 0;
                    const fId = await _ensureFolder();
                    const blob = await _buildMoodpromptsBlob();
                    if (!blob) {
                        _setMoodpromptsSyncState(_isMoodpromptsDirty(store) ? 'pending' : 'error');
                        if (interactive) setCloudStatus('idle');
                        return null;
                    }
                    const createRes = await _createFile(blob, 'moodprompts.mood', 'moodprompts_global', fId);
                    if (createRes?.id) {
                        _applySavedMeta(createRes, syncStartUpdatedAt);
                        await window.MoodStorage?.saveMoodpromptsStore?.(true, { fromCloudSync: true });
                        _invalidateStorageCache();
                        _lastMpRemoteCheckAt = Date.now();
                        _setMoodpromptsSyncState(store._cloudDirty ? 'pending' : 'synced');
                        if (interactive) {
                            setCloudStatus('synced');
                            showCloudToast('Synced Moodprompts to Drive ✓', 'success');
                            window.MoodMetrics?.track?.('drive_sync');
                        }
                        return createRes;
                    }
                } else {
                    if (currentEmail && !store._cloudAccountEmail) store._cloudAccountEmail = currentEmail;
                    store._cloudDirty = false;
                    _setMoodpromptsSyncState('synced');
                    return { empty: true };
                }

                if (interactive) setCloudStatus('idle');
                return null;
            } catch (err) {
                console.error('[CloudSync] Moodprompts sync error:', err);
                if (err.status === 401 && !interactive) {
                    _accessToken = null;
                    _tokenExpiry = 0;
                    _clearTokenCache();
                }
                _setMoodpromptsSyncState(navigator.onLine === false ? 'offline' : 'error');
                if (interactive) {
                    showCloudToast('Failed to sync Moodprompts to Drive.', 'error');
                    setCloudStatus('error');
                }
                return null;
            }
        })();

        _mpSyncInFlight = run;
        try {
            return await run;
        } finally {
            if (_mpSyncInFlight === run) {
                _mpSyncInFlight = null;
            }
            if (_mpPendingResync) {
                _mpPendingResync = false;
                if (_userInfo && navigator.onLine !== false) {
                    _scheduleMoodpromptsAutoSync(1500);
                }
            }
            if (_hasSyncableContext() && !_isSuspended && !_syncTimer) {
                _scheduleNextPoll();
            }
        }
    }

    async function syncMoodpromptsToDrive(isAutoSave = false) {
        _clearMpAutoSyncTimer();
        const store = window.MoodpromptsManager?.getStore?.();
        return reconcileMoodpromptsWithDrive({
            reason: isAutoSave ? 'autosave' : 'manual',
            interactive: !isAutoSave,
            skipRemotePrecheck: Boolean(isAutoSave && store && store._cloudFileId),
        });
    }

    // ─── TOAST HELPER ────────────────────────────────────────────────────────
    /**
     * Shows a cloud-specific toast.  Falls back to the app's showToast if available.
     */
    function showCloudToast(msg, type = 'success') {
        if (typeof window.showToast === 'function') {
            const icon = type === 'info' ? 'lucide:cloud' : undefined;
            window.showToast(msg, type === 'info' ? 'success' : type);
        }
    }

    // ─── CLOUD STATUS INDICATOR ──────────────────────────────────────────────
    function setCloudStatus(state) {
        // Delegate to updateBottomLeftIndicator to ensure both indicators remain synced
        updateBottomLeftIndicator(state);
    }

    function _syncSaveMenuLabels() {
        const saveBtn = document.getElementById('cloud-menu-save');
        const saveBoardBtn = document.getElementById('cloud-menu-save-board');
        const activeProject = window.projects?.find(p => p && String(p.id) === String(window.activeProjectId));
        const activeGroup = _getActiveProjectGroup();
        if (saveBtn) {
            const labelSpan = saveBtn.querySelector('span');
            if (activeGroup) {
                const label = _ct('saveProjectToDrive', null, 'Save Project to Drive');
                if (labelSpan) labelSpan.textContent = label;
                saveBtn.title = `${activeGroup.name}.moodbundle (Ctrl+Alt+S)`;
                saveBtn.setAttribute(
                    'aria-label',
                    _ct('saveProjectToDriveAria', { name: activeGroup.name }, `Save project "${activeGroup.name}" to Drive (Ctrl+Alt+S)`)
                );
            } else {
                const label = _ct('saveToDrive', null, 'Save to Drive');
                if (labelSpan) labelSpan.textContent = label;
                saveBtn.title = 'Ctrl+Alt+S';
                saveBtn.setAttribute('aria-label', _ct('cloudSaveShortcutAria', null, 'Save to Drive (Ctrl+Alt+S)'));
            }
        }
        if (saveBoardBtn) {
            if (activeGroup) {
                saveBoardBtn.hidden = false;
                const boardSpan = saveBoardBtn.querySelector('span');
                const boardLabel = _ct('saveBoardOnlyToDrive', null, 'Save Current Board Only');
                if (boardSpan) boardSpan.textContent = boardLabel;
                saveBoardBtn.title = `${activeProject?.name || 'Board'}.mood`;
                saveBoardBtn.setAttribute('aria-label', boardLabel);
            } else {
                saveBoardBtn.hidden = true;
            }
        }
    }

    // ─── BOTTOM-LEFT SYNC INDICATOR ──────────────────────────────────────────
    function updateBottomLeftIndicator(forceState = null) {
        const indicator = document.getElementById('cloud-sync-indicator');
        if (!indicator) {
            _syncSaveMenuLabels();
            return;
        }

        // Show indicator on all tabs!
        indicator.classList.add('visible');

        // Determine active project & parent group
        const activeProject = window.projects?.find(p => p && String(p.id) === String(window.activeProjectId));
        const activeGroup = _getActiveProjectGroup();

        // Determine state
        let state = forceState;
        if (state === 'idle') state = null; // mapping 'idle' to fallback

        if (!state) {
            if (!_userInfo) {
                state = 'not-logged-in';
            } else if (activeGroup) {
                if (!activeGroup._cloudBundleFileId) {
                    state = 'not-synced';
                } else if (activeGroup._needsMergeOrReload) {
                    state = 'remote-change';
                } else if (_isSuspended) {
                    state = 'paused';
                } else {
                    state = 'synced';
                }
            } else if (!activeProject || !activeProject.data || !activeProject.data._cloudFileId) {
                state = 'not-synced';
            } else if (activeProject.data._needsMergeOrReload) {
                state = 'remote-change';
            } else if (_isSuspended) {
                state = 'paused';
            } else {
                state = 'synced'; // default state
            }
        }

        // Apply state classes to bottom-left indicator
        indicator.classList.remove('synced', 'syncing', 'error', 'remote-change', 'not-synced', 'not-logged-in', 'paused');
        indicator.classList.add(state);

        // Update icon attribute
        const iconEl = indicator.querySelector('#cloud-sync-icon');
        if (iconEl) {
            if (state === 'remote-change' || state === 'error') {
                iconEl.setAttribute('icon', 'lucide:cloud-alert');
            } else if (state === 'syncing') {
                iconEl.setAttribute('icon', 'lucide:cloud-sync');
            } else if (state === 'not-synced' || state === 'not-logged-in' || (state === 'paused' && _suspendReason === 'offline')) {
                iconEl.setAttribute('icon', 'lucide:cloud-off');
            } else {
                iconEl.setAttribute('icon', 'lucide:cloud');
            }
        }

        // Update text
        const textEl = indicator.querySelector('.cloud-sync-text');
        if (textEl) {
            if (state === 'remote-change') {
                textEl.textContent = _ct('syncConflictsStatus', null, 'Remote changes detected. Save to merge or reload.');
            } else if (state === 'syncing') {
                textEl.textContent = _ct('syncingStatus', null, 'Syncing with Drive...');
            } else if (state === 'error') {
                textEl.textContent = _ct('syncErrorStatus', null, 'Sync error');
            } else if (state === 'not-synced') {
                textEl.textContent = activeGroup
                    ? _ct('syncLocalProject', null, 'Local project. Click to sync to Drive.')
                    : _ct('syncLocalBoard', null, 'Local board. Click to sync to Drive.');
            } else if (state === 'not-logged-in') {
                textEl.textContent = _ct('syncSignInPrompt', null, 'Sign in to sync with Google Drive.');
            } else if (state === 'paused') {
                textEl.textContent = _suspendReason === 'offline'
                    ? _ct('syncOfflineStatus', null, 'Offline, auto-sync paused')
                    : _ct('syncTabHiddenStatus', null, 'Auto-sync paused (tab hidden)');
            } else {
                textEl.textContent = activeGroup
                    ? _ct('cloudProjectSyncedStatus', null, 'Project Synced')
                    : _ct('cloudSyncedStatus', null, 'Cloud Synced');
            }
        }

        // Also update the toolbar status dot to match the active tab state!
        const statusDot = document.getElementById('cloud-status-dot');
        if (statusDot) {
            statusDot.className = 'cloud-status-dot';
            if (state === 'syncing') {
                statusDot.classList.add('syncing');
            } else if (state === 'synced') {
                statusDot.classList.add('synced');
            } else if (state === 'error') {
                statusDot.classList.add('error');
            } else if (state === 'remote-change') {
                statusDot.classList.add('remote-change');
            } else if (state === 'paused') {
                statusDot.classList.add('paused');
            }
        }

        _syncSaveMenuLabels();

        // Reconcile adaptive polling when switching tabs or updating indicator
        if (!forceState) {
            if (!_hasSyncableContext()) {
                _clearSyncTimer();
            } else if (!_isSuspended && !_syncTimer) {
                _scheduleNextPoll();
            }
        }
    }

    // ─── SMART SUSPENSION & ADAPTIVE BACKGROUND SYNC ─────────────────────────
    function _scheduleNextPoll(overrideDelayMs = null) {
        _clearSyncTimer();
        if (_isSuspended || !_hasSyncableContext()) return;

        let delay;
        if (overrideDelayMs != null) {
            delay = Math.max(1000, overrideDelayMs);
        } else if (_backoffAttempts > 0) {
            const expDelay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, _backoffAttempts - 1));
            const jitter = Math.floor(Math.random() * 5000);
            delay = Math.max(expDelay + jitter, _backoffUntil - Date.now());
        } else {
            delay = POLL_INTERVALS_MS[Math.min(_pollStep, POLL_INTERVALS_MS.length - 1)];
        }

        _syncTimer = setTimeout(_checkRemoteChanges, delay);
    }

    function _suspendSync(reason) {
        if (_isSuspended && _suspendReason === reason) return;
        _isSuspended = true;
        _suspendReason = reason;
        _clearSyncTimer();
        if (_idleTimer) {
            clearTimeout(_idleTimer);
            _idleTimer = null;
        }
        updateBottomLeftIndicator();
    }

    function _resetIdleTimer() {
        if (_idleTimer) {
            clearTimeout(_idleTimer);
            _idleTimer = null;
        }
        if (document.hidden || navigator.onLine === false) return;
        _idleTimer = setTimeout(() => {
            if (!document.hidden && navigator.onLine !== false && !_isSuspended) {
                _suspendSync('idle');
            }
        }, IDLE_SUSPEND_DELAY_MS);
    }

    function _resumeSync(triggerCheck = true) {
        if (document.hidden || navigator.onLine === false) return;
        const wasSuspended = _isSuspended;
        _isSuspended = false;
        _suspendReason = null;
        _resetIdleTimer();

        if (wasSuspended) {
            _pollStep = 0;
            updateBottomLeftIndicator();

            if (_pendingAutoSave && _autosaveEnabled) {
                _pendingAutoSave = false;
                runAutoSave();
            }

            if (_userInfo && (_isTokenValid() || _hasSessionHint())) {
                const mpStore = window.MoodpromptsManager?.getStore?.();
                if (mpStore && _isMoodpromptsDirty(mpStore)) {
                    _clearMpAutoSyncTimer();
                    void reconcileMoodpromptsWithDrive({ reason: 'resume', interactive: false });
                } else if (_mpSyncState === 'offline') {
                    _refreshMoodpromptsSyncIndicator();
                }
            }

            if (triggerCheck && _hasSyncableContext()) {
                const elapsed = Date.now() - _lastCheckTime;
                if (elapsed >= WAKE_CHECK_COOLDOWN_MS) {
                    _checkRemoteChanges();
                } else {
                    _scheduleNextPoll(WAKE_CHECK_COOLDOWN_MS - elapsed);
                }
            } else {
                _scheduleNextPoll();
            }
        } else if (_hasSyncableContext() && !_syncTimer) {
            _scheduleNextPoll();
        }
    }

    function _wireLifecycleEvents() {
        if (_lifecycleWired) return;
        _lifecycleWired = true;

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                if (_hiddenTimer) clearTimeout(_hiddenTimer);
                if (_idleTimer) {
                    clearTimeout(_idleTimer);
                    _idleTimer = null;
                }
                _hiddenTimer = setTimeout(() => {
                    _hiddenTimer = null;
                    if (document.hidden) _suspendSync('hidden');
                }, HIDDEN_SUSPEND_DELAY_MS);
            } else {
                if (_hiddenTimer) {
                    clearTimeout(_hiddenTimer);
                    _hiddenTimer = null;
                }
                _resumeSync(true);
            }
        });

        const onUserActivity = () => {
            if (document.hidden || navigator.onLine === false) return;
            if (_isSuspended && _suspendReason === 'idle') {
                _lastActivityReport = Date.now();
                _resumeSync(true);
                return;
            }
            const now = Date.now();
            if (now - _lastActivityReport >= ACTIVITY_THROTTLE_MS) {
                _lastActivityReport = now;
                _resetIdleTimer();
            }
        };

        ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(evt => {
            window.addEventListener(evt, onUserActivity, { passive: true });
        });

        window.addEventListener('offline', () => {
            if (_hiddenTimer) {
                clearTimeout(_hiddenTimer);
                _hiddenTimer = null;
            }
            _suspendSync('offline');
            if (_userInfo) _setMoodpromptsSyncState('offline');
        });

        window.addEventListener('online', () => {
            if (!document.hidden) _resumeSync(true);
        });

        window.addEventListener('moodprompts:content-changed', () => {
            if (window.__moodShareViewerMode) return;
            if (!_userInfo || (!_isTokenValid() && !_hasSessionHint())) {
                _setMoodpromptsSyncState('signed-out');
                return;
            }
            if (navigator.onLine === false) {
                _setMoodpromptsSyncState('offline');
                return;
            }
            if (_mpSyncInFlight) {
                _mpPendingResync = true;
            }
            _setMoodpromptsSyncState('pending');
            _scheduleMoodpromptsAutoSync(MP_AUTOSYNC_DEBOUNCE_MS);
        });

        window.addEventListener('moodprompts:panel-opened', () => {
            if (window.__moodShareViewerMode) return;
            if (!_userInfo || (!_isTokenValid() && !_hasSessionHint())) {
                _refreshMoodpromptsSyncIndicator();
                return;
            }
            if (navigator.onLine === false) {
                _setMoodpromptsSyncState('offline');
                return;
            }
            if (_mpSyncInFlight) return;
            const store = window.MoodpromptsManager?.getStore?.();
            const stale = (Date.now() - _lastMpRemoteCheckAt) >= MP_PANEL_OPEN_CHECK_COOLDOWN_MS;
            if (!_getLinkedMoodpromptsFileId() || stale || (store && _isMoodpromptsDirty(store))) {
                void reconcileMoodpromptsWithDrive({ reason: 'panel-open', interactive: false });
            }
        });

        window.addEventListener('moodinfinite:ready', () => {
            _refreshMoodpromptsSyncIndicator();
            _bootstrapMoodpromptsSyncIfReady();
        });

        window.addEventListener('moodinfinite:lang-change', () => {
            _refreshMoodpromptsSyncIndicator();
        });

        if (navigator.onLine === false) {
            _suspendSync('offline');
            if (_userInfo) _setMoodpromptsSyncState('offline');
        } else if (document.hidden) {
            _hiddenTimer = setTimeout(() => {
                _hiddenTimer = null;
                if (document.hidden) _suspendSync('hidden');
            }, HIDDEN_SUSPEND_DELAY_MS);
        } else {
            _resetIdleTimer();
        }
    }

    async function _fetchFileMetaWithAuthRetry(url) {
        try {
            return await _fetchJSON(url, { headers: _driveHeaders(), retry: false });
        } catch (firstErr) {
            if (firstErr.status === 401 && _hasSessionHint()) {
                _accessToken = null;
                _tokenExpiry = 0;
                _clearTokenCache();
                const refreshed = await _refreshFromSession({ silent: true });
                if (refreshed) {
                    return await _fetchJSON(url, { headers: _driveHeaders(), retry: false });
                }
            }
            throw firstErr;
        }
    }

    async function _checkRemoteChanges() {
        if (_isCheckingRemote || _isSuspended || !_hasSyncableContext()) return;
        if (!_isTokenValid()) {
            const refreshed = await _refreshFromSession({ silent: true });
            if (!refreshed) return;
        }

        const activeGroup = _getActiveLinkedProjectGroup();
        const activeProject = activeGroup ? null : _getActiveLinkedProject();
        const mpFileId = _getLinkedMoodpromptsFileId();
        if (!activeGroup && !activeProject && !mpFileId) return;

        _isCheckingRemote = true;
        _lastCheckTime = Date.now();
        let anyRemoteChange = false;

        try {
            if (activeGroup) {
                const fileId = activeGroup._cloudBundleFileId;
                const localModifiedTime = activeGroup._cloudBundleModifiedTime;
                const meta = await _fetchFileMetaWithAuthRetry(
                    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name,modifiedTime,version`
                );

                _backoffAttempts = 0;
                _backoffUntil = 0;

                if (meta.modifiedTime && meta.modifiedTime !== localModifiedTime) {
                    console.log(`[CloudSync] Remote bundle change detected for ${fileId}. Local: ${localModifiedTime}, Remote: ${meta.modifiedTime}`);
                    anyRemoteChange = true;
                    _pollStep = 0;

                    if (!_isProjectGroupBundleDirty(activeGroup)) {
                        await _reloadActiveProjectBundle(fileId, meta, activeGroup.id);
                    } else {
                        activeGroup._needsMergeOrReload = true;
                        setCloudStatus('remote-change');
                    }
                } else if (activeGroup._needsMergeOrReload) {
                    activeGroup._needsMergeOrReload = false;
                    updateBottomLeftIndicator();
                }
            } else if (activeProject) {
                const fileId = activeProject.data._cloudFileId;
                const localModifiedTime = activeProject.data._cloudModifiedTime;
                const meta = await _fetchFileMetaWithAuthRetry(
                    `${DRIVE_API}/files/${fileId}?fields=modifiedTime,version`
                );

                _backoffAttempts = 0;
                _backoffUntil = 0;

                if (meta.modifiedTime !== localModifiedTime) {
                    console.log(`[CloudSync] Remote change detected for ${fileId}. Local: ${localModifiedTime}, Remote: ${meta.modifiedTime}`);
                    anyRemoteChange = true;
                    _pollStep = 0;

                    // If local is not dirty, we can auto-reload
                    if (!activeProject.data._isDirty) {
                        await _reloadActiveProject(fileId, meta, activeProject.id);
                    } else {
                        // Local is dirty, notify user
                        activeProject.data._needsMergeOrReload = true;
                        setCloudStatus('remote-change');
                    }
                } else if (activeProject.data._needsMergeOrReload) {
                    activeProject.data._needsMergeOrReload = false;
                    setCloudStatus('idle');
                }
            }

            if (mpFileId && !_isSuspended && navigator.onLine !== false) {
                const mpStore = window.MoodpromptsManager?.getStore?.();
                try {
                    const mpMeta = await _fetchFileMetaWithAuthRetry(
                        `${DRIVE_API}/files/${encodeURIComponent(mpFileId)}?fields=id,name,modifiedTime,version,trashed,appProperties`
                    );
                    _backoffAttempts = 0;
                    _backoffUntil = 0;
                    _lastMpRemoteCheckAt = Date.now();

                    if (mpMeta?.trashed) {
                        if (mpStore) {
                            delete mpStore._cloudFileId;
                            delete mpStore._cloudModifiedTime;
                            delete mpStore._cloudVersion;
                        }
                        anyRemoteChange = true;
                        await reconcileMoodpromptsWithDrive({ reason: 'poll', interactive: false });
                    } else if (mpMeta?.modifiedTime && mpMeta.modifiedTime !== mpStore?._cloudModifiedTime) {
                        anyRemoteChange = true;
                        _pollStep = 0;
                        await reconcileMoodpromptsWithDrive({ reason: 'poll', interactive: false, prefetchedMeta: mpMeta });
                    } else if (mpStore && _isMoodpromptsDirty(mpStore)) {
                        await reconcileMoodpromptsWithDrive({ reason: 'poll-push', interactive: false });
                    }
                } catch (mpErr) {
                    if (mpErr.status === 404) {
                        if (mpStore) {
                            delete mpStore._cloudFileId;
                            delete mpStore._cloudModifiedTime;
                            delete mpStore._cloudVersion;
                        }
                        anyRemoteChange = true;
                        await reconcileMoodpromptsWithDrive({ reason: 'poll', interactive: false });
                    } else {
                        throw mpErr;
                    }
                }
            }

            if (!anyRemoteChange) {
                _pollStep = Math.min(_pollStep + 1, POLL_INTERVALS_MS.length - 1);
            }
        } catch (err) {
            if (err.status === 401) {
                _accessToken = null;
                _tokenExpiry = 0;
                _clearTokenCache();
                _clearSyncTimer();
                updateBottomLeftIndicator('error');
                showCloudToast('Google Drive session expired. Click to sign in again.', 'error');
                return;
            }
            if (err.isTransient || err.status === 404) {
                _backoffAttempts = Math.min(_backoffAttempts + 1, 5);
                if (err.retryAfterSec != null) {
                    _backoffUntil = Date.now() + err.retryAfterSec * 1000;
                }
            }
            console.warn('[CloudSync] Sync check failed:', err);
        } finally {
            _isCheckingRemote = false;
            _scheduleNextPoll();
        }
    }

    async function _reloadActiveProject(fileId, meta, targetProjectId = null) {
        const expectedProjectId = targetProjectId ?? window.activeProjectId;
        try {
            setCloudStatus('syncing');
            const blob = await downloadFile(fileId);
            const targetProject = window.projects?.find(p => p.id === expectedProjectId);
            if (!targetProject) {
                setCloudStatus('idle');
                return;
            }

            if (typeof window.reloadCurrentProjectFromBlob === 'function') {
                const ok = await window.reloadCurrentProjectFromBlob(blob, expectedProjectId);
                if (ok === false) {
                    throw new Error('reloadCurrentProjectFromBlob returned false');
                }
            } else {
                console.warn('[CloudSync] reloadCurrentProjectFromBlob is not available.');
                setCloudStatus('idle');
                return;
            }

            if (targetProject.data) {
                targetProject.data._cloudModifiedTime = meta.modifiedTime;
                targetProject.data._cloudVersion = meta.version;
                targetProject.data._cloudSaved = Date.now();
                targetProject.data._isDirty = false;
                targetProject.data._needsMergeOrReload = false;
            }
            setCloudStatus('synced');
            showCloudToast('Project synced with remote changes ✓', 'success');
        } catch (err) {
            console.error('[CloudSync] Reload failed:', err);
            setCloudStatus('error');
        }
    }

    async function _reloadActiveProjectBundle(fileId, meta, targetGroupId) {
        try {
            setCloudStatus('syncing');
            const blob = await downloadFile(fileId);
            const group = window.getProjectGroup?.(targetGroupId)
                || (Array.isArray(window.projectGroups) ? window.projectGroups.find(g => g && String(g.id) === String(targetGroupId)) : null);
            if (!group) {
                updateBottomLeftIndicator();
                return false;
            }

            if (typeof window.reloadProjectGroupFromBlob !== 'function') {
                console.warn('[CloudSync] reloadProjectGroupFromBlob is not available.');
                updateBottomLeftIndicator();
                return false;
            }

            const ok = await window.reloadProjectGroupFromBlob(blob, targetGroupId);
            if (ok === false) {
                throw new Error('reloadProjectGroupFromBlob returned false');
            }

            const groupBoards = window.getBoardsInGroup?.(group.id)
                || (Array.isArray(window.projects) ? window.projects.filter(p => p && String(p.groupId) === String(group.id)) : []);
            const maxBoardMod = groupBoards.reduce((m, b) => Math.max(m, Number(b?.data?._localModified) || 0), 0);

            group._cloudBundleFileId = fileId;
            if (meta?.name) group._cloudBundleFileName = meta.name;
            if (meta?.modifiedTime) group._cloudBundleModifiedTime = meta.modifiedTime;
            if (meta?.version) group._cloudBundleVersion = meta.version;
            group._cloudBundleSaved = Math.max(Date.now(), Number(group.updatedAt) || 0, maxBoardMod);
            group._bundleDirty = false;
            group._needsMergeOrReload = false;
            for (const b of groupBoards) {
                if (b?.data && !b.data._cloudFileId) b.data._isDirty = false;
            }

            if (typeof window.markMetaDirty === 'function') {
                window.markMetaDirty('project_groups');
                window.markMetaDirty('workspace');
            }
            if (typeof window.saveToBrowser === 'function') await window.saveToBrowser({ metaOnly: true });
            updateBottomLeftIndicator();
            showCloudToast(_ct('toastBundleReloadedDrive', null, 'Project bundle synced with remote changes ✓'), 'success');
            return true;
        } catch (err) {
            console.error('[CloudSync] Bundle reload failed:', err);
            setCloudStatus('error');
            return false;
        }
    }

    // ─── UI: LOGGED IN / LOGGED OUT ──────────────────────────────────────────
    function _updateUI_loggedIn() {
        const loginBtn = document.getElementById('cloud-login-btn');
        const avatarImg = document.getElementById('cloud-avatar-img');
        const avatarIcon = document.getElementById('cloud-avatar-icon');
        const menu = document.getElementById('cloud-user-menu');
        const menuAvatar = document.getElementById('cloud-menu-avatar');
        const menuEmail = document.getElementById('cloud-menu-email');
        const menuName = document.getElementById('cloud-menu-name');

        if (!_userInfo) return;

        if (menu) menu.classList.remove('is-logged-out');
        if (avatarImg) {
            avatarImg.src = _userInfo.picture || '';
            avatarImg.style.display = _userInfo.picture ? 'block' : 'none';
        }
        if (menuAvatar) {
            menuAvatar.src = _userInfo.picture || '';
            menuAvatar.style.display = _userInfo.picture ? 'block' : 'none';
        }
        if (avatarIcon) avatarIcon.style.display = _userInfo.picture ? 'none' : 'flex';
        if (menuEmail) menuEmail.textContent = _userInfo.email;
        if (menuName) menuName.textContent = _userInfo.name;
        if (loginBtn) {
            const signedLabel = _ct('cloudSignedInAs', { email: _userInfo.email }, `Signed in as ${_userInfo.email}`);
            loginBtn.title = signedLabel;
            loginBtn.setAttribute('aria-label', signedLabel);
        }
        updateBottomLeftIndicator();
        _refreshMoodpromptsSyncIndicator();
        window.MoodMetrics?.refreshAdminMenu?.(_accessToken);
    }

    // Loads the storage meter (cached in memory for 5 min to avoid redundant API calls)
    async function _loadStorageMeter(forceRefresh = false) {
        const storageMeter = document.getElementById('cloud-menu-storage');
        if (!storageMeter || !_isTokenValid()) return;

        const renderStorage = ({ appBytes, totalBytes, usedBytes }) => {
            const appPct  = totalBytes > 0 ? (appBytes  / totalBytes) * 100 : 0;
            const usedPct = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
            const barColor = appPct > 80 ? '#E8A0A0' : appPct > 50 ? '#D4A359' : '#2589BD';
            storageMeter.innerHTML = `
                <div class="cloud-storage-row">
                    <iconify-icon icon="lucide:database" width="13" height="13"></iconify-icon>
                    <span class="cloud-storage-label">${_ct('cloudStorageTitle', null, 'Drive Storage')}</span>
                    <span class="cloud-storage-value">${_fmtBytes(usedBytes)} / ${_fmtBytes(totalBytes)}</span>
                </div>
                <div class="cloud-storage-track">
                    <div class="cloud-storage-bar" style="width:${Math.min(usedPct,100).toFixed(1)}%; background:rgba(244,241,234,0.25);"></div>
                    <div class="cloud-storage-bar cloud-storage-bar--app" style="width:${Math.min(appPct,100).toFixed(1)}%; background:${barColor};"></div>
                </div>
                <div class="cloud-storage-row" style="margin-top:2px;">
                    <span class="cloud-storage-dot" style="background:${barColor};"></span>
                    <span class="cloud-storage-label">Moodinfinite: ${_fmtBytes(appBytes)}</span>
                </div>
            `;
        };

        const accountEmail = _userInfo?.email || null;
        storageMeter.style.display = 'block';
        if (!forceRefresh && _storageCache && _storageCache.email === accountEmail && (Date.now() - _storageCache.fetchedAt < STORAGE_CACHE_TTL_MS)) {
            renderStorage(_storageCache.data);
            return;
        }

        storageMeter.innerHTML = `<span class="cloud-storage-label">${_ct('storageLoading', null, 'Loading Drive storage...')}</span>`;
        try {
            if (!_storageInFlight || forceRefresh) {
                _storageInFlight = getDriveStorageInfo().finally(() => {
                    _storageInFlight = null;
                });
            }
            const info = await _storageInFlight;
            if (!_userInfo || _userInfo.email !== accountEmail) return;
            _storageCache = { data: info, fetchedAt: Date.now(), email: accountEmail };
            renderStorage(info);
        } catch (_) {
            storageMeter.style.display = 'none';
        }
    }

    function _updateUI_loggedOut() {
        const menu = document.getElementById('cloud-user-menu');
        const loginBtn = document.getElementById('cloud-login-btn');
        const avatarImg = document.getElementById('cloud-avatar-img');
        const avatarIcon = document.getElementById('cloud-avatar-icon');
        const menuAvatar = document.getElementById('cloud-menu-avatar');
        const menuEmail = document.getElementById('cloud-menu-email');
        const menuName = document.getElementById('cloud-menu-name');
        const storageMeter = document.getElementById('cloud-menu-storage');

        if (menu) menu.classList.add('is-logged-out');
        if (avatarImg) { avatarImg.removeAttribute('src'); avatarImg.style.display = 'none'; }
        if (menuAvatar) { menuAvatar.removeAttribute('src'); menuAvatar.style.display = 'none'; }
        if (avatarIcon) avatarIcon.style.display = 'flex';
        if (menuName) menuName.textContent = _ct('notSignedIn', null, 'Not signed in');
        if (menuEmail) menuEmail.textContent = _ct('guestModeDesc', null, 'Local workspace · Sign in to sync');
        if (loginBtn) {
            const label = _ct('accountMenu', null, 'Account, Sign in & Settings');
            loginBtn.title = label;
            loginBtn.setAttribute('aria-label', label);
        }
        if (storageMeter) { storageMeter.innerHTML = ''; storageMeter.style.display = 'none'; }
        window.MoodMetrics?.refreshAdminMenu?.(null);
        updateBottomLeftIndicator();
        _refreshMoodpromptsSyncIndicator();
    }

    // ─── SIGN-IN (PUBLIC ENTRY POINT) ─────────────────────────────────────
    async function signIn() {
        try {
            setCloudStatus('syncing');
            await _ensureAuth();
            setCloudStatus('idle');
            return true;
        } catch (err) {
            console.error('[CloudSync] signIn error:', err);
            setCloudStatus('error');
            return false;
        }
    }

    let _menuWired = false;

    // ─── INIT ────────────────────────────────────────────────────────────────
    function init() {
        if (window.__moodShareViewerMode) return;
        // cloud.js is loaded at the bottom of <body>, so the 'load' event has
        // already fired by the time init() runs. Poll immediately instead.
        if (window.google?.accounts?.oauth2) {
            _initGIS();
        } else {
            // Poll for up to 15 s (75 × 200 ms) for the async GIS script to load.
            let attempts = 0;
            const poll = setInterval(() => {
                if (window.__moodShareViewerMode) {
                    clearInterval(poll);
                    return;
                }
                if (window.google?.accounts?.oauth2) {
                    clearInterval(poll);
                    _initGIS();
                } else if (++attempts > 75) {
                    clearInterval(poll);
                    console.warn('[CloudSync] GIS library failed to load after 15 s.');
                }
            }, 200);
        }

        // Wire up the user account menu and tab lifecycle listeners
        if (!_menuWired) {
            _menuWired = true;
            _wireMenuEvents();
        }
        _wireLifecycleEvents();
    }

    function _closeUserMenu() {
        document.getElementById('cloud-user-menu')?.classList.remove('open');
        document.getElementById('cloud-login-btn')?.setAttribute('aria-expanded', 'false');
    }

    function _wireMenuEvents() {
        // Avatar button -> always toggle account menu (signed-in or logged-out guest state)
        document.getElementById('cloud-login-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const menu = document.getElementById('cloud-user-menu');
            const btn = e.currentTarget;
            if (!menu) return;
            const isOpening = !menu.classList.contains('open');
            if (isOpening) {
                _syncSaveMenuLabels();
                const rect = btn.getBoundingClientRect();
                const rawRight = Math.round(window.innerWidth - rect.right);
                const clampedRight = Math.max(8, Math.min(rawRight, Math.max(8, window.innerWidth - 276)));
                menu.style.top = Math.max(8, Math.round(rect.bottom + 6)) + 'px';
                menu.style.right = clampedRight + 'px';
                if (_userInfo) _loadStorageMeter();
            }
            menu.classList.toggle('open', isOpening);
            btn.setAttribute('aria-expanded', isOpening ? 'true' : 'false');
        });

        // Menu item: Sign in (signed-out mode)
        document.getElementById('cloud-menu-signin')?.addEventListener('click', () => {
            _closeUserMenu();
            signIn();
        });

        // Close menu on outside click or when selecting an action item/link (keep open on prefs/autosave/headers)
        document.addEventListener('click', (e) => {
            const menu = document.getElementById('cloud-user-menu');
            if (!menu || !menu.classList.contains('open')) return;
            const targetEl = e.target && typeof e.target.closest === 'function'
                ? e.target
                : e.target?.parentElement;
            if (targetEl && menu.contains(targetEl) && !targetEl.closest('.cloud-menu-item, .cloud-menu-legal a')) {
                return;
            }
            _closeUserMenu();
        });

        // Menu item: Save to Drive (saves project bundle if active tab is in a project group)
        document.getElementById('cloud-menu-save')?.addEventListener('click', async () => {
            _closeUserMenu();
            if (!_userInfo) {
                const ok = await signIn();
                if (!ok) return;
            }
            saveActiveTarget(false);
        });

        // Menu item: Save Current Board Only (always saves single .mood board)
        document.getElementById('cloud-menu-save-board')?.addEventListener('click', async () => {
            _closeUserMenu();
            if (!_userInfo) {
                const ok = await signIn();
                if (!ok) return;
            }
            saveCurrentProject(false);
        });

        // Menu item: Open from Drive
        document.getElementById('cloud-menu-open')?.addEventListener('click', () => {
            _closeUserMenu();
            openFromDrive();
        });

        // Menu item: Sync Moodprompts to Drive
        const openMenuBtn = document.getElementById('cloud-menu-open');
        if (openMenuBtn && !document.getElementById('cloud-menu-sync-moodprompts')) {
            const mpSyncMenuBtn = document.createElement('button');
            mpSyncMenuBtn.type = 'button';
            mpSyncMenuBtn.id = 'cloud-menu-sync-moodprompts';
            mpSyncMenuBtn.className = 'cloud-menu-item cloud-menu-signed-in-only';
            mpSyncMenuBtn.setAttribute('role', 'menuitem');
            const syncLabel = _ct('syncMoodpromptsDrive', null, 'Sync Moodprompts to Drive');
            mpSyncMenuBtn.innerHTML = `<iconify-icon icon="lucide:sparkles" width="16" height="16"></iconify-icon><span data-i18n="syncMoodpromptsDrive"></span>`;
            const lblSpan = mpSyncMenuBtn.querySelector('span');
            if (lblSpan) lblSpan.textContent = syncLabel;
            openMenuBtn.insertAdjacentElement('afterend', mpSyncMenuBtn);
        }
        document.getElementById('cloud-menu-sync-moodprompts')?.addEventListener('click', async () => {
            _closeUserMenu();
            await syncMoodpromptsToDrive(false);
        });
        document.getElementById('mp-drive-sync-btn')?.addEventListener('click', async () => {
            await syncMoodpromptsToDrive(false);
        });
        _refreshMoodpromptsSyncIndicator();

        // Menu item: ComfyUI Settings
        document.getElementById('cloud-menu-settings')?.addEventListener('click', () => {
            _closeUserMenu();
            if (window.MoodComfy) window.MoodComfy.openSettingsDialog();
        });

        // Menu item: Switch account
        document.getElementById('cloud-menu-switch')?.addEventListener('click', () => {
            _closeUserMenu();
            switchAccount();
        });

        // Menu item: Sign out
        document.getElementById('cloud-menu-signout')?.addEventListener('click', () => {
            _closeUserMenu();
            signOut();
        });

        window.addEventListener('moodinfinite:lang-change', () => {
            if (_userInfo) _updateUI_loggedIn();
            else _updateUI_loggedOut();
            if (_userInfo && document.getElementById('cloud-user-menu')?.classList.contains('open')) {
                _loadStorageMeter();
            }
        });

        // Bottom-left sync indicator click
        document.getElementById('cloud-sync-indicator')?.addEventListener('click', () => {
            const activeProject = window.projects?.find(p => p && String(p.id) === String(window.activeProjectId));
            if (!_userInfo) {
                signIn();
            } else if (activeProject) {
                saveActiveTarget(false);
            }
        });

        // Avatar fallback handlers (CSP-safe replacement for inline onerror in index.html)
        const avatarImg = document.getElementById('cloud-avatar-img');
        if (avatarImg) {
            avatarImg.addEventListener('error', () => {
                avatarImg.style.display = 'none';
                const icon = document.getElementById('cloud-avatar-icon');
                if (icon) icon.style.display = 'flex';
            });
        }
        const menuAvatar = document.getElementById('cloud-menu-avatar');
        if (menuAvatar) {
            const fallbackAvatarSvg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23B8AFA0' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2'/><circle cx='12' cy='7' r='4'/></svg>";
            menuAvatar.addEventListener('error', () => {
                if (menuAvatar.src !== fallbackAvatarSvg) {
                    menuAvatar.src = fallbackAvatarSvg;
                }
            });
        }

        // Conflict dialog buttons handled inside _showConflictDialog

        // Drive file picker cancel (settles pending promise if active)
        document.getElementById('cloud-picker-cancel')?.addEventListener('click', () => {
            cancelActiveModal('cloud-picker-overlay');
        });

        // Autosave UI
        _initAutosaveUI();
    }

    let _autosaveTimer = null;
    let _autosaveEnabled = false;
    let _autosaveInterval = 5;

    function _initAutosaveUI() {
        const toggle = document.getElementById('cloud-autosave-toggle');
        const intervalSelect = document.getElementById('cloud-autosave-interval');
        if (!toggle || !intervalSelect) return;

        let settings = { enabled: false, interval: 5 };
        try {
            settings = JSON.parse(localStorage.getItem('moodinfinite_cloud_autosave') || '{"enabled":false, "interval":5}');
        } catch (err) {
            console.warn('[CloudSync] Ignoring unreadable autosave settings.');
        }
        _autosaveEnabled = settings.enabled;
        _autosaveInterval = settings.interval;

        toggle.checked = _autosaveEnabled;
        intervalSelect.value = _autosaveInterval;

        toggle.addEventListener('change', (e) => {
            _autosaveEnabled = e.target.checked;
            _saveAutosaveSettings();
            _updateAutosaveTimer();
        });

        intervalSelect.addEventListener('change', (e) => {
            _autosaveInterval = parseInt(e.target.value, 10);
            _saveAutosaveSettings();
            _updateAutosaveTimer();
        });

        _updateAutosaveTimer();
    }

    function _saveAutosaveSettings() {
        localStorage.setItem('moodinfinite_cloud_autosave', JSON.stringify({
            enabled: _autosaveEnabled,
            interval: _autosaveInterval
        }));
    }

    function _updateAutosaveTimer() {
        if (_autosaveTimer) {
            clearInterval(_autosaveTimer);
            _autosaveTimer = null;
        }
        if (_autosaveEnabled && _autosaveInterval > 0) {
            _autosaveTimer = setInterval(runAutoSave, _autosaveInterval * 60 * 1000);
        }
    }

    async function runAutoSave() {
        if (!_userInfo || _isAutoSaving) return;
        if (!_isTokenValid() && !_hasSessionHint()) return;
        if (_isSuspended || navigator.onLine === false) {
            _pendingAutoSave = true;
            return;
        }
        if (!_isTokenValid()) {
            const refreshed = await _refreshFromSession({ silent: true });
            if (!refreshed) return;
        }

        _isAutoSaving = true;
        try {
            let savedAny = false;
            for (const proj of window.projects || []) {
                // Only autosave boards already linked to Google Drive
                if (!proj.data || !proj.data._cloudFileId) continue;
                if (proj.data._needsMergeOrReload) continue;

                const localMod = proj.data._localModified || 0;
                const cloudSave = proj.data._cloudSaved || 0;
                if (!proj.data._isDirty && localMod <= cloudSave) continue;

                const oldCloudSaved = proj.data._cloudSaved;
                proj.data._cloudSaved = Date.now();
                console.log(`[CloudSync] Autosaving "${proj.name}"...`);
                const blob = await _buildProjectBlob(proj);
                if (blob) {
                    const fileName = `${(proj.name || 'moodboard').replace(/[^a-z0-9 _-]/gi, '_')}.mood`;
                    const result = await uploadFile(blob, fileName, proj.type, true, proj.data._cloudFileId);
                    if (result?.id) {
                        _applySavedProjectMeta(proj, result);
                        window.MoodShare?.notifyDriveFileSaved?.(result.id);
                        savedAny = true;
                    } else {
                        proj.data._cloudSaved = oldCloudSaved;
                    }
                } else {
                    proj.data._cloudSaved = oldCloudSaved;
                }
            }

            for (const grp of window.projectGroups || []) {
                if (!grp || !grp._cloudBundleFileId || grp._needsMergeOrReload) continue;
                if (!_isProjectGroupBundleDirty(grp)) continue;
                console.log(`[CloudSync] Autosaving project bundle "${grp.name}"...`);
                const synced = await saveProjectBundle(grp.id, true);
                if (synced?.fileId) savedAny = true;
            }

            const mpStore = window.MoodpromptsManager?.getStore?.();
            if (mpStore && _getLinkedMoodpromptsFileId() && _isMoodpromptsDirty(mpStore)) {
                const mpRes = await syncMoodpromptsToDrive(true);
                if (mpRes?.id) savedAny = true;
            }

            if (savedAny) {
                _invalidateStorageCache();
                _pollStep = 0;
                _backoffAttempts = 0;
                _backoffUntil = 0;
                _lastCheckTime = Date.now();
                setCloudStatus('synced');
                _scheduleNextPoll();
            }
        } catch (err) {
            console.warn('[CloudSync] Autosave failed:', err);
        } finally {
            _isAutoSaving = false;
        }
    }

    // ─── SHARE PERMISSIONS & SYNC HELPERS ───────────────────────────────────
    async function getAccessToken(interactive = false) {
        if (_isTokenValid()) return _accessToken;
        if (_hasSessionHint()) {
            const refreshed = await _refreshFromSession({ silent: !interactive });
            if (refreshed) return refreshed;
        }
        if (!interactive) return null;
        return _ensureAuth();
    }

    async function ensureSyncedForShare(project, options = {}) {
        await _ensureAuth();
        if (!project) throw new Error(_ct('cloudNoActiveBoardToShare', null, 'There is no active board to share.'));
        if (!project.data) project.data = {};

        const optShare = Boolean(options && options.optimizeForShare);
        const localMod = project.data._localModified || 0;
        const cloudSave = project.data._cloudSaved || 0;
        const needsSave = optShare || !project.data._cloudFileId || Boolean(project.data._isDirty) || localMod > cloudSave;

        if (needsSave) {
            if (typeof window.saveToBrowser === 'function') {
                await window.saveToBrowser();
            }
            if (project.id === window.activeProjectId) {
                await saveCurrentProject(false, optShare ? { optimizeForShare: true } : null);
            } else {
                const blob = await _buildProjectBlob(project, optShare ? { optimizeForShare: true } : null);
                if (!blob) throw new Error(_ct('cloudPackBoardError', null, 'Could not package the board for Google Drive.'));
                const fileName = `${(project.name || 'moodboard').replace(/[^a-z0-9 _-]/gi, '_')}.mood`;
                const result = await uploadFile(
                    blob,
                    fileName,
                    project.type || 'moodinfinite',
                    false,
                    project.data._cloudFileId || null,
                    Boolean(project.data._needsMergeOrReload),
                    project.data._cloudModifiedTime || null
                );
                if (result?.id && !result.keptDrive) {
                    _applySavedProjectMeta(project, result);
                    _invalidateStorageCache();
                    window.MoodShare?.notifyDriveFileSaved?.(result.id);
                }
            }
        }

        if (!project.data._cloudFileId) {
            throw new Error(_ct('cloudSaveBoardError', null, 'Could not save the board to Google Drive.'));
        }

        return {
            fileId: project.data._cloudFileId,
            name: project.name,
            type: project.type,
            accessToken: _accessToken,
        };
    }

    async function setFilePublicReadable(fileId) {
        if (!fileId) throw new Error(_ct('cloudMissingFileIdError', null, 'Missing Google Drive file ID.'));
        await _ensureAuth();
        return _fetchJSON(`${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions?fields=id,type,role`, {
            method: 'POST',
            headers: _driveHeaders(),
            body: JSON.stringify({ role: 'reader', type: 'anyone' }),
        });
    }

    async function revokeFilePublicReadable(fileId) {
        if (!fileId) return true;
        await _ensureAuth();
        try {
            const res = await _fetchJSON(
                `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,type,role)`,
                { headers: _driveHeaders() }
            );
            const publicPerms = (res.permissions || []).filter(p => p.type === 'anyone');
            for (const perm of publicPerms) {
                try {
                    await _fetchDrive(
                        `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(perm.id)}`,
                        {
                            method: 'DELETE',
                            headers: { Authorization: `Bearer ${_accessToken}` },
                        }
                    );
                } catch (delErr) {
                    if (delErr.status !== 404) throw delErr;
                }
            }
        } catch (err) {
            if (err.status !== 404) throw err;
        }
        return true;
    }

    // ─── PUBLIC API ──────────────────────────────────────────────────────────
    return {
        init,
        signIn,
        signOut,
        switchAccount,
        saveCurrentProject,
        saveProjectBundle,
        saveActiveTarget,
        ensureBundleSyncedForShare,
        openFromDrive,
        syncMoodpromptsToDrive,
        syncGlobalMoodprompts: syncMoodpromptsToDrive,
        reconcileMoodpromptsWithDrive,
        buildMoodpromptsBlob: _buildMoodpromptsBlob,
        runAutoSave,
        setCloudStatus,
        showCloudToast,
        updateIndicator: updateBottomLeftIndicator,
        getAccessToken,
        ensureSyncedForShare,
        setFilePublicReadable,
        revokeFilePublicReadable,
        cancelActiveModal,
        get isLoggedIn() { return !!_userInfo; },
        get userInfo() { return _userInfo; },
        get isSuspended() { return _isSuspended; },
        get suspendReason() { return _suspendReason; },
        get lastCheckTime() { return _lastCheckTime; },
        get moodpromptsSyncState() { return _mpSyncState; },
        buildProjectBlob: _buildProjectBlob,
    };

})();

window.CloudSync = CloudSync;

// Auto-initialise on DOM ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', CloudSync.init);
} else {
    CloudSync.init();
}
