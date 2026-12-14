// Layer 3 (Rank R31) — Moodgantt Timeline Engine, Dependencies, Detail Drawer, Workers Modal (<dialog>) & Undo/Redo
// Imports strictly <= R20 (color-utils, i18n, state, ui-modals, storage, history, projects). Zero canvas-* imports.

import { getContrastColor } from './color-utils.js';
import { t } from './i18n.js';
import {
    state,
    dom,
    callHook,
    isShareReadOnly,
    _isSafeInlineImageDataUrl,
    ganttToday,
    ganttParseDate,
    ganttFormatDate,
    ganttAddDays,
    ganttAddMonths,
    getSharedWorkers,
} from './state.js';
import {
    openModal,
    closeModal,
    openDeleteConfirmDialog,
    showAndPositionMenu,
    showToast,
} from './ui-modals.js';
import {
    scheduleAutoSave,
    markBoardDirty,
} from './storage.js';
import {
    HistoryManager,
    updateUndoRedoButtonState,
} from './history.js';
import {
    createNewProject,
    openAssetLibrary,
    rememberSharedWorker,
    forgetSharedWorker,
    fillWorkerSelect,
    refreshWorkerSelects,
    toggleProjectGroupCollapsed,
    switchTab,
} from './projects.js';

export const GANTT_MS_DAY = 86400000;
export const GANTT_STATUS_COLORS = { done: '#22c55e', review: '#f59e0b', blocked: '#ef4444' };
export const GANTT_ZOOM = {
    day:     { colWidth: 60,  label: (d) => ({ top: d.toLocaleString('en', { month: 'short' }), bottom: d.getDate() }) },
    week:    { colWidth: 100, label: (d) => ({ top: d.toLocaleString('en', { month: 'short' }), bottom: 'W' + ganttWeekNum(d) }) },
    month:   { colWidth: 120, label: (d) => ({ top: String(d.getFullYear()), bottom: d.toLocaleString('en', { month: 'short' }) }) },
    quarter: { colWidth: 200, label: (d) => ({ top: String(d.getFullYear()), bottom: 'Q' + (Math.floor(d.getMonth() / 3) + 1) }) },
};

let ganttDetailTarget = null; // { project, groupId, taskId }
let draggingGanttTaskInfo = null; // { group, task }
let draggingGanttGroupInfo = null; // { group }
let _ganttListenersBound = false;

function _serializeGanttProject(project) {
    return JSON.stringify({
        groups: (project && project.data && Array.isArray(project.data.groups)) ? project.data.groups : [],
        workers: (project && project.data && Array.isArray(project.data.workers)) ? project.data.workers : [],
    });
}

function _ensureGanttHistoryBaseline(project) {
    if (isShareReadOnly() || !project || project.id == null) return;
    HistoryManager.ensureScope('board:' + String(project.id), _serializeGanttProject(project));
}

function _recordGanttHistoryMutation(project, coalesceKey = null) {
    if (isShareReadOnly() || !project || project.id == null) return;
    const recorded = HistoryManager.record('board:' + String(project.id), _serializeGanttProject(project), { coalesceKey });
    if (recorded) {
        markBoardDirty(project.id);
    }
    updateUndoRedoButtonState();
}

export function ganttSyncOrCloseDetailOnHistory(project) {
    if (!ganttDetailTarget || !project || ganttDetailTarget.project?.id !== project.id) return;
    const groups = (project.data && Array.isArray(project.data.groups)) ? project.data.groups : [];
    const foundGroup = groups.find((g) => g && g.id === ganttDetailTarget.groupId);
    const foundTask = foundGroup && Array.isArray(foundGroup.tasks)
        ? foundGroup.tasks.find((task) => task && task.id === ganttDetailTarget.taskId)
        : null;
    if (foundTask) {
        ganttOpenDetail(project, ganttDetailTarget.groupId, ganttDetailTarget.taskId);
    } else {
        ganttCloseDetail();
    }
}

export function applyGanttSnapshot(project, snapStr) {
    if (typeof document !== 'undefined') {
        const gCtx = dom.ganttContextMenu || document.getElementById('gantt-context-menu');
        if (gCtx) gCtx.style.display = 'none';
    }
    draggingGanttGroupInfo = null;
    draggingGanttTaskInfo = null;
    state.ganttContextTarget = null;
    if (!project || typeof project !== 'object') return;
    try {
        const parsed = JSON.parse(snapStr);
        if (!project.data) project.data = {};
        project.data.groups = Array.isArray(parsed?.groups) ? parsed.groups : [];
        if (Array.isArray(parsed?.workers)) {
            project.data.workers = parsed.workers;
        }
    } catch (err) {
        console.error('Failed to apply moodgantt snapshot', err);
        return;
    }
    ganttSyncOrCloseDetailOnHistory(project);
    renderGanttView(project);
    markBoardDirty(project.id);
    scheduleAutoSave();
    updateUndoRedoButtonState();
}

HistoryManager.registerScopeHandler('moodgantt', {
    serialize: _serializeGanttProject,
    apply: applyGanttSnapshot,
});

export function ganttColumnEnd(col, next, zoom) {
    if (next) return next;
    if (zoom === 'day') return ganttAddDays(col, 1);
    if (zoom === 'week') return ganttAddDays(col, 7);
    if (zoom === 'month') return new Date(col.getFullYear(), col.getMonth() + 1, 1);
    return new Date(col.getFullYear(), col.getMonth() + 3, 1);
}

export function ganttRoundToDay(date) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const next = ganttAddDays(day, 1);
    const half = (next.getTime() - day.getTime()) / 2;
    return date.getTime() - day.getTime() >= half ? next : day;
}

export function ganttWeekNum(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil((((d - y) / GANTT_MS_DAY) + 1) / 7);
}

export function ganttFloorWeek(date) {
    const d = new Date(date);
    const dow = d.getDay() || 7;
    d.setDate(d.getDate() - (dow - 1));
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function ganttFloorMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function ganttFloorQuarter(date) {
    return new Date(date.getFullYear(), Math.floor(date.getMonth() / 3) * 3, 1);
}

export function ganttGetColumns(viewStartStr, viewEndStr, zoom) {
    const end = ganttParseDate(viewEndStr);
    const cols = [];
    let cur;
    if (zoom === 'day') {
        cur = ganttParseDate(viewStartStr);
        while (cur <= end) { cols.push(new Date(cur)); cur = ganttAddDays(cur, 1); }
    } else if (zoom === 'week') {
        cur = ganttFloorWeek(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); cur = ganttAddDays(cur, 7); }
    } else if (zoom === 'month') {
        cur = ganttFloorMonth(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); ganttAddMonths(cur, 1); cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1); }
    } else { // quarter
        cur = ganttFloorQuarter(ganttParseDate(viewStartStr));
        while (cur <= end) { cols.push(new Date(cur)); cur = new Date(cur.getFullYear(), cur.getMonth() + 3, 1); }
    }
    return cols;
}

export function ganttColOffset(date, cols, colWidth, zoom) {
    if (!cols.length || !(colWidth > 0)) return 0;
    const ts = date.getTime();
    const firstEnd = ganttColumnEnd(cols[0], cols[1] || null, zoom);
    const firstSpan = firstEnd.getTime() - cols[0].getTime();
    if (ts < cols[0].getTime()) {
        if (firstSpan <= 0) return 0;
        return ((ts - cols[0].getTime()) / firstSpan) * colWidth;
    }
    for (let i = 0; i < cols.length; i++) {
        const colEnd = ganttColumnEnd(cols[i], cols[i + 1] || null, zoom);
        if (ts < colEnd.getTime()) {
            const span = colEnd.getTime() - cols[i].getTime();
            const fraction = span > 0 ? (ts - cols[i].getTime()) / span : 0;
            return (i + fraction) * colWidth;
        }
    }
    const last = cols.length - 1;
    const lastEnd = ganttColumnEnd(cols[last], null, zoom);
    const lastSpan = Math.max(1, lastEnd.getTime() - cols[last].getTime());
    return (last + (ts - cols[last].getTime()) / lastSpan) * colWidth;
}

export function ganttPixelToDate(pixelLeft, cols, colWidth, zoom) {
    if (!cols.length || !(colWidth > 0)) return ganttToday();
    if (pixelLeft < 0) {
        const span = ganttColumnEnd(cols[0], cols[1] || null, zoom).getTime() - cols[0].getTime();
        return new Date(cols[0].getTime() + (pixelLeft / colWidth) * span);
    }
    const index = Math.min(cols.length - 1, Math.floor(pixelLeft / colWidth));
    const colEnd = ganttColumnEnd(cols[index], index < cols.length - 1 ? cols[index + 1] : null, zoom);
    const span = colEnd.getTime() - cols[index].getTime();
    const into = pixelLeft - index * colWidth;
    return new Date(cols[index].getTime() + (into / colWidth) * span);
}

