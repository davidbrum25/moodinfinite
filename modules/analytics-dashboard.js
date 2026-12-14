/**
 * Private admin analytics dashboard controller for Moodinfinite.
 * Authenticates via persisted CloudSync OAuth refresh session or Google Identity Services,
 * then queries /api/metrics/summary and renders KPI cards, an SVG trend chart, and accessible tables.
 */

const GOOGLE_CLIENT_ID = '437663034251-o3spsku9k6ud9p6un3og7s97vklt9vas.apps.googleusercontent.com';
const CLOUD_SESSION_KEY = 'moodinfinite_cloud_session';
const CLOUD_SESSION_HINT_KEY = 'moodinfinite_cloud_session_hint';
const METRICS_REMOTE_ORIGIN = 'https://moodinfinite.pages.dev';
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const INT_FMT = new Intl.NumberFormat('es-AR');
let REGION_NAMES = null;
try {
    REGION_NAMES = new Intl.DisplayNames(['es'], { type: 'region' });
} catch {
    REGION_NAMES = null;
}

const EVENT_LABELS = {
    session_start: 'Sesiones iniciadas',
    board_create: 'Tableros creados',
    board_view: 'Tableros abiertos / vistos',
    export_png: 'Exportaciones PNG',
    export_pdf: 'Exportaciones PDF / Impresión',
    export_mood: 'Exportaciones .mood',
    share_create: 'Links compartidos creados',
    share_copy: 'Tableros clonados desde link',
    share_review: 'Revisiones enviadas',
    drive_sync: 'Sincronizaciones Drive',
    comfy_run: 'Ejecuciones ComfyUI',
    js_error: 'Errores JavaScript',
};

const BOARD_LABELS = {
    moodinfinite: 'Moodinfinite (Canvas)',
    storyflow: 'Storyflow / Moodflow',
    moodprompt: 'Moodprompt (Legacy)',
    moodgantt: 'Moodgantt',
    moodbundle: 'Proyecto (.moodbundle)',
};

const MODE_LABELS = {
    editor: 'Editor',
    share_viewer: 'Visor compartido (?share)',
};

let _accessToken = '';
let _selectedDays = 30;
let _lastSummary = null;
let _tokenClient = null;
let _isFetching = false;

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

function formatNum(value) {
    return INT_FMT.format(Number(value) || 0);
}

function formatCountry(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw || raw === 'ZZ' || raw === 'XX') return 'Desconocido (ZZ)';
    try {
        const label = REGION_NAMES?.of(raw);
        return label ? `${label} (${raw})` : raw;
    } catch {
        return raw;
    }
}

function showView(viewId) {
    const loading = document.getElementById('loading-panel');
    const gate = document.getElementById('auth-gate');
    const dash = document.getElementById('dashboard-content');
    const exportBtn = document.getElementById('export-json-btn');
    const signOutBtn = document.getElementById('admin-signout-btn');

    if (loading) loading.hidden = viewId !== 'loading';
    if (gate) gate.hidden = viewId !== 'gate';
    if (dash) dash.hidden = viewId !== 'dashboard';
    const isDash = viewId === 'dashboard';
    if (exportBtn) exportBtn.hidden = !isDash;
    if (signOutBtn) signOutBtn.hidden = !isDash && !_accessToken;
}

function showAuthError(message) {
    const banner = document.getElementById('auth-error-banner');
    if (!banner) return;
    if (!message) {
        banner.textContent = '';
        banner.hidden = true;
        return;
    }
    banner.textContent = message;
    banner.hidden = false;
}

