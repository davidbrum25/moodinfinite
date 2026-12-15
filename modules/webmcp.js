import { state, isShareReadOnly } from './state.js';
import { addItemToLayeredItems, normalizeTextNoteDimensions, requestUpdate, screenToWorld, updateLeftBarState } from './canvas-core.js';
import { syncTextListProperty, updateSelectionToolbar, updateTextListDimensions } from './canvas-interact.js';
import { saveStateForUndo } from './history.js';
import { scheduleAutoSave } from './storage.js';

let _controller = null;
let _registered = [];

function getMC() {
  if (typeof document !== 'undefined' && document.modelContext?.registerTool) return document.modelContext;
  if (typeof navigator !== 'undefined' && navigator.modelContext?.registerTool) return navigator.modelContext;
  return null;
}

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const activeProj = () => state.projects.find((p) => p && String(p.id) === String(state.activeProjectId)) || null;

function centerPos(dx = 0, dy = 0) {
  const cv = document.getElementById('moodboard-canvas');
  const w = (cv && (cv.width || cv.clientWidth)) || window.innerWidth || 1280;
  const h = (cv && (cv.height || cv.clientHeight)) || window.innerHeight || 800;
  const c = screenToWorld({ x: w / 2, y: h / 2 });
  return { x: Math.round(c.x + (Number(dx) || 0)), y: Math.round(c.y + (Number(dy) || 0)) };
}

function buildTools() {
  return [
    {
      name: 'get_workspace_summary',
      description: 'Returns the active Moodinfinite board name, type, items summary, and open tabs.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const active = activeProj();
        const tabs = (state.projects || []).map((p) => ({ id: String(p.id), name: p.name || 'Untitled', type: p.type, active: Boolean(active && String(p.id) === String(active.id)) }));
        const items = active?.type === 'moodinfinite'
          ? (state.items || []).slice(0, 50).map((it) => ({ id: it.id, type: it.type, title: it.title || '', text: (it.text || '').slice(0, 140), colors: it.colors || undefined }))
          : [];
        return ok({ activeTab: active ? { id: String(active.id), name: active.name, type: active.type, itemCount: (state.items || []).length } : null, tabs, items });
      },
    },
    {
      name: 'add_canvas_note',
      description: 'Adds a live Markdown Post-it note to the active Moodinfinite canvas. Supports Undo (Ctrl+Z).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Optional note heading.' },
          text: { type: 'string', description: 'Note body (Markdown supported).' },
          color: { type: 'string', description: 'Optional HEX color (e.g. #D4A359).' },
          offsetX: { type: 'number', description: 'Optional horizontal px offset from center.' },
          offsetY: { type: 'number', description: 'Optional vertical px offset from center.' },
        },
        required: ['text'],
      },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return ok({ ok: false, error: 'Read-only mode' });
        if (activeProj()?.type !== 'moodinfinite') return ok({ ok: false, error: 'Active tab is not a canvas board' });
        const pos = centerPos(input.offsetX, input.offsetY);
        const color = /^#[0-9a-fA-F]{3,8}$/.test(String(input.color || '').trim()) ? input.color.trim() : (state.accentColor || '#D4A359');
        const item = { id: 'webmcp_note_' + Date.now(), type: 'text', title: String(input.title || '').trim(), text: String(input.text || '').trim() || 'Note', x: pos.x - 130, y: pos.y - 90, width: 260, height: 180, fontSize: 16, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', color, scaleX: 1, scaleY: 1 };
        normalizeTextNoteDimensions(item, { preserveLargerHeight: false, padding: 50 });
        addItemToLayeredItems(item);
        state.selectedItems = [item];
        updateSelectionToolbar();
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
        scheduleAutoSave();
        return ok({ ok: true, itemId: item.id });
      },
    },
    {
      name: 'add_canvas_checklist',
      description: 'Adds an interactive Text List checklist card live on the active Moodinfinite canvas.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Checklist title.' },
          items: { type: 'array', items: { type: 'string' }, description: 'Checklist task strings.' },
        },
        required: ['items'],
      },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return ok({ ok: false, error: 'Read-only mode' });
        if (activeProj()?.type !== 'moodinfinite') return ok({ ok: false, error: 'Active tab is not a canvas board' });
        const rows = (Array.isArray(input.items) ? input.items : []).map((s) => String(s || '').trim()).filter(Boolean).map((text) => ({ text, completed: false }));
        if (!rows.length) return ok({ ok: false, error: 'Empty items list' });
        const pos = centerPos(280, 0);
        const list = { id: 'webmcp_list_' + Date.now(), type: 'textList', title: String(input.title || '').trim(), items: rows, text: rows.map((r) => r.text).join('\n'), x: pos.x - 140, y: pos.y - 80, width: 0, height: 0, fontSize: 18, rotation: 0, isPinned: false, opacity: 1, fontFamily: 'Nunito', textAlign: 'left', fontWeight: 'bold', fontStyle: 'normal', color: state.accentColor || '#D4A359', scaleX: 1, scaleY: 1 };
        syncTextListProperty(list);
        updateTextListDimensions(list);
        addItemToLayeredItems(list);
        state.selectedItems = [list];
        updateSelectionToolbar();
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
        scheduleAutoSave();
        return ok({ ok: true, itemId: list.id, count: rows.length });
      },
    },
    {
      name: 'add_moodtone_palette',
      description: 'Adds an interactive Moodtone color palette widget live on the active Moodinfinite canvas.',
      inputSchema: {
        type: 'object',
        properties: {
          baseColor: { type: 'string', description: 'Base HEX color (e.g. #D4A359).' },
          mode: { type: 'string', enum: ['monochromatic', 'analogous', 'complementary', 'triadic', 'tetradic', 'split', 'tints', 'shades'] },
        },
      },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return ok({ ok: false, error: 'Read-only mode' });
        if (activeProj()?.type !== 'moodinfinite') return ok({ ok: false, error: 'Active tab is not a canvas board' });
        if (!window.MoodtoneNode?.createAtCenter) return ok({ ok: false, error: 'MoodtoneNode unavailable' });
        const node = window.MoodtoneNode.createAtCenter({ baseColor: input.baseColor || '#D4A359', mode: input.mode || 'analogous' });
        scheduleAutoSave();
        return ok({ ok: true, itemId: node?.id, colors: node?.colors || [] });
      },
    },
  ];
}

export async function initMoodWebMCP() {
  const mc = getMC();
  if (!mc) return false;
  if (_controller) _controller.abort();
  _controller = new AbortController();
  _registered = [];
  for (const tool of buildTools()) {
    try { await mc.registerTool(tool, { signal: _controller.signal }); _registered.push(tool.name); }
    catch { try { await mc.registerTool(tool); _registered.push(tool.name); } catch (e) { console.warn('[MoodWebMCP]', tool.name, e); } }
  }
  window.MoodWebMCP = { registeredTools: _registered.slice(), reregister: initMoodWebMCP };
  console.info('[MoodWebMCP] Registered:', _registered);
  return true;
}

if (typeof window !== 'undefined') {
  if (window.__moodinfiniteBootReady) void initMoodWebMCP();
  else window.addEventListener('moodinfinite:ready', () => void initMoodWebMCP(), { once: true });
}