export function ganttBarPixels(task, cols, colWidth, zoom) {
    if (!cols.length) return null;
    const start = ganttParseDate(task.startDate);
    const end = ganttAddDays(ganttParseDate(task.endDate), 1);
    const rawLeft = ganttColOffset(start, cols, colWidth, zoom);
    const rawRight = ganttColOffset(end, cols, colWidth, zoom);
    const total = cols.length * colWidth;
    if (rawRight <= 0 || rawLeft >= total) return null;
    const left = Math.max(0, rawLeft);
    const right = Math.min(total, rawRight);
    return { left, width: Math.max(colWidth * 0.4, right - left - 2) };
}

export function ganttStatusColor(task, groupColor) {
    return GANTT_STATUS_COLORS[task.status] || groupColor || 'var(--switch-bg-checked)';
}

export function renderGanttView(project) {
    if (!project || project.type !== 'moodgantt' || typeof document === 'undefined') return;
    if (!project.data) project.data = {};
    if (!Array.isArray(project.data.groups)) project.data.groups = [];
    const ro = isShareReadOnly();

    const addGroupToolbarBtn = document.getElementById('gantt-add-group-btn');
    if (addGroupToolbarBtn) addGroupToolbarBtn.hidden = ro;
    const manageWorkersToolbarBtn = document.getElementById('gantt-manage-workers-btn');
    if (manageWorkersToolbarBtn) manageWorkersToolbarBtn.hidden = ro;

    const zoom = project.data.zoomLevel || 'week';
    const zoomScale = project.data.zoomScale || 1;
    const colWidth = GANTT_ZOOM[zoom].colWidth * zoomScale;
    const cols = ganttGetColumns(project.data.viewStartDate, project.data.viewEndDate, zoom);
    const totalW = cols.length * colWidth;
    const today = ganttToday();

    // Update zoom button and slider states
    document.querySelectorAll('.gantt-zoom-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.zoom === zoom);
    });
    const zoomSliderEl = document.getElementById('gantt-zoom-slider');
    if (zoomSliderEl) zoomSliderEl.value = Math.round(zoomScale * 100);

    // ── Build date header ──
    const header = document.getElementById('gantt-date-header');
    if (!header) return;
    header.innerHTML = '';
    header.style.width = totalW + 'px';
    const labelCfg = GANTT_ZOOM[zoom].label;
    cols.forEach((colDate) => {
        const isToday = (zoom === 'day' && colDate.getTime() === today.getTime())
            || (zoom === 'week' && Math.abs(colDate.getTime() - ganttFloorWeek(today).getTime()) < GANTT_MS_DAY);
        const col = document.createElement('div');
        col.className = 'gantt-col-header' + (isToday ? ' is-today' : '');
        col.style.width = colWidth + 'px';
        const lbl = labelCfg(colDate);
        col.innerHTML = `<span class="gcol-top">${lbl.top}</span><span class="gcol-bottom">${lbl.bottom}</span>`;
        header.appendChild(col);
    });

    // ── Build sidebar + rows ──
    const sidebarBody = document.getElementById('gantt-sidebar-body');
    const rowsArea = document.getElementById('gantt-rows-area');
    if (!sidebarBody || !rowsArea) return;
    sidebarBody.innerHTML = '';
    rowsArea.innerHTML = '';
    rowsArea.style.width = totalW + 'px';

    // Today line
    const todayOffset = ganttColOffset(today, cols, colWidth, zoom);
    if (todayOffset >= 0 && todayOffset < totalW) {
        const todayLine = document.createElement('div');
        todayLine.className = 'gantt-today-line';
        todayLine.style.left = todayOffset + 'px';
        rowsArea.appendChild(todayLine);
    }

    const groups = project.data.groups || [];
    let totalTasks = 0;
    let doneTasks = 0;
    let blockedTasks = 0;
    let nextDeadline = null;

    groups.forEach((group) => {
        (group.tasks || []).forEach((task) => {
            totalTasks++;
            if (task.status === 'done') doneTasks++;
            if (task.status === 'blocked') blockedTasks++;
            const taskEnd = ganttParseDate(task.endDate);
            if (taskEnd >= today && (!nextDeadline || taskEnd < nextDeadline)) nextDeadline = taskEnd;
        });
    });

    const ganttCtxMenu = dom.ganttContextMenu || document.getElementById('gantt-context-menu');

    groups.forEach((group) => {
        let groupColor = group.color;
        if (!groupColor || groupColor.startsWith('var(')) {
            groupColor = state.accentColor || '#D4A359';
        }

        // ── Sidebar group row ──
        const sRow = document.createElement('div');
        sRow.className = 'gantt-group-sidebar-row';
        sRow.dataset.groupId = group.id;
        const collapseBtn = document.createElement('button');
        collapseBtn.className = 'gantt-group-collapse-btn' + (group.collapsed ? ' collapsed' : '');
        collapseBtn.innerHTML = '<iconify-icon icon="lucide:chevron-down" width="14" height="14"></iconify-icon>';
        collapseBtn.title = group.collapsed ? 'Expand' : 'Collapse';
        collapseBtn.onclick = (e) => {
            e.stopPropagation();
            group.collapsed = !group.collapsed;
            markBoardDirty(project.id);
            renderGanttView(project);
            scheduleAutoSave();
        };

        const dot = document.createElement('input');
        dot.type = 'color';
        dot.className = 'gantt-group-color-dot';
        dot.value = groupColor;
        dot.title = ro ? 'Group color' : 'Choose group color';
        dot.disabled = ro;
        dot.onclick = (e) => e.stopPropagation();
        dot.oninput = (e) => {
            if (ro) return;
            _ensureGanttHistoryBaseline(project);
            const newColor = e.target.value;
            group.color = newColor;

            // Update summary bars in real-time
            const sumBars = rowsArea.querySelectorAll(`.gantt-group-summary-bar[data-group-id="${group.id}"]`);
            sumBars.forEach((bar) => {
                bar.style.background = newColor;
            });

            // Update task status dots and task timeline bars in real-time
            (group.tasks || []).forEach((task) => {
                if (!GANTT_STATUS_COLORS[task.status]) {
                    const sDot = sidebarBody.querySelector(`.gantt-task-status-dot[data-task-id="${task.id}"]`);
                    if (sDot) sDot.style.background = newColor;

                    const tBar = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.id}"]`);
                    if (tBar) {
                        tBar.style.background = newColor;
                        tBar.style.color = getContrastColor(newColor);
                    }
                }
            });
        };
        dot.onchange = (e) => {
            if (ro) return;
            _ensureGanttHistoryBaseline(project);
            group.color = e.target.value;
            _recordGanttHistoryMutation(project);
            scheduleAutoSave();
            renderGanttView(project);
        };
        const lbl = document.createElement('span');
        lbl.className = 'gantt-group-label';
        lbl.textContent = group.name || 'Unnamed Group';
        if (!ro) {
            lbl.title = 'Double-click to rename';
            lbl.ondblclick = (e) => { e.stopPropagation(); ganttStartGroupRename(lbl, group, project); };
        }
        const delGroupBtn = document.createElement('button');
        delGroupBtn.className = 'gantt-group-del-btn';
        delGroupBtn.title = 'Delete Group';
        delGroupBtn.hidden = ro;
        delGroupBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="13" height="13"></iconify-icon>';
        delGroupBtn.onclick = (e) => {
            e.stopPropagation();
            if (ro) return;

            const doDelete = () => {
                _ensureGanttHistoryBaseline(project);
                const deletedTaskIds = (group.tasks || []).map((task) => task.id);
                project.data.groups = project.data.groups.filter((g) => g.id !== group.id);
                ganttCleanOrphanDependencies(project, deletedTaskIds);
                if (ganttDetailTarget && ganttDetailTarget.groupId === group.id) {
                    ganttCloseDetail();
                }
                _recordGanttHistoryMutation(project);
                renderGanttView(project);
                scheduleAutoSave();
            };

            if (e.shiftKey) {
                doDelete();
                return;
            }

            openDeleteConfirmDialog({
                title: t('deleteGroupTitle'),
                desc: t('deleteGroupDesc'),
                onConfirm: doDelete,
            });
        };
        const addTaskBtn = document.createElement('button');
        addTaskBtn.className = 'gantt-group-add-task-btn';
        addTaskBtn.title = 'Add Task';
        addTaskBtn.hidden = ro;
        addTaskBtn.innerHTML = '<iconify-icon icon="lucide:plus" width="13" height="13"></iconify-icon>';
        addTaskBtn.onclick = (e) => { e.stopPropagation(); if (!ro) ganttAddTask(project, group.id); };
        const taskCount = (group.tasks || []).length;
        const countBadge = document.createElement('span');
        countBadge.className = 'gantt-group-count-badge';
        countBadge.textContent = `${taskCount} task${taskCount === 1 ? '' : 's'}`;
        sRow.append(collapseBtn, dot, lbl, countBadge, delGroupBtn, addTaskBtn);

        sRow.draggable = !ro;
        if (!ro) {
            sRow.ondragstart = (e) => {
                if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
                draggingGanttGroupInfo = { group };
                e.dataTransfer.effectAllowed = 'move';
                setTimeout(() => { sRow.style.opacity = '0.5'; }, 0);
            };
            sRow.ondragend = () => {
                sRow.style.opacity = '1';
                draggingGanttGroupInfo = null;
                document.querySelectorAll('.gantt-group-sidebar-row.drag-over').forEach((el) => el.classList.remove('drag-over'));
            };

            sRow.ondragover = (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                sRow.classList.add('drag-over');
            };
            sRow.ondragleave = () => {
                sRow.classList.remove('drag-over');
            };
            sRow.ondrop = (e) => {
                e.preventDefault();
                sRow.classList.remove('drag-over');

                if (draggingGanttTaskInfo) {
                    const srcGroup = draggingGanttTaskInfo.group;
                    const srcTask = draggingGanttTaskInfo.task;
                    _ensureGanttHistoryBaseline(project);
                    srcGroup.tasks = srcGroup.tasks.filter((task) => task.id !== srcTask.id);
                    if (!group.tasks) group.tasks = [];
                    group.tasks.push(srcTask);
                    _recordGanttHistoryMutation(project);
                    renderGanttView(project);
                    scheduleAutoSave();
                } else if (draggingGanttGroupInfo) {
                    const srcGroup = draggingGanttGroupInfo.group;
                    if (srcGroup.id === group.id) return;

                    const srcIdx = project.data.groups.findIndex((g) => g.id === srcGroup.id);
                    const targetIdx = project.data.groups.findIndex((g) => g.id === group.id);

                    if (srcIdx !== -1 && targetIdx !== -1) {
                        _ensureGanttHistoryBaseline(project);
                        project.data.groups.splice(srcIdx, 1);
                        project.data.groups.splice(targetIdx, 0, srcGroup);
                        _recordGanttHistoryMutation(project);
                        renderGanttView(project);
                        scheduleAutoSave();
                    }
                }
            };
        }

        sidebarBody.appendChild(sRow);

        // ── Timeline group track ──
        const gTrack = document.createElement('div');
        gTrack.className = 'gantt-group-track';
        // Group summary bar (min/max of task dates)
        if (group.tasks && group.tasks.length > 0) {
            const starts = group.tasks.map((task) => ganttParseDate(task.startDate).getTime());
            const ends = group.tasks.map((task) => ganttParseDate(task.endDate).getTime());
            const gStart = new Date(Math.min(...starts));
            const gEnd = ganttAddDays(new Date(Math.max(...ends)), 1);
            const gl = ganttColOffset(gStart, cols, colWidth, zoom);
            const gr = ganttColOffset(gEnd, cols, colWidth, zoom);
            const visibleLeft = Math.max(0, gl);
            const visibleRight = Math.min(totalW, gr);
            if (visibleRight > visibleLeft) {
                const sumBar = document.createElement('div');
                sumBar.className = 'gantt-group-summary-bar';
                sumBar.dataset.groupId = group.id;
                sumBar.style.left = visibleLeft + 'px';
                sumBar.style.width = (visibleRight - visibleLeft - 2) + 'px';
                sumBar.style.background = groupColor;
                gTrack.appendChild(sumBar);
            }
        }
        rowsArea.appendChild(gTrack);

        // ── Tasks ──
        if (!group.collapsed) {
            (group.tasks || []).forEach((task) => {
                // Sidebar task row
                const tSide = document.createElement('div');
                tSide.className = 'gantt-task-sidebar-row';
                const statusDot = document.createElement('div');
                statusDot.className = 'gantt-task-status-dot';
                statusDot.style.background = ganttStatusColor(task, groupColor);
                statusDot.dataset.groupId = group.id;
                statusDot.dataset.taskId = task.id;
                const tLbl = document.createElement('span');
                tLbl.className = 'gantt-task-label';
                tLbl.textContent = task.name || 'Untitled';

                const delBtn = document.createElement('button');
                delBtn.className = 'gantt-task-del-btn';
                delBtn.hidden = ro;
                delBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="14" height="14"></iconify-icon>';
                delBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (ro) return;

                    const doDelete = () => {
                        _ensureGanttHistoryBaseline(project);
                        group.tasks = group.tasks.filter((entry) => entry.id !== task.id);
                        ganttCleanOrphanDependencies(project, [task.id]);
                        if (ganttDetailTarget && ganttDetailTarget.taskId === task.id) {
                            ganttCloseDetail();
                        }
                        _recordGanttHistoryMutation(project);
                        renderGanttView(project);
                        scheduleAutoSave();
                    };

                    if (e.shiftKey) {
                        doDelete();
                        return;
                    }

                    openDeleteConfirmDialog({
                        title: 'Delete Task?',
                        desc: 'Are you sure you want to delete this task?',
                        onConfirm: doDelete,
                    });
                };

                tSide.draggable = !ro;
                tSide.oncontextmenu = (e) => {
                    e.preventDefault();
                    if (ro) return;
                    state.ganttContextTarget = { projectId: project.id, groupId: group.id, taskId: task.id };
                    if (ganttCtxMenu) {
                        document.querySelectorAll('.context-menu').forEach((m) => { m.style.display = 'none'; });
                        showAndPositionMenu(ganttCtxMenu, e);
                    }
                };
                if (!ro) {
                    tSide.ondragstart = (e) => {
                        draggingGanttTaskInfo = { group, task };
                        e.dataTransfer.effectAllowed = 'move';
                        setTimeout(() => { tSide.style.opacity = '0.5'; }, 0);
                    };

                    tSide.ondragend = () => {
                        tSide.style.opacity = '1';
                        draggingGanttTaskInfo = null;
                        document.querySelectorAll('.gantt-task-sidebar-row.drag-over, .gantt-group-sidebar-row.drag-over').forEach((el) => el.classList.remove('drag-over'));
                    };

                    tSide.ondragover = (e) => {
                        e.preventDefault();
                        e.stopPropagation(); // prevent group ondragover
                        e.dataTransfer.dropEffect = 'move';
                        tSide.classList.add('drag-over');
                    };

                    tSide.ondragleave = () => {
                        tSide.classList.remove('drag-over');
                    };

                    tSide.ondrop = (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        tSide.classList.remove('drag-over');
                        if (!draggingGanttTaskInfo) return;

                        const srcGroup = draggingGanttTaskInfo.group;
                        const srcTask = draggingGanttTaskInfo.task;

                        if (srcTask.id === task.id) return;

                        _ensureGanttHistoryBaseline(project);
                        srcGroup.tasks = srcGroup.tasks.filter((entry) => entry.id !== srcTask.id);
                        if (!group.tasks) group.tasks = [];
                        const targetIdx = group.tasks.findIndex((entry) => entry.id === task.id);

                        if (targetIdx !== -1) {
                            group.tasks.splice(targetIdx, 0, srcTask);
                        } else {
                            group.tasks.push(srcTask);
                        }

                        _recordGanttHistoryMutation(project);
                        renderGanttView(project);
                        scheduleAutoSave();
                    };
                }

                tSide.append(statusDot, tLbl, delBtn);
                tSide.tabIndex = 0;
                tSide.onclick = () => ganttOpenDetail(project, group.id, task.id);
                tSide.addEventListener('keydown', (e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    ganttOpenDetail(project, group.id, task.id);
                });
                sidebarBody.appendChild(tSide);

                // Timeline task track + bar
                const tTrack = document.createElement('div');
                tTrack.className = 'gantt-task-track';
                const geom = ganttBarPixels(task, cols, colWidth, zoom);
                if (!geom) {
                    rowsArea.appendChild(tTrack);
                    return;
                }
                const { left, width } = geom;
                const barColor = ganttStatusColor(task, groupColor);
                const textColor = getContrastColor((typeof barColor === 'string' && barColor.startsWith('#')) ? barColor : '#D4A359');
                const bar = document.createElement('div');
                bar.className = 'gantt-bar';
                bar.style.left = left + 'px';
                bar.style.width = width + 'px';
                bar.style.background = barColor;
                bar.style.color = textColor;
                bar.dataset.groupId = group.id;
                bar.dataset.taskId = task.id;
                if (task.progress > 0) {
                    const prog = document.createElement('div');
                    prog.className = 'gantt-bar-progress';
                    prog.style.width = task.progress + '%';
                    bar.appendChild(prog);
                }
                const barLbl = document.createElement('span');
                barLbl.className = 'gantt-bar-label';
                barLbl.textContent = task.name || 'Untitled';
                bar.appendChild(barLbl);

                if (task.assignee) {
                    const assigneeSpan = document.createElement('span');
                    assigneeSpan.className = 'gantt-bar-assignee';
                    assigneeSpan.textContent = task.assignee;
                    assigneeSpan.style.color = textColor;
                    bar.appendChild(assigneeSpan);
                }

                bar.oncontextmenu = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (ro) return;
                    state.ganttContextTarget = { projectId: project.id, groupId: group.id, taskId: task.id };
                    if (ganttCtxMenu) {
                        document.querySelectorAll('.context-menu').forEach((m) => { m.style.display = 'none'; });
                        showAndPositionMenu(ganttCtxMenu, e);
                    }
                };

                // Handles for resizing
                const leftHandle = document.createElement('div');
                leftHandle.className = 'gantt-bar-handle-left';
                const rightHandle = document.createElement('div');
                rightHandle.className = 'gantt-bar-handle-right';
                leftHandle.hidden = ro;
                rightHandle.hidden = ro;
                bar.append(leftHandle, rightHandle);

                if (ro) {
                    bar.onpointerdown = (e) => {
                        if (e.button && e.button !== 0) return;
                        e.stopPropagation();
                        ganttOpenDetail(project, group.id, task.id);
                    };
                } else {
                    const startAnchor = ganttColOffset(ganttParseDate(task.startDate), cols, colWidth, zoom);
                    const endAnchor = ganttColOffset(ganttAddDays(ganttParseDate(task.endDate), 1), cols, colWidth, zoom);
                    const trackPointer = (startEvent, onMove, onUp) => {
                        if (startEvent.pointerType === 'mouse' && startEvent.button !== 0) return;
                        startEvent.stopPropagation();
                        startEvent.preventDefault();
                        const originX = startEvent.clientX;
                        let lastDelta = 0;
                        const move = (ev) => {
                            lastDelta = ev.clientX - originX;
                            onMove(lastDelta);
                        };
                        const up = (ev) => {
                            document.removeEventListener('pointermove', move);
                            document.removeEventListener('pointerup', up);
                            document.removeEventListener('pointercancel', up);
                            const delta = ev.type === 'pointercancel' ? lastDelta : ev.clientX - originX;
                            onUp(delta);
                        };
                        document.addEventListener('pointermove', move);
                        document.addEventListener('pointerup', up);
                        document.addEventListener('pointercancel', up);
                    };

                    const setupHandleDrag = (handle, isLeft) => {
                        handle.onpointerdown = (e) => {
                            const initialLeft = left;
                            const initialWidth = width;
                            trackPointer(e, (delta) => {
                                if (isLeft) {
                                    const newWidth = Math.max(10, initialWidth - delta);
                                    const newLeft = initialLeft + (initialWidth - newWidth);
                                    bar.style.left = newLeft + 'px';
                                    bar.style.width = newWidth + 'px';
                                } else {
                                    bar.style.width = Math.max(10, initialWidth + delta) + 'px';
                                }
                            }, (deltaX) => {
                                _ensureGanttHistoryBaseline(project);
                                const prevStartStr = task.startDate;
                                const prevEndStr = task.endDate;
                                if (isLeft) {
                                    const previousStart = task.startDate;
                                    const foundDate = ganttRoundToDay(ganttPixelToDate(startAnchor + deltaX, cols, colWidth, zoom));
                                    task.startDate = ganttFormatDate(foundDate);
                                    if (ganttParseDate(task.startDate) > ganttParseDate(task.endDate)) task.startDate = task.endDate;
                                    const daysShift = Math.round((ganttParseDate(task.startDate).getTime() - ganttParseDate(previousStart).getTime()) / GANTT_MS_DAY);
                                    if (daysShift) ganttPushDependents(project, task.id, daysShift);
                                } else {
                                    const prevEnd = ganttParseDate(task.endDate);
                                    const foundDate = ganttRoundToDay(ganttPixelToDate(endAnchor + deltaX, cols, colWidth, zoom));
                                    task.endDate = ganttFormatDate(ganttAddDays(foundDate, -1));
                                    if (ganttParseDate(task.endDate) < ganttParseDate(task.startDate)) task.endDate = task.startDate;
                                    const newEnd = ganttParseDate(task.endDate);
                                    const endDelta = Math.round((newEnd.getTime() - prevEnd.getTime()) / GANTT_MS_DAY);
                                    ganttCascadeDependentsFromEnd(project, task.id, newEnd, endDelta);
                                }
                                const datesChanged = task.startDate !== prevStartStr || task.endDate !== prevEndStr;
                                if (datesChanged) {
                                    _recordGanttHistoryMutation(project);
                                    scheduleAutoSave();
                                }
                                renderGanttView(project);
                            });
                        };
                    };

                    setupHandleDrag(leftHandle, true);
                    setupHandleDrag(rightHandle, false);

                    let suppressNextBarClick = false;
                    bar.onpointerdown = (e) => {
                        if (e.target.closest('.gantt-bar-handle-left, .gantt-bar-handle-right')) return;
                        trackPointer(e, (delta) => {
                            bar.style.left = Math.max(0, left + delta) + 'px';
                        }, (deltaLeft) => {
                            if (Math.abs(deltaLeft) < 5) {
                                suppressNextBarClick = true;
                                ganttOpenDetail(project, group.id, task.id);
                                bar.style.left = left + 'px';
                                return;
                            }
                            suppressNextBarClick = true;
                            const foundDate = ganttRoundToDay(ganttPixelToDate(startAnchor + deltaLeft, cols, colWidth, zoom));
                            const daysShift = Math.round((foundDate.getTime() - ganttParseDate(task.startDate).getTime()) / GANTT_MS_DAY);
                            if (daysShift !== 0) {
                                _ensureGanttHistoryBaseline(project);
                                task.startDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.startDate), daysShift));
                                task.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.endDate), daysShift));
                                ganttPushDependents(project, task.id, daysShift);
                                _recordGanttHistoryMutation(project);
                                scheduleAutoSave();
                            }
                            renderGanttView(project);
                        });
                    };
                    bar.onclick = (e) => {
                        if (e.target.closest('.gantt-bar-handle-left, .gantt-bar-handle-right')) return;
                        if (suppressNextBarClick) {
                            suppressNextBarClick = false;
                            return;
                        }
                        ganttOpenDetail(project, group.id, task.id);
                    };
                }

                tTrack.appendChild(bar);
                rowsArea.appendChild(tTrack);
            });
        }
    });

    if (!groups.length && sidebarBody) {
        const empty = document.createElement('div');
        empty.id = 'gantt-empty-guide';
        empty.className = 'board-empty-guide';
        const title = document.createElement('p');
        title.className = 'board-empty-title';
        title.textContent = t('noGroupsYet');
        const detail = document.createElement('p');
        detail.textContent = ro ? 'No timeline items yet.' : 'Add a group to start a plan.';
        empty.append(title, detail);
        if (!ro) {
            const addBtn = document.createElement('button');
            addBtn.id = 'gantt-empty-add';
            addBtn.type = 'button';
            addBtn.textContent = 'Add a group';
            addBtn.onclick = () => ganttAddGroup(project);
            empty.append(addBtn);
        }
        sidebarBody.appendChild(empty);
    }

    // Update stats bar
    const statGroups = document.getElementById('gantt-stat-groups');
    const statTasks = document.getElementById('gantt-stat-tasks');
    const donePct = document.getElementById('gantt-done-pct');
    const blockedPct = document.getElementById('gantt-blocked-pct');
    const nextDl = document.getElementById('gantt-next-deadline');
    if (statGroups) statGroups.querySelector('span').textContent = groups.length + ' Group' + (groups.length !== 1 ? 's' : '');
    if (statTasks) statTasks.querySelector('span').textContent = totalTasks + ' Task' + (totalTasks !== 1 ? 's' : '');
    if (donePct) donePct.textContent = totalTasks ? Math.round(doneTasks / totalTasks * 100) + '% Done' : '0% Done';
    if (blockedPct) blockedPct.textContent = totalTasks ? Math.round(blockedTasks / totalTasks * 100) + '% Blocked' : '0% Blocked';
    if (nextDl) nextDl.textContent = nextDeadline ? 'Next: ' + nextDeadline.toLocaleDateString('en', { month: 'short', day: 'numeric' }) : 'No upcoming deadlines';

    ganttDrawDependencies(project, rowsArea);

    // Scroll sync: sidebar mirrors timeline vertical scroll
    const timeline = document.getElementById('gantt-timeline');
    if (timeline && !timeline._scrollListenerAttached) {
        timeline._scrollListenerAttached = true;
        timeline.addEventListener('scroll', () => {
            if (sidebarBody) sidebarBody.scrollTop = timeline.scrollTop;
        });
    }
}

