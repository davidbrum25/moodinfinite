/**
 * UI components, settings dialog, and custom API JSON workflow management
 * for ComfyUI integration in moodinfinite.
 */

import { t, applyTranslations } from './i18n.js';
import { ComfyClient, comfyClient } from './comfy-client.js';
import {
    detectWorkflowFormat,
    WORKFLOW_FORMATS,
    mapWorkflowNodes,
} from './comfy-workflows.js';

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Normalizes a custom workflow stored in `client.config.userWorkflows`.
 * Supports both raw API JSON objects (`{ "1": { class_type, inputs } }`)
 * and metadata-wrapped objects (`{ title, workflow }`).
 */
export function normalizeUserWorkflowEntry(id, raw) {
    if (!id || !raw || typeof raw !== 'object') return null;
    if (raw.workflow && typeof raw.workflow === 'object' && detectWorkflowFormat(raw.workflow) === WORKFLOW_FORMATS.API) {
        const cleanTitle = typeof raw.title === 'string' && raw.title.trim()
            ? raw.title.trim().slice(0, 80)
            : String(id);
        return { id: String(id), title: cleanTitle, workflow: raw.workflow };
    }
    if (detectWorkflowFormat(raw) === WORKFLOW_FORMATS.API) {
        return { id: String(id), title: String(id), workflow: raw };
    }
    return null;
}

class MoodComfyUI {
    constructor() {
        this.client = comfyClient;
        this._pendingImportTargetNodeId = null;
        this.client.onConfigChange(() => {
            if (typeof document !== 'undefined') {
                this.renderUserWorkflowsList();
            }
        });
        this.init();
    }

    init() {
        if (typeof document === 'undefined') return;
        this.renderDomElements();
        this.bindEvents();
        this.renderUserWorkflowsList();
    }

