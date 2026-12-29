/**
 * MoodFlow Connect v1 — Open browser handoff & opt-in connector protocol
 * for exporting Moodflow (storyflow) boards to external storyboard tools
 * (e.g. BRUSAN Storyboards, Estudio Ánimo, custom apps, or webhooks).
 *
 * Pure helpers (validation, URL codecs, formatting, caption composition,
 * payload assembly) work cleanly in both browsers and Node unit tests.
 */

export const MOODFLOW_CONNECT_PROTOCOL = 'moodflow-connect/v1';
export const CONNECTORS_STORAGE_KEY = 'moodinfinite_connectors_v1';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function getLocalStorageSafe() {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function translate(key, fallback, vars = null) {
    if (typeof window !== 'undefined' && typeof window.t === 'function') {
        try {
            const val = window.t(key, vars || undefined);
            if (val && val !== key) return val;
        } catch {
            // fallback below
        }
    }
    if (!vars) return fallback;
    return fallback.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

function showNotice(msg, kind = 'info') {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast(msg, kind);
    }
}

function slugifyFilePart(str, fallback = 'shot') {
    const clean = String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return clean || fallback;
}

function createConnectorId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return 'conn_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    }
    return 'conn_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

/**
 * Validates that a connector or callback URL uses https:, or http: only on localhost/127.0.0.1.
 */
export function validateConnectorUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return { ok: false, error: 'URL is required.' };
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { ok: false, error: 'Invalid URL format.' };
    }
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    const isHttps = protocol === 'https:';
    const isLocalHttp = protocol === 'http:' && LOCAL_HOSTS.has(host);
    if (!isHttps && !isLocalHttp) {
        return {
            ok: false,
            error: 'Connector URL must use https:// (or http:// on localhost/127.0.0.1).',
        };
    }
    return { ok: true, url: parsed.toString(), origin: parsed.origin };
}

/**
 * Validates and normalizes a connector entry.
 */
export function normalizeConnector(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 80);
    if (!name) return null;
    const type = String(raw.type || 'window').trim().toLowerCase() === 'webhook' ? 'webhook' : 'window';
    const checked = validateConnectorUrl(raw.url);
    if (!checked.ok) return null;
    const authHeader = type === 'webhook' && typeof raw.authHeader === 'string'
        ? raw.authHeader.trim().slice(0, 512)
        : '';
    return {
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : createConnectorId(),
        name,
        url: checked.url,
        origin: checked.origin,
        type,
        includeSketches: raw.includeSketches !== false,
        authHeader,
        createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
    };
}

export function getConnectors(storage = getLocalStorageSafe()) {
    if (!storage) return [];
    try {
        const raw = storage.getItem(CONNECTORS_STORAGE_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        return arr.map(normalizeConnector).filter(Boolean);
    } catch {
        return [];
    }
}

export function saveConnectors(list, storage = getLocalStorageSafe()) {
    const clean = (Array.isArray(list) ? list : []).map(normalizeConnector).filter(Boolean);
    if (storage) {
        try {
            storage.setItem(CONNECTORS_STORAGE_KEY, JSON.stringify(clean));
        } catch {
            // ignore quota errors
        }
    }
    if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent('moodflow:connectors-changed', { detail: { count: clean.length } }));
    }
    return clean;
}

export function upsertConnector(raw, storage = getLocalStorageSafe()) {
    const next = normalizeConnector(raw);
    if (!next) return { ok: false, error: 'Invalid connector definition.' };
    const current = getConnectors(storage);
    const existingIdx = current.findIndex(
        (c) => c.id === next.id || (c.url === next.url && c.type === next.type)
    );
    if (existingIdx >= 0) {
        next.id = current[existingIdx].id;
        current[existingIdx] = next;
    } else {
        current.push(next);
    }
    saveConnectors(current, storage);
    return { ok: true, connector: next, list: current };
}

export function removeConnector(id, storage = getLocalStorageSafe()) {
    const target = String(id || '').trim();
    const next = getConnectors(storage).filter((c) => c.id !== target);
    saveConnectors(next, storage);
    return next;
}

