// Layer 3 (Rank R31): Moodflow (Storyflow) Board Engine, Animatic, Fullscreen, Sketch, Exports & Undo/Redo
// Imports strictly <= R20 (color-utils, i18n, state, ui-modals, storage, history, projects). Zero canvas-* imports.

import { MOODFLOW_EXPORT_THEME, moodflowHexToRgb } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    _isSafeImageRenderSrc,
    ganttToday,
    ganttAddDays,
    ganttFormatDate,
} from './state.js';
import {
    openModal,
    showAndPositionMenu,
    showToast,
} from './ui-modals.js';
import {
    imageLazyObserver,
    handleImageFile,
    ensureImageInCache,
    saveToBrowser,
    scheduleAutoSave,
    markBoardDirty,
} from './storage.js';
import {
    HistoryManager,
    updateUndoRedoButtonState,
} from './history.js';
import {
    openAssetLibrary,
    fillWorkerSelect,
    getBoardsInGroup,
    createNewProject,
    switchTab,
} from './projects.js';

export function mapStoryToGanttStatus(status) {
    if (status === 'approved') return 'done';
    if (status === 'wip') return 'review';
    return '';
}

export function mapGanttToStoryStatus(status) {
    if (status === 'done') return 'approved';
    if (status === 'review') return 'wip';
    return null;
}

function _syncStoryFrameStatusToLinkedGantt(flowBoard, frame) {
    if (!flowBoard || !frame || state._syncingFlowGanttStatus) return;
    const flowId = String(flowBoard.id);
    const frameId = frame.id != null ? String(frame.id) : null;
    if (!frameId) return;
    const targetStatus = mapStoryToGanttStatus(frame.meta?.status);
    state._syncingFlowGanttStatus = true;
    try {
        const candidateBoards = [];
        if (flowBoard.data?.linkedGanttBoardId) {
            const linked = state.projects.find((p) => String(p.id) === String(flowBoard.data.linkedGanttBoardId) && p.type === 'moodgantt');
            if (linked) candidateBoards.push(linked);
        }
        if (flowBoard.groupId) {
            for (const b of getBoardsInGroup(flowBoard.groupId)) {
                if (b && b.type === 'moodgantt' && !candidateBoards.includes(b)) candidateBoards.push(b);
            }
        }
        for (const ganttBoard of candidateBoards) {
            const groups = ganttBoard.data?.groups;
            if (!Array.isArray(groups)) continue;
            let changed = false;
            for (const grp of groups) {
                for (const tsk of (grp.tasks || [])) {
                    if (String(tsk.sourceBoardId || '') === flowId && String(tsk.sourceFrameId || '') === frameId) {
                        if (tsk.status !== targetStatus) {
                            tsk.status = targetStatus;
                            if (targetStatus === 'done') tsk.progress = 100;
                            else if (targetStatus === 'review' && (Number(tsk.progress) || 0) === 0) tsk.progress = 50;
                            changed = true;
                        }
                    }
                }
            }
            if (changed) {
                markBoardDirty(ganttBoard.id);
                if (String(state.activeProjectId) === String(ganttBoard.id)) {
                    callHook('renderGanttView', ganttBoard);
                }
            }
        }
    } finally {
        state._syncingFlowGanttStatus = false;
    }
}

export function syncStoryflowToMoodgantt(flowBoard = null) {
    if (isShareReadOnly()) return null;
    const sourceBoard = flowBoard || state.projects.find((p) => String(p.id) === String(state.activeProjectId));
    if (!sourceBoard || sourceBoard.type !== 'storyflow') return null;
    if (!sourceBoard.data || typeof sourceBoard.data !== 'object') sourceBoard.data = { frames: [] };
    const frames = Array.isArray(sourceBoard.data.frames) ? sourceBoard.data.frames : [];

    let targetGantt = null;
    if (sourceBoard.data.linkedGanttBoardId) {
        targetGantt = state.projects.find((p) => String(p.id) === String(sourceBoard.data.linkedGanttBoardId) && p.type === 'moodgantt') || null;
    }
    if (!targetGantt && sourceBoard.groupId) {
        targetGantt = getBoardsInGroup(sourceBoard.groupId).find((p) => p && p.type === 'moodgantt') || null;
    }
    if (!targetGantt) {
        targetGantt = createNewProject('moodgantt', {
            groupId: sourceBoard.groupId || null,
            name: `${sourceBoard.name || 'Moodflow'} Schedule`,
            activate: false,
        });
    }
    if (!targetGantt) return null;
    if (!targetGantt.data || typeof targetGantt.data !== 'object') targetGantt.data = {};
    if (!Array.isArray(targetGantt.data.groups)) targetGantt.data.groups = [];
    sourceBoard.data.linkedGanttBoardId = targetGantt.id;

    const baseDate = ganttToday();
    const sourceIdStr = String(sourceBoard.id);
    frames.forEach((frame, idx) => {
        if (!frame) return;
        if (!frame.id) frame.id = `fr_${Date.now()}_${idx}`;
        const frameIdStr = String(frame.id);
        const sceneName = (typeof frame.scene === 'string' && frame.scene.trim())
            ? frame.scene.trim()
            : (sourceBoard.name || 'Moodflow');
        const taskName = (typeof frame.title === 'string' && frame.title.trim())
            ? frame.title.trim()
            : `Frame ${idx + 1}`;
        const mappedStatus = mapStoryToGanttStatus(frame.meta?.status);
        const assignee = frame.meta?.artist || '';
        const notes = frame.description || '';

        let existingTask = null;
        for (const grp of targetGantt.data.groups) {
            const hit = (grp.tasks || []).find((entry) => String(entry.sourceBoardId || '') === sourceIdStr && String(entry.sourceFrameId || '') === frameIdStr);
            if (hit) {
                existingTask = hit;
                break;
            }
        }
        if (existingTask) {
            existingTask.name = taskName;
            existingTask.status = mappedStatus;
            existingTask.assignee = assignee;
            existingTask.notes = notes;
            if (mappedStatus === 'done') existingTask.progress = 100;
            else if (mappedStatus === 'review' && (Number(existingTask.progress) || 0) === 0) existingTask.progress = 50;
        } else {
            let targetGrp = targetGantt.data.groups.find((g) => String(g.sourceBoardId || '') === sourceIdStr && String(g.name || '') === sceneName)
                || targetGantt.data.groups.find((g) => String(g.name || '') === sceneName);
            if (!targetGrp) {
                targetGrp = {
                    id: 'g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                    name: sceneName,
                    color: '#2589BD',
                    collapsed: false,
                    sourceBoardId: sourceBoard.id,
                    tasks: [],
                };
                targetGantt.data.groups.push(targetGrp);
            } else if (!targetGrp.sourceBoardId) {
                targetGrp.sourceBoardId = sourceBoard.id;
            }
            const startD = ganttAddDays(baseDate, idx * 2);
            const endD = ganttAddDays(startD, 2);
            targetGrp.tasks.push({
                id: 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '_' + idx,
                name: taskName,
                startDate: ganttFormatDate(startD),
                endDate: ganttFormatDate(endD),
                progress: mappedStatus === 'done' ? 100 : (mappedStatus === 'review' ? 50 : 0),
                status: mappedStatus,
                assignee,
                dependsOn: '',
                notes,
                attachment: null,
                sourceBoardId: sourceBoard.id,
                sourceFrameId: frame.id,
            });
        }
    });

    markBoardDirty(sourceBoard.id);
    markBoardDirty(targetGantt.id);
    if (String(state.activeProjectId) === String(targetGantt.id)) {
        callHook('renderGanttView', targetGantt);
    }
    scheduleAutoSave();
    showToast(t('toastSyncedToGantt', { count: frames.length }));
    return targetGantt;
}

export const STORY_SKETCH_SWATCHES = Object.freeze([
    { color: '#ff4d6a', label: 'Coral Red' },
    { color: '#D4A359', label: 'Gold' },
    { color: '#2589BD', label: 'Cobalt' },
    { color: '#F4F1EA', label: 'Ivory' },
    { color: '#121110', label: 'Ink' },
]);
export const STORY_SKETCH_WIDTHS = Object.freeze([2, 4, 8]);

export const MOODFLOW_STATUS_LABELS = Object.freeze({ approved: 'Approved', wip: 'WIP', none: 'Not started' });
export const MOODFLOW_EMPTY_VALUE = 'Not set';

let _storyflowFullscreenActiveStrokes = null;
let _activeLightboxStrokes = [];
let _minimapFrameId = null;
let _isDraggingStoryflowMinimap = false;
let _minimapStartX = 0;
let _minimapStartScrollLeft = 0;
let _moodflowListenersBound = false;

function _resolveStoryFrameImage(frame) {
    const raw = (frame && typeof frame.image === 'string' && frame.image.trim())
        || (frame && typeof frame.imageId === 'string' && frame.imageId.trim())
        || '';
    if (!raw) return null;
    return Object.prototype.hasOwnProperty.call(state.globalImageCache, raw)
        ? state.globalImageCache[raw]
        : raw;
}

function _storeStoryFrameImage(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const cache = state.globalImageCache || {};
    if (Object.prototype.hasOwnProperty.call(cache, trimmed) && cache[trimmed]) {
        return trimmed;
    }
    const matchedKey = Object.keys(cache).find((k) => cache[k] === trimmed);
    if (matchedKey) return matchedKey;
    if (_isSafeInlineImageDataUrl(trimmed)) {
        return ensureImageInCache(trimmed) || trimmed;
    }
    return trimmed;
}

function _serializeStoryflowProject(project) {
    return JSON.stringify({
        frames: (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [],
    });
}

function _ensureStoryflowHistoryBaseline(project) {
    if (isShareReadOnly() || !project || project.id == null) return;
    HistoryManager.ensureScope('board:' + String(project.id), _serializeStoryflowProject(project));
}

function _recordStoryflowHistoryMutation(project, coalesceKey = null) {
    if (isShareReadOnly() || !project || project.id == null) return;
    const recorded = HistoryManager.record('board:' + String(project.id), _serializeStoryflowProject(project), { coalesceKey });
    if (recorded) {
        markBoardDirty(project.id);
    }
    updateUndoRedoButtonState();
}

export function applyStoryflowSnapshot(project, snapStr) {
    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    closeStoryLightbox();
    if (typeof window !== 'undefined') {
        window._hoveredStorySlot = null;
    }
    if (typeof document !== 'undefined') {
        const sfMenu = dom.sfContextMenu || document.getElementById('storyflow-context-menu');
        if (sfMenu) sfMenu.style.display = 'none';
    }
    if (!project || typeof project !== 'object') return;
    try {
        const parsed = JSON.parse(snapStr);
        if (!project.data) project.data = {};
        project.data.frames = Array.isArray(parsed?.frames) ? parsed.frames : [];
    } catch (err) {
        console.error('Failed to apply storyflow snapshot', err);
        return;
    }
    renderStoryflowView(project);
    markBoardDirty(project.id);
    scheduleAutoSave();
    updateUndoRedoButtonState();
}

HistoryManager.registerScopeHandler('storyflow', {
    serialize: _serializeStoryflowProject,
    apply: applyStoryflowSnapshot,
});

export function setStoryflowIcon(btn, name) {
    if (!btn) return;
    let icon = btn.querySelector('iconify-icon');
    if (!icon) {
        btn.textContent = '';
        icon = document.createElement('iconify-icon');
        icon.setAttribute('width', '16');
        icon.setAttribute('height', '16');
        btn.appendChild(icon);
    }
    icon.setAttribute('icon', 'lucide:' + name);
}

export function stopStoryflowAnimatic() {
    if (state.storyflowAnimaticTimer) {
        clearTimeout(state.storyflowAnimaticTimer);
        state.storyflowAnimaticTimer = 0;
    }
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.story-card.animatic-current').forEach((card) => card.classList.remove('animatic-current'));
    const btn = document.getElementById('storyflow-play-btn');
    if (btn) {
        setStoryflowIcon(btn, 'play');
        btn.classList.remove('is-playing');
    }
}

export function parseStoryflowDuration(raw, fallback = 3) {
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.max(0.2, Math.round(parsed * 10) / 10);
}

export function renderSketchToCanvas(canvasEl, strokes, fallbackW = 320, fallbackH = 180) {
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect ? canvasEl.getBoundingClientRect() : null;
    const w = Math.max(1, Math.round((rect && rect.width) || canvasEl.clientWidth || fallbackW || 320));
    const h = Math.max(1, Math.round((rect && rect.height) || canvasEl.clientHeight || fallbackH || 180));
    if (canvasEl.width !== w) canvasEl.width = w;
    if (canvasEl.height !== h) canvasEl.height = h;
    const g = canvasEl.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);
    if (!Array.isArray(strokes) || strokes.length === 0) return;
    const widthScale = Math.max(0.75, Math.min(3, w / 320));
    g.lineCap = 'round';
    g.lineJoin = 'round';
    strokes.forEach((stroke) => {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) return;
        const baseWidth = Number.isFinite(Number(stroke.width)) ? Math.max(1, Math.min(24, Number(stroke.width))) : 4;
        g.beginPath();
        g.strokeStyle = (typeof stroke.color === 'string' && stroke.color) ? stroke.color : MOODFLOW_EXPORT_THEME.sketchColor;
        g.lineWidth = Math.max(1, baseWidth * widthScale);
        stroke.points.forEach((p, i) => {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            const x = p.x * w;
            const y = p.y * h;
            if (i === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
        });
        g.stroke();
    });
}

export function syncOverlaySketchCanvas(canvasEl, imgEl, containerEl, strokes) {
    if (!canvasEl) return;
    const validStrokes = Array.isArray(strokes) ? strokes.filter((s) => s && Array.isArray(s.points) && s.points.length >= 2) : [];
    if (validStrokes.length === 0) {
        canvasEl.style.left = '';
        canvasEl.style.top = '';
        canvasEl.style.width = '';
        canvasEl.style.height = '';
        const g = canvasEl.getContext('2d');
        if (g) g.clearRect(0, 0, canvasEl.width, canvasEl.height);
        canvasEl.hidden = true;
        return;
    }
    canvasEl.hidden = false;
    const paintAligned = () => {
        if (imgEl && !imgEl.hidden && containerEl) {
            if (imgEl.offsetParent === containerEl && imgEl.offsetWidth > 0 && imgEl.offsetHeight > 0) {
                canvasEl.style.left = `${imgEl.offsetLeft}px`;
                canvasEl.style.top = `${imgEl.offsetTop}px`;
                canvasEl.style.width = `${imgEl.offsetWidth}px`;
                canvasEl.style.height = `${imgEl.offsetHeight}px`;
                renderSketchToCanvas(canvasEl, validStrokes, imgEl.offsetWidth, imgEl.offsetHeight);
                return;
            }
            const imgRect = imgEl.getBoundingClientRect();
            const parentRect = containerEl.getBoundingClientRect();
            if (imgRect.width > 0 && imgRect.height > 0 && parentRect.width > 0) {
                canvasEl.style.left = `${imgRect.left - parentRect.left}px`;
                canvasEl.style.top = `${imgRect.top - parentRect.top}px`;
                canvasEl.style.width = `${imgRect.width}px`;
                canvasEl.style.height = `${imgRect.height}px`;
                renderSketchToCanvas(canvasEl, validStrokes, imgRect.width, imgRect.height);
                return;
            }
        }
        canvasEl.style.left = '0';
        canvasEl.style.top = '0';
        canvasEl.style.width = '100%';
        canvasEl.style.height = '100%';
        const fallbackRect = containerEl ? containerEl.getBoundingClientRect() : null;
        renderSketchToCanvas(canvasEl, validStrokes, fallbackRect?.width || 640, fallbackRect?.height || 360);
    };
    requestAnimationFrame(paintAligned);
    if (imgEl && !imgEl.complete) {
        imgEl.addEventListener('load', () => requestAnimationFrame(paintAligned), { once: true });
    }
}

function _syncFullscreenSketchOnResize() {
    if (typeof document === 'undefined') return;
    const root = document.getElementById('storyflow-fullscreen');
    if (!root || root.hidden) return;
    const img = document.getElementById('storyflow-fullscreen-image');
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    const still = root.querySelector('.storyflow-fullscreen-still');
    syncOverlaySketchCanvas(sketchCanvas, img, still, _storyflowFullscreenActiveStrokes);
}