export function getGanttDescendants(project, rootTaskId) {
    const descendants = new Set();
    const rootKey = String(rootTaskId);
    descendants.add(rootKey);
    const childrenByParent = new Map();
    (project?.data?.groups || []).forEach((group) => {
        (group.tasks || []).forEach((task) => {
            if (!task || !task.dependsOn) return;
            const parentKey = String(task.dependsOn);
            if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
            childrenByParent.get(parentKey).push(String(task.id));
        });
    });
    const queue = [rootKey];
    while (queue.length > 0) {
        const curr = queue.shift();
        const kids = childrenByParent.get(curr) || [];
        for (const kid of kids) {
            if (!descendants.has(kid)) {
                descendants.add(kid);
                queue.push(kid);
            }
        }
    }
    return descendants;
}

export function ganttCleanOrphanDependencies(project, deletedTaskIds) {
    const removed = new Set((deletedTaskIds || []).map((id) => String(id)));
    if (removed.size === 0) return;
    (project?.data?.groups || []).forEach((group) => {
        (group.tasks || []).forEach((task) => {
            if (task && task.dependsOn && removed.has(String(task.dependsOn))) {
                task.dependsOn = '';
            }
        });
    });
}

export function ganttPushDependents(project, predecessorId, days, seen) {
    if (!days) return;
    const guard = seen || new Set();
    const key = String(predecessorId);
    if (guard.has(key)) return;
    guard.add(key);
    (project.data.groups || []).forEach((group) => {
        (group.tasks || []).forEach((task) => {
            if (String(task.dependsOn) !== key) return;
            task.startDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.startDate), days));
            task.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(task.endDate), days));
            ganttPushDependents(project, task.id, days, guard);
        });
    });
}