function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    const b64 = typeof btoa === 'function'
        ? btoa(bin)
        : Buffer.from(bytes).toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str) {
    const norm = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
    if (typeof atob === 'function') {
        const bin = atob(norm + pad);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
        return out;
    }
    return new Uint8Array(Buffer.from(norm + pad, 'base64'));
}

export function encodeAddConnectorParam(connector) {
    const norm = normalizeConnector(connector);
    if (!norm) throw new Error('Invalid connector definition.');
    const minimal = {
        name: norm.name,
        url: norm.url,
        type: norm.type,
        includeSketches: norm.includeSketches,
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(minimal));
    return bytesToBase64Url(jsonBytes);
}

export function buildAddConnectorUrl(moodinfiniteBaseUrl, connector) {
    const base = String(moodinfiniteBaseUrl || 'https://brusan.ar/moodinfinite/').trim();
    const url = new URL(base.endsWith('/') ? base : `${base}/`);
    url.searchParams.set('add_connector', encodeAddConnectorParam(connector));
    return url.toString();
}

export function parseAddConnectorParam(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
        const bytes = base64UrlToBytes(raw);
        const text = new TextDecoder().decode(bytes);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') return null;
        // Never allow pre-injected auth headers via URL magic link
        const safe = {
            name: parsed.name,
            url: parsed.url,
            type: parsed.type === 'webhook' ? 'webhook' : 'window',
            includeSketches: parsed.includeSketches !== false,
            authHeader: '',
        };
        return normalizeConnector(safe);
    } catch {
        return null;
    }
}

export function parseDurationSeconds(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0;
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return 0;
    const minSec = s.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minuto|minutos)\s*(\d+(?:\.\d+)?)?\s*(?:s|seg|sec)?$/);
    if (minSec) {
        return (parseFloat(minSec[1]) * 60) + (minSec[2] ? parseFloat(minSec[2]) : 0);
    }
    const num = parseFloat(s.replace(',', '.'));
    return Number.isFinite(num) && num > 0 ? num : 0;
}

export function formatMoodflowDurationLabel(totalSeconds) {
    const sec = Math.round(Number(totalSeconds) || 0);
    if (sec <= 0) return '';
    if (sec < 60) return `${sec}s`;
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    if (rem === 0) return `${mins} min`;
    return `${mins}m ${rem}s`;
}

export function composeMoodflowCaption(frame) {
    if (!frame || typeof frame !== 'object') return '';
    const meta = frame.meta && typeof frame.meta === 'object' ? frame.meta : {};
    const parts = [];
    const title = String(frame.title || '').trim();
    const scene = String(frame.scene || meta.scene || '').trim();
    const desc = String(frame.description || '').trim();
    const camera = String(meta.camera || '').trim();
    const audio = String(meta.audio || '').trim();

    const head = [scene, title].filter(Boolean).join(' · ');
    if (head) parts.push(head);
    if (desc) parts.push(desc);
    const tech = [
        camera ? `Cám: ${camera}` : '',
        audio ? `Audio: ${audio}` : '',
    ].filter(Boolean).join(' · ');
    if (tech) parts.push(tech);
    return parts.join('\n').trim();
}

function drawStrokes(ctx, strokes, width, height) {
    if (!Array.isArray(strokes) || strokes.length === 0) return;
    const widthScale = Math.max(0.75, Math.min(3, width / 320));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of strokes) {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) continue;
        const baseWidth = Number.isFinite(Number(stroke.width))
            ? Math.max(1, Math.min(24, Number(stroke.width)))
            : 4;
        ctx.beginPath();
        ctx.strokeStyle = typeof stroke.color === 'string' && stroke.color ? stroke.color : '#ff4d6a';
        ctx.lineWidth = Math.max(1, baseWidth * widthScale);
        stroke.points.forEach((p, idx) => {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            const x = p.x * width;
            const y = p.y * height;
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
    }
    ctx.restore();
}