export function playStoryflowAnimatic(project) {
    const btn = document.getElementById('storyflow-play-btn');
    if (btn && btn.classList.contains('is-playing')) {
        stopStoryflowAnimatic();
        return;
    }
    if (!project || project.type !== 'storyflow' || !project.data || !project.data.frames || !project.data.frames.length) {
        showToast('Add a frame before playing.', 'error');
        return;
    }
    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    if (btn) {
        setStoryflowIcon(btn, 'square');
        btn.classList.add('is-playing');
    }
    const showFrame = (index) => {
        const playing = document.getElementById('storyflow-play-btn');
        if (!playing || !playing.classList.contains('is-playing')) return;
        const cards = document.querySelectorAll('#storyflow-scroll-area .story-card');
        cards.forEach((card, i) => card.classList.toggle('animatic-current', i === index));
        if (cards[index] && cards[index].scrollIntoView) cards[index].scrollIntoView({ inline: 'center', block: 'nearest' });
        const frame = project.data.frames[index];
        const seconds = parseStoryflowDuration(frame && frame.meta && frame.meta.duration, 3);
        if (index + 1 < project.data.frames.length) {
            state.storyflowAnimaticTimer = setTimeout(() => showFrame(index + 1), seconds * 1000);
        } else {
            state.storyflowAnimaticTimer = setTimeout(() => stopStoryflowAnimatic(), seconds * 1000);
        }
    };
    showFrame(0);
}

let _fullscreenProject = null;
let _fullscreenIndex = 0;
let _fullscreenPlaying = false;
let _fullscreenLoop = false;

function _formatAnimaticTimecode(sec) {
    const safe = Math.max(0, Math.round(Number(sec) || 0));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function _updateFullscreenTransportUI(project, index) {
    if (typeof document === 'undefined') return;
    const root = document.getElementById('storyflow-fullscreen');
    const frames = (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [];
    const total = frames.length;
    const clampedIdx = total > 0 ? Math.max(0, Math.min(total - 1, Number(index) || 0)) : 0;

    let totalSec = 0;
    let elapsedSec = 0;
    frames.forEach((f, i) => {
        const dur = parseStoryflowDuration(f && f.meta && f.meta.duration, 3);
        if (i < clampedIdx) elapsedSec += dur;
        totalSec += dur;
    });

    if (root) {
        root.dataset.playing = _fullscreenPlaying ? 'true' : 'false';
        root.dataset.loop = _fullscreenLoop ? 'true' : 'false';
        root.dataset.frameIndex = String(clampedIdx);
    }

    const playBtn = document.getElementById('storyflow-animatic-play');
    if (playBtn) {
        playBtn.classList.toggle('is-playing', _fullscreenPlaying);
        playBtn.classList.toggle('active', _fullscreenPlaying);
        playBtn.setAttribute('aria-pressed', _fullscreenPlaying ? 'true' : 'false');
        playBtn.dataset.playing = _fullscreenPlaying ? 'true' : 'false';
        playBtn.title = t(_fullscreenPlaying ? 'animaticPauseTitle' : 'animaticPlayTitle');
        setStoryflowIcon(playBtn, _fullscreenPlaying ? 'pause' : 'play');
    }

    const loopBtn = document.getElementById('storyflow-animatic-loop');
    if (loopBtn) {
        loopBtn.classList.toggle('active', _fullscreenLoop);
        loopBtn.classList.toggle('is-active', _fullscreenLoop);
        loopBtn.setAttribute('aria-pressed', _fullscreenLoop ? 'true' : 'false');
        loopBtn.dataset.loop = _fullscreenLoop ? 'true' : 'false';
    }

    const scrubEl = document.getElementById('storyflow-animatic-scrub');
    if (scrubEl) {
        scrubEl.min = '0';
        scrubEl.max = String(Math.max(0, total - 1));
        scrubEl.step = '1';
        scrubEl.value = String(clampedIdx);
        scrubEl.disabled = total <= 1;
    }

    const timecodeEl = document.getElementById('storyflow-animatic-timecode');
    if (timecodeEl) {
        timecodeEl.textContent = `${_formatAnimaticTimecode(elapsedSec)} / ${_formatAnimaticTimecode(totalSec)}`;
    }
}

function _scheduleFullscreenNext() {
    if (state.storyflowFullscreenTimer) {
        clearTimeout(state.storyflowFullscreenTimer);
        state.storyflowFullscreenTimer = 0;
    }
    if (!_fullscreenPlaying || !_fullscreenProject) return;
    if (typeof document !== 'undefined') {
        const root = document.getElementById('storyflow-fullscreen');
        if (!root || root.hidden) return;
    }
    const frames = (_fullscreenProject.data && Array.isArray(_fullscreenProject.data.frames)) ? _fullscreenProject.data.frames : [];
    if (!frames.length) return;
    const frame = frames[_fullscreenIndex] || frames[0];
    const seconds = parseStoryflowDuration(frame && frame.meta && frame.meta.duration, 3);
    state.storyflowFullscreenTimer = setTimeout(() => {
        state.storyflowFullscreenTimer = 0;
        if (!_fullscreenPlaying || !_fullscreenProject) return;
        const currentFrames = (_fullscreenProject.data && Array.isArray(_fullscreenProject.data.frames)) ? _fullscreenProject.data.frames : [];
        if (!currentFrames.length) return;
        if (_fullscreenIndex + 1 < currentFrames.length) {
            showStoryflowFullscreenFrame(_fullscreenProject, _fullscreenIndex + 1);
            _scheduleFullscreenNext();
        } else if (_fullscreenLoop) {
            showStoryflowFullscreenFrame(_fullscreenProject, 0);
            _scheduleFullscreenNext();
        } else {
            _fullscreenPlaying = false;
            _updateFullscreenTransportUI(_fullscreenProject, _fullscreenIndex);
        }
    }, seconds * 1000);
}

export function stepStoryflowFullscreen(delta) {
    const project = _fullscreenProject;
    const frames = (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [];
    if (!frames.length) return;
    if (state.storyflowFullscreenTimer) {
        clearTimeout(state.storyflowFullscreenTimer);
        state.storyflowFullscreenTimer = 0;
    }
    let targetIdx = _fullscreenIndex + (Number(delta) || 0);
    if (_fullscreenLoop) {
        targetIdx = ((targetIdx % frames.length) + frames.length) % frames.length;
    } else {
        targetIdx = Math.max(0, Math.min(frames.length - 1, targetIdx));
    }
    showStoryflowFullscreenFrame(project, targetIdx);
    if (_fullscreenPlaying) {
        _scheduleFullscreenNext();
    }
}

export function scrubStoryflowFullscreen(targetIdx) {
    const project = _fullscreenProject;
    const frames = (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [];
    if (!frames.length) return;
    if (state.storyflowFullscreenTimer) {
        clearTimeout(state.storyflowFullscreenTimer);
        state.storyflowFullscreenTimer = 0;
    }
    const clamped = Math.max(0, Math.min(frames.length - 1, Math.round(Number(targetIdx) || 0)));
    showStoryflowFullscreenFrame(project, clamped);
    if (_fullscreenPlaying) {
        _scheduleFullscreenNext();
    }
}

export function toggleStoryflowFullscreenPlay() {
    if (!_fullscreenProject) return false;
    _fullscreenPlaying = !_fullscreenPlaying;
    if (_fullscreenPlaying) {
        _scheduleFullscreenNext();
    } else if (state.storyflowFullscreenTimer) {
        clearTimeout(state.storyflowFullscreenTimer);
        state.storyflowFullscreenTimer = 0;
    }
    _updateFullscreenTransportUI(_fullscreenProject, _fullscreenIndex);
    return _fullscreenPlaying;
}

export function toggleStoryflowFullscreenLoop() {
    _fullscreenLoop = !_fullscreenLoop;
    if (_fullscreenProject) {
        _updateFullscreenTransportUI(_fullscreenProject, _fullscreenIndex);
    }
    return _fullscreenLoop;
}

export function stopStoryflowFullscreen() {
    if (state.storyflowFullscreenTimer) {
        clearTimeout(state.storyflowFullscreenTimer);
        state.storyflowFullscreenTimer = 0;
    }
    _fullscreenPlaying = false;
    _fullscreenLoop = false;
    _fullscreenProject = null;
    _fullscreenIndex = 0;
    _storyflowFullscreenActiveStrokes = null;
    if (typeof document === 'undefined') return;
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    if (sketchCanvas) {
        const g = sketchCanvas.getContext('2d');
        if (g) g.clearRect(0, 0, sketchCanvas.width, sketchCanvas.height);
        sketchCanvas.hidden = true;
    }
    const root = document.getElementById('storyflow-fullscreen');
    if (root) {
        root.hidden = true;
        delete root.dataset.playing;
        delete root.dataset.loop;
    }
    const btn = document.getElementById('storyflow-fullscreen-btn');
    if (btn) btn.classList.remove('is-playing');
    if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
    }
}

export function showStoryflowFullscreenFrame(project, index) {
    const root = document.getElementById('storyflow-fullscreen');
    const frames = (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [];
    const safeIndex = frames.length > 0 ? Math.max(0, Math.min(frames.length - 1, Number(index) || 0)) : 0;
    const frame = frames[safeIndex] || null;
    if (!root || !frame) return;
    _fullscreenProject = project;
    _fullscreenIndex = safeIndex;
    root.hidden = false;
    root.dataset.frameIndex = String(safeIndex);
    const img = document.getElementById('storyflow-fullscreen-image');
    const empty = document.getElementById('storyflow-fullscreen-empty');
    const title = document.getElementById('storyflow-fullscreen-title');
    const text = document.getElementById('storyflow-fullscreen-text');
    const sketchCanvas = document.getElementById('storyflow-fullscreen-sketch');
    const still = root.querySelector('.storyflow-fullscreen-still');
    if (img) {
        const safeImg = _resolveStoryFrameImage(frame);
        if (_isSafeImageRenderSrc(safeImg)) {
            img.src = safeImg.trim();
            img.hidden = false;
            if (empty) empty.hidden = true;
        } else {
            img.removeAttribute('src');
            img.hidden = true;
            if (empty) empty.hidden = false;
        }
    }
    _storyflowFullscreenActiveStrokes = frame.sketch || [];
    syncOverlaySketchCanvas(sketchCanvas, img, still, _storyflowFullscreenActiveStrokes);
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(_syncFullscreenSketchOnResize);
    }
    if (title) title.textContent = frame.title || '';
    if (text) text.textContent = frame.description || '';
    _updateFullscreenTransportUI(project, safeIndex);
}

export function playStoryflowFullscreen(project) {
    const btn = document.getElementById('storyflow-fullscreen-btn');
    if (btn && btn.classList.contains('is-playing')) {
        stopStoryflowFullscreen();
        return;
    }
    if (!project || project.type !== 'storyflow' || !project.data || !project.data.frames || !project.data.frames.length) {
        showToast('Add a frame before playing.', 'error');
        return;
    }
    stopStoryflowAnimatic();
    stopStoryflowFullscreen();
    if (btn) btn.classList.add('is-playing');
    const root = document.getElementById('storyflow-fullscreen');
    if (root && root.requestFullscreen) {
        try {
            const pending = root.requestFullscreen();
            if (pending && typeof pending.catch === 'function') {
                pending.catch(() => { root.dataset.fullscreenRefused = '1'; });
            }
        } catch (_err) {
            root.dataset.fullscreenRefused = '1';
        }
    }
    _fullscreenProject = project;
    _fullscreenPlaying = true;
    showStoryflowFullscreenFrame(project, 0);
    _scheduleFullscreenNext();
}

export function addStoryflowFrames(project, count) {
    if (isShareReadOnly()) return 0;
    if (!project || !project.data) return 0;
    if (!project.data.frames) project.data.frames = [];
    let n = Math.floor(Number(count));
    if (!Number.isFinite(n) || n < 1) {
        showToast('Enter how many frames to add.', 'error');
        return 0;
    }
    if (n > 200) {
        n = 200;
        showToast('Added 200 frames. That is the most at once.');
    }
    _ensureStoryflowHistoryBaseline(project);
    const stamp = Date.now();
    const start = project.data.frames.length;
    for (let i = 0; i < n; i++) {
        project.data.frames.push({
            id: stamp + '-' + (start + i),
            title: '',
            image: null,
            description: '',
            meta: { duration: '3s', camera: '', audio: '', artist: '' },
        });
    }
    _recordStoryflowHistoryMutation(project);
    renderStoryflowView(project);
    saveToBrowser();
    const containerEl = dom.storyflowContainer || document.getElementById('storyflow-container');
    const scrollAreaNow = document.getElementById('storyflow-scroll-area') || containerEl;
    if (scrollAreaNow) {
        scrollAreaNow.scrollLeft = scrollAreaNow.scrollWidth;
        updateStoryflowMinimapViewport();
    }
    setTimeout(() => {
        const scrollArea = document.getElementById('storyflow-scroll-area') || containerEl;
        if (scrollArea) {
            scrollArea.scrollTo({ left: scrollArea.scrollWidth, behavior: 'smooth' });
            updateStoryflowMinimapViewport();
        }
    }, 50);
    return n;
}

export function createStoryflowFrame(options = {}) {
    if (isShareReadOnly()) return { ok: false, error: 'Read-only mode' };
    const {
        title = '',
        description = '',
        scene = '',
        duration = '3s',
        camera = '',
        audio = '',
        artist = '',
        status = '',
        imageId = null,
        imageSrc = null,
        index = null,
        projectId = null,
        createBoardIfMissing = true,
    } = (options && typeof options === 'object') ? options : {};

    let project = null;
    if (projectId != null && String(projectId).trim() !== '') {
        project = state.projects.find((p) => p && String(p.id) === String(projectId)) || null;
        if (!project || project.type !== 'storyflow') {
            return { ok: false, error: 'Target Moodflow board not found' };
        }
    } else {
        project = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId))) || null;
        if (!project || project.type !== 'storyflow') {
            const activeGroupId = project?.groupId ? String(project.groupId) : '';
            project = (activeGroupId
                ? state.projects.find((p) => p && p.type === 'storyflow' && String(p.groupId || '') === activeGroupId)
                : null)
                || state.projects.find((p) => p && p.type === 'storyflow')
                || null;
            if (!project) {
                if (createBoardIfMissing === false) {
                    return { ok: false, error: 'No Moodflow storyboard tab available' };
                }
                createNewProject('storyflow');
                project = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)))
                    || state.projects.find((p) => p && p.type === 'storyflow')
                    || null;
            }
        }
    }

    if (!project || project.type !== 'storyflow') {
        return { ok: false, error: 'Target Moodflow board not found' };
    }

    if (String(project.id) !== String(state.activeProjectId)) {
        switchTab(project.id);
    }

    if (!project.data || typeof project.data !== 'object') project.data = {};
    if (!Array.isArray(project.data.frames)) project.data.frames = [];

    _ensureStoryflowHistoryBaseline(project);

    const cleanTitle = title == null ? '' : String(title).trim();
    const cleanDesc = description == null ? '' : String(description).trim();
    const cleanScene = scene == null ? '' : String(scene).trim();
    const cleanCamera = camera == null ? '' : String(camera).trim();
    const cleanAudio = audio == null ? '' : String(audio).trim();
    const cleanArtist = artist == null ? '' : String(artist).trim();
    const rawStatus = String(status || '').trim().toLowerCase();
    const normalizedStatus = rawStatus === 'approved' ? 'approved' : (rawStatus === 'wip' ? 'wip' : null);
    const durationStr = parseStoryflowDuration(duration, 3) + 's';

    let resolvedImage = null;
    if (imageId || imageSrc) {
        const cache = state.globalImageCache || {};
        if (typeof imageId === 'string' && imageId.trim()) {
            const cleanId = imageId.trim();
            if (Object.prototype.hasOwnProperty.call(cache, cleanId) && cache[cleanId]) {
                resolvedImage = cleanId;
            } else if (_isSafeInlineImageDataUrl(cleanId) || cleanId.startsWith('blob:')) {
                resolvedImage = _storeStoryFrameImage(cleanId);
            }
        }
        if (!resolvedImage && typeof imageSrc === 'string' && imageSrc.trim()) {
            const cleanSrc = imageSrc.trim();
            if (Object.prototype.hasOwnProperty.call(cache, cleanSrc) && cache[cleanSrc]) {
                resolvedImage = cleanSrc;
            } else if (_isSafeInlineImageDataUrl(cleanSrc) || cleanSrc.startsWith('blob:')) {
                resolvedImage = _storeStoryFrameImage(cleanSrc);
            }
        }
        if (!resolvedImage && typeof imageId === 'string' && /^[a-zA-Z0-9._-]+$/.test(imageId.trim())) {
            resolvedImage = imageId.trim();
        }
    }

    const frame = {
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        title: cleanTitle,
        scene: cleanScene,
        image: resolvedImage,
        description: cleanDesc,
        meta: {
            duration: durationStr,
            camera: cleanCamera,
            audio: cleanAudio,
            artist: cleanArtist,
            scene: cleanScene,
            status: normalizedStatus,
        },
    };

    const parsedIdx = (index != null && index !== '' && typeof index !== 'boolean') ? Number(index) : NaN;
    let frameIndex;
    if (Number.isInteger(parsedIdx) && parsedIdx >= 0 && parsedIdx <= project.data.frames.length) {
        project.data.frames.splice(parsedIdx, 0, frame);
        frameIndex = parsedIdx;
    } else {
        project.data.frames.push(frame);
        frameIndex = project.data.frames.length - 1;
    }

    state.storyflowSelectedFrameId = frame.id;
    _recordStoryflowHistoryMutation(project);
    renderStoryflowView(project);
    saveToBrowser();

    if (typeof document !== 'undefined') {
        const targetIdStr = String(frame.id);
        const cards = document.querySelectorAll('#storyflow-scroll-area .story-card, #storyflow-cards-grid .story-card, #storyflow-container .story-card');
        for (const cardEl of cards) {
            if (cardEl && cardEl.dataset && cardEl.dataset.frameId === targetIdStr) {
                if (typeof cardEl.scrollIntoView === 'function') {
                    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                }
                break;
            }
        }
    }

    return {
        ok: true,
        projectId: String(project.id),
        projectName: project.name || 'Story',
        frameId: String(frame.id),
        frameIndex,
        totalFrames: project.data.frames.length,
        frame: {
            id: String(frame.id),
            title: frame.title,
            scene: frame.scene,
            description: frame.description,
            meta: { ...frame.meta },
        },
    };
}