    renderDomElements() {
        if (document.getElementById('comfy-settings-dialog')) return;

        const settingsDialog = document.createElement('dialog');
        settingsDialog.id = 'comfy-settings-dialog';
        settingsDialog.className = 'comfy-modal-dialog';
        settingsDialog.setAttribute('aria-labelledby', 'comfy-settings-title');
        settingsDialog.innerHTML = `
            <div class="comfy-modal-header">
                <div class="comfy-modal-title-row">
                    <iconify-icon icon="lucide:settings" width="20" height="20" aria-hidden="true"></iconify-icon>
                    <h3 id="comfy-settings-title" data-i18n="comfySettingsTitle">${t('comfySettingsTitle')}</h3>
                </div>
                <button type="button" class="comfy-close-btn" id="comfy-settings-close-btn" aria-label="${escapeHtml(t('close'))}" data-i18n-aria-label="close">
                    <iconify-icon icon="lucide:x" width="18" height="18" aria-hidden="true"></iconify-icon>
                </button>
            </div>
            <div class="comfy-modal-body">
                <div class="comfy-form-group">
                    <label for="comfy-host-input" data-i18n="comfyHostLabel">${t('comfyHostLabel')}</label>
                    <input type="text" id="comfy-host-input" class="comfy-input" placeholder="127.0.0.1" value="${escapeHtml(this.client.config.host)}">
                    <span class="comfy-input-hint" data-i18n="comfyServerHint">${t('comfyServerHint')}</span>
                </div>
                <div class="comfy-form-row">
                    <div class="comfy-form-group" style="flex: 1;">
                        <label for="comfy-port-input" data-i18n="comfyPortLabel">${t('comfyPortLabel')}</label>
                        <input type="number" id="comfy-port-input" class="comfy-input" placeholder="8188" value="${escapeHtml(this.client.config.port)}">
                    </div>
                    <div class="comfy-form-group" style="flex: 1;">
                        <label for="comfy-protocol-select" data-i18n="comfyProtocolLabel">${t('comfyProtocolLabel')}</label>
                        <select id="comfy-protocol-select" class="comfy-input">
                            <option value="http" ${this.client.config.protocol === 'http' ? 'selected' : ''}>HTTP</option>
                            <option value="https" ${this.client.config.protocol === 'https' ? 'selected' : ''}>HTTPS</option>
                        </select>
                    </div>
                </div>

                <div class="comfy-form-group">
                    <label class="comfy-checkbox-label">
                        <input type="checkbox" id="comfy-unload-toggle" ${this.client.config.autoUnloadOnSwitch ? 'checked' : ''}>
                        <span data-i18n="comfyAutoUnload">${t('comfyAutoUnload')}</span>
                    </label>
                </div>

                <div class="comfy-actions-row">
                    <button type="button" id="comfy-test-btn" class="comfy-btn comfy-btn-secondary">
                        <iconify-icon icon="lucide:activity" width="16" height="16" aria-hidden="true"></iconify-icon>
                        <span data-i18n="comfyTestConnection">${t('comfyTestConnection')}</span>
                    </button>
                    <span id="comfy-test-status" class="comfy-status-badge" data-i18n="comfyStatusUnverified">${t('comfyStatusUnverified')}</span>
                </div>

                <div id="comfy-device-info" class="comfy-device-info-box" style="display: none;"></div>

                <div class="comfy-workflows-section" style="margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border-color, #7A6E60);">
                    <div class="comfy-actions-row" style="justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <span class="comfy-command-title" style="margin: 0;" data-i18n="comfyCustomWorkflows">${t('comfyCustomWorkflows')}</span>
                        <button type="button" id="comfy-import-wf-btn" class="comfy-btn comfy-btn-secondary" title="${escapeHtml(t('comfyImportWfTitle'))}" data-i18n-title="comfyImportWfTitle">
                            <iconify-icon icon="lucide:upload" width="15" height="15" aria-hidden="true"></iconify-icon>
                            <span data-i18n="comfyImportApiJson">${t('comfyImportApiJson')}</span>
                        </button>
                        <input type="file" id="comfy-wf-file-input" accept=".json,application/json" style="display: none;">
                    </div>
                    <div id="comfy-import-wf-status" class="comfy-input-hint" role="status" aria-live="polite" hidden style="margin-bottom: 8px;"></div>
                    <div id="comfy-user-workflows-list" class="comfy-user-workflows-list" style="display: flex; flex-direction: column; gap: 6px;"></div>
                </div>

                <div class="comfy-cors-command-box">
                    <span class="comfy-command-title" data-i18n="comfyLaunchHintTitle">${t('comfyLaunchHintTitle')}</span>
                    <div class="comfy-code-block">
                        <code id="comfy-cors-snippet"></code>
                        <button type="button" id="comfy-copy-snippet-btn" class="comfy-icon-btn" title="${escapeHtml(t('comfyCopyCmd'))}" aria-label="${escapeHtml(t('comfyCopyCmd'))}" data-i18n-title="comfyCopyCmd" data-i18n-aria-label="comfyCopyCmd">
                            <iconify-icon icon="lucide:copy" width="16" height="16" aria-hidden="true"></iconify-icon>
                        </button>
                    </div>
                    <p class="comfy-security-warning">
                        <iconify-icon icon="lucide:alert-triangle" width="14" height="14" aria-hidden="true"></iconify-icon>
                        <strong data-i18n="comfySecurityLabel">${t('comfySecurityLabel')}</strong> <span data-i18n="comfySecurityNote">${t('comfySecurityNote')}</span>
                    </p>
                </div>
            </div>
            <div class="comfy-modal-footer">
                <button type="button" id="comfy-settings-save-btn" class="comfy-btn comfy-btn-primary" data-i18n="save">${t('save')}</button>
            </div>
        `;
        document.body.appendChild(settingsDialog);

        this.updateCorsSnippet();
    }

    updateCorsSnippet() {
        const origin = window.location.origin;
        const snippetEl = document.getElementById('comfy-cors-snippet');
        if (snippetEl) {
            snippetEl.textContent = `python main.py --disable-auto-launch --listen --enable-cors-header ${origin}`;
        }
    }

