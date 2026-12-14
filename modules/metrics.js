/**
 * Privacy-first telemetry client and optional Cloudflare Web Analytics loader.
 * No cookies, no personal Google account data, and silent fail-safe behavior.
 */

const METRICS_REMOTE_ORIGIN = 'https://moodinfinite.pages.dev';
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const ALLOWED_BOARD_TYPES = new Set(['moodinfinite', 'storyflow', 'moodprompt', 'moodgantt', 'moodbundle']);
const METRICS_OPTOUT_KEY = 'moodinfinite_metrics_optout';

let _enabled = false;
let _configLoaded = false;
let _configPromise = null;
let _sessionSent = false;
let _errorTrackingWired = false;
let _errorCount = 0;
let _lastDriveSyncTrackAt = 0;
const _seenBoardViews = new Set();
const _adminCache = new Map();

function isUserOptedOut() {
    try {
        if (typeof localStorage !== 'undefined' && localStorage.getItem(METRICS_OPTOUT_KEY) === '1') {
            return true;
        }
    } catch {
        // Ignore restricted storage contexts
    }
    return false;
}

function isBrowserPrivacySignalActive() {
    try {
        if (typeof navigator !== 'undefined' && navigator.doNotTrack === '1') return true;
        if (typeof window !== 'undefined' && window.doNotTrack === '1') return true;
        if (typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true) return true;
    } catch {
        // Ignore restricted navigator contexts
    }
    return false;
}

function isTrackingOptedOut() {
    return isUserOptedOut() || isBrowserPrivacySignalActive();
}

function setOptOut(optOut) {
    const enabled = Boolean(optOut);
    try {
        if (enabled) {
            localStorage.setItem(METRICS_OPTOUT_KEY, '1');
        } else {
            localStorage.removeItem(METRICS_OPTOUT_KEY);
        }
    } catch {
        // Ignore restricted storage contexts
    }
    if (enabled) {
        try {
            document.querySelectorAll('script[src*="cloudflareinsights.com/beacon"]').forEach((el) => el.remove());
        } catch {
            // Ignore DOM errors
        }
    } else if (_enabled && !isTrackingOptedOut()) {
        wireErrorTracking();
    }
    try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('moodinfinite:metrics-optout-change', {
                detail: {
                    optedOut: isTrackingOptedOut(),
                    userOptedOut: isUserOptedOut(),
                    browserSignal: isBrowserPrivacySignalActive(),
                },
            }));
        }
    } catch {
        // Ignore event dispatch errors
    }
    return isTrackingOptedOut();
}

function resolveMetricsApiUrl(apiPath) {
    const cleanPath = String(apiPath || '').replace(/^\/+/, '');
    const current = new URL(window.location.href);
    const host = (current.hostname || '').toLowerCase();
    const isLocal = LOCAL_DEV_HOSTS.has(host);
    const isDirectPagesHost = host === 'moodinfinite.pages.dev' || host.endsWith('.moodinfinite.pages.dev');
    if (isLocal || isDirectPagesHost) {
        return new URL(`/${cleanPath}`, current.origin).toString();
    }
    let p = current.pathname || '/';
    p = p.replace(/\/(?:analytics(?:\.html)?|index\.html)$/, '/');
    if (!p.endsWith('/')) {
        p = `${p}/`;
    }
    const baseUrl = new URL(p, current.origin);
    if (current.protocol === 'https:' && baseUrl.pathname !== '/') {
        return new URL(`/${cleanPath}`, METRICS_REMOTE_ORIGIN).toString();
    }
    return new URL(cleanPath, baseUrl).toString();
}

function injectCloudflareBeacon(token) {
    if (isTrackingOptedOut()) return;
    if (typeof token !== 'string' || !token.trim()) return;
    if (document.querySelector('script[src*="cloudflareinsights.com/beacon"]')) return;
    const script = document.createElement('script');
    script.defer = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.setAttribute('data-cf-beacon', JSON.stringify({ token: token.trim(), spa: false }));
    document.head.appendChild(script);
}

function getSafeReferrerHost() {
    try {
        if (!document.referrer) return '';
        const parsed = new URL(document.referrer);
        if (parsed.origin === window.location.origin) return '';
        return parsed.hostname.toLowerCase();
    } catch {
        return '';
    }
}

function isViewerModeActive() {
    if (window.__moodShareViewerMode) return true;
    try {
        return new URLSearchParams(window.location.search).has('share');
    } catch {
        return false;
    }
}

function isStandalonePwa() {
    try {
        return Boolean(
            window.matchMedia?.('(display-mode: standalone)')?.matches
            || window.navigator?.standalone === true
        );
    } catch {
        return false;
    }
}

function hasStoredLoginHint() {
    try {
        return Boolean(
            window.CloudSync?.isLoggedIn
            || localStorage.getItem('moodinfinite_cloud_session_hint') === '1'
            || localStorage.getItem('moodinfinite_cloud_session')
        );
    } catch {
        return Boolean(window.CloudSync?.isLoggedIn);
    }
}

function postMetricEvent(payload) {
    if (!_enabled || isTrackingOptedOut()) return;
    try {
        void fetch(resolveMetricsApiUrl('/api/metrics/event'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true,
        }).catch(() => {});
    } catch {
        // Ignore network/URL failures silently
    }
}