export function sendPromptToMoodflowFrame({ title, text, imageId, imageSrc } = {}) {
    if (isShareReadOnly()) return { ok: false, reason: 'readonly' };
    let project = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)));
    if (!project || project.type !== 'storyflow') {
        const activeGroupId = project?.groupId ? String(project.groupId) : '';
        project = (activeGroupId
            ? state.projects.find((p) => p && p.type === 'storyflow' && String(p.groupId || '') === activeGroupId)
            : null)
            || state.projects.find((p) => p && p.type === 'storyflow')
            || null;
        if (!project) {
            createNewProject('storyflow');
            project = state.projects.find((p) => p && (p.id === state.activeProjectId || String(p.id) === String(state.activeProjectId)));
            if (!project || project.type !== 'storyflow') {
                project = state.projects.find((p) => p && p.type === 'storyflow') || null;
            }
        }
        if (project && project.type === 'storyflow' && String(project.id) !== String(state.activeProjectId)) {
            switchTab(project.id);
        }
    }
    if (!project || project.type !== 'storyflow') {
        return { ok: false, reason: 'not-storyflow' };
    }
    if (!project.data || typeof project.data !== 'object') project.data = {};
    if (!Array.isArray(project.data.frames)) project.data.frames = [];

    const selectedId = state.storyflowSelectedFrameId;
    let targetFrame = selectedId != null
        ? project.data.frames.find((f) => f && f.id != null && String(f.id) === String(selectedId)) || null
        : null;
    const wasCreated = !targetFrame;

    _ensureStoryflowHistoryBaseline(project);

    if (wasCreated) {
        targetFrame = {
            id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
            title: '',
            image: null,
            description: '',
            meta: { duration: '3s', camera: '', audio: '', artist: '' },
        };
        project.data.frames.push(targetFrame);
        state.storyflowSelectedFrameId = targetFrame.id;
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (cleanTitle && !String(targetFrame.title || '').trim()) {
        targetFrame.title = cleanTitle;
    }

    const rawText = typeof text === 'string' ? text : (text == null ? '' : String(text));
    if (rawText.trim()) {
        const existingDesc = String(targetFrame.description || '');
        if (!existingDesc.trim()) {
            targetFrame.description = rawText;
        } else {
            targetFrame.description = existingDesc.replace(/\s+$/, '') + '\n\n' + rawText;
        }
    }

    if (!targetFrame.image && (imageId || imageSrc)) {
        const cache = state.globalImageCache || {};
        let resolvedImage = null;
        if (typeof imageId === 'string' && imageId.trim()) {
            const cleanId = imageId.trim();
            if (Object.prototype.hasOwnProperty.call(cache, cleanId) && cache[cleanId]) {
                resolvedImage = cleanId;
            } else if (_isSafeInlineImageDataUrl(cleanId) || cleanId.startsWith('blob:')) {
                resolvedImage = _storeStoryFrameImage(cleanId);
            }
        }
        if (!resolvedImage && typeof imageSrc === 'string' && imageSrc.trim()) {
            const cleanSrc = imageSrc.trim();
            if (Object.prototype.hasOwnProperty.call(cache, cleanSrc) && cache[cleanSrc]) {
                resolvedImage = cleanSrc;
            } else if (_isSafeInlineImageDataUrl(cleanSrc) || cleanSrc.startsWith('blob:')) {
                resolvedImage = _storeStoryFrameImage(cleanSrc);
            }
        }
        if (!resolvedImage && typeof imageId === 'string' && /^[a-zA-Z0-9._-]+$/.test(imageId.trim())) {
            resolvedImage = imageId.trim();
        }
        if (resolvedImage) {
            targetFrame.image = resolvedImage;
            delete targetFrame.imageId;
        }
    }

    _recordStoryflowHistoryMutation(project);
    renderStoryflowView(project);
    saveToBrowser();

    if (typeof document !== 'undefined') {
        const targetIdStr = String(targetFrame.id);
        const cards = document.querySelectorAll('#storyflow-scroll-area .story-card, #storyflow-cards-grid .story-card, #storyflow-container .story-card');
        for (const cardEl of cards) {
            if (cardEl && cardEl.dataset && cardEl.dataset.frameId === targetIdStr) {
                if (typeof cardEl.scrollIntoView === 'function') {
                    cardEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                }
                break;
            }
        }
    }

    return { ok: true, frameId: targetFrame.id, created: wasCreated };
}

export function renderStoryflowView(project) {
    const containerEl = dom.storyflowContainer || (typeof document !== 'undefined' ? document.getElementById('storyflow-container') : null);
    if (!containerEl || !project || !project.data) return;
    if (!Array.isArray(project.data.frames)) project.data.frames = [];
    const ro = isShareReadOnly();
    if (!ro) {
        const cache = state.globalImageCache || {};
        let healed = false;
        for (const fr of project.data.frames) {
            if (fr && typeof fr.image === 'string' && fr.image.trim().startsWith('blob:')) {
                const matchedKey = Object.keys(cache).find((k) => cache[k] === fr.image.trim());
                if (matchedKey) {
                    fr.image = matchedKey;
                    delete fr.imageId;
                    healed = true;
                }
            }
        }
        if (healed) {
            markBoardDirty(project.id);
            scheduleAutoSave();
        }
    }
    const sendGanttBtn = typeof document !== 'undefined' ? document.getElementById('storyflow-send-gantt-btn') : null;
    if (sendGanttBtn) sendGanttBtn.hidden = ro;
    const scrollArea = document.getElementById('storyflow-scroll-area');
    if (!scrollArea) return;
    const scriptView = document.getElementById('storyflow-script-view');
    const scriptBtn = document.getElementById('storyflow-script-btn');
    const keepScript = !!(scriptView && !scriptView.hidden);
    scrollArea.hidden = false;
    if (!keepScript) {
        if (scriptView) scriptView.hidden = true;
        if (scriptBtn) scriptBtn.classList.remove('is-open');
    }

    scrollArea.innerHTML = '';
    const storyList = document.createElement('div');
    storyList.className = 'storyflow-list';

    updateStoryflowStats(project);

    const shotCodes = _computeStoryflowShotCodes(project.data.frames);
    let prevSceneName = '';
    project.data.frames.forEach((frame, index) => {
        const sceneName = _getFrameScene(frame);
        if (sceneName && sceneName !== prevSceneName) {
            const divider = document.createElement('div');
            divider.className = 'story-scene-divider story-scene-header';
            divider.dataset.sceneDivider = '1';
            divider.dataset.scene = sceneName;
            divider.textContent = sceneName;
            storyList.appendChild(divider);
        }
        prevSceneName = sceneName;
        storyList.appendChild(createStoryCard(project, frame, index, shotCodes[index] || ''));
    });
    applyStoryflowFilters(project, storyList);

    storyList.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (isShareReadOnly()) return;
        document.querySelectorAll('.story-card.drag-target').forEach((c) => c.classList.remove('drag-target'));
        const dropTargetCard = e.target.closest('.story-card');
        if (dropTargetCard && !dropTargetCard.classList.contains('dragging')) {
            dropTargetCard.classList.add('drag-target');
        }
    });

    storyList.addEventListener('dragleave', (e) => {
        if (!e.relatedTarget || !storyList.contains(e.relatedTarget)) {
            document.querySelectorAll('.story-card.drag-target').forEach((c) => c.classList.remove('drag-target'));
        }
    });

    storyList.addEventListener('drop', (e) => {
        e.preventDefault();
        if (isShareReadOnly()) return;
        const oldIndexStr = e.dataTransfer.getData('text/story-frame-index');
        if (!oldIndexStr) return;
        const oldIndex = Number.parseInt(oldIndexStr, 10);
        const frames = project.data.frames;
        if (!Array.isArray(frames) || !Number.isInteger(oldIndex) || oldIndex < 0 || oldIndex >= frames.length) return;
        const dropTargetCard = e.target.closest('.story-card');
        if (!dropTargetCard) return;

        const allCards = Array.from(storyList.querySelectorAll('.story-card'));
        const newIndex = allCards.indexOf(dropTargetCard);

        document.querySelectorAll('.story-card.drag-target').forEach((c) => c.classList.remove('drag-target'));

        if (Number.isInteger(newIndex) && newIndex >= 0 && newIndex < frames.length && oldIndex !== newIndex) {
            _ensureStoryflowHistoryBaseline(project);
            const [movedFrame] = frames.splice(oldIndex, 1);
            frames.splice(newIndex, 0, movedFrame);
            _recordStoryflowHistoryMutation(project);
            renderStoryflowView(project);
            saveToBrowser();
        }
    });

    scrollArea.appendChild(storyList);

    if (!project.data.frames.length) {
        const empty = document.createElement('div');
        empty.id = 'storyflow-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        title.textContent = t('noFramesYet');
        const detail = document.createElement('p');
        detail.textContent = ro ? 'No storyboard frames yet.' : 'Add a frame to start the story, then drop or paste a picture into it.';
        empty.append(title, detail);
        if (!ro) {
            const addBtn = document.createElement('button');
            addBtn.id = 'storyflow-empty-add';
            addBtn.type = 'button';
            addBtn.textContent = 'Add a frame';
            addBtn.onclick = () => {
                _ensureStoryflowHistoryBaseline(project);
                project.data.frames.push({
                    id: 'group_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                    title: '',
                    image: null,
                    description: '',
                    meta: { duration: '3s', camera: '', audio: '' },
                });
                _recordStoryflowHistoryMutation(project);
                renderStoryflowView(project);
                saveToBrowser();
            };
            empty.append(addBtn);
        }
        scrollArea.appendChild(empty);
    }

    const storyflowAddFrameBtn = document.getElementById('storyflow-add-frame-btn');
    if (storyflowAddFrameBtn) {
        storyflowAddFrameBtn.hidden = ro;
        storyflowAddFrameBtn.onclick = () => { if (!ro) addStoryflowFrames(project, 1); };
    }
    document.querySelectorAll('.storyflow-add-many-preset').forEach((btn) => {
        btn.hidden = ro;
        btn.onclick = () => { if (!ro) addStoryflowFrames(project, btn.dataset.count); };
    });
    const storyflowAddCountBtn = document.getElementById('storyflow-add-count-btn');
    const storyflowAddCount = document.getElementById('storyflow-add-count');
    if (storyflowAddCountBtn && storyflowAddCount) {
        storyflowAddCountBtn.hidden = ro;
        storyflowAddCount.hidden = ro;
        storyflowAddCountBtn.onclick = () => { if (!ro) addStoryflowFrames(project, storyflowAddCount.value); };
    }
    document.querySelectorAll('.storyflow-add-multi, .storyflow-add-many, .storyflow-add-many-group').forEach((grp) => {
        grp.hidden = ro;
    });

    const storyflowScrollStartBtn = document.getElementById('storyflow-scroll-start-btn');
    if (storyflowScrollStartBtn) {
        storyflowScrollStartBtn.onclick = () => {
            const targetScroll = document.getElementById('storyflow-scroll-area') || containerEl;
            if (targetScroll) {
                targetScroll.scrollTo({ left: 0, behavior: 'auto' });
                targetScroll.scrollLeft = 0;
            }
            updateStoryflowMinimapViewport();
        };
    }

    const minimapTrack = document.getElementById('storyflow-minimap-track');
    const minimapViewport = document.getElementById('storyflow-minimap-viewport');
    const toggleTintBtn = document.getElementById('storyflow-toggle-tint-btn');

    if (toggleTintBtn && minimapTrack) {
        toggleTintBtn.onclick = () => {
            toggleTintBtn.classList.toggle('active');
            minimapTrack.classList.toggle('hide-tint');
        };
    }

    if (minimapTrack && minimapViewport) {
        minimapTrack.innerHTML = '';
        project.data.frames.forEach((frame) => {
            const miniframe = document.createElement('div');
            miniframe.className = 'minimap-frame';
            const status = frame && frame.meta ? frame.meta.status : null;
            const isApproved = status === 'approved';
            const isWip = status === 'wip';
            if (isApproved) {
                miniframe.classList.add('status-approved');
            } else if (isWip) {
                miniframe.classList.add('status-wip');
            } else {
                miniframe.classList.add('status-not-started');
            }

            const thumb = document.createElement('div');
            thumb.className = 'minimap-frame-thumb';
            const resolvedMinimapSrc = _resolveStoryFrameImage(frame);
            if (_isSafeImageRenderSrc(resolvedMinimapSrc)) {
                const thumbImg = document.createElement('img');
                thumbImg.src = resolvedMinimapSrc.trim();
                thumbImg.alt = '';
                thumbImg.decoding = 'async';
                thumbImg.loading = 'lazy';
                thumbImg.draggable = false;
                thumbImg.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;';
                thumb.appendChild(thumbImg);
            }

            const lightsGroup = document.createElement('div');
            lightsGroup.className = 'minimap-status-lights';
            lightsGroup.setAttribute('role', 'group');
            lightsGroup.setAttribute('aria-label', t('storyStatusAria'));

            const approvedLight = document.createElement('span');
            approvedLight.className = `minimap-status-light light-approved status-approved-light ${isApproved ? 'on is-on' : 'off is-off'}`;
            approvedLight.dataset.status = 'approved';
            const approvedLabel = t(isApproved ? 'storyStatusApprovedOn' : 'storyStatusApprovedOff');
            approvedLight.setAttribute('aria-label', approvedLabel);
            approvedLight.title = approvedLabel;

            const wipLight = document.createElement('span');
            wipLight.className = `minimap-status-light light-wip status-wip-light ${isWip ? 'on is-on' : 'off is-off'}`;
            wipLight.dataset.status = 'wip';
            const wipLabel = t(isWip ? 'storyStatusWipOn' : 'storyStatusWipOff');
            wipLight.setAttribute('aria-label', wipLabel);
            wipLight.title = wipLabel;

            lightsGroup.append(approvedLight, wipLight);
            miniframe.append(thumb, lightsGroup);
            minimapTrack.appendChild(miniframe);
        });
        updateStoryflowMinimapViewport();
        setTimeout(() => {
            updateStoryflowMinimapViewport();
        }, 50);
    }
    if (keepScript) renderStoryflowScript(project);
}

export function renderStoryflowScript(project) {
    const view = document.getElementById('storyflow-script-view');
    if (!view || !project || !project.data) return;
    const ro = isShareReadOnly();
    view.innerHTML = '';
    const frames = project.data.frames || [];
    if (!frames.length) {
        const empty = document.createElement('p');
        empty.className = 'story-script-empty';
        empty.textContent = 'No frames to script yet.';
        view.appendChild(empty);
        return;
    }
    const list = document.createElement('div');
    list.className = 'story-script-list';
    frames.forEach((frame, index) => {
        const frameKey = frame.id != null ? frame.id : index;
        const row = document.createElement('div');
        row.className = 'story-script-row';
        const num = document.createElement('span');
        num.className = 'story-script-index';
        num.textContent = String(index + 1);
        const title = document.createElement('input');
        title.className = 'story-script-title';
        title.type = 'text';
        title.placeholder = ro ? '' : 'Frame title';
        title.value = frame.title || '';
        title.readOnly = ro;
        if (!ro) {
            title.addEventListener('input', (e) => {
                _ensureStoryflowHistoryBaseline(project);
                frame.title = title.value;
                const cardTitle = document.querySelectorAll('#storyflow-scroll-area .story-title-input')[index];
                if (cardTitle && document.activeElement !== cardTitle) cardTitle.value = title.value;
                const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
                _recordStoryflowHistoryMutation(project, isHistoryInput ? null : ('sf:title:' + frameKey));
                scheduleAutoSave();
                updateStoryflowStats(project);
            });
        }
        const action = document.createElement('textarea');
        action.className = 'story-script-action';
        action.placeholder = ro ? '' : 'Action / dialogue';
        action.value = frame.description || '';
        action.readOnly = ro;
        if (!ro) {
            action.addEventListener('input', (e) => {
                _ensureStoryflowHistoryBaseline(project);
                frame.description = action.value;
                const cardAction = document.querySelectorAll('#storyflow-scroll-area .story-desc-area')[index];
                if (cardAction && document.activeElement !== cardAction) cardAction.value = action.value;
                const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
                _recordStoryflowHistoryMutation(project, isHistoryInput ? null : ('sf:desc:' + frameKey));
                scheduleAutoSave();
                updateStoryflowStats(project);
            });
        }
        row.append(num, title, action);
        list.appendChild(row);
    });
    view.appendChild(list);
}

