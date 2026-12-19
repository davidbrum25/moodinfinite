/**
 * ComfyUI Generation Node implementation for Moodinfinite.
 * Handles the on-canvas generator element, DOM overlay synchronization,
 * multi-port connectors (Reference, Prompt, Seed, Output), execution lifecycle
 * and output image placement.
 */

import { t } from './i18n.js';
import { comfyClient } from './comfy-client.js';
import { normalizeUserWorkflowEntry } from './comfy-ui.js';
import {
    detectWorkflowFormat,
    WORKFLOW_FORMATS,
    mapWorkflowNodes,
    validateTaskRequirements,
    injectWorkflowParams,
    validateAgainstObjectInfo,
    autoAdjustWorkflowModels
} from './comfy-workflows.js';
import {
    state,
    isShareReadOnly,
    isItemHidden,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
} from './state.js';
import {
    ensureImageInCache,
    registerImageBlob,
    restoreImages,
    scheduleAutoSave,
} from './storage.js';

const GEN_NODE_PRESET_SIZES = new Set([
    '1024x1024',
    '896x1152',
    '1152x896',
    '768x1344',
    '1344x768',
]);

const ASPECT_RATIO_TO_SIZE = {
    '1:1': '1024x1024',
    '16:9': '1344x768',
    '9:16': '768x1344',
    '4:3': '1152x896',
    '3:4': '896x1152',
};

function mapAspectRatioToGenSize(aspectRatio) {
    if (typeof aspectRatio !== 'string') return null;
    const clean = aspectRatio.trim();
    if (!clean) return null;
    if (Object.prototype.hasOwnProperty.call(ASPECT_RATIO_TO_SIZE, clean)) {
        return ASPECT_RATIO_TO_SIZE[clean];
    }
    const whMatch = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(clean);
    if (whMatch) {
        const w = parseInt(whMatch[1], 10);
        const h = parseInt(whMatch[2], 10);
        if (w > 0 && h > 0) return `${w}x${h}`;
    }
    return null;
}