async function trySilentSessionRefresh() {
    let raw = '';
    try {
        raw = (localStorage.getItem(CLOUD_SESSION_KEY) || '').trim();
    } catch {
        raw = '';
    }

    let legacySessionToken = '';
    if (raw) {
        if (raw.startsWith('{')) {
            try {
                const parsed = JSON.parse(raw);
                if (typeof parsed?.sessionToken === 'string') {
                    legacySessionToken = parsed.sessionToken.trim();
                }
            } catch {
                legacySessionToken = '';
            }
        } else {
            legacySessionToken = raw;
        }
    }

    if (!legacySessionToken) {
        try {
            const statusRes = await fetch(resolveMetricsApiUrl('/api/auth/status'), {
                method: 'GET',
                credentials: 'include',
                headers: { 'X-Requested-With': 'XmlHttpRequest' },
                cache: 'no-store',
            });
            if (!statusRes.ok) return '';
            const statusData = await statusRes.json().catch(() => null);
            if (!statusData?.persistentAuth || !statusData?.hasSession) {
                try {
                    localStorage.removeItem(CLOUD_SESSION_HINT_KEY);
                } catch {
                    // ignore storage errors
                }
                return '';
            }
        } catch {
            return '';
        }
    }

    const headers = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XmlHttpRequest',
    };
    if (legacySessionToken) {
        headers['X-Auth-Session'] = legacySessionToken;
    }

    try {
        const res = await fetch(resolveMetricsApiUrl('/api/auth/refresh'), {
            method: 'POST',
            credentials: 'include',
            headers,
            body: '{}',
            cache: 'no-store',
        });
        if (res.status === 401) {
            try {
                localStorage.removeItem(CLOUD_SESSION_KEY);
                localStorage.removeItem(CLOUD_SESSION_HINT_KEY);
            } catch {
                // ignore storage errors
            }
            return '';
        }
        if (!res.ok) return '';
        const data = await res.json().catch(() => null);
        const token = typeof data?.accessToken === 'string' ? data.accessToken.trim() : '';
        if (token) {
            try {
                localStorage.removeItem(CLOUD_SESSION_KEY);
                localStorage.setItem(CLOUD_SESSION_HINT_KEY, '1');
            } catch {
                // ignore storage errors
            }
        }
        return token;
    } catch {
        return '';
    }
}

function createKpiCard(label, value, sub) {
    const card = document.createElement('article');
    card.className = 'kpi-card';

    const labelEl = document.createElement('div');
    labelEl.className = 'kpi-label';
    labelEl.textContent = label;

    const valEl = document.createElement('div');
    valEl.className = 'kpi-value';
    valEl.textContent = value;

    const subEl = document.createElement('div');
    subEl.className = 'kpi-sub';
    subEl.textContent = sub;

    card.append(labelEl, valEl, subEl);
    return card;
}

function renderKpis(summary) {
    const grid = document.getElementById('kpi-grid');
    if (!grid) return;
    grid.replaceChildren();
    const o = summary?.overview || {};
    const cards = [
        ['DAU (hoy UTC)', formatNum(o.dauToday), 'Visitantes únicos hoy'],
        ['WAU (7 días)', formatNum(o.wau7d), 'Últimos 7 días UTC'],
        ['MAU (30 días)', formatNum(o.mau30d), 'Últimos 30 días UTC'],
        [`Visitantes (${summary.days} d)`, formatNum(o.uniqueVisitorsInRange), 'Hash rotativo mensual'],
        [`Sesiones (${summary.days} d)`, formatNum(o.totalSessionsInRange), 'Inicios de aplicación'],
        ['Con Google conectado', formatNum(o.loggedInVisitorsInRange), 'Visitantes con Drive / sesión'],
        ['Modo PWA instalado', formatNum(o.pwaVisitorsInRange), 'Ejecución standalone'],
    ];
    for (const [label, value, sub] of cards) {
        grid.appendChild(createKpiCard(label, value, sub));
    }
}