export function toggleStoryflowScript(project) {
    const view = document.getElementById('storyflow-script-view');
    const scroll = document.getElementById('storyflow-scroll-area');
    const btn = document.getElementById('storyflow-script-btn');
    if (!view || !scroll || !project) return;
    const opening = view.hidden;
    if (opening) {
        renderStoryflowScript(project);
        view.hidden = false;
        scroll.hidden = false;
        if (btn) btn.classList.add('is-open');
        return;
    }
    view.hidden = true;
    scroll.hidden = false;
    if (btn) btn.classList.remove('is-open');
    renderStoryflowView(project);
}

function _syncStoryLightboxSketch() {
    if (typeof document === 'undefined') return;
    const lightbox = document.getElementById('storyflow-lightbox');
    if (!lightbox || !lightbox.classList.contains('open')) return;
    const lightboxImg = document.getElementById('storyflow-lightbox-img');
    const lightboxSketch = document.getElementById('storyflow-lightbox-sketch');
    const lightboxMedia = lightbox.querySelector('.storyflow-lightbox-media');
    syncOverlaySketchCanvas(lightboxSketch, lightboxImg, lightboxMedia || lightbox, _activeLightboxStrokes);
}

export function openStoryLightbox(src, sketchStrokes = []) {
    if (typeof document === 'undefined') return;
    const lightbox = document.getElementById('storyflow-lightbox');
    const lightboxImg = document.getElementById('storyflow-lightbox-img');
    if (!lightbox || !lightboxImg) return;
    if (!_isSafeImageRenderSrc(src)) return;
    _activeLightboxStrokes = Array.isArray(sketchStrokes) ? sketchStrokes : [];
    lightboxImg.src = src.trim();
    lightbox.classList.add('open');
    _syncStoryLightboxSketch();
}

export function closeStoryLightbox() {
    if (typeof document === 'undefined') return;
    const lightbox = document.getElementById('storyflow-lightbox');
    if (!lightbox) return;
    const lightboxImg = document.getElementById('storyflow-lightbox-img');
    const lightboxSketch = document.getElementById('storyflow-lightbox-sketch');
    lightbox.classList.remove('open');
    _activeLightboxStrokes = [];
    if (lightboxSketch) {
        const g = lightboxSketch.getContext('2d');
        if (g) g.clearRect(0, 0, lightboxSketch.width, lightboxSketch.height);
        lightboxSketch.hidden = true;
    }
    // Clear src after fade out to free memory
    setTimeout(() => {
        if (!lightbox.classList.contains('open') && lightboxImg) {
            lightboxImg.src = '';
        }
    }, 250);
}

export const closeLightbox = closeStoryLightbox;

