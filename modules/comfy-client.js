/**
 * ComfyUI Client for moodinfinite.
 * Handles HTTP & WebSocket communication, Local Network Access (LNA) targetAddressSpace,
 * error categorization, image upload and prompt lifecycle.
 */

const STORAGE_KEY = 'mi.comfy.v1';
export const DEFAULT_WATCH_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_WATCH_MAX_CONSECUTIVE_ERRORS = 12;
const DEFAULT_WATCH_POLL_INTERVAL_MS = 2500;

export const DEFAULT_CONFIG = {
    host: '127.0.0.1',
    port: 8188,
    protocol: 'http', // 'http' | 'https'
    autoUnloadOnSwitch: true,
    activeWorkflowGenerate: 'moss-image-t2i',
    activeWorkflowEdit: 'qwen-image-2.1-edit',
    activeWorkflowRemoveBg: 'qwen-image-2.1-remove-bg',
    userWorkflows: {} // custom imported workflows by id
};

export class ComfyClient {
    constructor() {
        this.config = this.loadConfig();
        this.clientId = this.generateClientId();
        this._configListeners = new Set();
    }

    onConfigChange(cb) {
        if (typeof cb === 'function') this._configListeners.add(cb);
        return () => this._configListeners.delete(cb);
    }

    generateClientId() {
        return 'mi_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
    }