export function ganttCascadeDependentsFromEnd(project, predecessorId, newEndDate, endDelta, seen) {
    const guard = seen || new Set();
    const key = String(predecessorId);
    if (guard.has(key)) return;
    guard.add(key);
    const newEnd = newEndDate instanceof Date ? newEndDate : ganttParseDate(newEndDate);
    (project.data.groups || []).forEach((group) => {
        (group.tasks || []).forEach((dep) => {
            if (String(dep.dependsOn) !== key) return;
            const depStart = ganttParseDate(dep.startDate);
            const overlapShift = newEnd >= depStart
                ? Math.round((ganttAddDays(newEnd, 1).getTime() - depStart.getTime()) / GANTT_MS_DAY)
                : 0;
            const shift = Math.max(endDelta > 0 ? endDelta : 0, overlapShift);
            if (shift > 0) {
                dep.startDate = ganttFormatDate(ganttAddDays(depStart, shift));
                dep.endDate = ganttFormatDate(ganttAddDays(ganttParseDate(dep.endDate), shift));
                ganttPushDependents(project, dep.id, shift, guard);
            }
        });
    });
}

export function ganttFillDepends(project, task) {
    const sel = document.getElementById('gantt-detail-depends');
    if (!sel) return;
    const current = task.dependsOn ? String(task.dependsOn) : '';
    const forbidden = getGanttDescendants(project, task.id);
    sel.innerHTML = '<option value="">None</option>';
    (project.data.groups || []).forEach((group) => {
        (group.tasks || []).forEach((other) => {
            if (forbidden.has(String(other.id))) return;
            const opt = document.createElement('option');
            opt.value = String(other.id);
            opt.textContent = other.name || 'Untitled';
            sel.appendChild(opt);
        });
    });
    sel.value = [...sel.options].some((opt) => opt.value === current) ? current : '';
}