export function createStoryCard(project, frame, index, shotCode = '') {
    const ro = isShareReadOnly();
    const frameKey = frame.id != null ? frame.id : index;
    const frameIdStr = String(frameKey);
    const card = document.createElement('div');
    card.className = 'story-card';
    card.dataset.frameId = frameIdStr;
    card.dataset.frameIndex = String(index);
    if (state.storyflowSelectedFrameId != null && String(state.storyflowSelectedFrameId) === frameIdStr) {
        card.classList.add('is-selected');
    }
    card.draggable = false;

    const selectFrameCard = () => {
        if (ro) return;
        state.storyflowSelectedFrameId = frameKey;
        if (typeof document !== 'undefined') {
            document.querySelectorAll('#storyflow-cards-grid .story-card, #storyflow-scroll-area .story-card').forEach((other) => {
                other.classList.toggle('is-selected', other === card);
            });
        }
    };
    card.addEventListener('pointerdown', selectFrameCard);
    card.addEventListener('focusin', selectFrameCard);

    if (!ro) {
        card.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/story-frame-index', index);
            setTimeout(() => card.classList.add('dragging'), 0);
        });
        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            card.draggable = false;
            document.querySelectorAll('.story-card.drag-target').forEach((c) => c.classList.remove('drag-target'));
        });
    }

    card.addEventListener('contextmenu', (e) => {
        if (ro) {
            e.preventDefault();
            return;
        }
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
            return;
        }
        e.preventDefault();
        document.querySelectorAll('.context-menu').forEach((m) => { m.style.display = 'none'; });
        const sfMenu = dom.sfContextMenu || document.getElementById('storyflow-context-menu');
        if (sfMenu) {
            sfMenu.dataset.frameIndex = index;
            showAndPositionMenu(sfMenu, e);
        }
    });

    const header = document.createElement('div');
    header.className = 'story-card-header';
    const indexSpan = document.createElement('span');
    indexSpan.className = 'story-card-index';
    indexSpan.textContent = index + 1;

    const dragHandle = document.createElement('div');
    dragHandle.className = 'story-drag-handle';
    dragHandle.hidden = ro;

    const dragIcon = document.createElement('iconify-icon');
    dragIcon.setAttribute('icon', 'lucide:grip-vertical');
    dragIcon.setAttribute('width', '16');
    dragIcon.setAttribute('height', '16');
    dragIcon.style.color = 'var(--text-color-light)';

    dragHandle.appendChild(dragIcon);

    if (!ro) {
        dragHandle.addEventListener('mouseenter', () => { card.draggable = true; });
        dragHandle.addEventListener('mouseleave', () => { card.draggable = false; });
    }
    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'story-card-duplicate-btn';
    dupBtn.title = t('duplicateFrame');
    dupBtn.hidden = ro;
    dupBtn.innerHTML = '<iconify-icon icon="lucide:copy-plus" width="14" height="14"></iconify-icon>';
    dupBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        const cloned = JSON.parse(JSON.stringify(frame));
        cloned.id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        project.data.frames.splice(index + 1, 0, cloned);
        _recordStoryflowHistoryMutation(project);
        renderStoryflowView(project);
        saveToBrowser();
        showToast('Frame duplicated.');
    };

    const moveLeftBtn = document.createElement('button');
    moveLeftBtn.type = 'button';
    moveLeftBtn.className = 'story-card-move-left-btn';
    moveLeftBtn.title = t('storyMoveFrameLeft');
    moveLeftBtn.hidden = ro;
    moveLeftBtn.innerHTML = '<iconify-icon icon="lucide:chevron-left" width="14" height="14"></iconify-icon>';
    if (index === 0 || ro) {
        moveLeftBtn.disabled = true;
        moveLeftBtn.classList.add('disabled');
    } else {
        moveLeftBtn.onclick = (e) => {
            e.stopPropagation();
            _ensureStoryflowHistoryBaseline(project);
            const [moved] = project.data.frames.splice(index, 1);
            project.data.frames.splice(index - 1, 0, moved);
            _recordStoryflowHistoryMutation(project);
            renderStoryflowView(project);
            scheduleAutoSave();
        };
    }

    const moveRightBtn = document.createElement('button');
    moveRightBtn.type = 'button';
    moveRightBtn.className = 'story-card-move-right-btn';
    moveRightBtn.title = t('storyMoveFrameRight');
    moveRightBtn.hidden = ro;
    moveRightBtn.innerHTML = '<iconify-icon icon="lucide:chevron-right" width="14" height="14"></iconify-icon>';
    if (index === project.data.frames.length - 1 || ro) {
        moveRightBtn.disabled = true;
        moveRightBtn.classList.add('disabled');
    } else {
        moveRightBtn.onclick = (e) => {
            e.stopPropagation();
            _ensureStoryflowHistoryBaseline(project);
            const [moved] = project.data.frames.splice(index, 1);
            project.data.frames.splice(index + 1, 0, moved);
            _recordStoryflowHistoryMutation(project);
            renderStoryflowView(project);
            scheduleAutoSave();
        };
    }

    const shotCodeSpan = document.createElement('span');
    shotCodeSpan.className = 'story-shot-code';
    shotCodeSpan.textContent = shotCode ? ` ${shotCode} ` : '';
    header.append(indexSpan, shotCodeSpan, moveLeftBtn, moveRightBtn, dupBtn, dragHandle);

    const initialScene = _getFrameScene(frame);
    card.dataset.scene = initialScene;
    card.dataset.index = String(index);

    const imageSlot = createStoryImageSlot(project, frame);

    const sceneInput = document.createElement('input');
    sceneInput.className = 'story-scene-input';
    sceneInput.dataset.field = 'scene';
    sceneInput.placeholder = ro ? '' : 'Scene / Act (e.g. Act 1)...';
    sceneInput.value = initialScene;
    sceneInput.readOnly = ro;
    sceneInput.addEventListener('pointerdown', (e) => e.stopPropagation());
    sceneInput.addEventListener('mousedown', (e) => e.stopPropagation());
    const applySceneEdit = (recordHistory = false) => {
        if (ro) return;
        if (recordHistory) _ensureStoryflowHistoryBaseline(project);
        if (!frame.meta) frame.meta = {};
        frame.scene = sceneInput.value;
        frame.meta.scene = sceneInput.value;
        card.dataset.scene = sceneInput.value.trim();
        _syncStoryflowScenesAndShots(project);
        if (recordHistory) _recordStoryflowHistoryMutation(project);
        scheduleAutoSave();
    };
    sceneInput.addEventListener('input', () => applySceneEdit(false));
    sceneInput.addEventListener('change', () => applySceneEdit(true));
    sceneInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            sceneInput.blur();
        }
    });

    const titleInput = document.createElement('input');
    titleInput.className = 'story-title-input';
    titleInput.placeholder = ro ? '' : 'Frame Title...';
    titleInput.value = frame.title || '';
    titleInput.readOnly = ro;
    titleInput.oninput = (e) => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.title = e.target.value;
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordStoryflowHistoryMutation(project, isHistoryInput ? null : ('sf:title:' + frameKey));
        scheduleAutoSave();
        updateStoryflowStats(project);
    };

    const descArea = document.createElement('textarea');
    descArea.className = 'story-desc-area';
    descArea.placeholder = ro ? '' : 'Action / Dialogue / Notes...';
    descArea.value = frame.description || '';
    descArea.readOnly = ro;
    descArea.oninput = (e) => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.description = e.target.value;
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordStoryflowHistoryMutation(project, isHistoryInput ? null : ('sf:desc:' + frameKey));
        scheduleAutoSave();
        updateStoryflowStats(project);
    };

    if (!frame.meta) frame.meta = {};
    const metaGrid = document.createElement('div');
    metaGrid.className = 'story-meta-grid';

    const createMetaItem = (label, key) => {
        const item = document.createElement('div');
        item.className = 'story-meta-item';
        const lbl = document.createElement('label');
        lbl.className = 'story-meta-label';
        lbl.textContent = label;
        const input = document.createElement('input');
        input.className = 'story-meta-input';
        input.value = frame.meta[key] || '';
        input.readOnly = ro;
        input.oninput = (e) => {
            if (ro) return;
            _ensureStoryflowHistoryBaseline(project);
            frame.meta[key] = e.target.value;
            const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
            _recordStoryflowHistoryMutation(project, isHistoryInput ? null : `sf:meta:${frameKey}:${key}`);
            scheduleAutoSave();
        };
        item.append(lbl, input);
        return item;
    };

    // Duration Control
    const durationItem = document.createElement('div');
    durationItem.className = 'story-meta-item';
    const durationLbl = document.createElement('div');
    durationLbl.className = 'story-meta-label';
    durationLbl.textContent = 'Duration';

    const durationContainer = document.createElement('div');
    durationContainer.className = 'story-duration-container';

    const durationSlider = document.createElement('input');
    durationSlider.type = 'range';
    durationSlider.min = '0.2';
    durationSlider.step = '0.1';
    durationSlider.className = 'story-duration-slider';
    durationSlider.disabled = ro;

    // Prevent the parent card from catching pointer events and starting a drag
    durationSlider.addEventListener('pointerdown', (e) => e.stopPropagation());
    durationSlider.addEventListener('mousedown', (e) => e.stopPropagation());

    const currentDuration = parseStoryflowDuration(frame.meta.duration, 3);
    durationSlider.max = String(Math.max(60, Math.ceil(currentDuration)));
    durationSlider.value = String(currentDuration);

    const durationValueDisplay = document.createElement('div');
    durationValueDisplay.className = 'story-duration-value';
    durationValueDisplay.textContent = currentDuration + 's';
    if (!ro) durationValueDisplay.title = t('storyDurationDblClick');

    durationSlider.oninput = (e) => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        const val = parseStoryflowDuration(e.target.value, 0.2);
        durationValueDisplay.textContent = val + 's';
        frame.meta.duration = val + 's';
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordStoryflowHistoryMutation(project, isHistoryInput ? null : ('sf:dur:' + frameKey));
        scheduleAutoSave();
        updateStoryflowStats(project);
    };

    durationValueDisplay.ondblclick = () => {
        if (ro) return;
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0.2';
        input.step = '0.1';
        input.value = String(parseStoryflowDuration(frame.meta.duration, 3));
        input.className = 'story-meta-input';
        input.style.width = '48px';
        input.style.padding = '0';
        input.style.textAlign = 'center';

        let finished = false;
        const finishEdit = () => {
            if (finished) return;
            finished = true;
            _ensureStoryflowHistoryBaseline(project);
            const val = parseStoryflowDuration(input.value, 0.2);
            frame.meta.duration = val + 's';
            durationSlider.max = String(Math.max(60, Math.ceil(val)));
            durationSlider.value = String(val);
            durationValueDisplay.textContent = val + 's';
            if (input.parentNode === durationContainer) {
                durationContainer.replaceChild(durationValueDisplay, input);
            }
            _recordStoryflowHistoryMutation(project);
            scheduleAutoSave();
            updateStoryflowStats(project);
        };

        input.onblur = finishEdit;
        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.isComposing || e.keyCode === 229) return;
                input.blur();
            }
        };

        durationContainer.replaceChild(input, durationValueDisplay);
        input.focus();
        input.select();
    };

    durationContainer.append(durationSlider, durationValueDisplay);
    durationItem.append(durationLbl, durationContainer);

    // Camera Control
    const cameraItem = document.createElement('div');
    cameraItem.className = 'story-meta-item';
    const cameraLbl = document.createElement('div');
    cameraLbl.className = 'story-meta-label';
    cameraLbl.textContent = 'Camera';

    const cameraSelect = document.createElement('select');
    cameraSelect.className = 'story-meta-input';
    cameraSelect.disabled = ro;

    const cameraOptions = [
        'Static', 'Pan Left', 'Pan Right', 'Tilt Up', 'Tilt Down',
        'Zoom In', 'Zoom Out', 'Wide Shot', 'Medium Shot', 'Close Up',
        'Extreme Close Up', 'POV', 'Tracking', 'Crane/Boom',
    ];

    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = 'None';
    cameraSelect.appendChild(emptyOpt);

    let foundMatch = false;
    cameraOptions.forEach((opt) => {
        const option = document.createElement('option');
        option.value = opt;
        option.textContent = opt;
        if (frame.meta.camera === opt) {
            option.selected = true;
            foundMatch = true;
        }
        cameraSelect.appendChild(option);
    });

    if (frame.meta.camera && !foundMatch) {
        const customOption = document.createElement('option');
        customOption.value = frame.meta.camera;
        customOption.textContent = frame.meta.camera + ' (Custom)';
        customOption.selected = true;
        cameraSelect.appendChild(customOption);
    }

    cameraSelect.onchange = (e) => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.meta.camera = e.target.value;
        _recordStoryflowHistoryMutation(project);
        scheduleAutoSave();
    };

    cameraItem.append(cameraLbl, cameraSelect);

    const artistItem = document.createElement('div');
    artistItem.className = 'story-meta-item';
    const artistLbl = document.createElement('div');
    artistLbl.className = 'story-meta-label';
    artistLbl.textContent = 'Artist';
    const artistRow = document.createElement('div');
    artistRow.className = 'story-artist-row';
    const artistSelect = document.createElement('select');
    artistSelect.className = 'story-meta-input story-artist';
    fillWorkerSelect(artistSelect, frame.meta.artist || '');
    artistSelect.disabled = ro;
    artistSelect.addEventListener('pointerdown', (e) => e.stopPropagation());
    artistSelect.addEventListener('mousedown', (e) => e.stopPropagation());
    artistSelect.addEventListener('change', () => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.meta.artist = artistSelect.value;
        _recordStoryflowHistoryMutation(project);
        scheduleAutoSave();
        _syncStoryflowFilterControls(project);
        applyStoryflowFilters(project);
    });
    const artistApplyAll = document.createElement('button');
    artistApplyAll.type = 'button';
    artistApplyAll.className = 'story-apply-artist-all';
    artistApplyAll.title = t('storyAssignWorkerAll');
    artistApplyAll.setAttribute('aria-label', t('storyAssignWorkerAll'));
    artistApplyAll.hidden = ro;
    artistApplyAll.innerHTML = '<iconify-icon icon="lucide:check-check" width="14" height="14"></iconify-icon>';
    artistApplyAll.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
        if (!activeProject || !activeProject.data || !Array.isArray(activeProject.data.frames)) return;
        _ensureStoryflowHistoryBaseline(activeProject);
        const targetWorker = artistSelect.value || '';
        activeProject.data.frames.forEach((f) => {
            if (!f.meta) f.meta = {};
            f.meta.artist = targetWorker;
        });
        document.querySelectorAll('#storyflow-scroll-area select.story-artist').forEach((sel) => {
            sel.value = targetWorker;
        });
        _recordStoryflowHistoryMutation(activeProject);
        scheduleAutoSave();
        _syncStoryflowFilterControls(activeProject);
        applyStoryflowFilters(activeProject);
        const count = activeProject.data.frames.length;
        showToast(targetWorker
            ? `Assigned "${targetWorker}" to all ${count} cards.`
            : `Cleared assigned worker on all ${count} cards.`);
    });
    const artistManage = document.createElement('button');
    artistManage.type = 'button';
    artistManage.className = 'story-manage-artists';
    artistManage.title = t('storyManageWorkers');
    artistManage.hidden = ro;
    artistManage.innerHTML = '<iconify-icon icon="lucide:users" width="14" height="14"></iconify-icon>';
    artistManage.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        if (callHook('renderSharedWorkersList') === undefined && typeof window !== 'undefined' && typeof window.renderSharedWorkersList === 'function') {
            window.renderSharedWorkersList();
        }
        const overlay = document.getElementById('gantt-workers-modal-overlay');
        const newWorkerInput = document.getElementById('new-worker-input');
        if (overlay) {
            openModal(overlay, { initialFocus: newWorkerInput || null });
        }
    });
    artistRow.append(artistSelect, artistApplyAll, artistManage);
    artistItem.append(artistLbl, artistRow);

    metaGrid.append(durationItem, cameraItem, artistItem, createMetaItem('Audio', 'audio'));

    const printStatus = document.createElement('p');
    printStatus.className = 'story-print-status';
    printStatus.dataset.status = getMoodflowStatusKey(frame);
    printStatus.textContent = getMoodflowStatusLabel(frame);

    const actions = document.createElement('div');
    actions.className = 'story-card-actions';

    const togglesContainer = document.createElement('div');
    togglesContainer.style.display = 'flex';
    togglesContainer.style.gap = '0.5rem';
    togglesContainer.style.marginRight = 'auto';

    const btnApproved = document.createElement('button');
    btnApproved.textContent = 'Approved';
    btnApproved.className = 'story-toggle-btn ' + (frame.meta.status === 'approved' ? 'approved-active' : '');
    btnApproved.setAttribute('aria-pressed', frame.meta.status === 'approved' ? 'true' : 'false');
    btnApproved.disabled = ro;

    const btnWip = document.createElement('button');
    btnWip.textContent = 'Wip';
    btnWip.className = 'story-toggle-btn ' + (frame.meta.status === 'wip' ? 'wip-active' : '');
    btnWip.setAttribute('aria-pressed', frame.meta.status === 'wip' ? 'true' : 'false');
    btnWip.disabled = ro;

    const patchCardStatus = () => {
        const status = frame.meta ? frame.meta.status : null;
        const isApproved = status === 'approved';
        const isWip = status === 'wip';

        btnApproved.className = 'story-toggle-btn ' + (isApproved ? 'approved-active' : '');
        btnApproved.setAttribute('aria-pressed', isApproved ? 'true' : 'false');
        btnWip.className = 'story-toggle-btn ' + (isWip ? 'wip-active' : '');
        btnWip.setAttribute('aria-pressed', isWip ? 'true' : 'false');
        card.dataset.status = isApproved ? 'approved' : (isWip ? 'wip' : 'none');

        if (printStatus) {
            printStatus.textContent = `Status: ${isApproved ? 'Approved' : (isWip ? 'WIP' : 'Not Started')}`;
        }

        const minimapFrames = document.querySelectorAll('#storyflow-minimap-track .minimap-frame');
        const miniframe = minimapFrames[index];
        if (miniframe) {
            miniframe.classList.toggle('status-approved', isApproved);
            miniframe.classList.toggle('status-wip', isWip);
            miniframe.classList.toggle('status-not-started', !isApproved && !isWip);
            const approvedLight = miniframe.querySelector('.light-approved');
            if (approvedLight) {
                approvedLight.className = `minimap-status-light light-approved status-approved-light ${isApproved ? 'on is-on' : 'off is-off'}`;
                const lbl = t(isApproved ? 'storyStatusApprovedOn' : 'storyStatusApprovedOff');
                approvedLight.setAttribute('aria-label', lbl);
                approvedLight.title = lbl;
            }
            const wipLight = miniframe.querySelector('.light-wip');
            if (wipLight) {
                wipLight.className = `minimap-status-light light-wip status-wip-light ${isWip ? 'on is-on' : 'off is-off'}`;
                const lbl = t(isWip ? 'storyStatusWipOn' : 'storyStatusWipOff');
                wipLight.setAttribute('aria-label', lbl);
                wipLight.title = lbl;
            }
        }

        updateStoryflowStats(project);
        applyStoryflowFilters(project);
    };

    btnApproved.onclick = () => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.meta.status = frame.meta.status === 'approved' ? null : 'approved';
        _recordStoryflowHistoryMutation(project);
        _syncStoryFrameStatusToLinkedGantt(project, frame);
        scheduleAutoSave();
        patchCardStatus();
    };

    btnWip.onclick = () => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.meta.status = frame.meta.status === 'wip' ? null : 'wip';
        _recordStoryflowHistoryMutation(project);
        _syncStoryFrameStatusToLinkedGantt(project, frame);
        scheduleAutoSave();
        patchCardStatus();
    };

    togglesContainer.append(btnApproved, btnWip);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'selection-tool-btn';
    deleteBtn.hidden = ro;
    deleteBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="16" height="16" style="color:#ef4444"></iconify-icon>`;
    deleteBtn.onclick = () => {
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        const [removed] = project.data.frames.splice(index, 1);
        if (removed && state.storyflowSelectedFrameId != null && String(state.storyflowSelectedFrameId) === String(removed.id ?? index)) {
            state.storyflowSelectedFrameId = null;
        }
        _recordStoryflowHistoryMutation(project);
        renderStoryflowView(project);
        saveToBrowser();
    };

    actions.append(togglesContainer, deleteBtn);

    card.dataset.status = frame.meta.status === 'approved' ? 'approved' : (frame.meta.status === 'wip' ? 'wip' : 'none');
    card.append(header, imageSlot, sceneInput, titleInput, descArea, metaGrid, printStatus, actions);
    return card;
}

export function createStoryImageSlot(project, frame) {
    const ro = isShareReadOnly();
    const slot = document.createElement('div');
    slot.className = 'story-image-slot';

    const resolvedSlotImage = _resolveStoryFrameImage(frame);
    const hasValidSlotImage = _isSafeImageRenderSrc(resolvedSlotImage);
    if (hasValidSlotImage) {
        const safeSlotSrc = resolvedSlotImage.trim();
        const img = document.createElement('img');
        img.alt = frame.description || (frame.title ? `Frame: ${frame.title}` : 'Story frame image');
        img.dataset.src = safeSlotSrc;
        img.className = 'lazy-load';
        imageLazyObserver.observe(img);
        slot.appendChild(img);
        slot.classList.add('has-image');

        // Click on the image itself opens the lightbox
        img.addEventListener('click', (e) => {
            e.stopPropagation();
            openStoryLightbox(safeSlotSrc, frame.sketch || []);
        });
    } else {
        slot.innerHTML = `<iconify-icon icon="${ro ? 'lucide:image' : 'lucide:plus'}" width="24" height="24" style="color:var(--text-color-light)"></iconify-icon>`;
    }

    const overlay = document.createElement('div');
    overlay.className = 'story-image-overlay';
    if (ro && !hasValidSlotImage) overlay.hidden = true;

    const uploadBtn = document.createElement('button');
    uploadBtn.className = 'story-image-overlay-btn';
    uploadBtn.title = t('uploadFromComputer');
    uploadBtn.hidden = ro;
    uploadBtn.innerHTML = `<iconify-icon icon="lucide:upload" width="20" height="20"></iconify-icon>`;
    uploadBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        const promptInput = dom.promptImageInput || document.getElementById('prompt-image-input');
        if (!promptInput) return;
        promptInput.value = '';
        promptInput.oncancel = null;
        promptInput.onchange = (ev) => {
            promptInput.onchange = null;
            const file = ev.target && ev.target.files ? ev.target.files[0] : null;
            if (ev.target) ev.target.value = '';
            if (!file) return;
            handleImageFile(file, (dataUrl) => {
                _ensureStoryflowHistoryBaseline(project);
                frame.image = _storeStoryFrameImage(dataUrl);
                delete frame.imageId;
                markBoardDirty(project.id);
                _recordStoryflowHistoryMutation(project);
                renderStoryflowView(project);
                saveToBrowser();
            });
        };
        promptInput.click();
    };

    // Zoom / preview button (only shown when an image is loaded)
    const zoomBtn = document.createElement('button');
    zoomBtn.className = 'story-image-overlay-btn';
    zoomBtn.title = t('storyPreviewFullSize');
    zoomBtn.style.display = hasValidSlotImage ? '' : 'none';
    zoomBtn.innerHTML = `<iconify-icon icon="lucide:zoom-in" width="20" height="20"></iconify-icon>`;
    zoomBtn.onclick = (e) => {
        e.stopPropagation();
        if (hasValidSlotImage) openStoryLightbox(resolvedSlotImage.trim(), frame.sketch || []);
    };

    // Drag & Drop
    slot.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (ro) return;
        slot.classList.add('drag-over');
    });

    slot.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
    });

    slot.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
        if (ro) return;
        const file = e.dataTransfer.files[0];
        handleImageFile(file, (dataUrl) => {
            _ensureStoryflowHistoryBaseline(project);
            frame.image = _storeStoryFrameImage(dataUrl);
            delete frame.imageId;
            markBoardDirty(project.id);
            _recordStoryflowHistoryMutation(project);
            renderStoryflowView(project);
            saveToBrowser();
        });
    });

    const libraryBtn = document.createElement('button');
    libraryBtn.className = 'story-image-overlay-btn';
    libraryBtn.title = t('selectFromAssetLibrary');
    libraryBtn.hidden = ro;
    libraryBtn.innerHTML = `<iconify-icon icon="lucide:library" width="20" height="20"></iconify-icon>`;
    libraryBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        openAssetLibrary((selectedImage) => {
            _ensureStoryflowHistoryBaseline(project);
            frame.image = _storeStoryFrameImage(selectedImage);
            delete frame.imageId;
            markBoardDirty(project.id);
            _recordStoryflowHistoryMutation(project);
            renderStoryflowView(project);
            saveToBrowser();
        });
    };

    const removeBtn = document.createElement('button');
    removeBtn.className = 'story-image-overlay-btn';
    removeBtn.title = t('removeImage');
    removeBtn.hidden = ro;
    removeBtn.style.display = (!ro && frame.image) ? '' : 'none';
    removeBtn.innerHTML = `<iconify-icon icon="lucide:trash-2" width="20" height="20"></iconify-icon>`;
    removeBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.image = null;
        delete frame.imageId;
        frame.sketch = [];
        markBoardDirty(project.id);
        _recordStoryflowHistoryMutation(project);
        renderStoryflowView(project);
        saveToBrowser();
    };

    const sketch = document.createElement('canvas');
    sketch.className = 'story-sketch';

    let currentSketchColor = STORY_SKETCH_SWATCHES[0].color;
    let currentSketchWidth = 4;

    const sketchToolbar = document.createElement('div');
    sketchToolbar.className = 'story-sketch-toolbar';
    sketchToolbar.setAttribute('role', 'toolbar');
    sketchToolbar.setAttribute('aria-label', t('storySketchToolsAria'));
    sketchToolbar.hidden = ro;
    sketchToolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
    sketchToolbar.addEventListener('click', (e) => e.stopPropagation());

    const swatchGroup = document.createElement('div');
    swatchGroup.className = 'story-sketch-group';
    swatchGroup.setAttribute('role', 'group');
    swatchGroup.setAttribute('aria-label', t('storySketchColorAria'));
    const swatchBtns = [];
    STORY_SKETCH_SWATCHES.forEach((sw, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'story-sketch-swatch' + (idx === 0 ? ' is-active' : '');
        b.dataset.color = sw.color;
        b.setAttribute('aria-label', `${t('storySketchColorAria')}: ${sw.label}`);
        b.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
        b.title = sw.label;
        b.style.background = sw.color;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            currentSketchColor = sw.color;
            swatchBtns.forEach((btn) => {
                const active = btn === b;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        });
        swatchBtns.push(b);
        swatchGroup.appendChild(b);
    });

    const widthGroup = document.createElement('div');
    widthGroup.className = 'story-sketch-group';
    widthGroup.setAttribute('role', 'group');
    widthGroup.setAttribute('aria-label', t('storyStrokeWidthAria'));
    const widthBtns = [];
    STORY_SKETCH_WIDTHS.forEach((w) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'story-sketch-width' + (w === currentSketchWidth ? ' is-active' : '');
        b.dataset.width = String(w);
        b.setAttribute('aria-label', `${t('storyStrokeWidthAria')} ${w}px`);
        b.setAttribute('aria-pressed', w === currentSketchWidth ? 'true' : 'false');
        b.title = `${w}px`;
        b.textContent = `${w}`;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            currentSketchWidth = w;
            widthBtns.forEach((btn) => {
                const active = btn === b;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        });
        widthBtns.push(b);
        widthGroup.appendChild(b);
    });

    const undoSketchBtn = document.createElement('button');
    undoSketchBtn.type = 'button';
    undoSketchBtn.className = 'story-sketch-action story-sketch-undo';
    undoSketchBtn.setAttribute('aria-label', t('storyUndoLastStrokeAria'));
    undoSketchBtn.title = t('storyUndoStroke');
    undoSketchBtn.innerHTML = '<iconify-icon icon="lucide:undo-2" width="14" height="14" aria-hidden="true"></iconify-icon>';

    const clearSketchBtn = document.createElement('button');
    clearSketchBtn.type = 'button';
    clearSketchBtn.className = 'story-sketch-action story-sketch-clear';
    clearSketchBtn.setAttribute('aria-label', t('storyClearSketch'));
    clearSketchBtn.title = t('storyClearSketch');
    clearSketchBtn.innerHTML = '<iconify-icon icon="lucide:eraser" width="14" height="14" aria-hidden="true"></iconify-icon>';

    const sketchDone = document.createElement('button');
    sketchDone.type = 'button';
    sketchDone.className = 'story-sketch-done';
    sketchDone.textContent = t('noteEditorDone');
    sketchDone.hidden = ro;

    sketchToolbar.append(swatchGroup, widthGroup, undoSketchBtn, clearSketchBtn, sketchDone);

    const paintFrameSketch = () => {
        renderSketchToCanvas(sketch, frame.sketch || [], slot.clientWidth || 320, slot.clientHeight || 180);
    };

    undoSketchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro || !Array.isArray(frame.sketch) || frame.sketch.length === 0) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.sketch.pop();
        _recordStoryflowHistoryMutation(project);
        paintFrameSketch();
        saveToBrowser();
    });

    clearSketchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ro) return;
        _ensureStoryflowHistoryBaseline(project);
        frame.sketch = [];
        _recordStoryflowHistoryMutation(project);
        paintFrameSketch();
        saveToBrowser();
    });

    let activeStroke = null;
    const sketchPoint = (e) => {
        const rect = sketch.getBoundingClientRect();
        return {
            x: Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || 1))),
            y: Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || 1))),
        };
    };
    const finishSketchStroke = (e) => {
        if (!activeStroke || ro) return;
        if (e && e.pointerId !== undefined) {
            try { sketch.releasePointerCapture(e.pointerId); } catch (_) {}
        }
        if (activeStroke.points.length >= 2) {
            if (!frame.sketch) frame.sketch = [];
            if (!frame.sketch.includes(activeStroke)) frame.sketch.push(activeStroke);
            _recordStoryflowHistoryMutation(project);
            saveToBrowser();
        } else if (Array.isArray(frame.sketch)) {
            frame.sketch = frame.sketch.filter((stroke) => stroke !== activeStroke);
        }
        activeStroke = null;
        paintFrameSketch();
    };
    sketch.addEventListener('pointerdown', (e) => {
        if (ro || !slot.classList.contains('is-sketching')) return;
        e.preventDefault();
        e.stopPropagation();
        _ensureStoryflowHistoryBaseline(project);
        try { sketch.setPointerCapture(e.pointerId); } catch (_) {}
        activeStroke = { color: currentSketchColor, width: currentSketchWidth, points: [sketchPoint(e)] };
    });
    sketch.addEventListener('pointermove', (e) => {
        if (!activeStroke || ro) return;
        activeStroke.points.push(sketchPoint(e));
        frame.sketch = [...(frame.sketch || []).filter((stroke) => stroke !== activeStroke), activeStroke];
        paintFrameSketch();
    });
    sketch.addEventListener('pointerup', finishSketchStroke);
    sketch.addEventListener('pointercancel', finishSketchStroke);
    sketchDone.addEventListener('click', (e) => {
        e.stopPropagation();
        slot.classList.remove('is-sketching');
    });
    slot.append(sketch, sketchToolbar);
    requestAnimationFrame(paintFrameSketch);

    const drawOnFrameBtn = document.createElement('button');
    drawOnFrameBtn.type = 'button';
    drawOnFrameBtn.className = 'story-image-overlay-btn story-sketch-toggle';
    drawOnFrameBtn.title = t('storyDrawOnFrame');
    drawOnFrameBtn.hidden = ro;
    drawOnFrameBtn.innerHTML = `<iconify-icon icon="lucide:pencil" width="20" height="20"></iconify-icon>`;
    drawOnFrameBtn.onclick = (e) => {
        e.stopPropagation();
        if (ro) return;
        slot.classList.add('is-sketching');
        paintFrameSketch();
    };

    overlay.append(uploadBtn, zoomBtn, libraryBtn, drawOnFrameBtn, removeBtn);
    slot.appendChild(overlay);

    // Support paste on slot via a single module-level target to prevent leaked listeners
    slot.addEventListener('mouseenter', () => {
        if (typeof window !== 'undefined') window._hoveredStorySlot = { project, frame };
    });
    slot.addEventListener('mouseleave', () => {
        if (typeof window !== 'undefined' && window._hoveredStorySlot && window._hoveredStorySlot.frame === frame) {
            window._hoveredStorySlot = null;
        }
    });

    return slot;
}

// --- MOODFLOW EXPORTS (sheet HTML, PDF, print) ---

export function escapeExportHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function getMoodflowStatusKey(frame) {
    const status = frame && frame.meta && frame.meta.status;
    return status === 'approved' || status === 'wip' ? status : 'none';
}

export function getMoodflowStatusLabel(frame) {
    return MOODFLOW_STATUS_LABELS[getMoodflowStatusKey(frame)];
}

// Durations are stored as "5s" by the UI and as "5" by older frames; show both as "5s".
export function formatMoodflowDuration(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return '';
    return /^\d+(\.\d+)?$/.test(text) ? text + 's' : text;
}

export function getMoodflowTotalSeconds(frames) {
    const sum = frames.reduce((acc, frame) => {
        const val = parseFloat(frame && frame.meta && frame.meta.duration);
        return acc + (Number.isFinite(val) && val > 0 ? val : 0);
    }, 0);
    return Math.round(sum * 10) / 10;
}

export function formatMoodflowTotalDuration(totalSeconds) {
    const clean = Math.round((Number(totalSeconds) || 0) * 10) / 10;
    if (clean < 60) return clean + 's';
    const mins = Math.floor(clean / 60);
    const rem = Math.round((clean - mins * 60) * 10) / 10;
    return `${clean}s (${mins}m ${rem}s)`;
}

export function formatMoodflowExportDate(date) {
    return (date || new Date()).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// Sketch strokes are stored per frame as [{ color, width, points: [{ x, y }] }] with x and y in 0..1 of the image slot.
export function getMoodflowSketchStrokes(frame) {
    const strokes = frame && Array.isArray(frame.sketch) ? frame.sketch : [];
    const clamp = (n) => Math.min(1, Math.max(0, n));
    return strokes.map((stroke) => {
        const points = (stroke && Array.isArray(stroke.points) ? stroke.points : [])
            .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
            .map((p) => ({ x: clamp(p.x), y: clamp(p.y) }));
        const color = stroke && typeof stroke.color === 'string' && /^#[0-9a-f]{6}$/i.test(stroke.color) ? stroke.color : MOODFLOW_EXPORT_THEME.sketchColor;
        const width = stroke && Number.isFinite(Number(stroke.width)) ? Math.max(1, Math.min(16, Number(stroke.width))) : 4;
        return { color, width, points };
    }).filter((stroke) => stroke.points.length >= 2);
}

export function buildMoodflowSheetCss() {
    const d = MOODFLOW_EXPORT_THEME.dark;
    const l = MOODFLOW_EXPORT_THEME.light;
    const heading = MOODFLOW_EXPORT_THEME.headingStack;
    return `