    loadConfig() {
        if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
            return { ...DEFAULT_CONFIG };
        }
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                return { ...DEFAULT_CONFIG, ...parsed };
            }
        } catch (e) {
            console.warn('[MoodComfy] Error reading localStorage config:', e);
        }
        return { ...DEFAULT_CONFIG };
    }

    saveConfig(updates) {
        const prevHost = this.config.host;
        const prevPort = this.config.port;
        const prevProto = this.config.protocol;
        this.config = { ...this.config, ...updates };
        const endpointChanged =
            this.config.host !== prevHost ||
            this.config.port !== prevPort ||
            this.config.protocol !== prevProto;
        if (endpointChanged && this._sharedWs) {
            try { this._sharedWs.close(); } catch (_) { }
            this._sharedWs = null;
        }
        if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
            } catch (e) {
                console.warn('[MoodComfy] Error saving to localStorage:', e);
            }
        }
        for (const cb of this._configListeners) {
            try { cb(this.config, endpointChanged); } catch (_) { }
        }
        return this.config;
    }

    /**
     * Determines whether host is loopback or local LAN
     */
    getTargetAddressSpace() {
        const host = (this.config.host || '').trim().toLowerCase();
        if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
            return 'loopback';
        }
        // RFC 1918 or .local or private IP
        if (
            host.startsWith('192.168.') ||
            host.startsWith('10.') ||
            /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
            host.endsWith('.local')
        ) {
            return 'local';
        }
        return null;
    }

    getBaseUrl() {
        let proto = this.config.protocol || 'http';
        const host = (this.config.host || '127.0.0.1').trim();
        // If host is Tailscale (.ts.net), default to https
        if (host.endsWith('.ts.net')) {
            proto = 'https';
        }
        const port = this.config.port ? `:${this.config.port}` : '';
        return `${proto}://${host}${port}`;
    }

    getWsUrl() {
        let proto = this.config.protocol === 'https' ? 'wss' : 'ws';
        const host = (this.config.host || '127.0.0.1').trim();
        if (host.endsWith('.ts.net')) {
            proto = 'wss';
        }
        const port = this.config.port ? `:${this.config.port}` : '';
        return `${proto}://${host}${port}/ws?clientId=${encodeURIComponent(this.clientId)}`;
    }

    /**
     * Wrapper over fetch that injects targetAddressSpace for LNA when supported
     */
    async fetchWithLna(endpoint, options = {}) {
        const url = `${this.getBaseUrl()}${endpoint}`;
        const addressSpace = this.getTargetAddressSpace();

        const fetchOptions = { ...options, mode: 'cors' };
        if (addressSpace && typeof window !== 'undefined' && window.location.protocol === 'https:') {
            fetchOptions.targetAddressSpace = addressSpace;
        }

        try {
            return await fetch(url, fetchOptions);
        } catch (err) {
            // Classify errors for user-friendly UI
            const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
            const isLocal = addressSpace !== null;

            if (err.name === 'TypeError') {
                const effectiveProto = url.startsWith('https://') ? 'https' : 'http';
                if (isHttps && effectiveProto === 'http') {
                    err.classifiedType = 'MIXED_CONTENT_OR_LNA_DENIED';
                    err.userMessage = 'Conexión bloqueada. Verifica los permisos de Red Local (LNA) en tu navegador o que ComfyUI tenga CORS activado.';
                } else {
                    err.classifiedType = 'CONNECTION_REFUSED_OR_CORS';
                    err.userMessage = 'No se pudo conectar a ComfyUI. Asegúrate de que esté abierto y con --enable-cors-header configurado.';
                }
            }
            throw err;
        }
    }

    /**
     * Check system stats and connection status
     */
    async getSystemStats() {
        const res = await this.fetchWithLna('/system_stats');
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        return await res.json();
    }

    /**
     * Test connection to ComfyUI (HTTP + WebSocket)
     */
    async testConnection() {
        const stats = await this.getSystemStats();
        // Check WS
        const wsOk = await new Promise((resolve) => {
            let socket;
            let resolved = false;
            const timer = setTimeout(() => {
                if (!resolved) {
                    resolved = true;
                    if (socket) socket.close();
                    resolve(false);
                }
            }, 3000);

            try {
                socket = new WebSocket(this.getWsUrl());
                socket.onopen = () => {
                    if (!resolved) {
                        resolved = true;
                        clearTimeout(timer);
                        socket.close();
                        resolve(true);
                    }
                };
                socket.onerror = () => {
                    if (!resolved) {
                        resolved = true;
                        clearTimeout(timer);
                        resolve(false);
                    }
                };
            } catch (e) {
                if (!resolved) {
                    resolved = true;
                    clearTimeout(timer);
                    resolve(false);
                }
            }
        });

        return {
            ok: true,
            stats,
            webSocketOk: wsOk
        };
    }

    /**
     * Get /object_info
     */
    async getObjectInfo() {
        const res = await this.fetchWithLna('/object_info');
        if (!res.ok) throw new Error(`HTTP ${res.status} al obtener object_info`);
        return await res.json();
    }

    /**
     * List user workflows via ComfyUI userdata endpoint
     */
    async listUserWorkflows() {
        try {
            const res = await this.fetchWithLna('/api/userdata?dir=workflows&recurse=true&full_info=true');
            if (res.ok) return await res.json();
        } catch (e) {
            console.warn('[MoodComfy] Could not list user workflows:', e);
        }
        return [];
    }

    /**
     * Fetch a specific workflow file from ComfyUI userdata
     */
    async getUserWorkflow(workflowPath) {
        const encoded = encodeURIComponent(workflowPath);
        const res = await this.fetchWithLna(`/api/userdata/workflows%2F${encoded}`);
        if (!res.ok) throw new Error(`HTTP ${res.status} al leer workflow de usuario`);
        return await res.json();
    }

    /**
     * Upload an image Blob/File to ComfyUI input folder
     */
    async uploadImage(blobOrFile, filename = 'moodinfinite_input.png') {
        const formData = new FormData();
        formData.append('image', blobOrFile, filename);
        formData.append('overwrite', 'true');

        const res = await this.fetchWithLna('/upload/image', {
            method: 'POST',
            body: formData
        });

        if (!res.ok) {
            const txt = await res.text().catch(() => '');
            throw new Error(`Error subiendo imagen a ComfyUI (${res.status}): ${txt}`);
        }
        return await res.json(); // returns { name: '...', subfolder: '...', type: 'input' }
    }

    /**
     * Queue a prompt workflow execution
     */
    async queuePrompt(apiPrompt) {
        const payload = {
            prompt: apiPrompt,
            client_id: this.clientId
        };

        const res = await this.fetchWithLna('/prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error || (data.node_errors && Object.keys(data.node_errors).length > 0)) {
            const error = new Error('ComfyUI rechazó la ejecución del prompt');
            error.details = data;
            throw error;
        }

        return data; // returns { prompt_id: '...', number: 1, node_errors: {} }
    }

    /**
     * Interrupt currently executing generation
     */
    async interrupt() {
        try {
            await this.fetchWithLna('/interrupt', { method: 'POST' });
        } catch (e) {
            console.warn('[MoodComfy] Failed to interrupt:', e);
        }
    }

    /**
     * Free memory / unload models (POST /free)
     */
    async freeMemory(unloadModels = true, freeMemory = true) {
        try {
            await this.fetchWithLna('/free', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ unload_models: unloadModels, free_memory: freeMemory })
            });
        } catch (e) {
            console.warn('[MoodComfy] Failed to free memory:', e);
        }
    }

    /**
     * Fetch generation history for a prompt ID
     */
    async getHistory(promptId) {
        const res = await this.fetchWithLna(`/history/${encodeURIComponent(promptId)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status} al consultar historial`);
        return await res.json();
    }

    /**
     * Download generated image output as a Blob
     */
    async getImageBlob(filename, subfolder = '', type = 'output') {
        const params = new URLSearchParams({ filename, type });
        if (subfolder) params.set('subfolder', subfolder);

        const res = await this.fetchWithLna(`/view?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status} al descargar imagen de salida`);
        return await res.blob();
    }

    /**
     * Delete/cancel a specific prompt from the queue
     */
    async deleteQueueItem(promptId) {
        try {
            await this.fetchWithLna('/queue', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ delete: [promptId] })
            });
        } catch (e) {
            console.warn('[MoodComfy] Failed to delete queue item:', e);
        }
    }

    /**
     * Shared WebSocket connection management to handle multiple concurrent nodes/prompts
     */
    ensureSharedWebSocket() {
        if (this._sharedWs && (this._sharedWs.readyState === WebSocket.OPEN || this._sharedWs.readyState === WebSocket.CONNECTING)) {
            return this._sharedWs;
        }

        this._wsListeners = this._wsListeners || new Map();

        try {
            this._sharedWs = new WebSocket(this.getWsUrl());
            this._sharedWs.onmessage = (event) => {
                try {
                    const msg = JSON.parse(event.data);
                    for (const listener of this._wsListeners.values()) {
                        try { listener(msg); } catch (_) {}
                    }
                } catch (_) {}
            };
            this._sharedWs.onerror = () => {};
            this._sharedWs.onclose = () => {
                this._sharedWs = null;
            };
        } catch (e) {
            this._sharedWs = null;
        }
        return this._sharedWs;
    }

    addWsListener(id, callback) {
        this.ensureSharedWebSocket();
        if (!this._wsListeners) this._wsListeners = new Map();
        this._wsListeners.set(id, callback);
    }

    removeWsListener(id) {
        if (this._wsListeners) {
            this._wsListeners.delete(id);
        }
    }

    /**
     * Watches prompt execution using shared WebSocket with fallback to polling /history.
     * Supports configurable timeoutMs (default 15m), maxConsecutiveErrors (default 12),
     * pollIntervalMs (default 2500ms), and onError callback.
     * onProgress callback receives { value, max, node, promptId }
     */
    watchPrompt(promptId, onProgress, signalOrOptions = null, extraOptions = {}) {
        const isAbortSignal = signalOrOptions && typeof signalOrOptions === 'object'
            && ('aborted' in signalOrOptions || typeof signalOrOptions.addEventListener === 'function');
        const opts = (!isAbortSignal && signalOrOptions && typeof signalOrOptions === 'object')
            ? signalOrOptions
            : (extraOptions && typeof extraOptions === 'object' ? extraOptions : {});
        const signal = isAbortSignal ? signalOrOptions : (opts.signal || null);

        const timeoutMs = (typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0)
            ? opts.timeoutMs
            : DEFAULT_WATCH_TIMEOUT_MS;
        const maxConsecutiveErrors = (typeof opts.maxConsecutiveErrors === 'number' && Number.isFinite(opts.maxConsecutiveErrors) && opts.maxConsecutiveErrors > 0)
            ? Math.floor(opts.maxConsecutiveErrors)
            : DEFAULT_WATCH_MAX_CONSECUTIVE_ERRORS;
        const pollIntervalMs = (typeof opts.pollIntervalMs === 'number' && Number.isFinite(opts.pollIntervalMs) && opts.pollIntervalMs > 0)
            ? opts.pollIntervalMs
            : DEFAULT_WATCH_POLL_INTERVAL_MS;
        const onError = typeof opts.onError === 'function' ? opts.onError : null;

        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                const err = new Error('Generación cancelada');
                err.name = 'AbortError';
                reject(err);
                return;
            }

            const startedAt = Date.now();
            let pollingTimer = null;
            let initialPollTimer = null;
            let timeoutTimer = null;
            let consecutiveErrors = 0;
            let finished = false;
            const listenerId = 'watch_' + promptId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

            const extractHistoryErrorMessage = (entry) => {
                const msgs = entry?.status?.messages;
                if (Array.isArray(msgs)) {
                    for (const m of msgs) {
                        if (Array.isArray(m) && m[0] === 'execution_error' && m[1]?.exception_message) {
                            return String(m[1].exception_message);
                        }
                    }
                }
                return JSON.stringify(msgs || '');
            };

            const cleanup = () => {
                this.removeWsListener(listenerId);
                if (initialPollTimer) {
                    clearTimeout(initialPollTimer);
                    initialPollTimer = null;
                }
                if (pollingTimer) {
                    clearInterval(pollingTimer);
                    pollingTimer = null;
                }
                if (timeoutTimer) {
                    clearTimeout(timeoutTimer);
                    timeoutTimer = null;
                }
                if (signal) {
                    signal.removeEventListener('abort', onAbort);
                }
            };

            const fail = (err, notifyError = true) => {
                if (finished) return;
                finished = true;
                cleanup();
                if (notifyError && onError) {
                    try { onError(err); } catch (_) {}
                }
                reject(err);
            };

            const succeed = (entry) => {
                if (finished) return;
                finished = true;
                cleanup();
                resolve(entry);
            };

            const onAbort = () => {
                const err = new Error('Generación cancelada');
                err.name = 'AbortError';
                fail(err, false);
            };

            if (signal) {
                signal.addEventListener('abort', onAbort, { once: true });
            }

            timeoutTimer = setTimeout(() => {
                const err = new Error(`Tiempo de espera agotado (${Math.max(1, Math.round(timeoutMs / 1000))}s) esperando respuesta de ComfyUI.`);
                err.code = 'COMFY_TIMEOUT';
                fail(err, true);
            }, timeoutMs);

            const checkHistory = async () => {
                if (finished) return;
                if ((Date.now() - startedAt) >= timeoutMs) {
                    const err = new Error(`Tiempo de espera agotado (${Math.max(1, Math.round(timeoutMs / 1000))}s) esperando respuesta de ComfyUI.`);
                    err.code = 'COMFY_TIMEOUT';
                    fail(err, true);
                    return;
                }
                try {
                    const hist = await this.getHistory(promptId);
                    if (finished) return;
                    consecutiveErrors = 0;
                    if (hist && hist[promptId]) {
                        const entry = hist[promptId];
                        if (entry.status && entry.status.status_str === 'error') {
                            fail(new Error(`ComfyUI error en ejecución: ${extractHistoryErrorMessage(entry)}`), true);
                        } else if (entry.status && entry.status.completed) {
                            succeed(entry);
                        }
                    }
                } catch (e) {
                    if (finished) return;
                    consecutiveErrors += 1;
                    if (consecutiveErrors >= maxConsecutiveErrors) {
                        const detail = e?.userMessage || e?.message || 'Error de conexión';
                        const err = new Error(`ComfyUI dejó de responder tras ${consecutiveErrors} errores consecutivos al consultar /history (${detail}).`);
                        err.code = 'COMFY_POLL_ERRORS';
                        fail(err, true);
                    }
                }
            };

            // Register shared WS listener
            if (!opts.skipWebSocket) {
                this.addWsListener(listenerId, (msg) => {
                    if (finished) return;
                    if (msg.type === 'progress') {
                        if (onProgress && msg.data && (!msg.data.prompt_id || msg.data.prompt_id === promptId)) {
                            onProgress({
                                value: msg.data.value,
                                max: msg.data.max,
                                promptId: msg.data.prompt_id || promptId
                            });
                        }
                    } else if (msg.type === 'executing') {
                        if (msg.data && msg.data.prompt_id === promptId) {
                            if (msg.data.node === null) {
                                this.getHistory(promptId).then((h) => {
                                    if (finished) return;
                                    if (h && h[promptId]) {
                                        const entry = h[promptId];
                                        if (entry.status && entry.status.status_str === 'error') {
                                            fail(new Error(`ComfyUI error en ejecución: ${extractHistoryErrorMessage(entry)}`), true);
                                        } else {
                                            succeed(entry);
                                        }
                                    }
                                    // If history is not yet flushed, keep polling fallback active
                                }).catch(() => {});
                            } else if (onProgress) {
                                onProgress({ node: msg.data.node, promptId });
                            }
                        }
                    } else if (msg.type === 'execution_interrupted') {
                        if (msg.data && msg.data.prompt_id === promptId) {
                            const err = new Error('Generación interrumpida');
                            err.name = 'AbortError';
                            fail(err, false);
                        }
                    } else if (msg.type === 'execution_error') {
                        if (msg.data && msg.data.prompt_id === promptId) {
                            fail(new Error(`Error de ejecución: ${msg.data.exception_message || 'ComfyUI Execution Error'}`), true);
                        }
                    }
                });
            }

            // Safeguard poll in case WS disconnects or misses event
            initialPollTimer = setTimeout(checkHistory, 250);
            pollingTimer = setInterval(checkHistory, pollIntervalMs);
        });
    }
}

export const comfyClient = new ComfyClient();