export function ganttDrawDependencies(project, rowsArea) {
    const previous = rowsArea.querySelector('.gantt-dep-layer');
    if (previous) previous.remove();
    const linked = [];
    (project.data.groups || []).forEach((group) => {
        (group.tasks || []).forEach((task) => { if (task.dependsOn) linked.push(task); });
    });
    if (!linked.length) return;
    const area = rowsArea.getBoundingClientRect();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'gantt-dep-layer');
    svg.style.width = rowsArea.scrollWidth + 'px';
    svg.style.height = Math.max(rowsArea.scrollHeight, 1) + 'px';
    linked.forEach((task) => {
        const from = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.dependsOn}"]`);
        const to = rowsArea.querySelector(`.gantt-bar[data-task-id="${task.id}"]`);
        if (!from || !to) return;
        const start = from.getBoundingClientRect();
        const end = to.getBoundingClientRect();
        const x1 = start.right - area.left + rowsArea.scrollLeft;
        const y1 = start.top + start.height / 2 - area.top + rowsArea.scrollTop;
        const x2 = end.left - area.left + rowsArea.scrollLeft;
        const y2 = end.top + end.height / 2 - area.top + rowsArea.scrollTop;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('class', 'gantt-dep-line');
        path.setAttribute('data-from', String(task.dependsOn));
        path.setAttribute('data-to', String(task.id));
        const mid = (x1 + x2) / 2;
        path.setAttribute('d', `M ${x1} ${y1} L ${mid} ${y1} L ${mid} ${y2} L ${x2} ${y2}`);
        svg.appendChild(path);
    });
    if (svg.childNodes.length) rowsArea.appendChild(svg);
}

export function ganttAddGroup(project) {
    if (isShareReadOnly() || !project || !project.data) return;
    if (!Array.isArray(project.data.groups)) project.data.groups = [];
    _ensureGanttHistoryBaseline(project);
    let id = Date.now();
    while (project.data.groups.some((g) => g.id === id)) id += 1;
    const colors = ['#D4A359', '#2589BD', '#7A6E60', '#E8A0A0', '#58C2F5', '#B8AFA0', '#C48B3B'];
    const color = colors[project.data.groups.length % colors.length];
    project.data.groups.push({ id, name: 'New Group', color, collapsed: false, tasks: [] });
    _recordGanttHistoryMutation(project);
    renderGanttView(project);
    scheduleAutoSave();
    showToast('Group added.');
}

export function ganttAddTask(project, groupId) {
    if (isShareReadOnly() || !project || !project.data) return;
    const group = (project.data.groups || []).find((g) => g.id === groupId);
    if (!group) return;
    if (!Array.isArray(group.tasks)) group.tasks = [];
    _ensureGanttHistoryBaseline(project);
    const today = ganttFormatDate(ganttToday());
    const nextWeek = ganttFormatDate(ganttAddDays(ganttToday(), 7));
    const existingIds = new Set();
    (project.data.groups || []).forEach((g) => (g.tasks || []).forEach((task) => existingIds.add(task.id)));
    let id = Date.now();
    while (existingIds.has(id)) id += 1;
    group.tasks.push({ id, name: 'New Task', startDate: today, endDate: nextWeek, progress: 0, status: '', assignee: '', notes: '', dependsOn: '' });
    _recordGanttHistoryMutation(project);
    renderGanttView(project);
    scheduleAutoSave();
    showToast('Task added.');
}

export function ganttStartGroupRename(labelEl, group, project) {
    if (isShareReadOnly()) return;
    const input = document.createElement('input');
    input.className = 'gantt-group-rename-input';
    input.value = group.name;
    labelEl.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        const newName = input.value.trim() || group.name;
        if (newName !== group.name) {
            _ensureGanttHistoryBaseline(project);
            group.name = newName;
            _recordGanttHistoryMutation(project);
            scheduleAutoSave();
        }
        input.replaceWith(labelEl);
        labelEl.textContent = newName;
    };
    input.addEventListener('blur', finish);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
        if (e.key === 'Escape') { input.value = group.name; input.blur(); }
    });
}

export function ganttOpenDetail(project, groupId, taskId) {
    const group = project.data.groups.find((g) => g.id === groupId);
    const task = group && group.tasks.find((entry) => entry.id === taskId);
    if (!task) return;

    ganttDetailTarget = { project, groupId, taskId };
    const ro = isShareReadOnly();

    const panel = document.getElementById('gantt-detail-panel');
    const nameEl = document.getElementById('gantt-detail-name');
    const startEl = document.getElementById('gantt-detail-start');
    const endEl = document.getElementById('gantt-detail-end');
    const progEl = document.getElementById('gantt-detail-progress');
    const progValEl = document.getElementById('gantt-detail-progress-val');
    const statusEl = document.getElementById('gantt-detail-status');
    const assigneeEl = document.getElementById('gantt-detail-assignee');
    const dependsEl = document.getElementById('gantt-detail-depends');
    const notesEl = document.getElementById('gantt-detail-notes');

    if (nameEl) { nameEl.value = task.name || ''; nameEl.readOnly = ro; }
    if (startEl) { startEl.value = task.startDate || ''; startEl.readOnly = ro; }
    if (endEl) { endEl.value = task.endDate || ''; endEl.readOnly = ro; }
    if (progEl) { progEl.value = task.progress || 0; progEl.disabled = ro; }
    if (progValEl) progValEl.textContent = (task.progress || 0) + '%';
    if (statusEl) { statusEl.value = task.status || ''; statusEl.disabled = ro; }

    fillWorkerSelect(assigneeEl, task.assignee || '');
    if (assigneeEl) assigneeEl.disabled = ro;

    if (notesEl) { notesEl.value = task.notes || ''; notesEl.readOnly = ro; }
    ganttFillDepends(project, task);
    if (dependsEl) dependsEl.disabled = ro;

    // Attachment preview
    const preview = document.getElementById('gantt-detail-attachment-preview');
    const attachBtn = document.getElementById('gantt-attach-img-btn');
    const clearBtn = document.getElementById('gantt-clear-img-btn');
    const dupDetailBtn = document.getElementById('gantt-detail-duplicate');
    const delDetailBtn = document.getElementById('gantt-detail-delete');
    let imgSrc = task.attachment;
    if (task.attachment && state.globalImageCache[task.attachment]) {
        imgSrc = state.globalImageCache[task.attachment];
    }

    const isSafePreviewSrc = _isSafeInlineImageDataUrl(imgSrc);
    if (preview) {
        if (isSafePreviewSrc) {
            preview.innerHTML = '';
            const img = document.createElement('img');
            img.src = imgSrc.trim();
            img.alt = 'Task attachment preview';
            img.style.cssText = 'width: 100%; height: 100%; object-fit: cover;';
            preview.appendChild(img);
            if (clearBtn) clearBtn.style.display = ro ? 'none' : 'block';
        } else {
            preview.innerHTML = '<iconify-icon icon="lucide:image" width="16" height="16" style="color: var(--text-color-light);"></iconify-icon>';
            if (clearBtn) clearBtn.style.display = 'none';
        }
    }

    if (attachBtn) { attachBtn.hidden = ro; attachBtn.style.display = ro ? 'none' : ''; }
    if (clearBtn && ro) { clearBtn.hidden = true; }
    else if (clearBtn) { clearBtn.hidden = false; }
    if (dupDetailBtn) { dupDetailBtn.hidden = ro; dupDetailBtn.style.display = ro ? 'none' : ''; }
    if (delDetailBtn) { delDetailBtn.hidden = ro; delDetailBtn.style.display = ro ? 'none' : ''; }

    if (panel) panel.classList.add('open');
}