:root { --bg:${d.bg}; --surface:${d.surface}; --text:${d.text}; --muted:${d.muted}; --gold:${d.gold}; --gold-text:${d.goldText}; --cobalt:${d.cobalt}; --on-gold:${d.onGold}; }
*, *::before, *::after { box-sizing:border-box; border-radius:0; }
html { -webkit-text-size-adjust:100%; background:var(--bg); }
body { margin:0; padding:32px 24px; background:var(--bg); color:var(--text); font-family:${MOODFLOW_EXPORT_THEME.bodyStack}; font-size:14px; line-height:1.5; }
.sheet-header { padding-bottom:16px; margin-bottom:24px; border-bottom:4px solid var(--gold); }
.sheet-kicker { margin:0 0 8px; font:700 12px/16px ${heading}; letter-spacing:0.12em; text-transform:uppercase; color:var(--muted); }
.sheet-header h1 { margin:0 0 16px; font:900 32px/1.1 ${heading}; overflow-wrap:anywhere; }
.sheet-meta { display:flex; flex-wrap:wrap; gap:8px 32px; margin:0; }
.sheet-meta dt { font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); }
.sheet-meta dd { margin:0; font:700 16px/24px ${heading}; }
.sheet-meta dd.key { color:var(--gold-text); }
.table-wrap { overflow-x:auto; border:1px solid var(--surface); }
.table-wrap:focus-visible { outline:2px solid var(--cobalt); outline-offset:2px; }
table { border-collapse:collapse; width:100%; min-width:960px; }
caption { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
thead th { padding:12px 16px; background:var(--surface); color:var(--text); font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; text-align:left; white-space:nowrap; }
tbody th, tbody td { padding:16px; vertical-align:top; text-align:left; border-bottom:1px solid var(--surface); }
tbody tr:last-child th, tbody tr:last-child td { border-bottom:0; }
tbody th.col-index { width:56px; font:900 24px/1 ${heading}; color:var(--gold-text); }
.frame-title { font:700 16px/24px ${heading}; min-width:128px; max-width:200px; overflow-wrap:anywhere; }
.notes { min-width:240px; max-width:360px; line-height:1.6; overflow-wrap:anywhere; }
.nowrap { white-space:nowrap; }
.col-text { min-width:104px; overflow-wrap:anywhere; }
.muted { color:var(--muted); }
.visual { position:relative; width:192px; aspect-ratio:16 / 9; background:var(--surface); overflow:hidden; border-radius:0; }
.visual img { display:block; width:100%; height:100%; object-fit:cover; border-radius:0; }
.visual .sketch { position:absolute; left:0; top:0; width:100%; height:100%; }
.visual .placeholder { display:flex; align-items:center; justify-content:center; width:100%; height:100%; color:var(--muted); font-size:12px; border-radius:0; }
.status { display:inline-block; padding:4px 8px; border:2px solid var(--muted); font:700 12px/16px ${heading}; letter-spacing:0.06em; text-transform:uppercase; white-space:nowrap; border-radius:0; }
.status-approved { background:var(--gold); border-color:var(--gold); color:var(--on-gold); }
.status-wip { border-color:var(--cobalt); color:var(--text); }
.status-none { border-color:var(--muted); color:var(--muted); }
.sheet-footer { margin-top:32px; padding-top:16px; border-top:1px solid var(--surface); color:var(--muted); font-size:12px; }
@media (max-width:700px) {
  body { padding:16px; }
  .sheet-header h1 { font-size:24px; }
  table { min-width:0; }
  thead { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); }
  table, tbody, tr, th, td { display:block; }
  .col-text { min-width:0; }
  tbody tr { display:grid; gap:12px; padding:16px; border-bottom:1px solid var(--surface); }
  tbody th, tbody td { padding:0; border:0; }
  tbody th.col-index { width:auto; }
  td[data-label]::before { content:attr(data-label); display:block; margin-bottom:4px; font:700 12px/16px ${heading}; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); }
  .frame-title, .notes { min-width:0; max-width:none; }
  .visual { width:100%; max-width:320px; }
}
@media print {
  :root { --bg:${l.bg}; --surface:${l.surface}; --text:${l.text}; --muted:${l.muted}; --gold-text:${l.goldText}; --cobalt:${l.cobalt}; --on-gold:${l.onGold}; }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { padding:0; }
  .table-wrap { overflow:visible; border:0; }
  table { min-width:0; }
  thead { display:table-header-group; }
  tr { break-inside:avoid; page-break-inside:avoid; }
  @page { size:A4 landscape; margin:12mm; }
}
`;
}

export function buildMoodflowSheetRow(frame, index) {
    const n = index + 1;
    const meta = (frame && frame.meta) || {};
    const title = String((frame && frame.title) || '');
    const description = String((frame && frame.description) || '');
    const value = (text, className) => {
        const clean = String(text == null ? '' : text).trim();
        return clean ? escapeExportHtml(clean) : `<span class="muted${className ? ' ' + className : ''}">${MOODFLOW_EMPTY_VALUE}</span>`;
    };

    const strokes = getMoodflowSketchStrokes(frame);
    const sketchSvg = strokes.length
        ? `<svg class="sketch" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${strokes.map((stroke) => `<polyline points="${stroke.points.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ')}" fill="none" stroke="${stroke.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" /> `).join('')}</svg>`
        : '';
    const resolvedImg = _resolveStoryFrameImage(frame);
    const visualBase = resolvedImg
        ? `<img src="${escapeExportHtml(resolvedImg)}" alt="${escapeExportHtml(title || 'Frame ' + n)}" width="192" height="108">`
        : '<div class="placeholder">No image</div>';

    const titleCell = title.trim() ? escapeExportHtml(title) : '<span class="muted">Untitled</span>';
    const notesCell = description.trim() ? escapeExportHtml(description).replace(/\r\n|\r|\n/g, '<br>') : '<span class="muted">No notes</span>';
    const statusKey = getMoodflowStatusKey(frame);

    return `
      <tr>
        <th scope="row" class="col-index" data-label="#">${n}</th>
        <td class="frame-title" data-label="Frame title">${titleCell}</td>
        <td data-label="Visual"><div class="visual">${visualBase}${sketchSvg}</div></td>
        <td class="notes" data-label="Action / Notes">${notesCell}</td>
        <td class="nowrap" data-label="Duration">${value(formatMoodflowDuration(meta.duration))}</td>
        <td class="col-text" data-label="Camera">${value(meta.camera)}</td>
        <td class="col-text" data-label="Artist">${value(meta.artist)}</td>
        <td class="col-text" data-label="Audio">${value(meta.audio)}</td>
        <td data-label="Status"><span class="status status-${statusKey}">${MOODFLOW_STATUS_LABELS[statusKey]}</span></td>
      </tr>`;
}

// Pure: returns the full HTML document for the Moodflow sheet.
export function buildMoodflowSheetHtml(project, exportDate) {
    const frames = project && project.data && Array.isArray(project.data.frames) ? project.data.frames : [];
    const projectName = (project && project.name) || 'Moodflow Export';
    const dateText = exportDate || formatMoodflowExportDate();
    const totalText = formatMoodflowTotalDuration(getMoodflowTotalSeconds(frames));
    const frameCountText = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;
    const safeName = escapeExportHtml(projectName);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeName} (Moodflow sheet)</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${MOODFLOW_EXPORT_THEME.fontsHref}">
<style>${buildMoodflowSheetCss()}</style>
</head>
<body>
  <header class="sheet-header">
    <p class="sheet-kicker">Moodflow</p>
    <h1>${safeName}</h1>
    <dl class="sheet-meta">
      <div><dt>Date</dt><dd>${escapeExportHtml(dateText)}</dd></div>
      <div><dt>Frames</dt><dd class="key">${escapeExportHtml(frameCountText)}</dd></div>
      <div><dt>Total duration</dt><dd class="key">${escapeExportHtml(totalText)}</dd></div>
    </dl>
  </header>
  <main>
    <div class="table-wrap" tabindex="0" role="region" aria-label="Moodflow frames table, scrollable">
      <table>
        <caption>Frames of ${safeName}</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Frame title</th>
            <th scope="col">Visual</th>
            <th scope="col">Action / Notes</th>
            <th scope="col">Duration</th>
            <th scope="col">Camera</th>
            <th scope="col">Artist</th>
            <th scope="col">Audio</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>${frames.map(buildMoodflowSheetRow).join('')}
        </tbody>
      </table>
    </div>
  </main>
  <footer class="sheet-footer">Exported from Moodinfinite</footer>
</body>
</html>`;
}