async function decodeImageSource(src) {
    if (typeof Blob !== 'undefined' && src instanceof Blob) {
        if (typeof createImageBitmap === 'function') {
            try {
                const bm = await createImageBitmap(src, { imageOrientation: 'from-image' });
                return { source: bm, width: bm.width, height: bm.height, close: () => bm.close() };
            } catch {
                // fallback to <img>
            }
        }
        const objUrl = URL.createObjectURL(src);
        const img = new Image();
        img.decoding = 'async';
        img.src = objUrl;
        try {
            await img.decode();
            return {
                source: img,
                width: img.naturalWidth || img.width || 1,
                height: img.naturalHeight || img.height || 1,
                close: () => URL.revokeObjectURL(objUrl),
            };
        } catch (err) {
            URL.revokeObjectURL(objUrl);
            throw err;
        }
    }

    const str = String(src || '').trim();
    if (!str) throw new Error('Empty image source');
    const img = new Image();
    img.decoding = 'async';
    img.src = str;
    await img.decode();
    return {
        source: img,
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
        close: () => {},
    };
}

function dataUrlToBlob(dataUrl) {
    const m = /^data:([^;,]+)?(?:;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    const mime = m[1] || 'application/octet-stream';
    const isB64 = String(dataUrl).includes(';base64,');
    if (isB64) {
        const bytes = base64UrlToBytes(m[2].replace(/\+/g, '-').replace(/\//g, '_'));
        return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(m[2])], { type: mime });
}

/**
 * Draws a frame image (optionally compositing sketch strokes on top), scales down to maxDim
 * preserving aspect ratio, and encodes to WebP (with JPEG fallback).
 */
export async function flattenFrameToBlob(imageSrc, strokes = [], { includeSketches = true, maxDim = 1600 } = {}) {
    const validStrokes = includeSketches && Array.isArray(strokes)
        ? strokes.filter((s) => s && Array.isArray(s.points) && s.points.length >= 2)
        : [];

    if (typeof document === 'undefined') {
        const fallbackBlob = typeof imageSrc === 'string' && imageSrc.startsWith('data:')
            ? dataUrlToBlob(imageSrc)
            : (imageSrc instanceof Blob ? imageSrc : null);
        return {
            blob: fallbackBlob,
            width: 0,
            height: 0,
            mime: fallbackBlob?.type || 'application/octet-stream',
        };
    }

    const decoded = await decodeImageSource(imageSrc);
    try {
        const scale = Math.min(1, maxDim / Math.max(1, Math.max(decoded.width, decoded.height)));
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');

        ctx.fillStyle = '#121110';
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(decoded.source, 0, 0, width, height);

        if (validStrokes.length > 0) {
            drawStrokes(ctx, validStrokes, width, height);
        }

        let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
        let mime = 'image/webp';
        if (!blob || blob.type !== 'image/webp') {
            blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
            mime = 'image/jpeg';
        }
        if (!blob) throw new Error('Failed to encode image');
        return { blob, width, height, mime };
    } finally {
        decoded.close();
    }
}

function resolveRawFrameImage(frame, imageMap = {}) {
    const raw = (frame && typeof frame.image === 'string' && frame.image.trim())
        || (frame && typeof frame.imageId === 'string' && frame.imageId.trim())
        || '';
    if (!raw) return null;
    if (imageMap && typeof imageMap === 'object') {
        if (Object.prototype.hasOwnProperty.call(imageMap, raw) && imageMap[raw]) {
            return imageMap[raw];
        }
        const matchedKey = Object.keys(imageMap).find((k) => imageMap[k] === raw);
        if (matchedKey && imageMap[matchedKey]) {
            return imageMap[matchedKey];
        }
    }
    if (raw.startsWith('data:image/') || raw.startsWith('blob:')) {
        return raw;
    }
    return null;
}

async function yieldBriefly() {
    if (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') {
        await globalThis.scheduler.yield();
        return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Builds the canonical `moodflow-connect/v1` export payload from a Moodflow board.
 */
export async function buildMoodflowConnectPayload(project, opts = {}) {
    const {
        imageMap = {},
        groupName = '',
        includeSketches = true,
        onlyWithImages = true,
        sourceUrl = typeof location !== 'undefined' ? location.href.split('?')[0] : '',
        maxDim = 1600,
    } = opts;

    const rawFrames = Array.isArray(project?.data?.frames) ? project.data.frames : [];
    const totalDurationSec = rawFrames.reduce(
        (sum, fr) => sum + parseDurationSeconds(fr?.meta?.duration),
        0
    );

    const outFrames = [];
    const padLen = Math.max(2, String(rawFrames.length).length);

    for (let i = 0; i < rawFrames.length; i += 1) {
        const frame = rawFrames[i] || {};
        const rawSrc = resolveRawFrameImage(frame, imageMap);
        if (!rawSrc && onlyWithImages) continue;

        let blob = null;
        let width = 0;
        let height = 0;
        let mime = 'image/webp';
        if (rawSrc) {
            try {
                const flat = await flattenFrameToBlob(rawSrc, frame.sketch || [], {
                    includeSketches,
                    maxDim,
                });
                blob = flat.blob;
                width = flat.width;
                height = flat.height;
                mime = flat.mime;
            } catch {
                // Skip undecodable image if onlyWithImages
                if (onlyWithImages) continue;
            }
        }

        const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';
        const seq = String(outFrames.length + 1).padStart(padLen, '0');
        const namePart = slugifyFilePart(frame.title || frame.scene || `shot-${seq}`, `shot-${seq}`);
        const filename = `${seq}_${namePart}.${ext}`;

        outFrames.push({
            index: outFrames.length,
            id: String(frame.id || `mf_${i}`),
            title: String(frame.title || '').trim(),
            scene: String(frame.scene || frame.meta?.scene || '').trim(),
            description: String(frame.description || '').trim(),
            duration: String(frame.meta?.duration || '').trim(),
            durationSec: parseDurationSeconds(frame.meta?.duration),
            camera: String(frame.meta?.camera || '').trim(),
            audio: String(frame.meta?.audio || '').trim(),
            artist: String(frame.meta?.artist || '').trim(),
            status: frame.meta?.status || null,
            caption: composeMoodflowCaption(frame),
            filename,
            mime,
            width,
            height,
            blob,
        });

        if (i > 0 && i % 4 === 0) {
            await yieldBriefly();
        }
    }

    return {
        protocol: MOODFLOW_CONNECT_PROTOCOL,
        source: 'moodinfinite',
        sourceUrl,
        exportedAt: new Date().toISOString(),
        board: {
            id: String(project?.id || ''),
            name: String(project?.name || 'Moodflow Storyboard').trim(),
            groupName: String(groupName || '').trim(),
            totalDurationSec: Math.round(totalDurationSec * 10) / 10,
            durationLabel: formatMoodflowDurationLabel(totalDurationSec),
            includeSketches: Boolean(includeSketches),
            frameCount: outFrames.length,
        },
        frames: outFrames,
    };
}

/**
 * Sends a Moodflow board to a configured connector (`window` handoff or `webhook` POST).
 */
export async function sendMoodflowToConnector(project, connector, opts = {}) {
    const conn = normalizeConnector(connector);
    if (!conn) {
        return { ok: false, error: 'Invalid connector.' };
    }
    const imageMap = opts.imageMap || {};
    const groupName = opts.groupName || '';
    const includeSketches = opts.includeSketches !== undefined ? Boolean(opts.includeSketches) : conn.includeSketches;

    if (conn.type === 'webhook') {
        showNotice(translate('connectorSendingToast', 'Sending "{name}" to {dest}…', {
            name: project?.name || 'Moodflow',
            dest: conn.name,
        }));
        const payload = await buildMoodflowConnectPayload(project, {
            imageMap,
            groupName,
            includeSketches,
            onlyWithImages: true,
        });
        if (payload.frames.length === 0) {
            showNotice(translate('connectorNoFramesToast', 'No frames with images to send.'), 'error');
            return { ok: false, error: 'No frames with images.' };
        }
        const form = new FormData();
        const manifest = {
            ...payload,
            frames: payload.frames.map(({ blob: _blob, ...rest }) => rest),
        };
        form.append('manifest', JSON.stringify(manifest));
        payload.frames.forEach((frame, idx) => {
            if (frame.blob) form.append(`frame_${idx}`, frame.blob, frame.filename);
        });
        const headers = {};
        if (conn.authHeader) headers.Authorization = conn.authHeader;
        const res = await fetch(conn.url, { method: 'POST', headers, body: form });
        if (!res.ok) {
            const msg = `Webhook HTTP ${res.status}`;
            showNotice(translate('connectorErrorToast', 'Failed to send to {dest}: {err}', { dest: conn.name, err: msg }), 'error');
            return { ok: false, error: msg };
        }
        showNotice(translate('connectorSentToast', 'Sent {count} frames to {dest}.', {
            count: payload.frames.length,
            dest: conn.name,
        }));
        return { ok: true, count: payload.frames.length };
    }

    // Window handoff (`postMessage` via popup/tab)
    const launchUrl = new URL(conn.url);
    launchUrl.searchParams.set('import', 'moodflow');
    launchUrl.searchParams.set('protocol', MOODFLOW_CONNECT_PROTOCOL);
    launchUrl.searchParams.set('source_origin', location.origin);

    const win = window.open(launchUrl.toString(), '_blank');
    if (!win) {
        showNotice(translate('connectorPopupBlocked', 'Popup blocked. Allow popups to send to {dest}.', { dest: conn.name }), 'error');
        return { ok: false, error: 'Popup blocked.' };
    }

    showNotice(translate('connectorPreparingToast', 'Preparing frames for {dest}…', { dest: conn.name }));
    const payloadPromise = buildMoodflowConnectPayload(project, {
        imageMap,
        groupName,
        includeSketches,
        onlyWithImages: true,
    });

    return await new Promise((resolve) => {
        let settled = false;
        let readyHandled = false;
        const cleanup = () => {
            window.removeEventListener('message', onMessage);
            clearTimeout(timer);
        };
        const finish = (result) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
        };

        const timer = setTimeout(() => {
            showNotice(
                translate('connectorTimeoutToast', 'No response from {dest}. Sign in on the opened tab and try again.', {
                    dest: conn.name,
                }),
                'error'
            );
            finish({ ok: false, error: 'Handshake timeout' });
        }, 20_000);

        const onMessage = async (event) => {
            if (event.origin !== conn.origin || event.source !== win) return;
            const data = event.data;
            if (!data || typeof data !== 'object' || data.protocol !== MOODFLOW_CONNECT_PROTOCOL) return;

            if (data.type === 'moodflow:ready' && !readyHandled) {
                readyHandled = true;
                try {
                    const payload = await payloadPromise;
                    if (payload.frames.length === 0) {
                        showNotice(translate('connectorNoFramesToast', 'No frames with images to send.'), 'error');
                        finish({ ok: false, error: 'No frames with images.' });
                        return;
                    }
                    win.postMessage(
                        { type: 'moodflow:export', protocol: MOODFLOW_CONNECT_PROTOCOL, payload },
                        conn.origin
                    );
                    showNotice(translate('connectorSentToast', 'Sent {count} frames to {dest}.', {
                        count: payload.frames.length,
                        dest: conn.name,
                    }));
                } catch (err) {
                    const errMsg = err instanceof Error ? err.message : 'Export error';
                    showNotice(translate('connectorErrorToast', 'Failed to send to {dest}: {err}', { dest: conn.name, err: errMsg }), 'error');
                    finish({ ok: false, error: errMsg });
                }
            } else if (data.type === 'moodflow:ack') {
                finish({ ok: true, count: Number(data.count || 0) });
            }
        };

        window.addEventListener('message', onMessage);
    });
}

function attachSafariLightDismiss(dialog) {
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width;
        if (!inside) dialog.close();
    });
}

let _connectorsUiBound = false;

/**
 * Mounts opt-in External Connectors UI in MoodInfinite (hidden in Moodflow toolbar until >= 1 connector is configured).
 */
export function initMoodflowConnectorsUi({ getActiveBoard, getImageMap, getGroupName, isReadOnly } = {}) {
    if (typeof document === 'undefined' || _connectorsUiBound) return;
    _connectorsUiBound = true;

    const menuTrigger = document.getElementById('cloud-menu-connectors');
    const toolbarWrap = document.getElementById('storyflow-connector-wrap');
    const toolbarBtn = document.getElementById('storyflow-send-connector-btn');
    const toolbarMenu = document.getElementById('storyflow-connectors-menu');

    // Create Connectors management dialog lazily using existing .comfy-modal-dialog styling
    let manageDialog = document.getElementById('connectors-modal-dialog');
    if (!manageDialog) {
        manageDialog = document.createElement('dialog');
        manageDialog.id = 'connectors-modal-dialog';
        manageDialog.className = 'comfy-modal-dialog mf-connectors-dialog';
        manageDialog.setAttribute('closedby', 'any');
        manageDialog.setAttribute('aria-labelledby', 'mf-connectors-title');
        manageDialog.innerHTML = `
            <div class="comfy-modal-header">
                <div class="comfy-modal-title-row">
                    <iconify-icon icon="lucide:plug" width="18" height="18" aria-hidden="true"></iconify-icon>
                    <h3 id="mf-connectors-title">External Connectors</h3>
                </div>
                <button type="button" class="comfy-close-btn" id="mf-connectors-close" aria-label="Close">
                    <iconify-icon icon="lucide:x" width="18" height="18" aria-hidden="true"></iconify-icon>
                </button>
            </div>
            <div class="comfy-modal-body">
                <p class="comfy-input-hint mf-conn-intro">
                    Send Moodflow storyboards in 1 click to external tools using the open <code>moodflow-connect/v1</code> protocol (browser handoff or webhook). Empty by default.
                </p>
                <div id="mf-connectors-list" class="mf-conn-list"></div>
                <form id="mf-connector-form" class="mf-conn-form" autocomplete="off">
                    <div class="comfy-form-group">
                        <label for="mf-conn-name">Name</label>
                        <input id="mf-conn-name" class="comfy-input" type="text" placeholder="BRUSAN Storyboards" required maxlength="80">
                    </div>
                    <div class="comfy-form-row">
                        <div class="comfy-form-group" style="flex:2;">
                            <label for="mf-conn-url">Destination URL</label>
                            <input id="mf-conn-url" class="comfy-input" type="url" placeholder="https://brusan.ar/admin/storyboards/" required>
                        </div>
                        <div class="comfy-form-group" style="flex:1;">
                            <label for="mf-conn-type">Type</label>
                            <select id="mf-conn-type" class="comfy-input">
                                <option value="window">Browser tab (postMessage)</option>
                                <option value="webhook">Webhook (POST multipart)</option>
                            </select>
                        </div>
                    </div>
                    <div class="comfy-form-group" id="mf-conn-auth-wrap" hidden>
                        <label for="mf-conn-auth">Authorization header (optional)</label>
                        <input id="mf-conn-auth" class="comfy-input" type="password" placeholder="Bearer …">
                    </div>
                    <label class="comfy-checkbox-label">
                        <input type="checkbox" id="mf-conn-sketches" checked>
                        <span>Flatten sketch drawings onto exported images</span>
                    </label>
                    <p id="mf-conn-error" class="mf-conn-error" role="alert" hidden></p>
                    <div class="comfy-actions-row" style="margin-top:8px;">
                        <button type="submit" class="comfy-btn comfy-btn-primary">Add connector</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(manageDialog);
        attachSafariLightDismiss(manageDialog);
    }

    const listEl = manageDialog.querySelector('#mf-connectors-list');
    const formEl = manageDialog.querySelector('#mf-connector-form');
    const nameInput = manageDialog.querySelector('#mf-conn-name');
    const urlInput = manageDialog.querySelector('#mf-conn-url');
    const typeSelect = manageDialog.querySelector('#mf-conn-type');
    const authWrap = manageDialog.querySelector('#mf-conn-auth-wrap');
    const authInput = manageDialog.querySelector('#mf-conn-auth');
    const sketchesInput = manageDialog.querySelector('#mf-conn-sketches');
    const errEl = manageDialog.querySelector('#mf-conn-error');
    const closeBtn = manageDialog.querySelector('#mf-connectors-close');

    // Sync toolbar visibility (completely hidden when 0 connectors or read-only)
    const syncToolbar = () => {
        const list = getConnectors();
        const ro = typeof isReadOnly === 'function' ? isReadOnly() : false;
        if (toolbarWrap) {
            toolbarWrap.hidden = ro || list.length === 0;
        }
        if (toolbarBtn) {
            const label = list.length === 1
                ? translate('connectorSendTo', 'Send to {name}', { name: list[0].name })
                : translate('connectorSendMenu', 'Send to…');
            toolbarBtn.title = label;
            toolbarBtn.setAttribute('aria-label', label);
            toolbarBtn.setAttribute('aria-haspopup', list.length > 1 ? 'menu' : 'false');
            toolbarBtn.setAttribute('aria-expanded', 'false');
        }
        if (toolbarMenu) toolbarMenu.hidden = true;
    };

    const renderList = () => {
        if (!listEl) return;
        const list = getConnectors();
        if (list.length === 0) {
            listEl.innerHTML = `<p class="mf-conn-empty">${escapeHtml(translate('connectorsEmpty', 'No connectors configured yet.'))}</p>`;
            return;
        }
        listEl.innerHTML = '';
        list.forEach((conn) => {
            const row = document.createElement('div');
            row.className = 'mf-conn-item';
            const info = document.createElement('div');
            info.className = 'mf-conn-item__info';
            const strong = document.createElement('strong');
            strong.textContent = conn.name;
            const meta = document.createElement('span');
            meta.className = 'mf-conn-item__meta';
            meta.textContent = `${conn.type === 'webhook' ? 'Webhook' : 'Window'} · ${conn.url}`;
            info.append(strong, meta);

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'comfy-btn comfy-btn-secondary mf-conn-del';
            del.textContent = translate('remove', 'Remove');
            del.addEventListener('click', () => {
                removeConnector(conn.id);
                renderList();
                syncToolbar();
            });
            row.append(info, del);
            listEl.appendChild(row);
        });
    };

    const openManager = () => {
        renderList();
        if (errEl) {
            errEl.hidden = true;
            errEl.textContent = '';
        }
        if (!manageDialog.open) manageDialog.showModal();
    };

    const sendWithConnector = (conn) => {
        const board = typeof getActiveBoard === 'function' ? getActiveBoard() : null;
        if (!board || board.type !== 'storyflow') {
            showNotice(translate('connectorNeedMoodflow', 'Open a Moodflow board to send it.'), 'error');
            return;
        }
        const imageMap = typeof getImageMap === 'function' ? getImageMap() : {};
        const groupName = typeof getGroupName === 'function' ? getGroupName(board) : '';
        void sendMoodflowToConnector(board, conn, { imageMap, groupName });
    };

    menuTrigger?.addEventListener('click', () => {
        document.getElementById('cloud-user-menu')?.classList.remove('open');
        openManager();
    });

    closeBtn?.addEventListener('click', () => manageDialog.close());

    typeSelect?.addEventListener('change', () => {
        if (authWrap) authWrap.hidden = typeSelect.value !== 'webhook';
    });

    formEl?.addEventListener('submit', (e) => {
        e.preventDefault();
        if (errEl) errEl.hidden = true;
        const checked = validateConnectorUrl(urlInput.value);
        if (!checked.ok) {
            errEl.textContent = checked.error;
            errEl.hidden = false;
            return;
        }
        const res = upsertConnector({
            name: nameInput.value,
            url: checked.url,
            type: typeSelect.value,
            authHeader: typeSelect.value === 'webhook' ? authInput.value : '',
            includeSketches: sketchesInput.checked,
        });
        if (!res.ok) {
            errEl.textContent = res.error;
            errEl.hidden = false;
            return;
        }
        formEl.reset();
        sketchesInput.checked = true;
        if (authWrap) authWrap.hidden = true;
        renderList();
        syncToolbar();
        showNotice(translate('connectorAddedToast', 'Connector "{name}" saved.', { name: res.connector.name }));
    });

    toolbarBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const list = getConnectors();
        if (list.length === 0) {
            openManager();
            return;
        }
        if (list.length === 1) {
            sendWithConnector(list[0]);
            return;
        }
        if (!toolbarMenu) return;
        const willOpen = toolbarMenu.hidden;
        if (willOpen) {
            toolbarMenu.innerHTML = '';
            list.forEach((conn) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'mf-conn-menu-item';
                btn.setAttribute('role', 'menuitem');
                btn.textContent = conn.name;
                btn.addEventListener('click', () => {
                    toolbarMenu.hidden = true;
                    toolbarBtn.setAttribute('aria-expanded', 'false');
                    sendWithConnector(conn);
                });
                toolbarMenu.appendChild(btn);
            });
            const manageBtn = document.createElement('button');
            manageBtn.type = 'button';
            manageBtn.className = 'mf-conn-menu-item mf-conn-menu-item--muted';
            manageBtn.setAttribute('role', 'menuitem');
            manageBtn.textContent = translate('connectorsManage', 'Manage connectors…');
            manageBtn.addEventListener('click', () => {
                toolbarMenu.hidden = true;
                toolbarBtn.setAttribute('aria-expanded', 'false');
                openManager();
            });
            toolbarMenu.appendChild(manageBtn);
        }
        toolbarMenu.hidden = !willOpen;
        toolbarBtn.setAttribute('aria-expanded', String(willOpen));
    });

    document.addEventListener('click', (e) => {
        if (toolbarMenu && !toolbarMenu.hidden && !toolbarWrap?.contains(e.target)) {
            toolbarMenu.hidden = true;
            toolbarBtn?.setAttribute('aria-expanded', 'false');
        }
    });

    document.addEventListener('moodflow:connectors-changed', syncToolbar);
    syncToolbar();

    // Check magic install link `?add_connector=<base64url>` — always ask confirmation!
    try {
        const params = new URLSearchParams(window.location.search);
        const rawInstall = params.get('add_connector');
        if (rawInstall) {
            const candidate = parseAddConnectorParam(rawInstall);
            params.delete('add_connector');
            const cleanQs = params.toString();
            const cleanUrl = window.location.pathname + (cleanQs ? `?${cleanQs}` : '') + window.location.hash;
            window.history.replaceState({}, '', cleanUrl);

            if (candidate) {
                const installDlg = document.createElement('dialog');
                installDlg.id = 'connector-install-dialog';
                installDlg.className = 'comfy-modal-dialog mf-connectors-dialog';
                installDlg.setAttribute('closedby', 'any');
                installDlg.setAttribute('aria-labelledby', 'mf-install-title');
                installDlg.innerHTML = `
                    <div class="comfy-modal-header">
                        <div class="comfy-modal-title-row">
                            <iconify-icon icon="lucide:plug" width="18" height="18" aria-hidden="true"></iconify-icon>
                            <h3 id="mf-install-title">Add external connector?</h3>
                        </div>
                        <button type="button" class="comfy-close-btn" id="mf-install-close" aria-label="Close">
                            <iconify-icon icon="lucide:x" width="18" height="18" aria-hidden="true"></iconify-icon>
                        </button>
                    </div>
                    <div class="comfy-modal-body">
                        <p class="comfy-input-hint">
                            Confirm only if you trust this destination. It will appear as a 1-click button on Moodflow boards.
                        </p>
                        <dl class="mf-conn-confirm-dl">
                            <dt>Name</dt><dd>${escapeHtml(candidate.name)}</dd>
                            <dt>Type</dt><dd>${escapeHtml(candidate.type === 'webhook' ? 'Webhook (POST)' : 'Browser tab (postMessage)')}</dd>
                            <dt>Origin</dt><dd><code>${escapeHtml(candidate.origin)}</code></dd>
                            <dt>URL</dt><dd><code>${escapeHtml(candidate.url)}</code></dd>
                        </dl>
                        <div class="comfy-actions-row" style="justify-content:flex-end;gap:8px;margin-top:12px;">
                            <button type="button" class="comfy-btn comfy-btn-secondary" id="mf-install-cancel">Cancel</button>
                            <button type="button" class="comfy-btn comfy-btn-primary" id="mf-install-accept" autofocus>Add connector</button>
                        </div>
                    </div>
                `;
                document.body.appendChild(installDlg);
                attachSafariLightDismiss(installDlg);
                const closeInstall = () => {
                    installDlg.close();
                    installDlg.remove();
                };
                installDlg.querySelector('#mf-install-close')?.addEventListener('click', closeInstall);
                installDlg.querySelector('#mf-install-cancel')?.addEventListener('click', closeInstall);
                installDlg.querySelector('#mf-install-accept')?.addEventListener('click', () => {
                    upsertConnector(candidate);
                    syncToolbar();
                    showNotice(translate('connectorAddedToast', 'Connector "{name}" saved.', { name: candidate.name }));
                    closeInstall();
                });
                installDlg.showModal();
            }
        }
    } catch {
        // ignore invalid query params
    }
}