export function ganttCloseDetail() {
    const panel = document.getElementById('gantt-detail-panel');
    if (panel) panel.classList.remove('open');
    ganttDetailTarget = null;
}

export function jumpToGanttTask(ganttLink) {
    if (!ganttLink || typeof ganttLink !== 'object') return false;
    const targetProj = state.projects.find((p) => String(p.id) === String(ganttLink.projectId) && p.type === 'moodgantt');
    if (!targetProj) {
        showToast(t('linkedTaskNotFound') || 'Linked Gantt task not found.', 'error');
        return false;
    }
    if (targetProj.groupId) {
        toggleProjectGroupCollapsed(targetProj.groupId, false);
    }
    const groups = Array.isArray(targetProj.data?.groups) ? targetProj.data.groups : [];
    let foundGroup = ganttLink.groupId
        ? groups.find((g) => String(g.id) === String(ganttLink.groupId))
        : null;
    let foundTask = foundGroup
        ? (foundGroup.tasks || []).find((entry) => String(entry.id) === String(ganttLink.taskId))
        : null;
    if (!foundTask && ganttLink.taskId != null) {
        for (const g of groups) {
            const hit = (g.tasks || []).find((entry) => String(entry.id) === String(ganttLink.taskId));
            if (hit) {
                foundGroup = g;
                foundTask = hit;
                break;
            }
        }
    }
    if (!foundGroup || !foundTask) {
        showToast(t('linkedTaskNotFound') || 'Linked Gantt task not found.', 'error');
        return false;
    }
    if (foundGroup.collapsed) {
        foundGroup.collapsed = false;
        markBoardDirty(targetProj.id);
    }
    switchTab(targetProj.id);
    renderGanttView(targetProj);
    if (typeof document !== 'undefined' && typeof CSS !== 'undefined') {
        const escapedTaskId = typeof CSS.escape === 'function'
            ? CSS.escape(String(foundTask.id))
            : String(foundTask.id).replace(/"/g, '\\"');
        const bar = document.querySelector(`.gantt-bar[data-task-id="${escapedTaskId}"]`);
        bar?.scrollIntoView?.({ behavior: 'auto', block: 'center', inline: 'center' });
    }
    ganttOpenDetail(targetProj, foundGroup.id, foundTask.id);
    return true;
}

export function ganttSyncDetailToTask(ev) {
    if (isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find((g) => g.id === groupId);
    const task = group && group.tasks.find((entry) => entry.id === taskId);
    if (!task) return;

    _ensureGanttHistoryBaseline(project);
    const beforeSnap = _serializeGanttProject(project);

    const previousStart = ganttParseDate(task.startDate);
    const prevEnd = ganttParseDate(task.endDate);
    const nameEl = document.getElementById('gantt-detail-name');
    if (nameEl) task.name = nameEl.value;
    const startInput = document.getElementById('gantt-detail-start');
    const endInput = document.getElementById('gantt-detail-end');
    task.startDate = (startInput && startInput.value) || task.startDate;
    task.endDate = (endInput && endInput.value) || task.endDate;
    if (ganttParseDate(task.endDate) < ganttParseDate(task.startDate)) {
        task.endDate = task.startDate;
        if (endInput) endInput.value = task.endDate;
    }
    const dependsEl = document.getElementById('gantt-detail-depends');
    const candidateDep = dependsEl ? String(dependsEl.value || '') : '';
    if (candidateDep) {
        const forbidden = getGanttDescendants(project, task.id);
        if (forbidden.has(candidateDep)) {
            showToast('Circular dependency is not allowed.', 'error');
            if (dependsEl) dependsEl.value = task.dependsOn ? String(task.dependsOn) : '';
        } else {
            task.dependsOn = candidateDep;
        }
    } else {
        task.dependsOn = '';
    }
    const newStart = ganttParseDate(task.startDate);
    const newEnd = ganttParseDate(task.endDate);
    const daysShift = Math.round((newStart.getTime() - previousStart.getTime()) / GANTT_MS_DAY);
    const endDelta = Math.round((newEnd.getTime() - prevEnd.getTime()) / GANTT_MS_DAY);
    if (daysShift) ganttPushDependents(project, task.id, daysShift);
    const endFieldEdited = !!(ev && ev.target === endInput);
    if (endDelta > 0 || endFieldEdited) {
        const extraEndDelta = daysShift > 0 ? Math.max(0, endDelta - daysShift) : endDelta;
        ganttCascadeDependentsFromEnd(project, task.id, newEnd, extraEndDelta);
    }
    const progEl = document.getElementById('gantt-detail-progress');
    const statusEl = document.getElementById('gantt-detail-status');
    const assigneeEl = document.getElementById('gantt-detail-assignee');
    const notesEl = document.getElementById('gantt-detail-notes');
    const prevStatus = task.status;
    if (progEl) task.progress = parseInt(progEl.value, 10) || 0;
    if (statusEl) task.status = statusEl.value;
    if (assigneeEl) task.assignee = assigneeEl.value;
    if (notesEl) task.notes = notesEl.value;

    if (statusEl && prevStatus !== task.status && !state._syncingFlowGanttStatus && task.sourceBoardId && task.sourceFrameId) {
        const sf = state.projects.find((p) => String(p.id) === String(task.sourceBoardId) && p.type === 'storyflow');
        const frames = sf && sf.data && Array.isArray(sf.data.frames) ? sf.data.frames : null;
        const frame = frames ? frames.find((f) => f && f.id != null && String(f.id) === String(task.sourceFrameId)) : null;
        if (frame) {
            state._syncingFlowGanttStatus = true;
            try {
                if (!frame.meta || typeof frame.meta !== 'object') frame.meta = {};
                frame.meta.status = task.status === 'done' ? 'approved' : (task.status === 'review' ? 'wip' : null);
                markBoardDirty(sf.id);
                if (String(state.activeProjectId) === String(sf.id)) {
                    callHook('renderStoryflowView', sf);
                }
            } finally {
                state._syncingFlowGanttStatus = false;
            }
        }
    }

    const isHistoryInput = typeof ev?.inputType === 'string' && ev.inputType.startsWith('history');
    let coalesceKey = null;
    if (!isHistoryInput && ev && ev.type === 'input' && ev.target) {
        if (ev.target.id === 'gantt-detail-name') coalesceKey = 'gantt:name:' + taskId;
        else if (ev.target.id === 'gantt-detail-progress') coalesceKey = 'gantt:prog:' + taskId;
    }

    if (_serializeGanttProject(project) !== beforeSnap) {
        _recordGanttHistoryMutation(project, coalesceKey);
        scheduleAutoSave();
    }
    renderGanttView(project);
}

export function ganttDeleteTask(e) {
    if (isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find((g) => g.id === groupId);
    if (!group) return;

    const doDelete = () => {
        _ensureGanttHistoryBaseline(project);
        group.tasks = group.tasks.filter((entry) => entry.id !== taskId);
        ganttCleanOrphanDependencies(project, [taskId]);
        ganttCloseDetail();
        _recordGanttHistoryMutation(project);
        renderGanttView(project);
        scheduleAutoSave();
        showToast('Task deleted.');
    };

    if (e && e.shiftKey) {
        doDelete();
        return;
    }

    openDeleteConfirmDialog({
        title: 'Delete Task?',
        desc: 'Are you sure you want to delete this task?',
        onConfirm: doDelete,
    });
}

export function ganttDuplicateTask() {
    if (isShareReadOnly()) return;
    if (!ganttDetailTarget) return;
    const { project, groupId, taskId } = ganttDetailTarget;
    const group = project.data.groups.find((g) => g.id === groupId);
    if (!group || !group.tasks) return;
    const taskIdx = group.tasks.findIndex((entry) => entry.id === taskId);
    if (taskIdx === -1) return;

    _ensureGanttHistoryBaseline(project);
    const original = group.tasks[taskIdx];
    const clone = JSON.parse(JSON.stringify(original));
    const existingIds = new Set();
    (project.data.groups || []).forEach((g) => (g.tasks || []).forEach((entry) => existingIds.add(String(entry.id))));
    let cloneId = 'task_' + Date.now();
    if (existingIds.has(cloneId)) {
        cloneId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    }
    clone.id = cloneId;
    clone.name = original.name ? `${original.name} (Copy)` : 'New Task (Copy)';
    delete clone.dependsOn;
    group.tasks.splice(taskIdx + 1, 0, clone);
    _recordGanttHistoryMutation(project);
    renderGanttView(project);
    scheduleAutoSave();
    ganttOpenDetail(project, groupId, clone.id);
    showToast('Task duplicated.');
}

export function ganttShiftView(project, direction) {
    const zoom = project.data.zoomLevel || 'week';
    const steps = { day: 7, week: 4, month: 3, quarter: 2 };
    const n = (steps[zoom] || 1) * direction;
    let start = ganttParseDate(project.data.viewStartDate);
    let end = ganttParseDate(project.data.viewEndDate);
    if (zoom === 'day') {
        start = ganttAddDays(start, n);
        end = ganttAddDays(end, n);
    } else if (zoom === 'week') {
        start = ganttAddDays(start, n * 7);
        end = ganttAddDays(end, n * 7);
    } else if (zoom === 'quarter') {
        start = ganttAddMonths(start, n * 3);
        end = ganttAddMonths(end, n * 3);
    } else {
        start = ganttAddMonths(start, n);
        end = ganttAddMonths(end, n);
    }
    project.data.viewStartDate = ganttFormatDate(start);
    project.data.viewEndDate = ganttFormatDate(end);
    markBoardDirty(project.id);
    renderGanttView(project);
    scheduleAutoSave();
}

export function ganttJumpToToday(project) {
    const today = ganttToday();
    const zoom = project.data.zoomLevel || 'week';
    const months = { week: 3, month: 6, quarter: 12 };
    if (zoom === 'day') {
        project.data.viewStartDate = ganttFormatDate(ganttAddDays(today, -7));
        project.data.viewEndDate = ganttFormatDate(ganttAddDays(today, 14));
    } else {
        const half = months[zoom];
        project.data.viewStartDate = ganttFormatDate(ganttAddMonths(today, -Math.floor(half / 2)));
        project.data.viewEndDate = ganttFormatDate(ganttAddMonths(today, half));
    }
    markBoardDirty(project.id);
    renderGanttView(project);
    scheduleAutoSave();
    // Scroll to today
    setTimeout(() => {
        const cols = ganttGetColumns(project.data.viewStartDate, project.data.viewEndDate, zoom);
        const colWidth = GANTT_ZOOM[zoom].colWidth * (project.data.zoomScale || 1);
        const offset = ganttColOffset(today, cols, colWidth, zoom);
        const timeline = document.getElementById('gantt-timeline');
        if (timeline) timeline.scrollLeft = Math.max(0, offset - timeline.clientWidth / 2);
    }, 50);
}

export function renderSharedWorkersList() {
    if (typeof document === 'undefined') return;
    const workersList = document.getElementById('gantt-workers-list');
    if (!workersList) return;
    workersList.innerHTML = '';
    getSharedWorkers().forEach((worker) => {
        const div = document.createElement('div');
        div.style.display = 'flex';
        div.style.justifyContent = 'space-between';
        div.style.alignItems = 'center';
        div.style.padding = '0.5rem';
        div.style.background = 'rgba(0,0,0,0.1)';
        div.style.borderRadius = '0.5rem';

        const span = document.createElement('span');
        span.textContent = worker;
        span.style.color = 'var(--text-color)';

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.setAttribute('aria-label', `Remove worker ${worker}`);
        delBtn.innerHTML = '<iconify-icon icon="lucide:trash-2" width="14" height="14"></iconify-icon>';
        delBtn.style.background = 'none';
        delBtn.style.border = 'none';
        delBtn.style.color = 'var(--text-red-500, #ef4444)';
        delBtn.style.cursor = 'pointer';
        delBtn.onclick = () => {
            forgetSharedWorker(worker);
            renderSharedWorkersList();
            refreshWorkerSelects();
        };

        div.append(span, delBtn);
        workersList.appendChild(div);
    });
}

export function setupGanttListeners() {
    if (_ganttListenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    _ganttListenersBound = true;

    const addMoodganttBtn = document.getElementById('add-moodgantt-tab-btn');
    if (addMoodganttBtn) addMoodganttBtn.addEventListener('click', () => createNewProject('moodgantt'));

    document.getElementById('gantt-toggle-collapse-btn')?.addEventListener('click', () => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (!proj || proj.type !== 'moodgantt') return;
        const groups = proj.data.groups || [];
        const anyExpanded = groups.some((g) => !g.collapsed);
        groups.forEach((g) => { g.collapsed = anyExpanded; });
        markBoardDirty(proj.id);
        renderGanttView(proj);
        scheduleAutoSave();
    });

    document.getElementById('gantt-add-group-btn')?.addEventListener('click', () => {
        if (isShareReadOnly()) return;
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttAddGroup(proj);
    });

    document.getElementById('gantt-today-btn')?.addEventListener('click', () => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttJumpToToday(proj);
    });

    document.getElementById('gantt-prev-btn')?.addEventListener('click', () => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttShiftView(proj, -1);
    });

    document.getElementById('gantt-next-btn')?.addEventListener('click', () => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (proj && proj.type === 'moodgantt') ganttShiftView(proj, 1);
    });

    document.querySelectorAll('.gantt-zoom-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const proj = state.projects.find((p) => p.id === state.activeProjectId);
            if (!proj || proj.type !== 'moodgantt') return;
            proj.data.zoomLevel = btn.dataset.zoom;
            markBoardDirty(proj.id);
            renderGanttView(proj);
            scheduleAutoSave();
        });
    });

    document.getElementById('gantt-detail-close')?.addEventListener('click', ganttCloseDetail);

    // Sync detail fields live
    const detailNameEl = document.getElementById('gantt-detail-name');
    if (detailNameEl) {
        let _selectDetailNameOnClick = false;
        detailNameEl.addEventListener('focus', () => {
            _selectDetailNameOnClick = true;
            try { detailNameEl.select(); } catch (_) {}
        });
        detailNameEl.addEventListener('click', (e) => {
            if (_selectDetailNameOnClick || e.detail >= 2) {
                _selectDetailNameOnClick = false;
                try { detailNameEl.select(); } catch (_) {}
            }
        });
        detailNameEl.addEventListener('input', ganttSyncDetailToTask);
        detailNameEl.addEventListener('change', ganttSyncDetailToTask);
    }
    ['gantt-detail-start', 'gantt-detail-end', 'gantt-detail-depends', 'gantt-detail-status', 'gantt-detail-assignee'].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', ganttSyncDetailToTask);
    });
    document.getElementById('gantt-detail-notes')?.addEventListener('input', (e) => {
        if (isShareReadOnly()) return;
        if (!ganttDetailTarget) return;
        const { project, groupId, taskId } = ganttDetailTarget;
        const group = project.data.groups.find((g) => g.id === groupId);
        const task = group && group.tasks.find((entry) => entry.id === taskId);
        if (!task) return;
        _ensureGanttHistoryBaseline(project);
        task.notes = e.target.value;
        const isHistoryInput = typeof e?.inputType === 'string' && e.inputType.startsWith('history');
        _recordGanttHistoryMutation(project, isHistoryInput ? null : ('gantt:notes:' + taskId));
        scheduleAutoSave();
    });

    document.getElementById('gantt-detail-progress')?.addEventListener('input', (e) => {
        if (isShareReadOnly()) return;
        const val = document.getElementById('gantt-detail-progress-val');
        if (val) val.textContent = e.target.value + '%';
        ganttSyncDetailToTask(e);
    });

    document.getElementById('gantt-detail-duplicate')?.addEventListener('click', ganttDuplicateTask);
    document.getElementById('gantt-detail-delete')?.addEventListener('click', ganttDeleteTask);

    document.getElementById('gantt-attach-img-btn')?.addEventListener('click', () => {
        if (isShareReadOnly()) return;
        openAssetLibrary((imgData) => {
            if (!ganttDetailTarget) return;
            const { project, groupId, taskId } = ganttDetailTarget;
            const group = project.data.groups.find((g) => g.id === groupId);
            const task = group && group.tasks.find((entry) => entry.id === taskId);
            if (!task) return;

            _ensureGanttHistoryBaseline(project);
            const imageId = Object.keys(state.globalImageCache).find((k) => state.globalImageCache[k] === imgData);
            task.attachment = imageId || imgData;
            _recordGanttHistoryMutation(project);

            ganttOpenDetail(project, groupId, taskId);
            scheduleAutoSave();
        });
    });

    document.getElementById('gantt-clear-img-btn')?.addEventListener('click', () => {
        if (isShareReadOnly()) return;
        if (!ganttDetailTarget) return;
        const { project, groupId, taskId } = ganttDetailTarget;
        const group = project.data.groups.find((g) => g.id === groupId);
        const task = group && group.tasks.find((entry) => entry.id === taskId);
        if (!task) return;

        _ensureGanttHistoryBaseline(project);
        delete task.attachment;
        _recordGanttHistoryMutation(project);
        ganttOpenDetail(project, groupId, taskId);
        scheduleAutoSave();
    });

    document.getElementById('gantt-copy-link-btn')?.addEventListener('click', () => {
        if (isShareReadOnly()) return;
        const ctxTarget = state.ganttContextTarget;
        if (!ctxTarget) return;
        const cw = (state.canvas && state.canvas.width) || (dom.canvas && dom.canvas.width) || 0;
        const ch = (state.canvas && state.canvas.height) || (dom.canvas && dom.canvas.height) || 0;
        const screenPt = { x: cw / 2, y: ch / 2 };
        const center = callHook('screenToWorld', screenPt)
            ?? (typeof window.screenToWorld === 'function' ? window.screenToWorld(screenPt) : { x: 0, y: 0 });
        const srcProj = state.projects.find((p) => String(p.id) === String(ctxTarget.projectId) && p.type === 'moodgantt');
        let srcTask = null;
        if (srcProj && srcProj.data && Array.isArray(srcProj.data.groups)) {
            for (const grp of srcProj.data.groups) {
                srcTask = (grp.tasks || []).find((entry) => String(entry.id) === String(ctxTarget.taskId));
                if (srcTask) break;
            }
        }
        const cachedTitle = srcTask ? (srcTask.name || 'Untitled Task') : '';
        const cachedText = srcTask
            ? `**Status:** ${srcTask.status || 'None'}\n**Progress:** ${srcTask.progress || 0}%\n**Assignee:** ${srcTask.assignee || 'Unassigned'}\n**Dates:** ${srcTask.startDate || 'TBD'} to ${srcTask.endDate || 'TBD'}`
            : '';
        let cachedColor = state.accentColor || '#D4A359';
        if (srcTask?.status === 'done') cachedColor = '#D4A359';
        else if (srcTask?.status === 'blocked') cachedColor = '#E8A0A0';
        else if (srcTask?.status === 'review') cachedColor = '#2589BD';
        const cachedStatus = srcTask?.status || '';

        const ganttNote = {
            type: 'text',
            x: center.x,
            y: center.y,
            width: 250,
            height: 150,
            fontSize: 14,
            fontFamily: 'Nunito',
            title: cachedTitle,
            text: cachedText,
            color: cachedColor,
            ganttLink: {
                ...ctxTarget,
                cachedTitle,
                cachedText,
                cachedColor,
                cachedStatus,
            },
            bgColor: '#ffffff',
            opacity: 1,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
        };
        const hookRes = callHook('normalizeTextNoteDimensions', ganttNote, { preserveLargerHeight: true });
        if (hookRes === undefined && typeof window.normalizeTextNoteDimensions === 'function') {
            window.normalizeTextNoteDimensions(ganttNote, { preserveLargerHeight: true });
        }
        state.clipboard = [ganttNote];
        state.internalClipboardTimestamp = Date.now();
        navigator.clipboard?.writeText(JSON.stringify({ type: 'moodinfinite-items', items: state.clipboard })).catch(() => {});
        showToast('Task link copied! Paste in any canvas board.');
        const ganttCtxMenu = dom.ganttContextMenu || document.getElementById('gantt-context-menu');
        if (ganttCtxMenu) ganttCtxMenu.style.display = 'none';
    });

    // Zoom slider and buttons logic
    const zoomSlider = document.getElementById('gantt-zoom-slider');
    const zoomInBtn = document.getElementById('gantt-zoom-in-btn');
    const zoomOutBtn = document.getElementById('gantt-zoom-out-btn');

    if (zoomSlider) {
        zoomSlider.addEventListener('input', (e) => {
            const proj = state.projects.find((p) => p.id === state.activeProjectId);
            if (!proj || proj.type !== 'moodgantt') return;
            proj.data.zoomScale = parseInt(e.target.value, 10) / 100;
            markBoardDirty(proj.id);
            renderGanttView(proj);
        });
        zoomSlider.addEventListener('change', scheduleAutoSave);
    }

    const updateZoomFromWheelOrBtn = (delta) => {
        const proj = state.projects.find((p) => p.id === state.activeProjectId);
        if (!proj || proj.type !== 'moodgantt') return;
        let scale = proj.data.zoomScale || 1;
        scale += delta;
        scale = Math.max(0.5, Math.min(2.0, scale)); // Clamp to 50% - 200%
        proj.data.zoomScale = scale;
        if (zoomSlider) zoomSlider.value = Math.round(scale * 100);
        markBoardDirty(proj.id);
        renderGanttView(proj);
        scheduleAutoSave();
    };

    if (zoomInBtn) zoomInBtn.addEventListener('click', () => updateZoomFromWheelOrBtn(0.1));
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => updateZoomFromWheelOrBtn(-0.1));

    // Mouse wheel zooms ONLY with modifier key (Ctrl/Meta/Alt); plain vertical wheel scrolls natively
    const timeline = document.getElementById('gantt-timeline');
    const sidebarBody = document.getElementById('gantt-sidebar-body');
    if (timeline) {
        timeline.addEventListener('wheel', (e) => {
            if (e.deltaY !== 0 && (e.ctrlKey || e.metaKey || e.altKey)) {
                e.preventDefault();
                updateZoomFromWheelOrBtn(e.deltaY > 0 ? -0.1 : 0.1);
            }
        }, { passive: false });

        if (sidebarBody) {
            sidebarBody.addEventListener('wheel', (e) => {
                if (e.deltaY !== 0) {
                    e.preventDefault();
                    timeline.scrollTop += e.deltaY;
                }
            }, { passive: false });
        }

        let isPanning = false;
        let panStartX = 0;
        let panStartY = 0;
        let panScrollLeft = 0;
        let panScrollTop = 0;
        let panTarget = null;

        const startPanning = (e, target) => {
            if (e.button === 1 || (e.button === 0 && e.shiftKey)) { // Middle click or shift+left click
                e.preventDefault();
                isPanning = true;
                panTarget = target;
                panStartX = e.clientX;
                panStartY = e.clientY;
                panScrollLeft = timeline.scrollLeft;
                panScrollTop = timeline.scrollTop;
                if (target === 'timeline') timeline.style.cursor = 'grabbing';
                else if (sidebarBody) sidebarBody.style.cursor = 'grabbing';
            }
        };

        timeline.addEventListener('mousedown', (e) => startPanning(e, 'timeline'));
        if (sidebarBody) {
            sidebarBody.addEventListener('mousedown', (e) => startPanning(e, 'sidebar'));
        }

        window.addEventListener('mousemove', (e) => {
            if (isPanning) {
                const deltaX = e.clientX - panStartX;
                const deltaY = e.clientY - panStartY;
                if (panTarget === 'timeline') {
                    timeline.scrollLeft = panScrollLeft - deltaX;
                }
                timeline.scrollTop = panScrollTop - deltaY;
            }
        });

        window.addEventListener('mouseup', () => {
            if (isPanning) {
                isPanning = false;
                timeline.style.cursor = '';
                if (sidebarBody) sidebarBody.style.cursor = '';
            }
        });
    }

    // Worker Management Modal (<dialog> via ui-modals)
    const manageWorkersBtn = document.getElementById('gantt-manage-workers-btn');
    const workersModal = document.getElementById('gantt-workers-modal-overlay');
    const closeWorkersBtn = document.getElementById('close-gantt-workers-btn');
    const addWorkerBtn = document.getElementById('add-worker-btn');
    const newWorkerInput = document.getElementById('new-worker-input');

    if (manageWorkersBtn && workersModal) {
        manageWorkersBtn.addEventListener('click', () => {
            if (isShareReadOnly()) return;
            renderSharedWorkersList();
            openModal(workersModal, {
                initialFocus: newWorkerInput || null,
            });
        });
    }

    if (closeWorkersBtn && workersModal) {
        closeWorkersBtn.addEventListener('click', () => {
            closeModal(workersModal, 'cancel');
        });
    }

    if (addWorkerBtn && newWorkerInput) {
        addWorkerBtn.addEventListener('click', () => {
            if (isShareReadOnly()) return;
            const name = newWorkerInput.value.trim();
            if (!name) return;
            if (rememberSharedWorker(name)) {
                newWorkerInput.value = '';
                renderSharedWorkersList();
                refreshWorkerSelects();
            } else {
                showToast(t('toastWorkerExists'));
            }
        });
    }

    if (newWorkerInput && addWorkerBtn) {
        newWorkerInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') addWorkerBtn.click();
        });
    }
}
