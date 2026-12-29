import { state, isShareReadOnly } from './state.js';
import { addItemToLayeredItems, normalizeTextNoteDimensions, requestUpdate, screenToWorld, updateLeftBarState } from './canvas-core.js';
import { syncTextListProperty, updateSelectionToolbar, updateTextListDimensions } from './canvas-interact.js';
import { HistoryManager, saveStateForUndo, serializeBoardForHistory } from './history.js';
import { scheduleAutoSave } from './storage.js';
import { createStoryflowFrame } from './moodflow.js';

const MOODTONE_MODES = [
  'shades',
  'tones',
  'harmonies',
  'complementary',
  'split-complementary',
  'triadic',
  'tetradic',
  'monochromatic',
  'tints',
];

let _controller = null;
let _registered = [];
let _initSeq = 0;

function getMC() {
  if (typeof document !== 'undefined' && document.modelContext?.registerTool) return document.modelContext;
  if (typeof navigator !== 'undefined' && navigator.modelContext?.registerTool) return navigator.modelContext;
  return null;
}

const uid = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
const activeProj = () => (state.projects || []).find((p) => p && String(p.id) === String(state.activeProjectId)) || null;

function normalizeHex6(raw, fallback = '#D4A359') {
  const s = String(raw || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  return fallback;
}

function normalizeMoodtoneMode(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'analogous') return 'harmonies';
  if (s === 'split') return 'split-complementary';
  if (MOODTONE_MODES.includes(s)) return s;
  return 'harmonies';
}