function parseNonNegativeIntSeed(rawSeed) {
    if (rawSeed === undefined || rawSeed === null || rawSeed === '' || typeof rawSeed === 'boolean') {
        return null;
    }
    if (typeof rawSeed === 'string' && !rawSeed.trim()) return null;
    const n = Number(typeof rawSeed === 'string' ? rawSeed.trim() : rawSeed);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null;
    return normalizeComfySeed(n);
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const GEN_NODE_WIDTH = 340;
export const GEN_NODE_DEFAULT_HEIGHT = 420;
export const COMFY_SEED_MODULO = 0x100000000; // 2**32 -> valid ComfyUI seed range [0, 2**32 - 1]

export function normalizeComfySeed(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    const truncated = Math.trunc(n);
    return ((truncated % COMFY_SEED_MODULO) + COMFY_SEED_MODULO) % COMFY_SEED_MODULO;
}

export function resolveBatchSeed({
    seedMode = 'random',
    nodeSeed = 0,
    connectedSeeds = [],
    batchIndex = 0,
    rng = Math.random,
} = {}) {
    const b = Math.max(0, Math.trunc(Number(batchIndex) || 0));
    if (Array.isArray(connectedSeeds) && connectedSeeds.length > 0 && Number.isFinite(Number(connectedSeeds[0]))) {
        return normalizeComfySeed(Math.trunc(Number(connectedSeeds[0])) + b);
    }
    if (seedMode === 'fixed') {
        const base = Number.isFinite(Number(nodeSeed)) ? Math.trunc(Number(nodeSeed)) : 0;
        return normalizeComfySeed(base + b);
    }
    return Math.floor(rng() * COMFY_SEED_MODULO);
}

export class ComfyGenNodeManager {
    constructor() {
        this.client = comfyClient;
        this.container = null; // DOM overlay container
        this.builtInWorkflows = {
            'moss-image-t2i': {
                id: 'moss-image-t2i',
                task: 'generate',
                title: 'MOSS-Image (Text to Image)',
                path: 'workflows/moss-image-t2i.api.json',
                sidecar: 'workflows/moss-image-t2i.moodinfinite.json'
            },
            'qwen-image-2.1-edit': {
                id: 'qwen-image-2.1-edit',
                task: 'edit',
                title: 'Qwen Image 2.1 Edit (Turbo)',
                path: 'workflows/qwen-image-2.1-edit.api.json',
                sidecar: 'workflows/qwen-image-2.1-edit.moodinfinite.json'
            },
            'qwen-image-2.1-remove-bg': {
                id: 'qwen-image-2.1-remove-bg',
                task: 'removeBg',
                title: t('comfyWfRemoveBgTitle'),
                path: 'workflows/qwen-image-2.1-remove-bg.api.json',
                sidecar: 'workflows/qwen-image-2.1-remove-bg.moodinfinite.json'
            }
        };

        this.workflowCache = new Map();
        this._workflowLoads = new Map();
        this.cachedObjectInfo = null;
        this.lastExecutedWorkflowId = null;
        this.client.onConfigChange((_, endpointChanged) => {
            if (endpointChanged) {
                this.cachedObjectInfo = null;
                this.lastExecutedWorkflowId = null;
            }
            this.invalidateUserWorkflowCache();
            if (typeof document !== 'undefined') {
                this.syncAllNodes();
            }
        });
        this.init();
    }

    init() {
        if (typeof document === 'undefined') return;
        this.setupOverlayContainer();
        this.setupGlobalEvents();
        this.preloadBuiltInWorkflows();
        if (typeof window !== 'undefined') {
            window.addEventListener('moodinfinite:lang-change', () => {
                if (this.builtInWorkflows['qwen-image-2.1-remove-bg']) {
                    this.builtInWorkflows['qwen-image-2.1-remove-bg'].title = t('comfyWfRemoveBgTitle');
                }
                const list = Array.isArray(state.items) ? state.items : [];
                for (const item of list) {
                    if (!item || item.type !== 'comfyGen') continue;
                    const el = document.getElementById(`gen-dom-${String(item.id)}`);
                    if (el) this.renderNodeDomContent(el, item);
                }
            });
        }
    }

    setupOverlayContainer() {
        if (typeof document === 'undefined') return;
        let overlay = document.getElementById('comfy-gen-nodes-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'comfy-gen-nodes-overlay';
            overlay.className = 'comfy-gen-nodes-overlay';
            const parent = document.getElementById('moodinfinite-container') || document.body;
            parent.appendChild(overlay);
        }
        this.container = overlay;
        if (typeof window !== 'undefined' && typeof window.syncToolActiveOverlays === 'function') {
            window.syncToolActiveOverlays();
        } else if (typeof window !== 'undefined') {
            overlay.classList.toggle('tool-active', window.currentTool !== null && window.currentTool !== undefined);
        }
    }

    setupGlobalEvents() {
        // Hotkeys are routed centrally from script.js
    }

    invalidateUserWorkflowCache() {
        for (const key of Array.from(this.workflowCache.keys())) {
            if (!Object.prototype.hasOwnProperty.call(this.builtInWorkflows, key)) {
                this.workflowCache.delete(key);
            }
        }
    }

    getUserWorkflowEntries() {
        const rawMap = this.client.config?.userWorkflows;
        if (!rawMap || typeof rawMap !== 'object') return [];
        const entries = [];
        for (const [id, raw] of Object.entries(rawMap)) {
            const normalized = normalizeUserWorkflowEntry(id, raw);
            if (normalized) entries.push(normalized);
        }
        return entries;
    }

    getWorkflowCapabilities(workflowId) {
        if (workflowId === 'qwen-image-2.1-edit') {
            return { hasRef: true, hasPrompt: true, title: 'Qwen Image 2.1 Edit' };
        }
        if (workflowId === 'qwen-image-2.1-remove-bg') {
            return { hasRef: true, hasPrompt: false, title: 'Qwen Remove Background' };
        }
        if (workflowId === 'moss-image-t2i') {
            return { hasRef: false, hasPrompt: true, title: 'MOSS-Image (Generate)' };
        }
        const rawCustom = this.client.config?.userWorkflows?.[workflowId];
        const entry = normalizeUserWorkflowEntry(workflowId, rawCustom);
        if (entry) {
            const mapping = mapWorkflowNodes(entry.workflow);
            return {
                hasRef: Boolean(mapping.imageInNodeId),
                hasPrompt: Boolean(mapping.promptNodeId || !mapping.imageInNodeId),
                title: entry.title,
            };
        }
        const idStr = String(workflowId || '');
        const hasRef = idStr.includes('edit') || idStr.includes('remove-bg');
        return { hasRef, hasPrompt: !idStr.includes('remove-bg'), title: idStr || 'MOSS-Image' };
    }

    async preloadBuiltInWorkflows() {
        if (typeof fetch !== 'function') return;
        for (const id of Object.keys(this.builtInWorkflows)) {
            await this.getWorkflowData(id);
        }
    }

    async getWorkflowData(workflowId) {
        if (this.workflowCache.has(workflowId)) {
            return this.workflowCache.get(workflowId);
        }
        if (this.builtInWorkflows[workflowId]) {
            if (this._workflowLoads.has(workflowId)) {
                return this._workflowLoads.get(workflowId);
            }
            const def = this.builtInWorkflows[workflowId];
            const loadPromise = (async () => {
                try {
                    const wfRes = await fetch(def.path);
                    if (!wfRes.ok) throw new Error(`HTTP ${wfRes.status}`);
                    const rWf = await wfRes.json();
                    const rSide = await fetch(def.sidecar).then(r => (r.ok ? r.json() : null)).catch(() => null);
                    const data = { workflow: rWf, sidecar: rSide, title: def.title };
                    this.workflowCache.set(workflowId, data);
                    return data;
                } catch (err) {
                    console.warn(`[MoodComfy] Failed to load workflow ${workflowId}:`, err);
                    return null;
                } finally {
                    this._workflowLoads.delete(workflowId);
                }
            })();
            this._workflowLoads.set(workflowId, loadPromise);
            return loadPromise;
        }
        // Custom workflow from config
        if (this.client.config?.userWorkflows && this.client.config.userWorkflows[workflowId]) {
            const entry = normalizeUserWorkflowEntry(workflowId, this.client.config.userWorkflows[workflowId]);
            if (entry) {
                const data = { workflow: entry.workflow, sidecar: null, title: entry.title };
                this.workflowCache.set(workflowId, data);
                return data;
            }
        }
        return null;
    }

    getLiveNode(nodeOrId) {
        const id = nodeOrId && typeof nodeOrId === 'object' ? String(nodeOrId.id) : String(nodeOrId);
        const itemsList = (typeof window !== 'undefined' && Array.isArray(window.items))
            ? window.items
            : (Array.isArray(state.items) ? state.items : null);
        if (itemsList) {
            const match = itemsList.find(i => i && String(i.id) === id);
            if (match) return match;
        }
        return (nodeOrId && typeof nodeOrId === 'object') ? nodeOrId : null;
    }

    selectWorkflowForNode(nodeId, workflowId) {
        if (this.isReadOnly()) return false;
        const live = this.getLiveNode(nodeId);
        if (!live || live.type !== 'genNode') return false;
        live.workflowId = workflowId;
        const el = typeof document !== 'undefined' ? document.getElementById(`gen-dom-${String(live.id)}`) : null;
        if (el) {
            this.renderNodeDomContent(el, live);
        }
        if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
        if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        if (typeof window.requestUpdate === 'function') window.requestUpdate();
        return true;
    }

    /**
     * Hydration-boundary normalizer for legacy/pasted genNode objects.
     * Deterministic and idempotent; NEVER attaches volatile `_runtime` and NEVER called from draw()/sync*().
     */
    ensureData(node) {
        if (!node || typeof node !== 'object') return node;
        if (!Number.isFinite(node.x)) node.x = 0;
        if (!Number.isFinite(node.y)) node.y = 0;
        if (!Number.isFinite(node.width) || node.width <= 0) node.width = GEN_NODE_WIDTH;
        if (!Number.isFinite(node.height) || node.height <= 0) node.height = GEN_NODE_DEFAULT_HEIGHT;
        if (!Number.isFinite(node.rotation)) node.rotation = 0;
        if (!Number.isFinite(node.scaleX)) node.scaleX = 1;
        if (!Number.isFinite(node.scaleY)) node.scaleY = 1;
        if (typeof node.workflowId !== 'string' || !node.workflowId.trim()) node.workflowId = 'moss-image-t2i';
        node.prompt = node.prompt == null ? '' : String(node.prompt);
        node.negativePrompt = node.negativePrompt == null ? '' : String(node.negativePrompt);
        if (typeof node.size !== 'string' || !/^\d+x\d+$/.test(node.size)) node.size = '1024x1024';
        if (node.seedMode !== 'fixed' && node.seedMode !== 'random') node.seedMode = 'random';
        if (node.seed == null || node.seed === '' || typeof node.seed === 'boolean' || !Number.isFinite(Number(node.seed))) {
            node.seed = 0;
        } else {
            node.seed = normalizeComfySeed(node.seed);
        }
        const parsedBatch = parseInt(node.batchCount, 10);
        node.batchCount = (Number.isFinite(parsedBatch) && parsedBatch >= 1) ? parsedBatch : 1;
        if (typeof node.outputMode !== 'string' || !node.outputMode) node.outputMode = 'add';
        if (!Array.isArray(node.outputs)) node.outputs = [];
        return node;
    }

    /**
     * Factory function to create a new genNode canvas item
     */
    createGenNode(opts = {}) {
        const id = 'gen_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 6);
        const node = {
            id,
            type: 'genNode',
            x: opts.x ?? 0,
            y: opts.y ?? 0,
            width: opts.width ?? GEN_NODE_WIDTH,
            height: opts.height ?? GEN_NODE_DEFAULT_HEIGHT,
            rotation: opts.rotation ?? 0,
            scaleX: opts.scaleX ?? 1,
            scaleY: opts.scaleY ?? 1,
            workflowId: opts.workflowId || 'moss-image-t2i',
            prompt: opts.prompt ?? '',
            negativePrompt: opts.negativePrompt ?? '',
            size: opts.size ?? '1024x1024',
            seedMode: opts.seedMode ?? 'random',
            seed: opts.seed != null ? opts.seed : Math.floor(Math.random() * 1000000000),
            batchCount: opts.batchCount ?? 1,
            outputMode: opts.outputMode ?? 'add',
            outputs: [],
            // Runtime volatile state (ignored by storageReplacer)
            _runtime: {
                status: 'idle', // 'idle' | 'queued' | 'running' | 'error' | 'offline'
                progressPercent: 0,
                statusText: '',
                currentPromptId: null,
                isDirty: false
            }
        };
        return node;
    }

    isReadOnly() {
        return typeof window !== 'undefined' && typeof window.isShareReadOnly === 'function' && window.isShareReadOnly();
    }

    createGenNodeAtCenter(opts = {}) {
        if (this.isReadOnly()) return null;
        let worldPos = { x: 0, y: 0 };
        const cv = (typeof window !== 'undefined' && window.canvas) || (typeof document !== 'undefined' ? document.getElementById('moodboard-canvas') : null);
        const centerScreen = {
            x: (cv && cv.clientWidth ? cv.clientWidth : (typeof window !== 'undefined' ? window.innerWidth : 1280)) / 2,
            y: (cv && cv.clientHeight ? cv.clientHeight : (typeof window !== 'undefined' ? window.innerHeight : 800)) / 2
        };
        if (typeof window !== 'undefined' && typeof window.screenToWorld === 'function') {
            worldPos = window.screenToWorld(centerScreen);
        }
        const defaultW = GEN_NODE_WIDTH;
        const defaultH = 320;
        const node = this.createGenNode({
            x: opts.x !== undefined ? opts.x : (worldPos.x - defaultW / 2),
            y: opts.y !== undefined ? opts.y : (worldPos.y - defaultH / 2),
            width: opts.width || defaultW,
            height: opts.height || defaultH,
            ...opts
        });

        if (typeof window !== 'undefined' && typeof window.addItemToLayeredItems === 'function') {
            window.addItemToLayeredItems(node);
        } else if (typeof window !== 'undefined' && Array.isArray(window.items)) {
            window.items.push(node);
        } else if (Array.isArray(state.items)) {
            state.items.push(node);
        }
        if (typeof window !== 'undefined' && Array.isArray(window.selectedItems)) {
            window.selectedItems = [node];
        } else {
            state.selectedItems = [node];
        }
        if (typeof window !== 'undefined' && typeof window.bringSelectedToFront === 'function') window.bringSelectedToFront();
        if (typeof window !== 'undefined' && typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
        if (typeof window !== 'undefined' && typeof window.requestUpdate === 'function') window.requestUpdate();

        // Focus prompt textarea after mount only when explicitly requested
        if (opts.autoFocus === true && typeof document !== 'undefined') {
            setTimeout(() => {
                if (typeof document === 'undefined') return;
                const el = document.getElementById(`gen-dom-${node.id}`);
                const textarea = el?.querySelector('.gen-node-prompt');
                if (textarea) textarea.focus();
            }, 60);
        }

        return node;
    }

    /**
     * Create connected genNode from an existing image (e.g. for Edit or RemoveBg)
     */
    createNodeFromImage(imageItem, task = 'edit') {
        if (this.isReadOnly() || !imageItem || imageItem.type !== 'image') return null;

        const workflowId = task === 'removeBg' ? 'qwen-image-2.1-remove-bg' : 'qwen-image-2.1-edit';
        const nodeX = (imageItem.x || 0) + (imageItem.width || 250) + 120;
        const nodeY = (imageItem.y || 0);

        const node = this.createGenNode({
            x: nodeX,
            y: nodeY,
            workflowId,
            prompt: task === 'removeBg' ? 'Remove the background, and output a PNG image' : (imageItem.genMeta?.prompt || '')
        });

        // Create connector: image (right port) -> genNode (ref-in port)
        const conn = {
            id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            type: 'connector',
            sourceId: imageItem.id,
            sourcePort: 'right',
            targetId: node.id,
            targetPort: 'ref-in',
            color: window.accentColor || '#D4A359'
        };
        if (typeof window.addItemToLayeredItems === 'function') {
            window.addItemToLayeredItems(node);
            window.addItemToLayeredItems(conn);
        } else if (Array.isArray(window.items)) {
            window.items.push(node, conn);
        }

        if (Array.isArray(window.selectedItems)) {
            window.selectedItems = [node];
        }
        if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
        if (typeof window.requestUpdate === 'function') window.requestUpdate();

        return node;
    }

    /**
     * Cycle-safe traversal through one or more `reroute` items to resolve upstream source items.
     */
    resolveThroughReroutes(startItem, originId, allItems) {
        if (!startItem) return [];
        if (startItem.type !== 'reroute') return [startItem];

        const byId = new Map();
        const connectors = [];
        for (const it of allItems) {
            if (!it) continue;
            byId.set(it.id, it);
            if (it.type === 'connector') connectors.push(it);
        }

        const visited = new Set([originId, startItem.id]);
        const queue = [startItem.id];
        const resolved = [];
        const resolvedIds = new Set();

        while (queue.length > 0) {
            const currId = queue.shift();
            const incoming = [];
            const outgoing = [];
            for (const c of connectors) {
                if (c.targetId === currId && !visited.has(c.sourceId)) {
                    incoming.push(c.sourceId);
                } else if (c.sourceId === currId && !visited.has(c.targetId)) {
                    outgoing.push(c.targetId);
                }
            }
            const nextIds = incoming.length > 0 ? incoming : outgoing;
            for (const nextId of nextIds) {
                if (visited.has(nextId)) continue;
                visited.add(nextId);
                const nextItem = byId.get(nextId);
                if (!nextItem) continue;
                if (nextItem.type === 'reroute') {
                    queue.push(nextItem.id);
                } else if (!resolvedIds.has(nextItem.id)) {
                    resolvedIds.add(nextItem.id);
                    resolved.push(nextItem);
                }
            }
        }

        return resolved;
    }

    /**
     * Resolves all connected inputs (reference image, prompt notes, seed counters),
     * traversing through any intermediate `reroute` chain safely.
     */
    getConnectedInputs(node, itemsOverride = null) {
        const allItems = Array.isArray(itemsOverride)
            ? itemsOverride
            : (typeof window !== 'undefined' && Array.isArray(window.items)
                ? window.items
                : (Array.isArray(state.items) ? state.items : null));
        if (!allItems) return { refImages: [], promptTexts: [], seeds: [] };

        const incomingConnectors = allItems.filter(i =>
            i && i.type === 'connector' && (i.targetId === node.id || (i.sourceId === node.id && ['left', 'ref-in', 'prompt-in', 'seed-in'].includes(i.sourcePort)))
        );

        const refImages = [];
        const refImageIds = new Set();
        const promptTexts = [];
        const promptSourceIds = new Set();
        const seeds = [];
        const seedSourceIds = new Set();

        for (const conn of incomingConnectors) {
            const isTarget = conn.targetId === node.id;
            const portName = isTarget ? conn.targetPort : conn.sourcePort;
            const otherId = isTarget ? conn.sourceId : conn.targetId;
            const directNeighbor = allItems.find(i => i && i.id === otherId);
            if (!directNeighbor) continue;

            const resolvedSources = this.resolveThroughReroutes(directNeighbor, node.id, allItems);
            for (const other of resolvedSources) {
                if (!other || other.id === node.id) continue;

                if (portName === 'ref-in' || (portName === 'left' && other.type === 'image')) {
                    if (other.type === 'image' && !refImageIds.has(other.id)) {
                        refImageIds.add(other.id);
                        refImages.push(other);
                    }
                } else if (portName === 'prompt-in' || (portName === 'left' && ['text', 'comment', 'textList'].includes(other.type))) {
                    if (promptSourceIds.has(other.id)) continue;
                    if (other.type === 'text' || other.type === 'comment') {
                        if (other.text != null && String(other.text) !== '') {
                            promptSourceIds.add(other.id);
                            promptTexts.push(String(other.text));
                        }
                    } else if (other.type === 'textList' && Array.isArray(other.items)) {
                        const combined = other.items.map(t => (t && t.text != null ? String(t.text) : '')).filter(Boolean).join(', ');
                        if (combined) {
                            promptSourceIds.add(other.id);
                            promptTexts.push(combined);
                        }
                    }
                } else if (portName === 'seed-in' || (portName === 'left' && other.type === 'counter')) {
                    if (seedSourceIds.has(other.id)) continue;
                    if (other.type === 'counter' && typeof other.value === 'number') {
                        seedSourceIds.add(other.id);
                        seeds.push(other.value);
                    } else if (other.type === 'text' || other.type === 'comment') {
                        const num = parseInt(other.text, 10);
                        if (!isNaN(num)) {
                            seedSourceIds.add(other.id);
                            seeds.push(num);
                        }
                    }
                } else {
                    // Heuristic fallback by type
                    if (other.type === 'image' && !refImageIds.has(other.id)) {
                        refImageIds.add(other.id);
                        refImages.push(other);
                    } else if ((other.type === 'text' || other.type === 'comment') && !promptSourceIds.has(other.id)) {
                        if (other.text != null && String(other.text) !== '') {
                            promptSourceIds.add(other.id);
                            promptTexts.push(String(other.text));
                        }
                    } else if (other.type === 'textList' && Array.isArray(other.items) && !promptSourceIds.has(other.id)) {
                        const combined = other.items.map(t => (t && t.text != null ? String(t.text) : '')).filter(Boolean).join(', ');
                        if (combined) {
                            promptSourceIds.add(other.id);
                            promptTexts.push(combined);
                        }
                    } else if (other.type === 'counter' && typeof other.value === 'number' && !seedSourceIds.has(other.id)) {
                        seedSourceIds.add(other.id);
                        seeds.push(other.value);
                    }
                }
            }
        }
        return { refImages, promptTexts, seeds };
    }

    /**
     * Backward-compatible helper for reference image
     */
    getConnectedInputImages(node) {
        return this.getConnectedInputs(node).refImages;
    }

    /**
     * Main execution trigger for a genNode
     */
    async executeNode(node) {
        if (this.isReadOnly() || !node || node.type !== 'genNode') return;
        if (node._runtime?.status === 'queued' || node._runtime?.status === 'running') return;

        const controller = new AbortController();
        const originProjectId = typeof window !== 'undefined' ? window.activeProjectId : null;
        node._runtime = node._runtime || {};
        node._runtime.abortController = controller;
        node._runtime.status = 'queued';
        node._runtime.statusText = 'Checking ComfyUI...';
        node._runtime.progressPercent = 5;
        this.syncSingleNodeDom(node);

        try {
            // Check server stats
            const stats = await this.client.getSystemStats().catch(() => null);
            if (controller.signal.aborted) return;
            if (!stats) {
                node._runtime.status = 'offline';
                node._runtime.statusText = 'ComfyUI offline or disconnected';
                this.syncSingleNodeDom(node);
                return;
            }

            // Get workflow data
            const wfData = await this.getWorkflowData(node.workflowId);
            if (!wfData || !wfData.workflow) {
                throw new Error('Workflow not found or invalid.');
            }

            // Check object_info for model auto-adjust
            if (!this.cachedObjectInfo) {
                this.cachedObjectInfo = await this.client.getObjectInfo().catch(() => null);
            }

            let effectiveWorkflow = wfData.workflow;
            if (wfData.sidecar && this.cachedObjectInfo) {
                effectiveWorkflow = autoAdjustWorkflowModels(effectiveWorkflow, wfData.sidecar, this.cachedObjectInfo);
            }

            const mapping = mapWorkflowNodes(effectiveWorkflow, wfData.sidecar);

            // Read connected inputs (reference image, prompt, seed)
            const connected = this.getConnectedInputs(node);

            // Check input image requirement
            let uploadedImageName = null;
            if (mapping.imageInNodeId) {
                node._runtime.statusText = 'Uploading input reference image...';
                this.syncSingleNodeDom(node);

                const refImg = connected.refImages[0];
                if (!refImg) {
                    throw new Error('This workflow requires an image connected to the reference port (left).');
                }

                let blob = null;
                if (refImg.imageId && window.globalImageCache && window.globalImageCache[refImg.imageId]) {
                    const dataUrl = window.globalImageCache[refImg.imageId];
                    const r = await fetch(dataUrl);
                    blob = await r.blob();
                } else if (refImg.img && refImg.img.src) {
                    const r = await fetch(refImg.img.src);
                    blob = await r.blob();
                }

                if (!blob) throw new Error('Could not read connected input image.');
                const uploadRes = await this.client.uploadImage(blob, `ref_${node.id}_${Date.now()}.png`);
                uploadedImageName = uploadRes.name;
            }

            if (controller.signal.aborted) return;

            // Effective prompt (honor fixedPrompt sidecar if present, else manual + connected note)
            let effectivePrompt = '';
            if (wfData.sidecar?.fixedPrompt) {
                effectivePrompt = wfData.sidecar.fixedPrompt;
            } else {
                effectivePrompt = (node.prompt || '').trim();
                if (connected.promptTexts.length > 0) {
                    const piped = connected.promptTexts.join(', ');
                    effectivePrompt = effectivePrompt ? `${effectivePrompt}, ${piped}` : piped;
                }
            }

            // Unload models only when switching workflows
            if (this.client.config.autoUnloadOnSwitch && this.lastExecutedWorkflowId && this.lastExecutedWorkflowId !== node.workflowId) {
                await this.client.freeMemory(true, false);
            }
            this.lastExecutedWorkflowId = node.workflowId;

            // Batch count (minimum 1, user can specify any number)
            const batchCount = Math.max(1, parseInt(node.batchCount, 10) || 1);
            const [w, h] = (node.size || '1024x1024').split('x').map(Number);

            for (let b = 0; b < batchCount; b++) {
                if (controller.signal.aborted) break;

                const currentSeed = resolveBatchSeed({
                    seedMode: node.seedMode,
                    nodeSeed: node.seed,
                    connectedSeeds: connected.seeds,
                    batchIndex: b,
                });
                if (connected.seeds.length === 0 && node.seedMode === 'random' && b === 0) {
                    node.seed = currentSeed;
                }

                const promptParams = {
                    prompt: effectivePrompt,
                    negativePrompt: node.negativePrompt || '',
                    imageName: uploadedImageName,
                    seed: currentSeed,
                    width: w || 1024,
                    height: h || 1024
                };

                const finalPrompt = injectWorkflowParams(effectiveWorkflow, mapping, promptParams);

                node._runtime.status = 'running';
                node._runtime.statusText = `Generating (${b + 1}/${batchCount})...`;
                node._runtime.progressPercent = 15;
                this.syncSingleNodeDom(node);

                const queueRes = await this.client.queuePrompt(finalPrompt);
                const promptId = queueRes.prompt_id;
                node._runtime.currentPromptId = promptId;
                window.MoodMetrics?.track?.('comfy_run');

                if (controller.signal.aborted) {
                    await this.client.deleteQueueItem(promptId);
                    break;
                }

                const histEntry = await this.client.watchPrompt(promptId, (p) => {
                    if (p.value != null && p.max != null && p.max > 0) {
                        const pct = 15 + (p.value / p.max) * 80;
                        node._runtime.progressPercent = pct;
                        node._runtime.statusText = `Step ${p.value} of ${p.max} (${b + 1}/${batchCount})`;
                        this.syncSingleNodeDom(node);
                    }
                }, controller.signal);

                if (controller.signal.aborted) break;

                // Retrieve output image
                const outputs = histEntry?.outputs || {};
                let outputImageMeta = null;
                if (mapping.outputNodeId && outputs[mapping.outputNodeId]) {
                    const nodeOut = outputs[mapping.outputNodeId];
                    if (nodeOut.images && nodeOut.images.length > 0) outputImageMeta = nodeOut.images[0];
                }
                if (!outputImageMeta) {
                    for (const nodeOut of Object.values(outputs)) {
                        if (nodeOut.images && nodeOut.images.length > 0) {
                            outputImageMeta = nodeOut.images[0];
                            break;
                        }
                    }
                }

                if (!outputImageMeta) {
                    throw new Error('ComfyUI finished but returned no generated image.');
                }

                const imageBlob = await this.client.getImageBlob(outputImageMeta.filename, outputImageMeta.subfolder, outputImageMeta.type);
                const imageFile = new File([imageBlob], outputImageMeta.filename, { type: 'image/png' });

                const genMeta = {
                    prompt: effectivePrompt,
                    negativePrompt: node.negativePrompt || '',
                    model: mapping.modelName || 'ComfyUI',
                    seed: String(currentSeed),
                    tool: 'ComfyUI',
                    workflow: wfData.sidecar?.name || wfData.title || node.workflowId,
                    date: new Date().toISOString()
                };

                // Place output image to the right of genNode, stacked vertically
                const outputIndex = (node.outputs ? node.outputs.length : 0);
                const baseX = Number.isFinite(node.x) ? node.x : 0;
                const baseY = Number.isFinite(node.y) ? node.y : 0;
                const baseW = (Number.isFinite(node.width) && node.width > 0) ? node.width : GEN_NODE_WIDTH;
                const targetPos = {
                    x: baseX + baseW + 120,
                    y: baseY + (outputIndex * 270)
                };

                await this.ingestOutputImage(node, imageFile, targetPos, genMeta, originProjectId);
            }

            if (controller.signal.aborted) return;

            node._runtime.status = 'idle';
            node._runtime.statusText = 'Generation completed!';
            node._runtime.progressPercent = 100;
            this.syncSingleNodeDom(node);
            if (window.showToast) window.showToast('Image(s) generated successfully');

        } catch (err) {
            if (err?.name === 'AbortError' || controller.signal.aborted) {
                node._runtime.status = 'idle';
                node._runtime.statusText = 'Cancelado';
                node._runtime.progressPercent = 0;
                this.syncSingleNodeDom(node);
                return;
            }
            console.error('[MoodComfy] Error executing genNode:', err);
            node._runtime.status = 'error';
            node._runtime.statusText = err.userMessage || err.message;
            this.syncSingleNodeDom(node);
            if (window.showToast) window.showToast(err.message, 'error');
        } finally {
            if (node._runtime?.abortController === controller) {
                node._runtime.abortController = null;
                node._runtime.currentPromptId = null;
            }
        }
    }

    /**
     * Ingests generated image into moodinfinite and connects it to the node's output port
     */
    async ingestOutputImage(node, imageFile, targetPos, genMeta, targetProjectId = null) {
        return new Promise((resolve, reject) => {
            const imageId = Date.now() + '_' + Math.random().toString(36).substr(2, 9);
            const objUrl = registerImageBlob(imageId, imageFile);

            const placeFromSrc = (imgSrc) => {
                const img = new Image();
                img.decoding = 'async';
                img.onerror = () => reject(new Error(t('comfyErrImgCorrupt')));
                img.onload = () => {
                    if (!img.width || !img.height) {
                        reject(new Error(t('comfyErrImgDims')));
                        return;
                    }
                    const aspectRatio = img.width / img.height;
                    const initialWidth = 250;
                    const initialHeight = initialWidth / aspectRatio;

                    if (window.globalImageCache) {
                        window.globalImageCache[imageId] = imgSrc;
                        if (typeof window.markMediaCacheDirty === 'function') window.markMediaCacheDirty('image');
                    }

                    const newItem = {
                        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                        type: 'image',
                        imageId: imageId,
                        img: img,
                        x: targetPos.x,
                        y: targetPos.y,
                        width: initialWidth,
                        height: initialHeight,
                        originalWidth: initialWidth,
                        originalHeight: initialHeight,
                        rotation: 0,
                        isPinned: false,
                        opacity: 1,
                        scaleX: 1,
                        scaleY: 1,
                        genMeta: genMeta,
                        genSourceNodeId: node.id
                    };

                    const conn = {
                        id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                        type: 'connector',
                        sourceId: node.id,
                        sourcePort: 'out',
                        targetId: newItem.id,
                        targetPort: 'left',
                        color: window.accentColor || '#D4A359',
                        isAutoOutput: true
                    };

                    const switchedTab = targetProjectId != null && typeof window !== 'undefined' && window.activeProjectId !== targetProjectId;
                    if (switchedTab && Array.isArray(window.projects)) {
                        const targetProj = window.projects.find(p => p.id === targetProjectId);
                        if (targetProj?.data?.items) {
                            targetProj.data.items.push(newItem, conn);
                        }
                    } else if (typeof window.addItemToLayeredItems === 'function') {
                        window.addItemToLayeredItems(newItem);
                        window.addItemToLayeredItems(conn);
                    }

                    node.outputs = node.outputs || [];
                    node.outputs.push(newItem.id);

                    if (!switchedTab) {
                        if (typeof window.saveStateForUndo === 'function') {
                            setTimeout(window.saveStateForUndo, 200);
                        }
                        if (typeof window.requestUpdate === 'function') {
                            window.requestUpdate();
                        }
                    } else if (typeof window.scheduleAutoSave === 'function') {
                        window.scheduleAutoSave();
                    }
                    resolve(newItem);
                };
                img.src = imgSrc;
            };

            if (objUrl) {
                placeFromSrc(objUrl);
            } else {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error(t('comfyGenImageReadError')));
                reader.onload = (readEvent) => placeFromSrc(readEvent.target.result);
                reader.readAsDataURL(imageFile);
            }
        });
    }

    /**
     * Cancel currently running generation on a node
     */
    async cancelNode(node) {
        if (!node) return;
        node._runtime = node._runtime || {};
        if (node._runtime.abortController) {
            node._runtime.abortController.abort();
        }
        if (node._runtime.currentPromptId) {
            await this.client.deleteQueueItem(node._runtime.currentPromptId);
        }
        await this.client.interrupt();
        node._runtime.status = 'idle';
        node._runtime.statusText = t('comfyGenCancelled');
        node._runtime.progressPercent = 0;
        node._runtime.currentPromptId = null;
        this.syncSingleNodeDom(node);
        if (window.showToast) window.showToast(t('comfyGenCancelled'));
    }

    /**
     * Regenerates an output image using its original settings with a new random seed
     */
    async regenerateImage(imageItem) {
        if (!imageItem || imageItem.type !== 'image') return;

        // 1. Look for source genNode by id
        let sourceNode = null;
        if (imageItem.genSourceNodeId && Array.isArray(window.items)) {
            sourceNode = window.items.find(i => i && i.id === imageItem.genSourceNodeId && i.type === 'genNode');
        }

        // 2. Look for source genNode via connectors
        if (!sourceNode && Array.isArray(window.items)) {
            const conn = window.items.find(c =>
                c && c.type === 'connector' &&
                (c.targetId === imageItem.id || c.sourceId === imageItem.id) &&
                window.items.some(n => n && (n.id === c.sourceId || n.id === c.targetId) && n.type === 'genNode')
            );
            if (conn) {
                const nodeId = conn.targetId === imageItem.id ? conn.sourceId : conn.targetId;
                sourceNode = window.items.find(n => n && n.id === nodeId && n.type === 'genNode');
            }
        }

        // 3. If source node exists: randomize seed and re-execute
        if (sourceNode) {
            sourceNode.seedMode = 'random';
            sourceNode.seed = Math.floor(Math.random() * COMFY_SEED_MODULO);
            this.syncSingleNodeDom(sourceNode);
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
            await this.executeNode(sourceNode);
            return;
        }

        // 4. Fallback if node was removed: spawn a new genNode next to image
        const meta = imageItem.genMeta || {};
        const newNode = this.createGenNodeAtCenter({
            x: (imageItem.x || 0) - GEN_NODE_WIDTH - 120,
            y: imageItem.y || 0,
            prompt: meta.prompt || '',
            negativePrompt: meta.negativePrompt || '',
            seedMode: 'random'
        });
        if (typeof window.requestUpdate === 'function') window.requestUpdate();
        await this.executeNode(newNode);
    }

    /**
     * Synchronizes all on-canvas genNodes with DOM overlay elements
     */
    syncAllNodes() {
        if (!this.container) this.setupOverlayContainer();
        if (!Array.isArray(window.items)) return;

        const currentGenNodes = window.items.filter(i => i && i.type === 'genNode');
        const activeIds = new Set(currentGenNodes.map(n => String(n.id)));

        // Remove DOM elements of deleted nodes
        const existingEls = this.container.querySelectorAll('.comfy-gen-node-dom');
        for (const el of existingEls) {
            const nodeId = el.dataset.nodeId;
            if (!activeIds.has(String(nodeId))) {
                el.remove();
            }
        }

        // Mount/update visible nodes
        for (const node of currentGenNodes) {
            this.syncSingleNodeDom(node);
        }
    }

    syncSingleNodeDom(node) {
        if (!this.container) return;

        const readOnly = this.isReadOnly();
        const stringId = String(node.id);
        let el = document.getElementById(`gen-dom-${stringId}`);

        const zoom = (typeof window !== 'undefined' && window.cameraZoom) ? window.cameraZoom : (state.cameraZoom || 1);
        const nx = Number.isFinite(node.x) ? node.x : 0;
        const ny = Number.isFinite(node.y) ? node.y : 0;
        const screenPos = (typeof window !== 'undefined' && typeof window.worldToScreen === 'function')
            ? window.worldToScreen({ x: nx, y: ny })
            : null;

        if (screenPos) {
            const viewSize = (typeof window !== 'undefined' && typeof window.getCanvasViewSize === 'function')
                ? window.getCanvasViewSize()
                : { width: typeof window !== 'undefined' ? window.innerWidth : 1440, height: typeof window !== 'undefined' ? window.innerHeight : 900 };
            const w = ((Number.isFinite(node.width) && node.width > 0) ? node.width : GEN_NODE_WIDTH) * zoom;
            const h = ((Number.isFinite(node.height) && node.height > 0) ? node.height : GEN_NODE_DEFAULT_HEIGHT) * zoom;
            const offscreen = (
                isItemHidden(node) ||
                screenPos.x + w < -200 ||
                screenPos.y + h < -200 ||
                screenPos.x > (viewSize.width || 1440) + 200 ||
                screenPos.y > (viewSize.height || 900) + 200
            );
            if (offscreen) {
                if (el && el.style.display !== 'none') el.style.display = 'none';
                return;
            }
            if (el && el.style.display === 'none') el.style.display = '';
        } else if (isItemHidden(node)) {
            if (el && el.style.display !== 'none') el.style.display = 'none';
            return;
        }

        const userWfSig = this.getUserWorkflowEntries().map(e => `${e.id}:${e.title}`).join(',');
        const itemsLen = (typeof window !== 'undefined' && Array.isArray(window.items)) ? window.items.length : state.items.length;
        const fastSig = `${state._graphMutationSeq || 0}_${itemsLen}_${node.outputs?.length || 0}_${node.workflowId}_${node.seedMode}_${node.seed}_${readOnly}_${userWfSig}`;

        if (!el || el._lastFastConnSig !== fastSig) {
            const connected = this.getConnectedInputs(node);
            const connSignature = `${connected.refImages.length}_${connected.promptTexts.join('|')}_${connected.seeds.join('|')}_${node.outputs?.length || 0}_${node.workflowId}_${node.seedMode}_${node.seed}_${readOnly}_${userWfSig}`;
            if (!el) {
                el = document.createElement('div');
                el.id = `gen-dom-${stringId}`;
                el.className = 'comfy-gen-node-dom';
                el.dataset.nodeId = stringId;
                el.dataset.connSignature = connSignature;
                el._lastFastConnSig = fastSig;
                el.addEventListener('pointerdown', (e) => {
                    if (this.isReadOnly()) return;
                    const liveNode = this.getLiveNode(stringId);
                    if (!liveNode) return;
                    if (e.target.closest('input, textarea, select, button, .gen-btn-icon, .gen-port-square')) {
                        if (Array.isArray(window.selectedItems) && !window.selectedItems.includes(liveNode)) {
                            window.selectedItems = [liveNode];
                            if (typeof window.requestUpdate === 'function') window.requestUpdate();
                        }
                        return;
                    }
                    if (liveNode.isPinned) return;
                    if (typeof window.startMovingGenNode === 'function') {
                        e.preventDefault();
                        e.stopPropagation();
                        window.startMovingGenNode(liveNode, e);
                    }
                });
                this.container.appendChild(el);
                this.renderNodeDomContent(el, node);
            } else {
                el._lastFastConnSig = fastSig;
                if (el.dataset.connSignature !== connSignature) {
                    const isEditing = document.activeElement && el.contains(document.activeElement) &&
                        ['input', 'textarea', 'select'].includes(document.activeElement.tagName.toLowerCase());
                    if (!isEditing) {
                        el.dataset.connSignature = connSignature;
                        this.renderNodeDomContent(el, node);
                    }
                }
            }
        }

        // Update position according to worldToScreen and cameraZoom using GPU transform
        if (screenPos) {
            const tStr = `translate3d(${screenPos.x}px, ${screenPos.y}px, 0) scale(${zoom})`;
            if (el._lastTransform !== tStr) {
                el._lastTransform = tStr;
                el.style.transform = tStr;
            }
            if (el.style.left) el.style.left = '';
            if (el.style.top) el.style.top = '';
            const opVal = zoom < 0.25 ? '0' : '1';
            if (el.style.opacity !== opVal) el.style.opacity = opVal;
            const peVal = zoom < 0.25 ? 'none' : '';
            if (el.style.pointerEvents !== peVal) el.style.pointerEvents = peVal;
        }

        // Keep DOM selection styling in sync with Moodinfinite selection
        const selectedArr = (typeof window !== 'undefined' && Array.isArray(window.selectedItems))
            ? window.selectedItems
            : state.selectedItems;
        el.classList.toggle('selected', !!(selectedArr && selectedArr.includes(node)));
        el.classList.toggle('is-readonly', readOnly);

        // Update runtime status texts/bars/error banner
        this.updateNodeStatusInDom(el, node);
    }

    populateWorkflowSelect(selectEl, currentWorkflowId) {
        if (!selectEl) return;
        selectEl.replaceChildren();

        const builtIns = [
            { id: 'moss-image-t2i', label: 'MOSS-Image (Generate)' },
            { id: 'qwen-image-2.1-edit', label: 'Qwen Image 2.1 Edit' },
            { id: 'qwen-image-2.1-remove-bg', label: 'Qwen Remove Background' },
        ];
        const validIds = new Set();

        for (const wf of builtIns) {
            const opt = document.createElement('option');
            opt.value = wf.id;
            opt.textContent = wf.label;
            selectEl.appendChild(opt);
            validIds.add(wf.id);
        }

        const userEntries = this.getUserWorkflowEntries();
        if (userEntries.length > 0) {
            const group = document.createElement('optgroup');
            group.label = 'Custom Workflows';
            for (const entry of userEntries) {
                const opt = document.createElement('option');
                opt.value = entry.id;
                opt.textContent = entry.title;
                group.appendChild(opt);
                validIds.add(entry.id);
            }
            selectEl.appendChild(group);
        }

        selectEl.value = validIds.has(currentWorkflowId) ? currentWorkflowId : 'moss-image-t2i';
    }

    renderNodeDomContent(el, node) {
        delete node._cachedPortOffsets;
        el._lastStatusSig = '';
        const readOnly = this.isReadOnly();
        const connected = this.getConnectedInputs(node);
        const userWfSig = this.getUserWorkflowEntries().map(e => `${e.id}:${e.title}`).join(',');
        const connSignature = `${connected.refImages.length}_${connected.promptTexts.join('|')}_${connected.seeds.join('|')}_${node.outputs?.length || 0}_${node.workflowId}_${node.seedMode}_${node.seed}_${readOnly}_${userWfSig}`;
        el.dataset.connSignature = connSignature;
        const hasInputImages = connected.refImages.length > 0;
        const hasPromptConnected = connected.promptTexts.length > 0;
        const hasSeedConnected = connected.seeds.length > 0;

        const { hasRef, hasPrompt } = this.getWorkflowCapabilities(node.workflowId);

        el.innerHTML = `
            <!-- Output Square Port (right edge, vertically centered) -->
            <div class="gen-port-square gen-port-out ${node.outputs?.length ? 'connected' : ''}" title="${escapeHtml(t('comfyPortOutTitle'))}"></div>

            <div class="gen-node-header" title="${escapeHtml(t('comfyDragMoveTitle'))}">
                <div class="gen-node-title-group">
                    <iconify-icon icon="lucide:sparkles" width="16" height="16" class="gen-sparkle"></iconify-icon>
                    <span class="gen-node-title">${escapeHtml(t('comfyNodeTitle'))}</span>
                </div>
                <div class="gen-node-tools">
                    <button type="button" class="gen-btn-icon gen-settings-btn" title="${escapeHtml(t('configureComfy'))}" aria-label="${escapeHtml(t('configureComfy'))}">
                        <iconify-icon icon="lucide:settings" width="15" height="15"></iconify-icon>
                    </button>
                    <button type="button" class="gen-btn-icon gen-delete-btn" title="${escapeHtml(t('comfyDeleteNode'))}" aria-label="${escapeHtml(t('comfyDeleteNode'))}">
                        <iconify-icon icon="lucide:trash-2" width="15" height="15"></iconify-icon>
                    </button>
                </div>
            </div>

            <div class="gen-node-row" style="display: flex; align-items: center; gap: 6px;">
                <select class="gen-workflow-select" style="flex: 1; min-width: 0;" aria-label="Workflow"></select>
                <button type="button" class="gen-btn-icon gen-import-wf-btn" title="${escapeHtml(t('comfyImportApiJson'))}" aria-label="${escapeHtml(t('comfyImportApiJson'))}">
                    <iconify-icon icon="lucide:upload" width="14" height="14" aria-hidden="true"></iconify-icon>
                </button>
            </div>

            <!-- References slot (shown when workflow supports reference image) -->
            <div class="gen-node-refs-section" style="${hasRef ? '' : 'display:none;'}">
                <div class="gen-port-square gen-port-ref ${hasInputImages ? 'connected' : ''}" title="${escapeHtml(t('comfyPortRefTitle'))}"></div>
                <div class="gen-section-label">${escapeHtml(t('comfyConnectedRef'))}</div>
                <div class="gen-refs-row">
                    ${hasInputImages ? `
                        <div class="gen-ref-thumb-wrap">
                            <img src="${escapeHtml(connected.refImages[0].img?.src || '')}" class="gen-ref-thumb" alt="Ref">
                            <span class="gen-ref-name">${escapeHtml(connected.refImages[0].caption || t('layerDefaultImage'))}</span>
                        </div>
                    ` : `
                        <div class="gen-ref-placeholder">
                            <iconify-icon icon="lucide:arrow-left" width="14" height="14"></iconify-icon>
                            <span>${escapeHtml(t('comfyConnectImgLeft'))}</span>
                        </div>
                    `}
                </div>
            </div>

            <!-- Prompt -->
            <div class="gen-node-prompt-wrap" style="${hasPrompt ? '' : 'display:none;'}">
                <div class="gen-port-square gen-port-prompt ${hasPromptConnected ? 'connected' : 'can-add'}" data-port-action="add-prompt" title="${escapeHtml(t(hasPromptConnected ? 'comfyPortPromptTitle' : 'comfyAddPromptNote'))}">
                    ${!hasPromptConnected ? '<span class="gen-port-plus">+</span>' : ''}
                </div>
                <textarea class="gen-node-prompt" rows="2"></textarea>
                <textarea class="gen-node-negative" rows="1" placeholder="${escapeHtml(t('negativePromptPlaceholder'))}" aria-label="${escapeHtml(t('negativePrompt'))}"></textarea>
                ${hasPromptConnected ? `<div class="gen-connected-hint">${escapeHtml(t('comfyConnectedPromptHint'))}</div>` : ''}
            </div>

            <!-- Controls row: Size & Batch Stepper -->
            <div class="gen-node-controls-row">
                <select class="gen-node-size-select">
                    <option value="1024x1024" ${node.size === '1024x1024' ? 'selected' : ''}>1:1 (1024×1024)</option>
                    <option value="896x1152" ${node.size === '896x1152' ? 'selected' : ''}>3:4 (896×1152)</option>
                    <option value="1152x896" ${node.size === '1152x896' ? 'selected' : ''}>4:3 (1152×896)</option>
                    <option value="768x1344" ${node.size === '768x1344' ? 'selected' : ''}>9:16 (768×1344)</option>
                    <option value="1344x768" ${node.size === '1344x768' ? 'selected' : ''}>16:9 (1344×768)</option>
                    ${node.size && !GEN_NODE_PRESET_SIZES.has(node.size) && /^\d+x\d+$/.test(node.size)
                        ? `<option value="${escapeHtml(node.size)}" selected>${escapeHtml(node.size)}</option>`
                        : ''}
                </select>

                <div class="gen-batch-wrap" title="${escapeHtml(t('comfyBatchCount'))}">
                    <label>Batch:</label>
                    <input type="number" class="gen-batch-input" min="1" step="1" value="${escapeHtml(node.batchCount || 1)}">
                </div>
            </div>

            <!-- Seed & Advance Details -->
            <div class="gen-node-seed-row">
                <div class="gen-port-square gen-port-seed ${hasSeedConnected ? 'connected' : 'can-add'}" data-port-action="add-seed" title="${escapeHtml(t(hasSeedConnected ? 'comfyPortSeedTitle' : 'comfyAddSeedNote'))}">
                    ${!hasSeedConnected ? '<span class="gen-port-plus">+</span>' : ''}
                </div>
                <input type="number" class="gen-seed-input" placeholder="${escapeHtml(hasSeedConnected ? t('comfyConnectedSeed', { seed: connected.seeds[0] }) : t('comfySeedRandom'))}" value="${node.seedMode === 'fixed' ? escapeHtml(node.seed) : ''}">
                <button type="button" class="gen-btn-icon gen-seed-lock-btn ${node.seedMode === 'fixed' ? 'active' : ''}" title="${escapeHtml(t(node.seedMode === 'fixed' ? 'comfyLockedSeed' : 'comfyLockSeed'))}">
                    <iconify-icon icon="${node.seedMode === 'fixed' ? 'lucide:lock' : 'lucide:unlock'}" width="15" height="15"></iconify-icon>
                </button>
            </div>

            <!-- Progress bar container -->
            <div class="gen-node-progress-wrap" style="display: none;">
                <div class="gen-progress-bar-bg">
                    <div class="gen-progress-bar-fill" style="width: 0%;"></div>
                </div>
                <div class="gen-progress-text">${escapeHtml(t('comfyStarting'))}</div>
            </div>

            <!-- Dedicated error / offline banner outside progress container -->
            <div class="gen-node-error-banner" role="alert" hidden></div>

            <!-- Footer Action Button -->
            <div class="gen-node-footer">
                <button type="button" class="gen-cancel-btn" style="display: none;">
                    <iconify-icon icon="lucide:square" width="14" height="14"></iconify-icon>
                    ${escapeHtml(t('cancel'))}
                </button>
                <button type="button" class="gen-submit-btn" title="${escapeHtml(t('comfyGenerateImgTitle'))}">
                    <iconify-icon icon="lucide:sparkles" width="16" height="16"></iconify-icon>
                    <span class="gen-submit-text">${escapeHtml(t('comfyGenerateBtn'))}</span>
                </button>
            </div>
        `;

        const wfSelect = el.querySelector('.gen-workflow-select');
        this.populateWorkflowSelect(wfSelect, node.workflowId);

        const promptTextarea = el.querySelector('.gen-node-prompt');
        if (promptTextarea) {
            promptTextarea.value = node.prompt == null ? '' : String(node.prompt);
            promptTextarea.placeholder = hasPromptConnected
                ? `Connected: "${String(connected.promptTexts[0] ?? '').slice(0, 32)}..."`
                : 'Describe what you want to generate... (Ctrl+Enter to generate)';
        }
        const negTextarea = el.querySelector('.gen-node-negative');
        if (negTextarea) {
            negTextarea.value = node.negativePrompt == null ? '' : String(node.negativePrompt);
        }

        if (readOnly) {
            el.querySelectorAll('input, textarea').forEach(ctrl => { ctrl.readOnly = true; });
            el.querySelectorAll('select, button').forEach(ctrl => { ctrl.disabled = true; });
            el.querySelectorAll('.gen-port-square, .gen-node-tools, .gen-node-footer, .gen-import-wf-btn').forEach(nodeEl => { nodeEl.hidden = true; });
            this.updateNodeStatusInDom(el, node);
            return;
        }

        this.bindNodeDomEvents(el, node);
        this.updateNodeStatusInDom(el, node);
    }

    bindNodeDomEvents(el, node) {
        const stringId = String(node.id);
        const header = el.querySelector('.gen-node-header');

        // Drag handler resolving live node by ID so it stays valid after Undo/Redo
        const handleDragStart = (e) => {
            if (this.isReadOnly()) return;
            if (e.target.closest('input, textarea, select, button, .gen-btn-icon, .gen-port-square')) {
                return;
            }
            const live = this.getLiveNode(stringId);
            if (!live || live.isPinned) return;
            e.preventDefault();
            e.stopPropagation();
            if (typeof window.startMovingGenNode === 'function') {
                window.startMovingGenNode(live, e);
            }
        };

        header?.addEventListener('pointerdown', handleDragStart);

        // Prompt input and Ctrl+Enter shortcut
        const promptInput = el.querySelector('.gen-node-prompt');
        promptInput?.addEventListener('input', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            live.prompt = e.target.value;
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });
        promptInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                promptInput.blur();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const live = this.getLiveNode(stringId);
                if (live) this.executeNode(live);
            }
        });

        const negInput = el.querySelector('.gen-node-negative');
        negInput?.addEventListener('input', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            live.negativePrompt = e.target.value;
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });
        negInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                negInput.blur();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const live = this.getLiveNode(stringId);
                if (live) this.executeNode(live);
            }
        });

        // Workflow selection
        const wfSelect = el.querySelector('.gen-workflow-select');
        wfSelect?.addEventListener('change', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            live.workflowId = e.target.value;
            this.renderNodeDomContent(el, live);
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
            if (typeof window.requestUpdate === 'function') window.requestUpdate();
        });

        // Import API JSON workflow button
        const importWfBtn = el.querySelector('.gen-import-wf-btn');
        importWfBtn?.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
        });
        importWfBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.isReadOnly()) return;
            if (window.MoodComfy && typeof window.MoodComfy.triggerWorkflowImport === 'function') {
                window.MoodComfy.triggerWorkflowImport(stringId);
            } else if (typeof window.openComfySettings === 'function') {
                window.openComfySettings();
            }
        });

        // Size selection
        const sizeSelect = el.querySelector('.gen-node-size-select');
        sizeSelect?.addEventListener('change', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            live.size = e.target.value;
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });

        // Batch count stepper input
        const batchInput = el.querySelector('.gen-batch-input');
        batchInput?.addEventListener('input', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            const val = parseInt(e.target.value, 10);
            if (!isNaN(val) && val >= 1) {
                live.batchCount = val;
                if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
            }
        });
        batchInput?.addEventListener('change', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            let val = parseInt(e.target.value, 10);
            if (isNaN(val) || val < 1) val = 1;
            e.target.value = val;
            live.batchCount = val;
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });

        // Seed input
        const seedInput = el.querySelector('.gen-seed-input');
        seedInput?.addEventListener('change', (e) => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            const val = e.target.value.trim();
            if (val) {
                live.seed = normalizeComfySeed(parseInt(val, 10));
                live.seedMode = 'fixed';
            } else {
                live.seedMode = 'random';
            }
            this.renderNodeDomContent(el, live);
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });

        // Seed lock button
        const seedLockBtn = el.querySelector('.gen-seed-lock-btn');
        seedLockBtn?.addEventListener('click', () => {
            const live = this.getLiveNode(stringId);
            if (!live) return;
            live.seedMode = live.seedMode === 'fixed' ? 'random' : 'fixed';
            if (live.seedMode === 'fixed' && !live.seed) {
                live.seed = Math.floor(Math.random() * 1000000000);
            }
            this.renderNodeDomContent(el, live);
            if (typeof window.scheduleAutoSave === 'function') window.scheduleAutoSave();
        });

        // Settings gear button (stops pointerdown to prevent canvas drag, then calls openComfySettings)
        const settingsBtn = el.querySelector('.gen-settings-btn');
        settingsBtn?.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
        });
        settingsBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (typeof window.openComfySettings === 'function') {
                window.openComfySettings();
            } else if (window.MoodComfy && typeof window.MoodComfy.openSettingsDialog === 'function') {
                window.MoodComfy.openSettingsDialog();
            }
        });

        // Delete button
        const deleteBtn = el.querySelector('.gen-delete-btn');
        deleteBtn?.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
        });
        deleteBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.isReadOnly()) return;
            const live = this.getLiveNode(stringId);
            if (!live) return;
            if (live._runtime?.abortController) {
                live._runtime.abortController.abort();
            }
            if (typeof window.deleteItem === 'function') {
                window.deleteItem(live);
            } else {
                if (Array.isArray(window.items)) {
                    const removedIds = new Set([live.id]);
                    if (typeof window.rejoinConnectorsAround === 'function') window.rejoinConnectorsAround(removedIds);
                    window.items = window.items.filter(i => i && i.id !== live.id && !(i.type === 'connector' && (i.sourceId === live.id || i.targetId === live.id)));
                }
                if (Array.isArray(window.selectedItems)) {
                    window.selectedItems = window.selectedItems.filter(i => i && i.id !== live.id);
                }
                el.remove();
                if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();
                if (typeof window.requestUpdate === 'function') window.requestUpdate();
            }
        });

        // Submit action
        const submitBtn = el.querySelector('.gen-submit-btn');
        submitBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const live = this.getLiveNode(stringId);
            if (live) this.executeNode(live);
        });

        // Cancel action
        const cancelBtn = el.querySelector('.gen-cancel-btn');
        cancelBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const live = this.getLiveNode(stringId);
            if (live) this.cancelNode(live);
        });

        // Port "+" click to create connected text notes
        el.querySelectorAll('.gen-port-square.can-add').forEach(portEl => {
            portEl.addEventListener('pointerdown', (e) => {
                e.stopPropagation();
            });
            portEl.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const live = this.getLiveNode(stringId);
                if (!live) return;
                const action = portEl.dataset.portAction;
                if (action === 'add-prompt') {
                    this.createConnectedNoteForInput(live, 'prompt-in');
                } else if (action === 'add-seed') {
                    this.createConnectedNoteForInput(live, 'seed-in');
                }
            });
        });
    }

    createConnectedNoteForInput(node, portType) {
        if (this.isReadOnly() || !node) return;
        const domEl = document.getElementById(`gen-dom-${node.id}`);

        let targetY = node.y + (portType === 'prompt-in' ? 115 : 200);
        if (domEl) {
            const targetSection = portType === 'prompt-in'
                ? domEl.querySelector('.gen-node-prompt-wrap')
                : domEl.querySelector('.gen-node-seed-row');
            if (targetSection && targetSection.offsetParent !== null) {
                targetY = node.y + targetSection.offsetTop + targetSection.offsetHeight / 2;
            }
        }

        const isPrompt = portType === 'prompt-in';
        const noteW = isPrompt ? 200 : 160;
        const noteH = isPrompt ? 110 : 70;
        const noteX = node.x - noteW - 50;
        const noteY = targetY - noteH / 2;

        const textVal = isPrompt
            ? (node.prompt ? node.prompt : 'A creative scene with...')
            : String(node.seedMode === 'fixed' && node.seed ? node.seed : Math.floor(Math.random() * 1000000000));
        const titleVal = isPrompt ? 'PROMPT' : 'Seed';

        const textItem = {
            id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            type: 'text',
            text: textVal,
            title: titleVal,
            x: Math.round(noteX / 50) * 50,
            y: Math.round(noteY / 50) * 50,
            width: noteW,
            height: noteH,
            fontSize: 16,
            rotation: 0,
            isPinned: false,
            opacity: 1,
            fontFamily: 'Nunito',
            color: window.accentColor || '#D4A359',
            scaleX: 1,
            scaleY: 1
        };

        const conn = {
            id: 'group_' + (Date.now() + 1) + '_' + Math.random().toString(36).substr(2, 5),
            type: 'connector',
            sourceId: textItem.id,
            sourcePort: 'right',
            targetId: node.id,
            targetPort: portType,
            color: window.accentColor || '#D4A359'
        };

        if (typeof window.addItemToLayeredItems === 'function') {
            window.addItemToLayeredItems(textItem);
            window.addItemToLayeredItems(conn);
        } else if (Array.isArray(window.items)) {
            window.items.push(textItem);
            window.items.push(conn);
        }
        if (typeof window.saveStateForUndo === 'function') window.saveStateForUndo();

        if (typeof window.requestUpdate === 'function') window.requestUpdate();
        if (domEl) this.renderNodeDomContent(domEl, node);
        this.syncSingleNodeDom(node);
        if (window.showToast) {
            window.showToast(`Created connected ${titleVal.toLowerCase()} note`);
        }
    }

    updateNodeStatusInDom(el, node) {
        const runtime = node._runtime || {};
        const statusSig = `${runtime.status || ''}|${runtime.progressPercent || 0}|${runtime.statusText || ''}`;
        if (el._lastStatusSig === statusSig) return;
        el._lastStatusSig = statusSig;

        const progressWrap = el.querySelector('.gen-node-progress-wrap');
        const progressBarFill = el.querySelector('.gen-progress-bar-fill');
        const progressText = el.querySelector('.gen-progress-text');
        const errorBanner = el.querySelector('.gen-node-error-banner');
        const submitBtn = el.querySelector('.gen-submit-btn');
        const submitText = el.querySelector('.gen-submit-text');
        const cancelBtn = el.querySelector('.gen-cancel-btn');

        const isRunning = runtime.status === 'queued' || runtime.status === 'running';
        const isError = runtime.status === 'error';
        const isOffline = runtime.status === 'offline';

        if (progressWrap) progressWrap.style.display = isRunning ? 'block' : 'none';
        if (cancelBtn) cancelBtn.style.display = isRunning ? 'inline-flex' : 'none';
        if (submitBtn) submitBtn.disabled = isRunning;

        if (progressBarFill) {
            progressBarFill.style.width = `${runtime.progressPercent || 0}%`;
        }
        if (progressText) {
            progressText.textContent = runtime.statusText || '';
        }

        if (errorBanner) {
            if (isError || isOffline) {
                errorBanner.textContent = runtime.statusText || (isOffline ? 'ComfyUI offline or disconnected' : 'Generation error');
                errorBanner.hidden = false;
                errorBanner.style.display = 'block';
                errorBanner.style.padding = '8px 10px';
                errorBanner.style.fontSize = '0.78rem';
                errorBanner.style.lineHeight = '1.35';
                errorBanner.style.color = '#FFD6D6';
                errorBanner.style.background = isOffline ? 'rgba(212, 163, 89, 0.16)' : 'rgba(220, 68, 68, 0.18)';
                errorBanner.style.border = isOffline ? '1px solid #D4A359' : '1px solid #E06C75';
                errorBanner.style.wordBreak = 'break-word';
                errorBanner.classList.toggle('is-offline', isOffline);
                errorBanner.classList.toggle('is-error', isError);
            } else {
                errorBanner.textContent = '';
                errorBanner.hidden = true;
                errorBanner.style.display = 'none';
                errorBanner.classList.remove('is-offline', 'is-error');
            }
        }

        if (isOffline) {
            if (submitText) submitText.textContent = 'Retry (ComfyUI offline)';
            if (submitBtn) submitBtn.classList.add('gen-btn-offline');
        } else {
            if (submitText) submitText.textContent = isRunning ? 'Generating...' : 'Generate';
            if (submitBtn) submitBtn.classList.remove('gen-btn-offline');
        }

        if (typeof window !== 'undefined' && typeof window.updateToolbarPosition === 'function') {
            window.updateToolbarPosition();
        }
    }

    /**
     * Canvas 2D fallback renderer (for PNG export and low zoom levels)
     */
    drawGenNodeOnCanvas(ctx, node) {
        if (!ctx || !node) return;
        const w = (Number.isFinite(node.width) && node.width > 0) ? node.width : GEN_NODE_WIDTH;
        const h = (Number.isFinite(node.height) && node.height > 0) ? node.height : GEN_NODE_DEFAULT_HEIGHT;
        const nx = Number.isFinite(node.x) ? node.x : 0;
        const ny = Number.isFinite(node.y) ? node.y : 0;
        const caps = this.getWorkflowCapabilities(node.workflowId);

        ctx.save();
        try {
            ctx.translate(nx, ny);

            // Card body (square corners)
            ctx.fillStyle = '#24201B';
            ctx.strokeStyle = window.selectedItems?.includes(node) ? (window.accentColor || '#D4A359') : '#7A6E60';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.rect(0, 0, w, h);
            ctx.fill();
            ctx.stroke();

            // Header bar
            ctx.fillStyle = '#1E1B17';
            ctx.beginPath();
            ctx.rect(0, 0, w, 44);
            ctx.fill();

            // Title
            ctx.fillStyle = '#F4F1EA';
            ctx.font = 'bold 14px "Outfit", sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText('✨ Image Generator', 14, 22);

            // Workflow chip
            ctx.fillStyle = '#121110';
            ctx.beginPath();
            ctx.rect(14, 54, w - 28, 28);
            ctx.fill();

            ctx.fillStyle = '#B8AFA0';
            ctx.font = '12px "Plus Jakarta Sans", sans-serif';
            ctx.fillText(String(caps.title || node.workflowId || 'MOSS-Image').slice(0, 42), 24, 68);

            // Prompt box
            ctx.fillStyle = '#121110';
            ctx.beginPath();
            ctx.rect(14, 92, w - 28, 60);
            ctx.fill();

            ctx.fillStyle = '#F4F1EA';
            ctx.font = '12px "Plus Jakarta Sans", sans-serif';
            const rawPrompt = (node.prompt != null && String(node.prompt) !== '') ? String(node.prompt) : t('comfyNoPrompt');
            const promptSnippet = rawPrompt.slice(0, 60);
            ctx.fillText(promptSnippet, 22, 112);

            // Ports visualization (square handles matching DOM indicators)
            ctx.fillStyle = window.accentColor || '#D4A359';
            const { hasRef, hasPrompt } = caps;

            if (hasRef) ctx.fillRect(-5, 105, 10, 10);
            if (hasPrompt) ctx.fillRect(-5, hasRef ? 190 : 115, 10, 10);
            ctx.fillRect(-5, hasRef ? (hasPrompt ? 280 : 190) : (hasPrompt ? 195 : 120), 10, 10);
            ctx.fillRect(w - 5, h / 2 - 5, 10, 10);
        } finally {
            ctx.restore();
        }
    }

    _resolvePromptBridgeImageId(imageId, imageSrc) {
        const winCache = (typeof window !== 'undefined' && window.globalImageCache && typeof window.globalImageCache === 'object')
            ? window.globalImageCache
            : null;
        const hasCached = (key) => Boolean(
            key
            && (
                (state.globalImageCache && Object.prototype.hasOwnProperty.call(state.globalImageCache, key) && state.globalImageCache[key])
                || (winCache && Object.prototype.hasOwnProperty.call(winCache, key) && winCache[key])
            )
        );
        const syncCaches = (key, dataUrl) => {
            if (!key || !dataUrl) return;
            if (state.globalImageCache && !Object.prototype.hasOwnProperty.call(state.globalImageCache, key)) {
                state.globalImageCache[key] = dataUrl;
            }
            if (winCache && winCache !== state.globalImageCache && !Object.prototype.hasOwnProperty.call(winCache, key)) {
                winCache[key] = dataUrl;
            }
        };

        if (typeof imageId === 'string' && imageId.trim()) {
            const cleanId = imageId.trim();
            if (hasCached(cleanId)) {
                const cachedVal = (state.globalImageCache && state.globalImageCache[cleanId]) || winCache?.[cleanId];
                syncCaches(cleanId, cachedVal);
                return cleanId;
            }
            if (_isSafeInlineImageDataUrl(cleanId)) {
                const cachedId = ensureImageInCache(cleanId);
                syncCaches(cachedId, state.globalImageCache[cachedId]);
                return cachedId;
            }
        }

        if (typeof imageSrc === 'string' && imageSrc.trim()) {
            const cleanSrc = imageSrc.trim();
            if (hasCached(cleanSrc)) {
                const cachedVal = (state.globalImageCache && state.globalImageCache[cleanSrc]) || winCache?.[cleanSrc];
                syncCaches(cleanSrc, cachedVal);
                return cleanSrc;
            }
            if (_isSafeInlineImageDataUrl(cleanSrc)) {
                const cachedId = ensureImageInCache(cleanSrc);
                syncCaches(cachedId, state.globalImageCache[cachedId]);
                return cachedId;
            }
        }

        return null;
    }

    sendPromptToGenNode({ title, prompt, negativePrompt, params, imageId, imageSrc } = {}) {
        if (this.isReadOnly() || isShareReadOnly()) {
            return { ok: false, reason: 'readonly' };
        }

        const projectsList = (typeof window !== 'undefined' && Array.isArray(window.projects) && window.projects.length > 0)
            ? window.projects
            : (Array.isArray(state.projects) ? state.projects : []);
        const activeId = (typeof window !== 'undefined' && window.activeProjectId != null)
            ? window.activeProjectId
            : state.activeProjectId;
        const activeProj = projectsList.find((p) => p && (p.id === activeId || String(p.id) === String(activeId)));
        if (!activeProj || activeProj.type !== 'moodinfinite') {
            return { ok: false, reason: 'not-moodinfinite' };
        }

        const itemsList = (typeof window !== 'undefined' && Array.isArray(window.items))
            ? window.items
            : (Array.isArray(state.items) ? state.items : []);
        const selectedList = (typeof window !== 'undefined' && Array.isArray(window.selectedItems))
            ? window.selectedItems
            : (Array.isArray(state.selectedItems) ? state.selectedItems : []);

        const selectedGenNode = selectedList.find((it) => it && it.type === 'genNode') || null;
        const liveSelected = selectedGenNode ? this.getLiveNode(selectedGenNode) : null;
        const wasSelected = Boolean(
            liveSelected
            && liveSelected.type === 'genNode'
            && (itemsList.length === 0 || itemsList.includes(liveSelected))
        );

        const promptText = prompt == null ? '' : String(prompt);
        const negativeText = negativePrompt == null ? '' : String(negativePrompt);
        const mappedSize = mapAspectRatioToGenSize(params?.aspectRatio);
        const parsedSeed = parseNonNegativeIntSeed(params?.seed);
        const resolvedImageId = this._resolvePromptBridgeImageId(imageId, imageSrc);
        const hasImage = Boolean(resolvedImageId);

        let targetNode = null;

        if (wasSelected) {
            targetNode = liveSelected;
            targetNode.prompt = promptText;
            targetNode.negativePrompt = negativeText;
            if (mappedSize) {
                targetNode.size = mappedSize;
            }
            if (parsedSeed !== null) {
                targetNode.seed = parsedSeed;
                targetNode.seedMode = 'fixed';
            }
            if (hasImage) {
                const ports = (typeof window !== 'undefined' && typeof window.getItemPorts === 'function')
                    ? window.getItemPorts(targetNode)
                    : [];
                const caps = this.getWorkflowCapabilities(targetNode.workflowId);
                const hasRefPort = Array.isArray(ports) && ports.some((p) => p && p.side === 'ref-in');
                if (!hasRefPort && !caps.hasRef) {
                    targetNode.workflowId = 'qwen-image-2.1-edit';
                }
            }
        } else {
            const createOpts = {
                prompt: promptText,
                negativePrompt: negativeText,
            };
            if (hasImage) {
                createOpts.workflowId = 'qwen-image-2.1-edit';
            }
            if (mappedSize) {
                createOpts.size = mappedSize;
            }
            if (parsedSeed !== null) {
                createOpts.seed = parsedSeed;
                createOpts.seedMode = 'fixed';
            }
            targetNode = this.createGenNodeAtCenter(createOpts);
            if (!targetNode) {
                return { ok: false, reason: 'create-failed' };
            }
        }

        if (resolvedImageId) {
            const connected = this.getConnectedInputs(targetNode);
            if (!connected.refImages || connected.refImages.length === 0) {
                const accent = (typeof window !== 'undefined' && typeof window.accentColor === 'string' && window.accentColor)
                    ? window.accentColor
                    : (state.accentColor || '#D4A359');
                const imgItem = {
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                    type: 'image',
                    imageId: resolvedImageId,
                    img: null,
                    caption: (typeof title === 'string' && title.trim()) ? title.trim() : '',
                    x: (Number.isFinite(targetNode.x) ? targetNode.x : 0) - 320,
                    y: Number.isFinite(targetNode.y) ? targetNode.y : 0,
                    width: 240,
                    height: 240,
                    originalWidth: 240,
                    originalHeight: 240,
                    rotation: 0,
                    isPinned: false,
                    opacity: 1,
                    scaleX: 1,
                    scaleY: 1,
                };
                if (typeof window !== 'undefined' && typeof window.restoreImages === 'function') {
                    window.restoreImages([imgItem]);
                } else if (typeof Image !== 'undefined') {
                    restoreImages([imgItem]);
                }
                const conn = {
                    id: 'group_' + (Date.now() + 1) + '_' + Math.random().toString(36).slice(2, 7),
                    type: 'connector',
                    sourceId: imgItem.id,
                    sourcePort: 'right',
                    targetId: targetNode.id,
                    targetPort: 'ref-in',
                    color: accent,
                };
                if (typeof window !== 'undefined' && typeof window.addItemToLayeredItems === 'function') {
                    window.addItemToLayeredItems(imgItem);
                    window.addItemToLayeredItems(conn);
                } else if (typeof window !== 'undefined' && Array.isArray(window.items)) {
                    window.items.push(imgItem, conn);
                } else if (Array.isArray(state.items)) {
                    state.items.push(imgItem, conn);
                }
            }
        }

        if (typeof document !== 'undefined') {
            if (!this.container) this.setupOverlayContainer();
            const domEl = document.getElementById(`gen-dom-${String(targetNode.id)}`);
            if (domEl) {
                this.renderNodeDomContent(domEl, targetNode);
            }
            this.syncSingleNodeDom(targetNode);
        }

        if (typeof window !== 'undefined' && typeof window.saveStateForUndo === 'function') {
            window.saveStateForUndo();
        }
        if (typeof window !== 'undefined' && typeof window.scheduleAutoSave === 'function') {
            window.scheduleAutoSave();
        } else {
            scheduleAutoSave();
        }
        if (typeof window !== 'undefined' && typeof window.requestUpdate === 'function') {
            window.requestUpdate();
        }

        return { ok: true, mode: wasSelected ? 'updated' : 'created', nodeId: targetNode.id };
    }
}

// Global helper attachment
if (typeof window !== 'undefined') {
    window.ComfyGenNodeManager = new ComfyGenNodeManager();
}