function formatErrorKey(message, source) {
    const msg = String(message || 'unknown_error').slice(0, 80);
    if (!source) return msg;
    try {
        const cleanFile = new URL(String(source), window.location.href).pathname.split('/').pop() || '';
        return cleanFile ? `${cleanFile}: ${msg}`.slice(0, 80) : msg;
    } catch {
        return msg;
    }
}

function wireErrorTracking() {
    if (_errorTrackingWired || isTrackingOptedOut()) return;
    _errorTrackingWired = true;
    window.addEventListener('error', (event) => {
        if (!_enabled || _errorCount >= 3 || isTrackingOptedOut()) return;
        _errorCount += 1;
        postMetricEvent({
            type: 'js_error',
            errorKey: formatErrorKey(event?.message || event?.error?.message, event?.filename),
        });
    });

    window.addEventListener('unhandledrejection', (event) => {
        if (!_enabled || _errorCount >= 3 || isTrackingOptedOut()) return;
        _errorCount += 1;
        const reason = event?.reason;
        const msg = reason instanceof Error ? reason.message : String(reason || 'unhandledrejection');
        postMetricEvent({
            type: 'js_error',
            errorKey: formatErrorKey(msg),
        });
    });
}

function sendInitialSession() {
    if (!_enabled || _sessionSent || isTrackingOptedOut()) return;
    _sessionSent = true;
    postMetricEvent({
        type: 'session_start',
        mode: isViewerModeActive() ? 'share_viewer' : 'editor',
        pwa: isStandalonePwa(),
        loggedIn: hasStoredLoginHint(),
        referrerHost: getSafeReferrerHost(),
    });
}

async function track(type, details = {}) {
    if (!type || isTrackingOptedOut()) return;
    if (!_configLoaded) {
        await loadConfig();
    }
    if (!_enabled || isTrackingOptedOut()) return;

    if (type === 'drive_sync') {
        const now = Date.now();
        if (now - _lastDriveSyncTrackAt < 5 * 60 * 1000) return;
        _lastDriveSyncTrackAt = now;
    }

    const payload = { type };
    if (typeof details.boardType === 'string' && ALLOWED_BOARD_TYPES.has(details.boardType)) {
        payload.boardType = details.boardType;
    }

    if (type === 'board_view') {
        const dedupeKey = details.projectId != null ? `${payload.boardType || ''}:${details.projectId}` : '';
        if (dedupeKey) {
            if (_seenBoardViews.has(dedupeKey)) return;
            _seenBoardViews.add(dedupeKey);
        }
    }

    postMetricEvent(payload);
}

async function refreshAdminMenu(tokenOverride) {
    const menuLink = document.getElementById('cloud-menu-metrics');
    if (!menuLink) return false;

    if (tokenOverride === null) {
        menuLink.hidden = true;
        return false;
    }

    if (!_configLoaded) {
        await loadConfig();
    }
    if (!_enabled) {
        menuLink.hidden = true;
        return false;
    }

    let token = typeof tokenOverride === 'string' ? tokenOverride.trim() : '';
    if (!token && window.CloudSync && typeof window.CloudSync.getAccessToken === 'function') {
        try {
            token = (await window.CloudSync.getAccessToken(false)) || '';
        } catch {
            token = '';
        }
    }

    if (!token) {
        menuLink.hidden = true;
        return false;
    }

    if (_adminCache.has(token)) {
        const isAdmin = Boolean(_adminCache.get(token));
        menuLink.hidden = !isAdmin;
        return isAdmin;
    }

    try {
        const res = await fetch(resolveMetricsApiUrl('/api/metrics/me'), {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
        });
        if (!res.ok) {
            menuLink.hidden = true;
            return false;
        }
        const data = await res.json().catch(() => null);
        const isAdmin = Boolean(data?.isAdmin);
        _adminCache.set(token, isAdmin);
        menuLink.hidden = !isAdmin;
        return isAdmin;
    } catch {
        menuLink.hidden = true;
        return false;
    }
}

async function loadConfig() {
    if (_configPromise) return _configPromise;
    _configPromise = (async () => {
        try {
            const res = await fetch(resolveMetricsApiUrl('/api/metrics/config'), { cache: 'no-store' });
            if (!res.ok) {
                _enabled = false;
                return null;
            }
            const cfg = await res.json().catch(() => null);
            _enabled = Boolean(cfg?.enabled);
            if (cfg?.cfBeaconToken && !isTrackingOptedOut()) {
                injectCloudflareBeacon(cfg.cfBeaconToken);
            }
            return cfg;
        } catch {
            _enabled = false;
            return null;
        } finally {
            _configLoaded = true;
        }
    })();
    return _configPromise;
}

async function init() {
    await loadConfig();
    if (_enabled) {
        if (!isTrackingOptedOut()) {
            sendInitialSession();
            wireErrorTracking();
        }
        if (window.CloudSync?.isLoggedIn) {
            void refreshAdminMenu();
        }
    }
}

window.MoodMetrics = {
    track,
    refreshAdminMenu,
    isOptedOut: isTrackingOptedOut,
    isUserOptedOut,
    isBrowserPrivacySignalActive,
    setOptOut,
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void init());
} else {
    void init();
}