function renderTrendChart(series = []) {
    const svg = document.getElementById('daily-trend-chart');
    const legend = document.getElementById('chart-legend');
    if (!svg || !legend) return;
    svg.replaceChildren();
    legend.replaceChildren();

    const width = 860;
    const height = 220;
    const padL = 44;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const points = Array.isArray(series) ? series : [];
    const maxVal = Math.max(
        1,
        ...points.map((d) => Math.max(Number(d.sessions) || 0, Number(d.uniqueVisitors) || 0))
    );

    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
        const y = padT + (plotH * i) / gridSteps;
        const tickVal = Math.round(maxVal * (1 - i / gridSteps));

        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(padL));
        line.setAttribute('x2', String(width - padR));
        line.setAttribute('y1', String(y));
        line.setAttribute('y2', String(y));
        line.setAttribute('stroke', 'rgba(244, 241, 234, 0.1)');
        line.setAttribute('stroke-width', '1');
        svg.appendChild(line);

        const label = document.createElementNS(SVG_NS, 'text');
        label.setAttribute('x', String(padL - 8));
        label.setAttribute('y', String(y + 4));
        label.setAttribute('text-anchor', 'end');
        label.setAttribute('fill', 'rgba(244, 241, 234, 0.55)');
        label.setAttribute('font-size', '11');
        label.textContent = String(tickVal);
        svg.appendChild(label);
    }

    if (points.length === 0) return;

    const getX = (idx) => (
        points.length === 1
            ? padL + plotW / 2
            : padL + (plotW * idx) / (points.length - 1)
    );
    const getY = (val) => padT + plotH - (plotH * (Number(val) || 0)) / maxVal;

    const sessionsPath = points
        .map((d, idx) => `${idx === 0 ? 'M' : 'L'}${getX(idx).toFixed(1)},${getY(d.sessions).toFixed(1)}`)
        .join(' ');
    const visitorsPath = points
        .map((d, idx) => `${idx === 0 ? 'M' : 'L'}${getX(idx).toFixed(1)},${getY(d.uniqueVisitors).toFixed(1)}`)
        .join(' ');

    const sessionsLine = document.createElementNS(SVG_NS, 'path');
    sessionsLine.setAttribute('d', sessionsPath);
    sessionsLine.setAttribute('fill', 'none');
    sessionsLine.setAttribute('stroke', '#2589BD');
    sessionsLine.setAttribute('stroke-width', '2.5');
    svg.appendChild(sessionsLine);

    const visitorsLine = document.createElementNS(SVG_NS, 'path');
    visitorsLine.setAttribute('d', visitorsPath);
    visitorsLine.setAttribute('fill', 'none');
    visitorsLine.setAttribute('stroke', '#D4A359');
    visitorsLine.setAttribute('stroke-width', '2.5');
    svg.appendChild(visitorsLine);

    const stepLabel = Math.max(1, Math.ceil(points.length / 7));
    points.forEach((d, idx) => {
        const cx = getX(idx);
        const cyS = getY(d.sessions);
        const cyV = getY(d.uniqueVisitors);

        const dotS = document.createElementNS(SVG_NS, 'circle');
        dotS.setAttribute('cx', cx.toFixed(1));
        dotS.setAttribute('cy', cyS.toFixed(1));
        dotS.setAttribute('r', points.length > 40 ? '2' : '3');
        dotS.setAttribute('fill', '#2589BD');
        const titleS = document.createElementNS(SVG_NS, 'title');
        titleS.textContent = `${d.day}: ${d.sessions} sesiones / ${d.uniqueVisitors} visitantes / ${d.exports} exports`;
        dotS.appendChild(titleS);
        svg.appendChild(dotS);

        const dotV = document.createElementNS(SVG_NS, 'circle');
        dotV.setAttribute('cx', cx.toFixed(1));
        dotV.setAttribute('cy', cyV.toFixed(1));
        dotV.setAttribute('r', points.length > 40 ? '2' : '3');
        dotV.setAttribute('fill', '#D4A359');
        svg.appendChild(dotV);

        if (idx === 0 || idx === points.length - 1 || idx % stepLabel === 0) {
            const xTxt = document.createElementNS(SVG_NS, 'text');
            xTxt.setAttribute('x', cx.toFixed(1));
            xTxt.setAttribute('y', String(height - 10));
            xTxt.setAttribute('text-anchor', idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle');
            xTxt.setAttribute('fill', 'rgba(244, 241, 234, 0.6)');
            xTxt.setAttribute('font-size', '11');
            xTxt.textContent = String(d.day || '').slice(5);
            svg.appendChild(xTxt);
        }
    });

    const totalExports = points.reduce((acc, p) => acc + (Number(p.exports) || 0), 0);
    const totalViewer = points.reduce((acc, p) => acc + (Number(p.shareViewerSessions) || 0), 0);
    const totalErrors = points.reduce((acc, p) => acc + (Number(p.errors) || 0), 0);

    const legendItems = [
        { color: '#D4A359', text: 'Visitantes únicos' },
        { color: '#2589BD', text: 'Sesiones totales' },
        { color: null, text: `Visor compartido: ${formatNum(totalViewer)}` },
        { color: null, text: `Exportaciones: ${formatNum(totalExports)}` },
        { color: null, text: `Errores JS: ${formatNum(totalErrors)}` },
    ];
    for (const item of legendItems) {
        const span = document.createElement('span');
        if (item.color) {
            const swatch = document.createElement('span');
            swatch.className = 'legend-swatch';
            swatch.style.backgroundColor = item.color;
            span.appendChild(swatch);
        }
        span.appendChild(document.createTextNode(item.text));
        legend.appendChild(span);
    }
}