    bindEvents() {
        document.getElementById('comfy-settings-close-btn')?.addEventListener('click', () => {
            document.getElementById('comfy-settings-dialog')?.close();
        });

        document.getElementById('comfy-test-btn')?.addEventListener('click', () => this.handleTestConnection());

        document.getElementById('comfy-settings-save-btn')?.addEventListener('click', () => {
            const host = (document.getElementById('comfy-host-input')?.value || '127.0.0.1').trim() || '127.0.0.1';
            const rawPort = (document.getElementById('comfy-port-input')?.value || '').trim();
            const parsedPort = rawPort === '' ? '' : parseInt(rawPort, 10);
            const port = rawPort === '' ? '' : (Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 8188);
            const protocol = document.getElementById('comfy-protocol-select')?.value || 'http';
            const autoUnload = document.getElementById('comfy-unload-toggle')?.checked ?? true;

            this.client.saveConfig({ host, port, protocol, autoUnloadOnSwitch: autoUnload });
            document.getElementById('comfy-settings-dialog')?.close();
            if (window.showToast) window.showToast(t('comfySettingsSaved'));
        });

        document.getElementById('comfy-copy-snippet-btn')?.addEventListener('click', async () => {
            const snippet = document.getElementById('comfy-cors-snippet')?.textContent || '';
            try {
                await navigator.clipboard.writeText(snippet);
                if (window.showToast) window.showToast(t('comfyCmdCopied'));
            } catch (_) {
                if (window.showToast) window.showToast(t('comfyCmdCopyFailed'), 'error');
            }
        });

        const fileInput = document.getElementById('comfy-wf-file-input');
        document.getElementById('comfy-import-wf-btn')?.addEventListener('click', () => {
            this._pendingImportTargetNodeId = null;
            fileInput?.click();
        });
        fileInput?.addEventListener('change', (e) => this.handleImportWorkflowFile(e));

        window.addEventListener('moodinfinite:lang-change', () => {
            const dialog = document.getElementById('comfy-settings-dialog');
            if (dialog) applyTranslations(dialog);
            this.renderUserWorkflowsList();
        });
    }

    getUserWorkflowEntries() {
        const rawMap = this.client.config.userWorkflows;
        if (!rawMap || typeof rawMap !== 'object') return [];
        const entries = [];
        for (const [id, raw] of Object.entries(rawMap)) {
            const normalized = normalizeUserWorkflowEntry(id, raw);
            if (normalized) entries.push(normalized);
        }
        return entries;
    }

    setImportStatus(message, isError = false) {
        const el = document.getElementById('comfy-import-wf-status');
        if (!el) return;
        if (!message) {
            el.textContent = '';
            el.hidden = true;
            el.style.color = '';
            return;
        }
        el.textContent = message;
        el.hidden = false;
        el.style.color = isError ? 'var(--color-error, #E8A0A0)' : 'var(--switch-bg-checked, #D4A359)';
    }

    renderUserWorkflowsList() {
        const listEl = document.getElementById('comfy-user-workflows-list');
        if (!listEl) return;
        listEl.replaceChildren();

        const entries = this.getUserWorkflowEntries();
        if (entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'comfy-input-hint';
            empty.textContent = t('comfyNoCustomWf');
            listEl.appendChild(empty);
            return;
        }

        for (const entry of entries) {
            const row = document.createElement('div');
            row.className = 'comfy-user-workflow-item';
            row.dataset.workflowId = entry.id;
            row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;background:#121110;border:1px solid var(--border-color, #7A6E60);';

            const info = document.createElement('div');
            info.style.cssText = 'display:flex;flex-direction:column;min-width:0;flex:1;';

            const nameEl = document.createElement('strong');
            nameEl.className = 'comfy-user-workflow-name';
            nameEl.style.cssText = 'font-size:0.84rem;color:var(--text-color, #F4F1EA);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
            nameEl.textContent = entry.title;

            const mapping = mapWorkflowNodes(entry.workflow);
            const caps = [];
            if (mapping.promptNodeId) caps.push('Prompt');
            if (mapping.imageInNodeId) caps.push('Ref');
            if (mapping.seedNodeId) caps.push('Seed');
            if (mapping.sizeNodeId) caps.push('Size');
            const nodeCount = Object.keys(entry.workflow).length;

            const metaEl = document.createElement('span');
            metaEl.className = 'comfy-user-workflow-meta comfy-input-hint';
            metaEl.textContent = `${t('comfyWfNodeCount', { count: nodeCount })}${caps.length ? ` · ${caps.join(', ')}` : ''}`;

            info.append(nameEl, metaEl);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'comfy-icon-btn comfy-user-workflow-delete-btn';
            delBtn.title = t('comfyDeleteWfTitle', { title: entry.title });
            delBtn.setAttribute('aria-label', t('comfyDeleteWfAria', { title: entry.title }));
            const delIcon = document.createElement('iconify-icon');
            delIcon.setAttribute('icon', 'lucide:trash-2');
            delIcon.setAttribute('width', '14');
            delIcon.setAttribute('height', '14');
            delIcon.setAttribute('aria-hidden', 'true');
            delBtn.appendChild(delIcon);
            delBtn.addEventListener('click', () => {
                this.deleteUserWorkflow(entry.id);
            });

            row.append(info, delBtn);
            listEl.appendChild(row);
        }
    }