// Builds the Moodflow PDF (one frame per page, continued pages for long notes) and returns the jsPDF doc.
export function buildStoryflowPdf(project, exportDate) {
    const frames = project && project.data && Array.isArray(project.data.frames) ? project.data.frames : [];
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
    const T = MOODFLOW_EXPORT_THEME;
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 16;
    const contentWidth = pageWidth - margin * 2;
    const headerHeight = 40;
    const footerY = pageHeight - 8;
    const projectName = (project && project.name) || 'Moodflow Export';
    const dateText = exportDate || formatMoodflowExportDate();
    const totalText = formatMoodflowTotalDuration(getMoodflowTotalSeconds(frames));
    const frameCountText = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;

    const fill = (hex) => doc.setFillColor(...moodflowHexToRgb(hex));
    const ink = (hex) => doc.setTextColor(...moodflowHexToRgb(hex));
    const stroke = (hex) => doc.setDrawColor(...moodflowHexToRgb(hex));

    // Draws a row of differently coloured text segments on one baseline.
    const textRun = (segments, x, y) => {
        let cursor = x;
        segments.forEach(([text, color]) => {
            ink(color);
            doc.text(text, cursor, y);
            cursor += doc.getTextWidth(text);
        });
    };

    const drawPageChrome = (index, continued) => {
        fill(T.light.bg);
        doc.rect(0, 0, pageWidth, pageHeight, 'F');
        fill(T.dark.bg);
        doc.rect(0, 0, pageWidth, headerHeight, 'F');
        fill(T.dark.gold);
        doc.rect(0, headerHeight, pageWidth, 1.5, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(18);
        const nameLines = doc.splitTextToSize(projectName, contentWidth - 48).slice(0, 2);
        ink(T.dark.text);
        doc.text(nameLines, margin, 16, { lineHeightFactor: 1.2 });

        doc.setFontSize(14);
        ink(T.dark.gold);
        doc.text(`${String(index + 1).padStart(2, '0')} / ${String(frames.length).padStart(2, '0')}`, pageWidth - margin, 16, { align: 'right' });
        if (continued) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            ink(T.dark.muted);
            doc.text('Continued', pageWidth - margin, 22, { align: 'right' });
        }

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const sep = ['    |    ', T.dark.muted];
        textRun([
            ['MOODFLOW', T.dark.muted], sep,
            [dateText, T.dark.text], sep,
            [frameCountText, T.dark.gold], sep,
            ['Total ' + totalText, T.dark.gold],
        ], margin, headerHeight - 8);
    };

    const drawVisual = (frame, x, y, w, h) => {
        fill(T.light.surface);
        doc.rect(x, y, w, h, 'F');
        let placed = false;
        const resolvedImg = _resolveStoryFrameImage(frame);
        if (resolvedImg) {
            try {
                const props = doc.getImageProperties(resolvedImg);
                const scale = Math.max(w / props.width, h / props.height);
                const iw = props.width * scale;
                const ih = props.height * scale;
                doc.saveGraphicsState();
                doc.rect(x, y, w, h, null);
                doc.clip();
                doc.discardPath();
                doc.addImage(resolvedImg, props.fileType, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih, undefined, 'FAST');
                doc.restoreGraphicsState();
                placed = true;
            } catch (e) {
                console.error('Could not add image to PDF', e);
                try { doc.restoreGraphicsState(); } catch (_restoreError) { /* no saved state */ }
            }
        }
        if (!placed) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            ink(T.light.muted);
            doc.text(frame.image ? 'Image could not be exported' : 'No image', x + w / 2, y + h / 2, { align: 'center' });
        }
        const strokes = getMoodflowSketchStrokes(frame);
        if (strokes.length) {
            doc.setLineCap('round');
            doc.setLineJoin('round');
            doc.setLineWidth(w * 0.012);
            strokes.forEach((s) => {
                stroke(s.color);
                const first = s.points[0];
                const rel = s.points.slice(1).map((p, i) => [(p.x - s.points[i].x) * w, (p.y - s.points[i].y) * h]);
                doc.lines(rel, x + first.x * w, y + first.y * h, [1, 1], 'S', false);
            });
        }
        stroke(T.light.text);
        doc.setLineWidth(0.3);
        doc.rect(x, y, w, h, 'S');
    };

    // Label above a value; returns the height used.
    const drawField = (label, text, x, y, width) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text(label.toUpperCase(), x, y);
        const clean = String(text == null ? '' : text).trim();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(11);
        ink(clean ? T.light.text : T.light.muted);
        const lines = doc.splitTextToSize(clean || MOODFLOW_EMPTY_VALUE, width);
        doc.text(lines, x, y + 5);
        return 5 + lines.length * 5;
    };

    const drawStatusChip = (frame, x, y) => {
        const key = getMoodflowStatusKey(frame);
        const label = MOODFLOW_STATUS_LABELS[key];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        const w = doc.getTextWidth(label) + 8;
        if (key === 'approved') {
            fill(T.light.gold);
            doc.rect(x, y, w, 7, 'F');
            ink(T.light.onGold);
        } else {
            stroke(key === 'wip' ? T.light.cobalt : T.light.muted);
            doc.setLineWidth(0.6);
            doc.rect(x, y, w, 7, 'S');
            ink(key === 'wip' ? T.light.text : T.light.muted);
        }
        doc.text(label, x + 4, y + 4.9);
    };

    frames.forEach((frame, index) => {
        if (index > 0) doc.addPage();
        const meta = frame.meta || {};
        drawPageChrome(index, false);

        let y = headerHeight + 16;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(20);
        ink(T.light.text);
        const titleLines = doc.splitTextToSize(frame.title || `Frame ${index + 1}`, contentWidth).slice(0, 3);
        doc.text(titleLines, margin, y, { lineHeightFactor: 1.2 });
        y += titleLines.length * 8 + 4;

        const visualHeight = contentWidth * 9 / 16;
        drawVisual(frame, margin, y, contentWidth, visualHeight);
        y += visualHeight + 10;

        const colWidth = (contentWidth - 16) / 3;
        const rowOne = Math.max(
            drawField('Duration', formatMoodflowDuration(meta.duration), margin, y, colWidth),
            drawField('Camera', meta.camera, margin + colWidth + 8, y, colWidth),
            drawField('Artist', meta.artist, margin + (colWidth + 8) * 2, y, colWidth)
        );
        y += rowOne + 4;
        const audioHeight = drawField('Audio', meta.audio, margin, y, colWidth * 2 + 8);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text('STATUS', margin + (colWidth + 8) * 2, y);
        drawStatusChip(frame, margin + (colWidth + 8) * 2, y + 2);
        y += Math.max(audioHeight, 11) + 6;

        stroke(T.light.text);
        doc.setLineWidth(0.3);
        doc.line(margin, y, pageWidth - margin, y);
        y += 8;

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        ink(T.light.muted);
        doc.text('ACTION / NOTES', margin, y);
        y += 6;

        const description = String(frame.description || '').trim();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(11);
        ink(description ? T.light.text : T.light.muted);
        const lines = doc.splitTextToSize(description || 'No notes', contentWidth);
        lines.forEach((line) => {
            if (y > pageHeight - 20) {
                doc.addPage();
                drawPageChrome(index, true);
                y = headerHeight + 16;
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(11);
                ink(description ? T.light.text : T.light.muted);
            }
            doc.text(line, margin, y);
            y += 5.4;
        });
    });

    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        ink(T.light.muted);
        doc.text('Exported from Moodinfinite', margin, footerY);
        doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin, footerY, { align: 'right' });
    }
    return doc;
}

export function saveStoryflowAsPdf(project) {
    if (!project || !project.data || !project.data.frames || project.data.frames.length === 0) {
        showToast('StoryFlow is empty, nothing to export.', 'error');
        return;
    }

    showToast('Generating PDF...');
    const doc = buildStoryflowPdf(project);
    const fileName = `${project.name || 'storyflow'}.pdf`;
    doc.save(fileName);
    window.MoodMetrics?.track?.('export_pdf', { boardType: project?.type });
    showToast('StoryFlow exported as PDF.');
}

export function exportMoodflowAsSheet(project) {
    if (!project || !project.data || !project.data.frames || project.data.frames.length === 0) {
        showToast('Moodflow is empty, nothing to export.', 'error');
        return;
    }

    showToast('Generating sheet export...');

    const projectName = project.name || 'Moodflow Export';
    const html = buildMoodflowSheetHtml(project, formatMoodflowExportDate());

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectName.replace(/[^a-z0-9\-_. ]/gi, '_')}_sheet.html`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Sheet exported as "${a.download}".`);
}

// --- STORYFLOW MINIMAP LOGIC ---

export function updateStoryflowMinimapViewport() {
    if (typeof document === 'undefined') return;
    const scrollArea = document.getElementById('storyflow-scroll-area');
    const minimapTrack = document.getElementById('storyflow-minimap-track');
    const minimapViewport = document.getElementById('storyflow-minimap-viewport');
    const containerEl = dom.storyflowContainer || document.getElementById('storyflow-container');

    if (!scrollArea || !minimapTrack || !minimapViewport || !containerEl || containerEl.style.display === 'none') return;

    const scrollRatio = scrollArea.scrollLeft / (scrollArea.scrollWidth - scrollArea.clientWidth);
    const minimapWidth = minimapTrack.clientWidth;

    const viewportWidthRatio = scrollArea.clientWidth / scrollArea.scrollWidth;
    let viewportWidth = minimapWidth * viewportWidthRatio;

    viewportWidth = Math.max(20, Math.min(viewportWidth, minimapWidth));
    minimapViewport.style.width = `${viewportWidth}px`;

    let maxLeft = minimapWidth - viewportWidth;
    if (maxLeft < 0) maxLeft = 0;

    const viewportLeft = (isNaN(scrollRatio) || !isFinite(scrollRatio)) ? 0 : scrollRatio * maxLeft;
    minimapViewport.style.left = `${viewportLeft}px`;
}

export function updateStoryflowStats(project) {
    if (typeof document === 'undefined' || !project || !project.data || !Array.isArray(project.data.frames)) return;
    const framesCountEl = document.getElementById('stats-frames-count');
    const totalDurEl = document.getElementById('stats-total-duration');
    const avgDurEl = document.getElementById('stats-avg-duration');
    const completionEl = document.getElementById('stats-completion');
    const approvedEl = document.getElementById('stats-approved');
    const wipEl = document.getElementById('stats-wip');
    const notStartedEl = document.getElementById('stats-not-started');

    if (!framesCountEl || !totalDurEl || !avgDurEl || !completionEl) return;

    let totalDuration = 0;
    let completedFrames = 0;
    let approvedFrames = 0;
    let wipFrames = 0;
    let notStartedFrames = 0;

    project.data.frames.forEach((frame) => {
        const d = parseFloat(frame.meta?.duration);
        totalDuration += (Number.isFinite(d) && d > 0) ? d : 0;
        if (frame.image || (frame.title && frame.description)) completedFrames++;

        if (frame.meta?.status === 'approved') {
            approvedFrames++;
        } else if (frame.meta?.status === 'wip') {
            wipFrames++;
        } else {
            notStartedFrames++;
        }
    });

    totalDuration = Math.round(totalDuration * 10) / 10;
    const total = project.data.frames.length;
    framesCountEl.textContent = `${total} Frames`;
    totalDurEl.textContent = `${totalDuration}s Total`;
    avgDurEl.textContent = `${total > 0 ? (totalDuration / total).toFixed(1) : 0}s Avg`;
    completionEl.textContent = `${total > 0 ? Math.round((completedFrames / total) * 100) : 0}% Ready`;

    if (approvedEl && wipEl && notStartedEl) {
        approvedEl.textContent = `${total > 0 ? Math.round((approvedFrames / total) * 100) : 0}% Approved`;
        wipEl.textContent = `${total > 0 ? Math.round((wipFrames / total) * 100) : 0}% WIP`;
        notStartedEl.textContent = `${total > 0 ? Math.round((notStartedFrames / total) * 100) : 0}% Not Started`;
    }
    _syncStoryflowFilterControls(project);
}

const _storyflowFilters = new Map();

function _getStoryflowFilterState(project) {
    const key = (project && project.id) ? String(project.id) : 'default';
    let entry = _storyflowFilters.get(key);
    if (!entry) {
        entry = { artist: 'all', status: 'all', search: '' };
        _storyflowFilters.set(key, entry);
    }
    return entry;
}