function populateTable(tableId, colLabels, rows, emptyText = 'Sin registros en este período.') {
    const table = document.getElementById(tableId);
    if (!table) return;
    const tbody = table.querySelector('tbody');
    if (!tbody) return;

    colLabels.forEach((label, idx) => {
        table.style.setProperty(`--label-${idx + 1}`, JSON.stringify(label));
    });

    tbody.replaceChildren();
    if (!rows || rows.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = colLabels.length;
        td.className = 'empty-state';
        td.textContent = emptyText;
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    for (const cells of rows) {
        const tr = document.createElement('tr');
        cells.forEach((cellVal, idx) => {
            if (idx === 0) {
                const th = document.createElement('th');
                th.scope = 'row';
                th.textContent = String(cellVal);
                th.title = String(cellVal);
                tr.appendChild(th);
            } else {
                const td = document.createElement('td');
                td.className = 'num';
                td.textContent = String(cellVal);
                tr.appendChild(td);
            }
        });
        tbody.appendChild(tr);
    }
}

function renderSummary(summary) {
    _lastSummary = summary;
    const metaEl = document.getElementById('summary-meta');
    if (metaEl) {
        const who = summary.adminEmail ? ` · Cuenta: ${summary.adminEmail}` : '';
        metaEl.textContent = `Rango UTC: ${summary.range?.from || ''} a ${summary.range?.to || ''}${who}`;
    }

    const cwvEl = document.getElementById('cwv-status-text');
    if (cwvEl) {
        cwvEl.textContent = summary.cfBeaconConfigured
            ? 'Activo: el beacon oficial de Cloudflare Web Analytics está midiendo LCP, INP, CLS y visitas reales sin cookies.'
            : 'Pendiente: configurá CF_WEB_ANALYTICS_TOKEN en Cloudflare Pages (Production) para ver Core Web Vitals y visitas RUM en Cloudflare.';
    }

    renderKpis(summary);
    renderTrendChart(summary.dailySeries || []);

    populateTable(
        'countries-table',
        ['País', 'Visitantes', 'Sesiones'],
        (summary.countries || []).map((c) => [
            formatCountry(c.country),
            formatNum(c.uniqueVisitors),
            formatNum(c.sessions),
        ])
    );

    populateTable(
        'cities-table',
        ['Ciudad / Región', 'Sesiones'],
        (summary.cities || []).map((c) => [c.key || 'Desconocida', formatNum(c.count)])
    );

    populateTable(
        'boards-table',
        ['Tipo de tablero', 'Eventos'],
        (summary.boards || []).map((b) => [BOARD_LABELS[b.key] || b.key, formatNum(b.count)])
    );

    populateTable(
        'events-table',
        ['Acción', 'Cantidad'],
        (summary.events || []).map((e) => [EVENT_LABELS[e.key] || e.key, formatNum(e.count)])
    );

    const techRows = [
        ...(summary.devices || []).map((d) => [`Dispositivo · ${d.key}`, formatNum(d.count)]),
        ...(summary.browsers || []).map((b) => [`Navegador · ${b.key}`, formatNum(b.count)]),
        ...(summary.os || []).map((o) => [`SO · ${o.key}`, formatNum(o.count)]),
    ];
    populateTable('tech-table', ['Segmento', 'Sesiones'], techRows);

    const refModeRows = [
        ...(summary.modes || []).map((m) => [`Modo · ${MODE_LABELS[m.key] || m.key}`, formatNum(m.count)]),
        ...(summary.referrers || []).map((r) => [`Referrer · ${r.key}`, formatNum(r.count)]),
    ];
    populateTable('referrers-table', ['Fuente / Modo', 'Sesiones'], refModeRows);

    const d1 = summary.d1Totals || {};
    populateTable(
        'd1-table',
        ['Métrica D1', 'Valor'],
        [
            ['Links compartidos totales', formatNum(d1.totalShares)],
            ['Links activos actualmente', formatNum(d1.activeShares)],
            ['Links activos con PIN', formatNum(d1.pinProtectedShares)],
            ['Autores distintos con links', formatNum(d1.uniqueShareOwners)],
            ['Tableros compartidos aprobados', formatNum(d1.approvedShares)],
            ['Revisiones recibidas totales', formatNum(d1.totalReviews)],
            ['Sesiones OAuth persistentes activas', formatNum(d1.activeOAuthSessions)],
            ['Usuarios únicos OAuth activos', formatNum(d1.uniqueOAuthUsers)],
        ],
        'Sin datos en D1.'
    );

    populateTable(
        'errors-table',
        ['Error normalizado', 'Ocurrencias'],
        (summary.topErrors || []).map((e) => [e.key || 'unknown', formatNum(e.count)]),
        'No se registraron errores JavaScript en este período.'
    );
}

async function fetchSummary(token, days) {
    if (_isFetching) return false;
    _isFetching = true;
    showAuthError('');

    const refreshBtn = document.getElementById('refresh-metrics-btn');
    if (refreshBtn) refreshBtn.disabled = true;

    try {
        const res = await fetch(resolveMetricsApiUrl(`/api/metrics/summary?days=${encodeURIComponent(String(days))}`), {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
        });

        if (res.status === 401) {
            _accessToken = '';
            const refreshed = await trySilentSessionRefresh();
            if (refreshed && refreshed !== token) {
                _accessToken = refreshed;
                const retry = await fetch(
                    resolveMetricsApiUrl(`/api/metrics/summary?days=${encodeURIComponent(String(days))}`),
                    { headers: { Authorization: `Bearer ${refreshed}` }, cache: 'no-store' }
                );
                if (retry.ok) {
                    const summary = await retry.json();
                    renderSummary(summary);
                    showView('dashboard');
                    return true;
                }
            }
            showView('gate');
            showAuthError('Tu sesión expiró o no es válida. Volvé a iniciar sesión con Google.');
            return false;
        }

        if (res.status === 403) {
            showView('gate');
            showAuthError('Esta cuenta de Google no tiene permisos de administración para el panel de métricas.');
            return false;
        }

        if (!res.ok) {
            const payload = await res.json().catch(() => null);
            showView('gate');
            showAuthError(payload?.error || `No se pudieron cargar las métricas (${res.status}).`);
            return false;
        }

        const summary = await res.json();
        _accessToken = token;
        renderSummary(summary);
        showView('dashboard');
        return true;
    } catch {
        showView('gate');
        showAuthError('No se pudo conectar con la API de métricas.');
        return false;
    } finally {
        _isFetching = false;
        if (refreshBtn) refreshBtn.disabled = false;
    }
}

function requestInteractiveSignIn() {
    showAuthError('');
    if (!window.google?.accounts?.oauth2) {
        showAuthError('Google Identity Services todavía está cargando. Intentá nuevamente en unos segundos.');
        return;
    }
    if (!_tokenClient) {
        _tokenClient = window.google.accounts.oauth2.initTokenClient({
            client_id: GOOGLE_CLIENT_ID,
            scope: 'openid email profile',
            callback: (resp) => {
                if (!resp || resp.error || !resp.access_token) {
                    showAuthError('No se pudo completar el inicio de sesión con Google.');
                    showView('gate');
                    return;
                }
                _accessToken = resp.access_token;
                showView('loading');
                void fetchSummary(_accessToken, _selectedDays);
            },
        });
    }
    _tokenClient.requestAccessToken({ prompt: '' });
}

function wireControls() {
    document.getElementById('admin-signin-btn')?.addEventListener('click', requestInteractiveSignIn);

    document.getElementById('admin-signout-btn')?.addEventListener('click', () => {
        _accessToken = '';
        _lastSummary = null;
        showView('gate');
        showAuthError('');
    });

    document.getElementById('refresh-metrics-btn')?.addEventListener('click', () => {
        if (!_accessToken) {
            showView('gate');
            return;
        }
        void fetchSummary(_accessToken, _selectedDays);
    });

    document.querySelectorAll('.range-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const days = Number(btn.getAttribute('data-days')) || 30;
            _selectedDays = days;
            document.querySelectorAll('.range-btn').forEach((other) => {
                other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
            });
            if (_accessToken) {
                void fetchSummary(_accessToken, _selectedDays);
            }
        });
    });

    document.getElementById('export-json-btn')?.addEventListener('click', () => {
        if (!_lastSummary) return;
        const blob = new Blob([JSON.stringify(_lastSummary, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `moodinfinite-analytics-${_lastSummary.days}d-${_lastSummary.range?.to || 'export'}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    });
}

async function boot() {
    wireControls();
    showView('loading');

    const refreshedToken = await trySilentSessionRefresh();
    if (refreshedToken) {
        _accessToken = refreshedToken;
        await fetchSummary(_accessToken, _selectedDays);
        return;
    }

    showView('gate');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void boot());
} else {
    void boot();
}