    triggerWorkflowImport(targetNodeId = null) {
        this._pendingImportTargetNodeId = targetNodeId ? String(targetNodeId) : null;
        const fileInput = document.getElementById('comfy-wf-file-input');
        if (fileInput) {
            fileInput.click();
        } else {
            this.openSettingsDialog();
        }
    }

    importWorkflowJson(json, fileName = '', targetNodeId = null) {
        const format = detectWorkflowFormat(json);
        if (format === WORKFLOW_FORMATS.UI) {
            const msg = t('comfyUiFormatError');
            this.setImportStatus(msg, true);
            if (window.showToast) window.showToast(msg, 'error');
            return { ok: false, error: msg };
        }
        if (format !== WORKFLOW_FORMATS.API) {
            const msg = t('comfyUnknownFormatError');
            this.setImportStatus(msg, true);
            if (window.showToast) window.showToast(msg, 'error');
            return { ok: false, error: msg };
        }

        const baseName = String(fileName || '')
            .replace(/\.api\.json$/i, '')
            .replace(/\.json$/i, '')
            .replace(/[\u0000-\u001F\u007F]/g, '')
            .trim()
            .slice(0, 64) || t('comfyCustomWfDefault');

        const customId = 'user_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
        const userWfs = { ...(this.client.config.userWorkflows || {}) };
        userWfs[customId] = {
            title: `Custom: ${baseName}`,
            workflow: json,
            importedAt: Date.now(),
        };
        this.client.saveConfig({ userWorkflows: userWfs });

        if (targetNodeId && window.ComfyGenNodeManager && typeof window.ComfyGenNodeManager.selectWorkflowForNode === 'function') {
            window.ComfyGenNodeManager.selectWorkflowForNode(targetNodeId, customId);
        }

        this.setImportStatus(t('comfyWfImportedStatus', { name: baseName }), false);
        if (window.showToast) window.showToast(t('comfyWfImported', { name: baseName }), 'success');
        return { ok: true, id: customId, title: userWfs[customId].title };
    }

    deleteUserWorkflow(workflowId) {
        if (!workflowId) return false;
        const userWfs = { ...(this.client.config.userWorkflows || {}) };
        if (!Object.prototype.hasOwnProperty.call(userWfs, workflowId)) return false;
        const removed = normalizeUserWorkflowEntry(workflowId, userWfs[workflowId]);
        delete userWfs[workflowId];
        this.client.saveConfig({ userWorkflows: userWfs });
        this.setImportStatus(t('comfyWfDeletedStatus', { name: removed?.title || workflowId }), false);
        if (window.showToast) window.showToast(t('comfyWfDeleted'), 'info');
        return true;
    }

    async handleImportWorkflowFile(e) {
        const input = e?.target;
        const file = input?.files && input.files[0];
        const targetNodeId = this._pendingImportTargetNodeId;
        this._pendingImportTargetNodeId = null;
        if (!file) return;

        try {
            const text = await file.text();
            const json = JSON.parse(text);
            this.importWorkflowJson(json, file.name, targetNodeId);
        } catch (err) {
            const msg = t('comfyJsonReadError', { detail: err?.message || t('comfyInvalidJson') });
            this.setImportStatus(msg, true);
            if (window.showToast) window.showToast(msg, 'error');
        } finally {
            if (input) input.value = '';
        }
    }