function _formatShotLetter(idx) {
    let n = idx;
    let out = '';
    do {
        out = String.fromCharCode(65 + (n % 26)) + out;
        n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return out;
}

function _getFrameScene(frame) {
    if (!frame || typeof frame !== 'object') return '';
    if (frame.meta && typeof frame.meta.scene === 'string' && frame.meta.scene.trim()) {
        return frame.meta.scene.trim();
    }
    if (typeof frame.scene === 'string' && frame.scene.trim()) {
        return frame.scene.trim();
    }
    return '';
}

export function _computeStoryflowShotCodes(frames) {
    const codes = [];
    let sceneNum = 0;
    let shotIdx = 0;
    let prevKey = null;
    (frames || []).forEach((frame, i) => {
        const rawScene = _getFrameScene(frame);
        const key = rawScene || '__default__';
        if (i === 0 || key !== prevKey) {
            sceneNum += 1;
            shotIdx = 0;
            prevKey = key;
        } else {
            shotIdx += 1;
        }
        const sceneStr = String(sceneNum * 10).padStart(3, '0');
        codes.push(`${sceneStr}${_formatShotLetter(shotIdx)}`);
    });
    return codes;
}

function _syncStoryflowScenesAndShots(project) {
    if (typeof document === 'undefined' || !project || !project.data || !Array.isArray(project.data.frames)) return;
    const storyList = document.querySelector('#storyflow-scroll-area .storyflow-list');
    if (!storyList) return;
    const cards = Array.from(storyList.querySelectorAll('.story-card'));
    const frames = project.data.frames;
    const shotCodes = _computeStoryflowShotCodes(frames);

    storyList.querySelectorAll('.story-scene-divider').forEach((el) => el.remove());

    let prevSceneName = '';
    cards.forEach((card, i) => {
        const frame = frames[i];
        const sceneName = _getFrameScene(frame);
        card.dataset.scene = sceneName;
        const shotCodeEl = card.querySelector('.story-shot-code');
        if (shotCodeEl) shotCodeEl.textContent = shotCodes[i] ? ` ${shotCodes[i]} ` : '';
        if (sceneName && sceneName !== prevSceneName) {
            const divider = document.createElement('div');
            divider.className = 'story-scene-divider story-scene-header';
            divider.dataset.sceneDivider = '1';
            divider.dataset.scene = sceneName;
            divider.textContent = sceneName;
            storyList.insertBefore(divider, card);
        }
        prevSceneName = sceneName;
    });

    applyStoryflowFilters(project, storyList);
}

function _syncStoryflowFilterControls(project) {
    if (typeof document === 'undefined') return;
    const filterState = _getStoryflowFilterState(project);
    const frames = (project && project.data && Array.isArray(project.data.frames)) ? project.data.frames : [];

    const artistSelect = document.getElementById('storyflow-filter-artist');
    if (artistSelect) {
        const artists = [];
        const seen = new Set();
        const addArtist = (raw) => {
            const name = typeof raw === 'string' ? raw.trim() : '';
            if (!name || seen.has(name)) return;
            seen.add(name);
            artists.push(name);
        };
        frames.forEach((f) => addArtist(f && f.meta && f.meta.artist));
        if (Array.isArray(state.workers)) {
            state.workers.forEach((w) => addArtist(typeof w === 'string' ? w : (w && w.name)));
        }
        const desired = (filterState.artist && filterState.artist !== 'all') ? filterState.artist : 'all';
        if (desired !== 'all' && !seen.has(desired)) {
            filterState.artist = 'all';
        }
        artistSelect.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = 'All Artists';
        artistSelect.appendChild(allOpt);
        artists.forEach((name) => {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            artistSelect.appendChild(opt);
        });
        artistSelect.value = filterState.artist || 'all';
    }

    document.querySelectorAll('.storyflow-filter-pill[data-filter-status]').forEach((pill) => {
        const statusVal = pill.dataset.filterStatus || 'all';
        const isActive = (filterState.status || 'all') === statusVal;
        pill.classList.toggle('active', isActive);
        pill.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    const searchInput = document.getElementById('storyflow-filter-search');
    if (searchInput && document.activeElement !== searchInput) {
        searchInput.value = filterState.search || '';
    }
}

export function applyStoryflowFilters(project, container = null) {
    if (typeof document === 'undefined') return;
    const activeProject = project || (state.projects && state.projects.find((p) => p.id === state.activeProjectId)) || null;
    const root = container || document.getElementById('storyflow-scroll-area');
    if (!root || !activeProject || !activeProject.data) return;

    const filterState = _getStoryflowFilterState(activeProject);
    const wantArtist = (filterState.artist && filterState.artist !== 'all') ? filterState.artist.trim() : '';
    const wantStatus = (filterState.status && filterState.status !== 'all') ? filterState.status.trim() : '';
    const wantSearch = (filterState.search || '').trim().toLowerCase();
    const frames = Array.isArray(activeProject.data.frames) ? activeProject.data.frames : [];

    const cards = root.querySelectorAll('.story-card');
    cards.forEach((card, i) => {
        const rawIdx = Number(card.dataset.index);
        const idx = Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : i;
        const frame = frames[idx];
        if (!frame) return;

        const frameArtist = (frame.meta && typeof frame.meta.artist === 'string') ? frame.meta.artist.trim() : '';
        const matchArtist = !wantArtist || frameArtist === wantArtist;

        const rawStatus = (frame.meta && typeof frame.meta.status === 'string') ? frame.meta.status : '';
        let matchStatus = true;
        if (wantStatus === 'approved') matchStatus = rawStatus === 'approved';
        else if (wantStatus === 'wip') matchStatus = rawStatus === 'wip';
        else if (wantStatus === 'none') matchStatus = rawStatus !== 'approved' && rawStatus !== 'wip';

        let matchSearch = true;
        if (wantSearch) {
            const shotText = card.querySelector('.story-shot-code')?.textContent || '';
            const promptVal = (frame.prompt && typeof frame.prompt === 'object')
                ? (frame.prompt.positive || frame.prompt.text || '')
                : (frame.prompt || '');
            const haystack = [
                frame.title || '',
                frame.description || '',
                frame.dialogue || '',
                _getFrameScene(frame),
                (frame.meta && frame.meta.notes) || '',
                (frame.meta && frame.meta.camera) || '',
                frameArtist,
                shotText,
                promptVal,
            ].join(' ').toLowerCase();
            matchSearch = haystack.includes(wantSearch);
        }

        const isVisible = matchArtist && matchStatus && matchSearch;
        card.hidden = !isVisible;
        card.style.display = isVisible ? '' : 'none';
        card.dataset.filteredOut = isVisible ? '0' : '1';
    });

    const listEl = root.classList && root.classList.contains('storyflow-list')
        ? root
        : root.querySelector('.storyflow-list');
    if (listEl) {
        const children = Array.from(listEl.children);
        for (let i = 0; i < children.length; i += 1) {
            const el = children[i];
            if (!el.classList || !el.classList.contains('story-scene-divider')) continue;
            let hasVisibleCard = false;
            for (let j = i + 1; j < children.length; j += 1) {
                const next = children[j];
                if (next.classList && next.classList.contains('story-scene-divider')) break;
                if (next.classList && next.classList.contains('story-card') && !next.hidden) {
                    hasVisibleCard = true;
                    break;
                }
            }
            el.hidden = !hasVisibleCard;
            el.style.display = hasVisibleCard ? '' : 'none';
        }
    }
}

function _throttledUpdateStoryflowMinimap() {
    if (_minimapFrameId) return;
    _minimapFrameId = requestAnimationFrame(() => {
        updateStoryflowMinimapViewport();
        _minimapFrameId = null;
    });
}

export function setupMoodflowListeners() {
    if (_moodflowListenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    _moodflowListenersBound = true;

    window.addEventListener('resize', _syncFullscreenSketchOnResize);

    const storyflowPlayBtn = document.getElementById('storyflow-play-btn');
    if (storyflowPlayBtn) {
        storyflowPlayBtn.addEventListener('click', () => {
            const project = state.projects.find((p) => p.id === state.activeProjectId);
            playStoryflowAnimatic(project);
        });
    }

    const storyflowFullscreenBtn = document.getElementById('storyflow-fullscreen-btn');
    if (storyflowFullscreenBtn) {
        storyflowFullscreenBtn.addEventListener('click', () => {
            const project = state.projects.find((p) => p.id === state.activeProjectId);
            playStoryflowFullscreen(project);
        });
    }

    const storyflowFullscreenClose = document.getElementById('storyflow-fullscreen-close');
    if (storyflowFullscreenClose) {
        storyflowFullscreenClose.addEventListener('click', () => stopStoryflowFullscreen());
    }

    const animaticPrevBtn = document.getElementById('storyflow-animatic-prev');
    if (animaticPrevBtn) {
        animaticPrevBtn.addEventListener('click', () => stepStoryflowFullscreen(-1));
    }
    const animaticNextBtn = document.getElementById('storyflow-animatic-next');
    if (animaticNextBtn) {
        animaticNextBtn.addEventListener('click', () => stepStoryflowFullscreen(1));
    }
    const animaticPlayBtn = document.getElementById('storyflow-animatic-play');
    if (animaticPlayBtn) {
        animaticPlayBtn.addEventListener('click', () => toggleStoryflowFullscreenPlay());
    }
    const animaticLoopBtn = document.getElementById('storyflow-animatic-loop');
    if (animaticLoopBtn) {
        animaticLoopBtn.addEventListener('click', () => toggleStoryflowFullscreenLoop());
    }
    const animaticScrubEl = document.getElementById('storyflow-animatic-scrub');
    if (animaticScrubEl) {
        const onScrub = () => scrubStoryflowFullscreen(animaticScrubEl.value);
        animaticScrubEl.addEventListener('input', onScrub);
        animaticScrubEl.addEventListener('change', onScrub);
    }

    const getActiveStoryflowProject = () => (
        state.projects && state.projects.find((p) => p.id === state.activeProjectId && p.type === 'storyflow')
    ) || null;

    const storyflowFilterArtist = document.getElementById('storyflow-filter-artist');
    if (storyflowFilterArtist) {
        storyflowFilterArtist.addEventListener('change', () => {
            const project = getActiveStoryflowProject();
            if (!project) return;
            const filterState = _getStoryflowFilterState(project);
            filterState.artist = storyflowFilterArtist.value || 'all';
            applyStoryflowFilters(project);
        });
    }

    document.querySelectorAll('.storyflow-filter-pill[data-filter-status]').forEach((pill) => {
        pill.addEventListener('click', () => {
            const project = getActiveStoryflowProject();
            if (!project) return;
            const filterState = _getStoryflowFilterState(project);
            filterState.status = pill.dataset.filterStatus || 'all';
            _syncStoryflowFilterControls(project);
            applyStoryflowFilters(project);
        });
    });

    const storyflowFilterSearch = document.getElementById('storyflow-filter-search');
    if (storyflowFilterSearch) {
        const onFilterSearch = () => {
            const project = getActiveStoryflowProject();
            if (!project) return;
            const filterState = _getStoryflowFilterState(project);
            filterState.search = storyflowFilterSearch.value || '';
            applyStoryflowFilters(project);
        };
        storyflowFilterSearch.addEventListener('input', onFilterSearch);
        storyflowFilterSearch.addEventListener('search', onFilterSearch);
    }

    document.addEventListener('fullscreenchange', () => {
        const root = document.getElementById('storyflow-fullscreen');
        if (!root || root.hidden || document.fullscreenElement) return;
        stopStoryflowFullscreen();
    });

    document.addEventListener('keydown', (e) => {
        const root = document.getElementById('storyflow-fullscreen');
        if (!root || root.hidden) return;
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            e.stopPropagation();
            stopStoryflowFullscreen();
            return;
        }
        if (e.key === 'ArrowRight') {
            e.preventDefault();
            e.stopPropagation();
            stepStoryflowFullscreen(1);
            return;
        }
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            stepStoryflowFullscreen(-1);
            return;
        }
        if (e.key === ' ' || e.code === 'Space') {
            e.preventDefault();
            e.stopPropagation();
            toggleStoryflowFullscreenPlay();
        }
    }, true);

    const storyflowScriptBtn = document.getElementById('storyflow-script-btn');
    if (storyflowScriptBtn) {
        storyflowScriptBtn.addEventListener('click', () => {
            const project = state.projects.find((p) => p.id === state.activeProjectId);
            if (!project || project.type !== 'storyflow') return;
            toggleStoryflowScript(project);
        });
    }

    // Storyflow Lightbox listeners
    const lightbox = document.getElementById('storyflow-lightbox');
    const lightboxImg = document.getElementById('storyflow-lightbox-img');
    const lightboxMedia = lightbox ? lightbox.querySelector('.storyflow-lightbox-media') : null;
    const lightboxClose = document.getElementById('storyflow-lightbox-close');

    if (lightboxImg) {
        lightboxImg.addEventListener('load', _syncStoryLightboxSketch);
    }
    if (lightboxMedia) {
        lightboxMedia.addEventListener('transitionend', (e) => {
            if (e.target === lightboxMedia && e.propertyName === 'transform') {
                _syncStoryLightboxSketch();
            }
        });
    }
    window.addEventListener('resize', _syncStoryLightboxSketch);
    if (lightboxClose) {
        lightboxClose.addEventListener('click', (e) => {
            e.stopPropagation();
            closeStoryLightbox();
        });
    }
    if (lightbox) {
        lightbox.addEventListener('click', (e) => {
            if (e.target === lightbox || e.target === lightboxImg || e.target === lightboxMedia) {
                closeStoryLightbox();
            }
        });
    }

    // Storyflow paste listener on hovered slot
    if (!window._storySlotPasteListenerAttached) {
        window._storySlotPasteListenerAttached = true;
        window.addEventListener('paste', (e) => {
            if (isShareReadOnly()) return;
            const target = window._hoveredStorySlot;
            if (!target) return;
            const activeProj = state.projects.find((p) => p.id === state.activeProjectId);
            if (!activeProj || activeProj.type !== 'storyflow' || activeProj.id !== target.project.id) {
                window._hoveredStorySlot = null;
                return;
            }
            const clipItems = e.clipboardData?.items || [];
            for (const item of clipItems) {
                if (item.type && item.type.indexOf('image') !== -1) {
                    const blob = item.getAsFile();
                    if (!blob) continue;
                    e.preventDefault();
                    const reader = new FileReader();
                    reader.onload = (readEvent) => {
                        _ensureStoryflowHistoryBaseline(target.project);
                        target.frame.image = _storeStoryFrameImage(readEvent.target.result);
                        delete target.frame.imageId;
                        window._hoveredStorySlot = null;
                        markBoardDirty(target.project.id);
                        _recordStoryflowHistoryMutation(target.project);
                        renderStoryflowView(target.project);
                        saveToBrowser();
                    };
                    reader.readAsDataURL(blob);
                    break;
                }
            }
        });
    }

    // Storyflow context menu actions
    const sfMenu = dom.sfContextMenu || document.getElementById('storyflow-context-menu');
    const sfAddLeftBtn = document.getElementById('sf-add-left-btn');
    const sfAddRightBtn = document.getElementById('sf-add-right-btn');
    const sfDeleteBtn = document.getElementById('sf-delete-btn');
    const sfDuplicateBtn = document.getElementById('sf-duplicate-btn');
    const sfClearBtn = document.getElementById('sf-clear-btn');
    const sfSendStartBtn = document.getElementById('sf-send-start-btn');
    const sfSendLastBtn = document.getElementById('sf-send-last-btn');
    const sfMoveLeftBtn = document.getElementById('sf-move-left-btn');
    const sfMoveRightBtn = document.getElementById('sf-move-right-btn');
    const sfDownloadImgBtn = document.getElementById('sf-download-img-btn');

    const getSfContext = () => {
        const frameIndex = sfMenu ? parseInt(sfMenu.dataset.frameIndex, 10) : NaN;
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        return { frameIndex, proj };
    };
    const closeSfMenu = () => {
        if (sfMenu) sfMenu.style.display = 'none';
    };

    if (sfAddLeftBtn) sfAddLeftBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            _ensureStoryflowHistoryBaseline(proj);
            proj.data.frames.splice(frameIndex, 0, {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                title: '',
                description: '',
                image: null,
                meta: { duration: '5', camera: '' },
            });
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame added to the left.');
        }
        closeSfMenu();
    });

    if (sfAddRightBtn) sfAddRightBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            _ensureStoryflowHistoryBaseline(proj);
            proj.data.frames.splice(frameIndex + 1, 0, {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                title: '',
                description: '',
                image: null,
                meta: { duration: '5', camera: '' },
            });
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame added to the right.');
        }
        closeSfMenu();
    });

    if (sfDuplicateBtn) sfDuplicateBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            _ensureStoryflowHistoryBaseline(proj);
            const original = proj.data.frames[frameIndex];
            const copy = JSON.parse(JSON.stringify(original));
            copy.id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            proj.data.frames.splice(frameIndex + 1, 0, copy);
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame duplicated.');
        }
        closeSfMenu();
    });

    if (sfClearBtn) sfClearBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            _ensureStoryflowHistoryBaseline(proj);
            proj.data.frames[frameIndex] = {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                title: '',
                description: '',
                image: null,
                meta: { duration: '5', camera: '' },
            };
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame cleared.');
        }
        closeSfMenu();
    });

    if (sfSendStartBtn) sfSendStartBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex > 0) {
            _ensureStoryflowHistoryBaseline(proj);
            const [frame] = proj.data.frames.splice(frameIndex, 1);
            proj.data.frames.unshift(frame);
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame moved to start.');
        }
        closeSfMenu();
    });

    if (sfSendLastBtn) sfSendLastBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex < proj.data.frames.length - 1) {
            _ensureStoryflowHistoryBaseline(proj);
            const [frame] = proj.data.frames.splice(frameIndex, 1);
            proj.data.frames.push(frame);
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame moved to last.');
        }
        closeSfMenu();
    });

    if (sfMoveLeftBtn) sfMoveLeftBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex > 0) {
            _ensureStoryflowHistoryBaseline(proj);
            const frames = proj.data.frames;
            [frames[frameIndex - 1], frames[frameIndex]] = [frames[frameIndex], frames[frameIndex - 1]];
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame moved left.');
        }
        closeSfMenu();
    });

    if (sfMoveRightBtn) sfMoveRightBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex) && frameIndex < proj.data.frames.length - 1) {
            _ensureStoryflowHistoryBaseline(proj);
            const frames = proj.data.frames;
            [frames[frameIndex], frames[frameIndex + 1]] = [frames[frameIndex + 1], frames[frameIndex]];
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame moved right.');
        }
        closeSfMenu();
    });

    if (sfDownloadImgBtn) sfDownloadImgBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            const frame = proj.data.frames[frameIndex];
            const imgHref = _resolveStoryFrameImage(frame);
            if (frame && imgHref) {
                const a = document.createElement('a');
                a.href = imgHref;
                const frameNum = frameIndex + 1;
                const title = frame.title ? frame.title.replace(/[^a-z0-9]/gi, '_').toLowerCase() : `frame_${frameNum}`;
                a.download = `${title}.png`;
                a.click();
                showToast(`Downloading frame ${frameNum} image.`);
            } else {
                showToast('No image on this frame.');
            }
        }
        closeSfMenu();
    });

    if (sfDeleteBtn) sfDeleteBtn.addEventListener('click', () => {
        const { frameIndex, proj } = getSfContext();
        if (proj && !isNaN(frameIndex)) {
            _ensureStoryflowHistoryBaseline(proj);
            const [removed] = proj.data.frames.splice(frameIndex, 1);
            if (removed && state.storyflowSelectedFrameId != null && String(state.storyflowSelectedFrameId) === String(removed.id ?? frameIndex)) {
                state.storyflowSelectedFrameId = null;
            }
            _recordStoryflowHistoryMutation(proj);
            renderStoryflowView(proj);
            saveToBrowser();
            showToast('Frame deleted.');
        }
        closeSfMenu();
    });

    // Export as Sheet top-bar button
    const exportSheetBtn = document.getElementById('export-sheet-btn');
    if (exportSheetBtn) {
        exportSheetBtn.addEventListener('click', () => {
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (!activeProject || activeProject.type !== 'storyflow') {
                showToast('Export as Sheet is only available for Moodflow boards.', 'error');
                return;
            }
            exportMoodflowAsSheet(activeProject);
        });
    }

    const sendGanttBtn = document.getElementById('storyflow-send-gantt-btn');
    if (sendGanttBtn) {
        sendGanttBtn.addEventListener('click', () => {
            const activeProject = state.projects.find((p) => p.id === state.activeProjectId);
            if (!activeProject || activeProject.type !== 'storyflow') return;
            const syncedGantt = syncStoryflowToMoodgantt(activeProject);
            if (syncedGantt) switchTab(syncedGantt.id);
        });
    }

    // Storyflow minimap scroll/wheel/drag
    const storyflowContainerEl = document.getElementById('storyflow-scroll-area');
    const storyflowMinimapViewportEl = document.getElementById('storyflow-minimap-viewport');
    const storyflowMinimapTrackEl = document.getElementById('storyflow-minimap-track');
    const storyflowMinimapTrackContainerEl = document.getElementById('storyflow-minimap-track-container');

    if (storyflowContainerEl) {
        storyflowContainerEl.addEventListener('scroll', _throttledUpdateStoryflowMinimap);
        storyflowContainerEl.addEventListener('wheel', (e) => {
            if (e.deltaY !== 0 && !e.shiftKey) {
                e.preventDefault();
                storyflowContainerEl.scrollLeft += e.deltaY;
            }
        }, { passive: false });
    }
    window.addEventListener('resize', _throttledUpdateStoryflowMinimap);

    if (storyflowMinimapViewportEl && storyflowContainerEl) {
        storyflowMinimapViewportEl.onmousedown = (e) => {
            _isDraggingStoryflowMinimap = true;
            _minimapStartX = e.clientX;
            _minimapStartScrollLeft = storyflowContainerEl.scrollLeft;
            document.body.style.cursor = 'grabbing';
            e.preventDefault();
            e.stopPropagation();
        };
    }

    if (storyflowMinimapTrackContainerEl && storyflowMinimapTrackEl && storyflowMinimapViewportEl && storyflowContainerEl) {
        storyflowMinimapTrackContainerEl.addEventListener('mousedown', (e) => {
            if (e.target === storyflowMinimapViewportEl) return;

            const rect = storyflowMinimapTrackEl.getBoundingClientRect();
            const clickX = e.clientX - rect.left;

            const minimapWidth = storyflowMinimapTrackEl.clientWidth;
            const viewportWidth = parseFloat(storyflowMinimapViewportEl.style.width) || 20;

            let newViewportLeft = clickX - (viewportWidth / 2);

            const maxLeft = minimapWidth - viewportWidth;
            if (newViewportLeft < 0) newViewportLeft = 0;
            if (newViewportLeft > maxLeft) newViewportLeft = maxLeft;

            const scrollRatio = maxLeft > 0 ? newViewportLeft / maxLeft : 0;

            const maxScrollLeft = storyflowContainerEl.scrollWidth - storyflowContainerEl.clientWidth;
            storyflowContainerEl.scrollLeft = scrollRatio * maxScrollLeft;

            _isDraggingStoryflowMinimap = true;
            _minimapStartX = e.clientX;
            _minimapStartScrollLeft = storyflowContainerEl.scrollLeft;
            document.body.style.cursor = 'grabbing';

            e.preventDefault();
        });
    }

    window.addEventListener('mousemove', (e) => {
        if (!_isDraggingStoryflowMinimap || !storyflowMinimapTrackEl || !storyflowMinimapViewportEl || !storyflowContainerEl) return;
        const deltaX = e.clientX - _minimapStartX;
        const minimapWidth = storyflowMinimapTrackEl.clientWidth;
        const viewportWidth = parseFloat(storyflowMinimapViewportEl.style.width);
        const maxLeft = minimapWidth - viewportWidth;

        if (maxLeft > 0) {
            const scrollRatioDelta = deltaX / maxLeft;
            const maxScrollLeft = storyflowContainerEl.scrollWidth - storyflowContainerEl.clientWidth;
            storyflowContainerEl.scrollLeft = _minimapStartScrollLeft + (scrollRatioDelta * maxScrollLeft);
        }
    });

    window.addEventListener('mouseup', () => {
        if (_isDraggingStoryflowMinimap) {
            _isDraggingStoryflowMinimap = false;
            document.body.style.cursor = '';
        }
    });
}