function ensureCanvasUndoBaseline(proj) {
  if (proj && proj.id != null) {
    HistoryManager.ensureScope('board:' + String(proj.id), serializeBoardForHistory(proj));
  }
}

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
      description: 'Returns the active Moodinfinite board name, type, items/frames summary, and open tabs.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const active = activeProj();
        const tabs = (state.projects || []).map((p) => ({
          id: String(p.id),
          name: p.name || 'Untitled',
          type: p.type,
          active: Boolean(active && String(p.id) === String(active.id)),
        }));
        const items = active?.type === 'moodinfinite'
          ? (state.items || []).slice(0, 50).map((it) => ({
              id: it.id,
              type: it.type,
              title: it.title || '',
              text: (it.text || '').slice(0, 140),
              colors: it.colors || undefined,
              mode: it.mode || undefined,
            }))
          : [];
        const storyFrames = active?.type === 'storyflow' && Array.isArray(active.data?.frames)
          ? active.data.frames
          : [];
        const frames = storyFrames.slice(0, 50).map((fr) => ({
          id: fr?.id != null ? String(fr.id) : '',
          title: fr?.title || '',
          scene: fr?.meta?.scene || fr?.scene || '',
          description: (fr?.description || '').slice(0, 200),
          duration: fr?.meta?.duration || '3s',
          camera: fr?.meta?.camera || '',
          audio: fr?.meta?.audio || '',
          artist: fr?.meta?.artist || '',
          status: fr?.meta?.status || 'none',
        }));
        return {
          activeTab: active
            ? {
                id: String(active.id),
                name: active.name || 'Untitled',
                type: active.type,
                itemCount: active.type === 'moodinfinite' ? (state.items || []).length : 0,
                frameCount: active.type === 'storyflow' ? storyFrames.length : 0,
              }
            : null,
          tabs,
          items,
          frames,
        };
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
          color: { type: 'string', description: 'Optional 6-digit HEX color (e.g. #D4A359).' },
          offsetX: { type: 'number', description: 'Optional horizontal px offset from center.' },
          offsetY: { type: 'number', description: 'Optional vertical px offset from center.' },
        },
        required: ['text'],
      },
      annotations: { readOnlyHint: false },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return { ok: false, error: 'Read-only mode' };
        const active = activeProj();
        if (active?.type !== 'moodinfinite') return { ok: false, error: 'Active tab is not a canvas board' };
        const bodyText = String(input.text ?? '').trim();
        if (!bodyText) return { ok: false, error: 'Note text is required' };
        ensureCanvasUndoBaseline(active);
        const pos = centerPos(input.offsetX, input.offsetY);
        const color = normalizeHex6(input.color, normalizeHex6(state.accentColor, '#D4A359'));
        const item = {
          id: uid('webmcp_note'),
          type: 'text',
          title: String(input.title || '').trim(),
          text: bodyText,
          x: pos.x - 130,
          y: pos.y - 90,
          width: 260,
          height: 180,
          fontSize: 16,
          rotation: 0,
          isPinned: false,
          opacity: 1,
          fontFamily: 'Nunito',
          color,
          scaleX: 1,
          scaleY: 1,
        };
        normalizeTextNoteDimensions(item, { preserveLargerHeight: false, padding: 50 });
        addItemToLayeredItems(item);
        state.selectedItems = [item];
        updateSelectionToolbar();
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
        scheduleAutoSave();
        return { ok: true, itemId: item.id, title: item.title, color: item.color };
      },
    },
    {
      name: 'add_canvas_checklist',
      description: 'Adds an interactive Text List checklist card live on the active Moodinfinite canvas. Supports Undo (Ctrl+Z).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Optional checklist title.' },
          items: { type: 'array', items: { type: 'string' }, description: 'Checklist task strings.' },
          color: { type: 'string', description: 'Optional 6-digit HEX color (e.g. #D4A359).' },
          offsetX: { type: 'number', description: 'Optional horizontal px offset from center (defaults to 280).' },
          offsetY: { type: 'number', description: 'Optional vertical px offset from center.' },
        },
        required: ['items'],
      },
      annotations: { readOnlyHint: false },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return { ok: false, error: 'Read-only mode' };
        const active = activeProj();
        if (active?.type !== 'moodinfinite') return { ok: false, error: 'Active tab is not a canvas board' };
        const rows = (Array.isArray(input.items) ? input.items : [])
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .map((text) => ({ text, completed: false }));
        if (!rows.length) return { ok: false, error: 'Empty items list' };
        ensureCanvasUndoBaseline(active);
        const pos = centerPos(input.offsetX ?? 280, input.offsetY ?? 0);
        const color = normalizeHex6(input.color, normalizeHex6(state.accentColor, '#D4A359'));
        const list = {
          id: uid('webmcp_list'),
          type: 'textList',
          title: String(input.title || '').trim(),
          items: rows,
          text: rows.map((r) => r.text).join('\n'),
          x: pos.x - 140,
          y: pos.y - 80,
          width: 0,
          height: 0,
          fontSize: 18,
          rotation: 0,
          isPinned: false,
          opacity: 1,
          fontFamily: 'Nunito',
          textAlign: 'left',
          fontWeight: 'bold',
          fontStyle: 'normal',
          color,
          scaleX: 1,
          scaleY: 1,
        };
        syncTextListProperty(list);
        updateTextListDimensions(list);
        addItemToLayeredItems(list);
        state.selectedItems = [list];
        updateSelectionToolbar();
        updateLeftBarState();
        saveStateForUndo();
        requestUpdate();
        scheduleAutoSave();
        return { ok: true, itemId: list.id, title: list.title, count: rows.length };
      },
    },
    {
      name: 'add_moodtone_palette',
      description: 'Adds an interactive Moodtone color palette widget live on the active Moodinfinite canvas. Supports Undo (Ctrl+Z).',
      inputSchema: {
        type: 'object',
        properties: {
          baseColor: { type: 'string', description: 'Optional base 6-digit HEX color (e.g. #D4A359).' },
          mode: {
            type: 'string',
            enum: MOODTONE_MODES,
            description: 'Palette generation mode ("harmonies" = Analogous, "split-complementary" = Split-Comp).',
          },
          offsetX: { type: 'number', description: 'Optional horizontal px offset from center.' },
          offsetY: { type: 'number', description: 'Optional vertical px offset from center.' },
        },
      },
      annotations: { readOnlyHint: false },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return { ok: false, error: 'Read-only mode' };
        const active = activeProj();
        if (active?.type !== 'moodinfinite') return { ok: false, error: 'Active tab is not a canvas board' };
        if (typeof window.MoodtoneNodeManager?.createAtCenter !== 'function') {
          return { ok: false, error: 'MoodtoneNodeManager unavailable' };
        }
        ensureCanvasUndoBaseline(active);
        const baseColor = normalizeHex6(input.baseColor, normalizeHex6(state.accentColor, '#D4A359'));
        const mode = normalizeMoodtoneMode(input.mode);
        const hasOffsetX = input.offsetX != null && input.offsetX !== '' && Number.isFinite(Number(input.offsetX));
        const hasOffsetY = input.offsetY != null && input.offsetY !== '' && Number.isFinite(Number(input.offsetY));
        const posOpts = (hasOffsetX || hasOffsetY)
          ? (() => {
              const pos = centerPos(hasOffsetX ? Number(input.offsetX) : 0, hasOffsetY ? Number(input.offsetY) : 0);
              return { x: Math.round(pos.x - 330), y: Math.round(pos.y - 180) };
            })()
          : {};
        const node = window.MoodtoneNodeManager.createAtCenter({ baseColor, mode, ...posOpts });
        if (!node) return { ok: false, error: 'Failed to create Moodtone palette' };
        scheduleAutoSave();
        return { ok: true, itemId: node.id, baseColor: node.baseColor, mode: node.mode, colors: node.colors || [] };
      },
    },
    {
      name: 'add_moodflow_frame',
      description: 'Adds a live storyboard frame to a Moodflow (storyflow) board. Switches to an existing Moodflow tab or creates one if needed. Supports Undo (Ctrl+Z).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Frame title or shot heading.' },
          description: { type: 'string', description: 'Action, dialogue, or direction notes for the frame.' },
          scene: { type: 'string', description: 'Optional scene or act label (e.g. "Act 1").' },
          duration: { type: 'string', description: 'Optional shot duration in seconds (e.g. "3s" or "4.5").' },
          camera: { type: 'string', description: 'Optional camera framing or movement (e.g. "Static", "Pan Left", "Close Up", "Wide Shot", "Tracking").' },
          audio: { type: 'string', description: 'Optional audio, SFX, or voiceover notes.' },
          artist: { type: 'string', description: 'Optional assigned artist name.' },
          status: { type: 'string', enum: ['none', 'wip', 'approved'], description: 'Optional approval status.' },
          index: { type: 'integer', description: 'Optional 0-based insertion index; appends to the end if omitted.' },
          projectId: { type: 'string', description: 'Optional target Moodflow board ID.' },
        },
        required: ['title'],
      },
      annotations: { readOnlyHint: false },
      execute: async (input = {}) => {
        if (isShareReadOnly()) return { ok: false, error: 'Read-only mode' };
        const hasTitle = String(input.title ?? '').trim().length > 0;
        const hasDesc = String(input.description ?? '').trim().length > 0;
        if (!hasTitle && !hasDesc) return { ok: false, error: 'Frame title or description is required' };
        return createStoryflowFrame(input);
      },
    },
    {
      name: 'export_moodflow_board',
      description: 'Reads the active or selected Moodflow (storyflow) board metadata and ordered frame list (titles, scenes, durations, camera, audio, image presence).',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Optional Moodflow board ID. Defaults to the active Moodflow tab.' },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async (input = {}) => {
        const projects = Array.isArray(state.projects) ? state.projects : [];
        let board = null;
        if (input.projectId != null && String(input.projectId).trim()) {
          board = projects.find((p) => p && p.type === 'storyflow' && String(p.id) === String(input.projectId).trim()) || null;
        } else {
          const active = projects.find((p) => p && String(p.id) === String(state.activeProjectId));
          board = active?.type === 'storyflow' ? active : (projects.find((p) => p && p.type === 'storyflow') || null);
        }
        if (!board) return { ok: false, error: 'No Moodflow board found.' };
        const frames = Array.isArray(board.data?.frames) ? board.data.frames : [];
        return {
          ok: true,
          protocol: 'moodflow-connect/v1',
          board: {
            id: String(board.id),
            name: String(board.name || ''),
            groupId: board.groupId ? String(board.groupId) : '',
            frameCount: frames.length,
          },
          frames: frames.map((fr, idx) => ({
            index: idx,
            id: String(fr?.id || ''),
            title: String(fr?.title || ''),
            scene: String(fr?.scene || fr?.meta?.scene || ''),
            description: String(fr?.description || ''),
            duration: String(fr?.meta?.duration || ''),
            camera: String(fr?.meta?.camera || ''),
            audio: String(fr?.meta?.audio || ''),
            status: fr?.meta?.status || null,
            hasImage: Boolean(fr?.image),
            sketchCount: Array.isArray(fr?.sketch) ? fr.sketch.length : 0,
          })),
        };
      },
    },
  ];
}

export async function initMoodWebMCP() {
  const mc = getMC();
  if (!mc) return false;
  const seq = ++_initSeq;
  if (_controller) _controller.abort();
  const controller = new AbortController();
  _controller = controller;
  const registered = [];
  for (const tool of buildTools()) {
    if (seq !== _initSeq) return false;
    try {
      await mc.registerTool(tool, { signal: controller.signal });
      registered.push(tool.name);
    } catch {
      try {
        await mc.registerTool(tool);
        registered.push(tool.name);
      } catch (e) {
        console.warn('[MoodWebMCP]', tool.name, e);
      }
    }
  }
  if (seq !== _initSeq) return false;
  _registered = registered;
  window.MoodWebMCP = { registeredTools: _registered.slice(), reregister: initMoodWebMCP };
  console.info('[MoodWebMCP] Registered:', _registered);
  return true;
}

if (typeof window !== 'undefined') {
  if (window.__moodinfiniteBootReady) void initMoodWebMCP();
  else window.addEventListener('moodinfinite:ready', () => void initMoodWebMCP(), { once: true });
}