    openSettingsDialog() {
        const hostInput = document.getElementById('comfy-host-input');
        const portInput = document.getElementById('comfy-port-input');
        const protoSelect = document.getElementById('comfy-protocol-select');
        const unloadToggle = document.getElementById('comfy-unload-toggle');
        if (hostInput) hostInput.value = this.client.config.host || '127.0.0.1';
        if (portInput) portInput.value = this.client.config.port ?? '';
        if (protoSelect) protoSelect.value = this.client.config.protocol || 'http';
        if (unloadToggle) unloadToggle.checked = !!this.client.config.autoUnloadOnSwitch;

        this.setImportStatus('');
        this.renderUserWorkflowsList();
        this.updateCorsSnippet();
        const dialog = document.getElementById('comfy-settings-dialog');
        if (dialog) applyTranslations(dialog);
        if (dialog && typeof dialog.showModal === 'function') {
            if (!dialog.open) dialog.showModal();
        }
    }

    async handleTestConnection() {
        const badge = document.getElementById('comfy-test-status');
        const box = document.getElementById('comfy-device-info');
        if (badge) {
            badge.className = 'comfy-status-badge comfy-status-loading';
            badge.textContent = t('comfyStatusConnecting');
        }

        const host = (document.getElementById('comfy-host-input')?.value || this.client.config.host || '127.0.0.1').trim() || '127.0.0.1';
        const rawPort = (document.getElementById('comfy-port-input')?.value || '').trim();
        const parsedPort = rawPort === '' ? '' : parseInt(rawPort, 10);
        const port = rawPort === '' ? '' : (Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 8188);
        const protocol = document.getElementById('comfy-protocol-select')?.value || this.client.config.protocol || 'http';

        const probeClient = new ComfyClient();
        probeClient.config = { ...this.client.config, host, port, protocol };

        try {
            const res = await probeClient.testConnection();
            if (badge) {
                badge.className = 'comfy-status-badge comfy-status-success';
                badge.textContent = t('comfyStatusConnected');
            }
            if (box && res.stats) {
                const sys = res.stats.system || {};
                const dev = (res.stats.devices && res.stats.devices[0]) || {};
                box.style.display = 'block';
                box.replaceChildren();
                const rows = [
                    [t('comfyVersionLabel'), `ComfyUI ${sys.comfyui_version || t('comfyVersionUnknown')}`],
                    [t('comfyDeviceLabel'), dev.name || 'CPU'],
                    [t('comfyFreeVramLabel'), dev.vram_free ? `${(dev.vram_free / (1024 ** 3)).toFixed(2)} GB` : 'N/A'],
                    [t('comfyWsLabel'), res.webSocketOk ? t('comfyWsOk') : t('comfyWsFallback')],
                ];
                for (const [label, value] of rows) {
                    const line = document.createElement('div');
                    const strong = document.createElement('strong');
                    strong.textContent = label;
                    line.append(strong, document.createTextNode(` ${value}`));
                    box.appendChild(line);
                }
            }
        } catch (err) {
            if (badge) {
                badge.className = 'comfy-status-badge comfy-status-error';
                badge.textContent = t('comfyStatusError');
            }
            if (box) {
                box.style.display = 'block';
                box.replaceChildren();
                const span = document.createElement('span');
                span.style.color = 'var(--color-error, #E8A0A0)';
                span.textContent = err?.userMessage || err?.message || t('comfyStatusConnectionError');
                box.appendChild(span);
            }
        }
    }

    async openGenerateDialog(task = 'generate', targetItem = null) {
        if (targetItem && window.ComfyGenNodeManager) {
            window.ComfyGenNodeManager.createNodeFromImage(targetItem, task);
        } else if (window.ComfyGenNodeManager) {
            window.ComfyGenNodeManager.createGenNodeAtCenter();
        }
    }
}

// Export singleton on window
if (typeof window !== 'undefined') {
    window.MoodComfy = new MoodComfyUI();
}

export { MoodComfyUI };
