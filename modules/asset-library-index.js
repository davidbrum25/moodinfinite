// Layer 0 (Rank R10): Pure Asset Library Indexing, Normalization, Orientation & Filtering
// Zero DOM or browser globals so Node unit tests can import directly.

export const SOURCE_PRIORITY = Object.freeze([
    'moodinfinite',
    'storyflow',
    'moodprompts',
    'moodgantt',
    'session',
]);

const COMMON_ASPECT_RATIOS = Object.freeze([
    { label: '16:9', ratio: 16 / 9 },
    { label: '9:16', ratio: 9 / 16 },
    { label: '4:3', ratio: 4 / 3 },
    { label: '3:4', ratio: 3 / 4 },
    { label: '4:5', ratio: 4 / 5 },
    { label: '5:4', ratio: 5 / 4 },
    { label: '1:1', ratio: 1 },
    { label: '3:2', ratio: 3 / 2 },
    { label: '2:3', ratio: 2 / 3 },
    { label: '21:9', ratio: 21 / 9 },
    { label: '2.39:1', ratio: 2.39 },
]);

function _defaultIsSafeSrc(src) {
    if (typeof src !== 'string') return false;
    const trimmed = src.trim();
    if (!trimmed) return false;
    const low = trimmed.toLowerCase();
    return (
        low.startsWith('data:image/')
        || low.startsWith('blob:')
        || low.startsWith('https://')
        || low.startsWith('http://')
        || low.startsWith('./')
        || low.startsWith('/')
    );
}

export function normalizeSearchText(value) {
    if (value == null) return '';
    return String(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function classifyOrientation(width, height) {
    const w = Number(width);
    const h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return 'unknown';
    }
    if (w / h > 1.08) return 'landscape';
    if (h / w > 1.08) return 'portrait';
    return 'square';
}

export function formatAspectLabel(width, height) {
    const w = Number(width);
    const h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return '';
    }
    const ratio = w / h;
    let best = null;
    let bestErr = 0.04;
    for (let i = 0; i < COMMON_ASPECT_RATIOS.length; i++) {
        const preset = COMMON_ASPECT_RATIOS[i];
        const err = Math.abs(ratio - preset.ratio) / preset.ratio;
        if (err <= bestErr) {
            bestErr = err;
            best = preset;
        }
    }
    if (best) return best.label;
    const rounded = Math.round(ratio * 100) / 100;
    return `${rounded}:1`;
}

export function parseAssetTimestamp(cacheKey) {
    if (typeof cacheKey !== 'string' || !cacheKey) return 0;
    const match = cacheKey.match(/^img_(\d{10,16})(?:_|$)/);
    if (!match) return 0;
    const ts = Number(match[1]);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

function _addNonEmpty(set, val) {
    if (typeof val !== 'string' && typeof val !== 'number') return;
    const s = String(val).trim();
    if (s) set.add(s);
}

function _pickPrimarySource(sources) {
    for (let i = 0; i < SOURCE_PRIORITY.length; i++) {
        if (sources.has(SOURCE_PRIORITY[i])) return SOURCE_PRIORITY[i];
    }
    return 'session';
}

function _positiveDim(val) {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function buildAssetLibraryIndex({
    globalImageCache = {},
    projects = [],
    activeProjectId = null,
    activeItems = null,
    projectGroups = [],
    moodpromptsStore = null,
    isSafeSrc = null,
    getDimensions = null,
} = {}) {
    const safeCheck = typeof isSafeSrc === 'function' ? isSafeSrc : _defaultIsSafeSrc;
    const dimLookup = typeof getDimensions === 'function' ? getDimensions : null;
    const safeCache = (globalImageCache && typeof globalImageCache === 'object') ? globalImageCache : {};
    const safeProjects = Array.isArray(projects) ? projects : [];
    const safeGroups = Array.isArray(projectGroups) ? projectGroups : [];

    // Reverse lookup src -> first stable cache key
    const srcToKey = new Map();
    const cacheKeys = Object.keys(safeCache);
    for (let i = 0; i < cacheKeys.length; i++) {
        const key = cacheKeys[i];
        const rawVal = safeCache[key];
        if (typeof rawVal !== 'string') continue;
        const trimmed = rawVal.trim();
        if (!safeCheck(trimmed)) continue;
        if (!srcToKey.has(trimmed)) {
            srcToKey.set(trimmed, key);
        }
    }

    // Build group membership maps from both group.boardIds and project.groupId
    const groupById = new Map();
    const boardToGroups = new Map();
    const registerBoardGroup = (boardId, groupId) => {
        if (boardId == null || groupId == null) return;
        const bid = String(boardId);
        const gid = String(groupId);
        if (!boardToGroups.has(bid)) boardToGroups.set(bid, new Set());
        boardToGroups.get(bid).add(gid);
    };

    for (let i = 0; i < safeGroups.length; i++) {
        const grp = safeGroups[i];
        if (!grp || grp.id == null) continue;
        const gid = String(grp.id);
        groupById.set(gid, grp);
        if (Array.isArray(grp.boardIds)) {
            for (let j = 0; j < grp.boardIds.length; j++) {
                registerBoardGroup(grp.boardIds[j], gid);
            }
        }
    }
    for (let i = 0; i < safeProjects.length; i++) {
        const p = safeProjects[i];
        if (!p || p.id == null) continue;
        if (p.groupId != null && p.groupId !== '') {
            registerBoardGroup(p.id, p.groupId);
        }
    }

    const entriesBySrc = new Map();
    let orderSeq = 0;

    const upsertAsset = (refOrSrc, meta = {}) => {
        if (typeof refOrSrc !== 'string') return null;
        const rawRef = refOrSrc.trim();
        if (!rawRef) return null;

        let cacheKey = '';
        let resolvedSrc = rawRef;
        if (Object.prototype.hasOwnProperty.call(safeCache, rawRef)) {
            cacheKey = rawRef;
            const cachedVal = safeCache[rawRef];
            resolvedSrc = typeof cachedVal === 'string' ? cachedVal.trim() : '';
        }
        if (!safeCheck(resolvedSrc)) return null;
        if (!cacheKey) {
            cacheKey = srcToKey.get(resolvedSrc) || '';
        }

        let rec = entriesBySrc.get(resolvedSrc);
        if (!rec) {
            rec = {
                src: resolvedSrc,
                cacheKey,
                sources: new Set(),
                boardIds: new Set(),
                boardNames: new Set(),
                projectGroupIds: new Set(),
                projectGroupNames: new Set(),
                labels: new Set(),
                extraTokens: new Set(),
                tags: new Set(),
                hasGenMeta: false,
                width: 0,
                height: 0,
                orderIndex: orderSeq++,
                timestamp: parseAssetTimestamp(cacheKey),
            };
            entriesBySrc.set(resolvedSrc, rec);
        } else if (!rec.cacheKey && cacheKey) {
            rec.cacheKey = cacheKey;
            rec.timestamp = parseAssetTimestamp(cacheKey);
        }

        if (meta.source) rec.sources.add(meta.source);
        if (meta.boardId != null && meta.boardId !== '') {
            const bid = String(meta.boardId);
            rec.boardIds.add(bid);
            const gids = boardToGroups.get(bid);
            if (gids) {
                gids.forEach((gid) => {
                    rec.projectGroupIds.add(gid);
                    const grp = groupById.get(gid);
                    if (grp && grp.name) _addNonEmpty(rec.projectGroupNames, grp.name);
                });
            }
        }
        if (meta.boardName) _addNonEmpty(rec.boardNames, meta.boardName);
        if (meta.projectGroupId != null && meta.projectGroupId !== '') {
            const gid = String(meta.projectGroupId);
            rec.projectGroupIds.add(gid);
            const grp = groupById.get(gid);
            if (grp && grp.name) _addNonEmpty(rec.projectGroupNames, grp.name);
        }
        if (Array.isArray(meta.labels)) {
            meta.labels.forEach((l) => _addNonEmpty(rec.labels, l));
        }
        if (Array.isArray(meta.extraTokens)) {
            meta.extraTokens.forEach((tok) => _addNonEmpty(rec.extraTokens, tok));
        }
        if (Array.isArray(meta.tags)) {
            meta.tags.forEach((tag) => _addNonEmpty(rec.tags, tag));
        }
        if (meta.hasGenMeta) {
            rec.hasGenMeta = true;
        }
        const w = _positiveDim(meta.width);
        const h = _positiveDim(meta.height);
        if (w > 0 && h > 0 && !(rec.width > 0 && rec.height > 0)) {
            rec.width = w;
            rec.height = h;
        }
        return rec;
    };

    const walkCanvasItems = (items, boardMeta) => {
        if (!Array.isArray(items)) return;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (!item || typeof item !== 'object') continue;
            if (item.type === 'image' && item.imageId) {
                const gm = (item.genMeta && typeof item.genMeta === 'object') ? item.genMeta : null;
                const extraTokens = [];
                if (gm) {
                    extraTokens.push(gm.prompt, gm.negativePrompt, gm.model, gm.tool, gm.seed, gm.notes, gm.date);
                    if (Array.isArray(gm.loras)) extraTokens.push(...gm.loras);
                }
                const natW = _positiveDim(item.img && item.img.naturalWidth)
                    || _positiveDim(item.originalWidth)
                    || _positiveDim(item.width);
                const natH = _positiveDim(item.img && item.img.naturalHeight)
                    || _positiveDim(item.originalHeight)
                    || _positiveDim(item.height);
                upsertAsset(item.imageId, {
                    ...boardMeta,
                    labels: [item.caption, item.title, item.name],
                    extraTokens,
                    hasGenMeta: Boolean(gm),
                    width: natW,
                    height: natH,
                });
            } else if (item.type === 'grid' && item.cells && typeof item.cells === 'object') {
                const cells = Object.values(item.cells);
                for (let j = 0; j < cells.length; j++) {
                    const cell = cells[j];
                    if (!cell || !cell.imageId) continue;
                    upsertAsset(cell.imageId, {
                        ...boardMeta,
                        labels: [item.caption, item.title, item.name],
                        width: _positiveDim(cell.img && cell.img.naturalWidth),
                        height: _positiveDim(cell.img && cell.img.naturalHeight),
                    });
                }
            } else if (item.type === 'group' && Array.isArray(item.items)) {
                walkCanvasItems(item.items, boardMeta);
            }
        }
    };

    // 1. Index projects (boards)
    for (let i = 0; i < safeProjects.length; i++) {
        const p = safeProjects[i];
        if (!p || p.id == null) continue;
        const boardMeta = {
            source: p.type || 'moodinfinite',
            boardId: p.id,
            boardName: p.name || '',
        };

        if (p.type === 'moodinfinite') {
            const sourceItems = (String(p.id) === String(activeProjectId) && Array.isArray(activeItems))
                ? activeItems
                : (p.data && p.data.items);
            walkCanvasItems(sourceItems, boardMeta);
        } else if (p.type === 'storyflow' && p.data && Array.isArray(p.data.frames)) {
            for (let j = 0; j < p.data.frames.length; j++) {
                const frame = p.data.frames[j];
                if (!frame || typeof frame !== 'object') continue;
                const fm = (frame.meta && typeof frame.meta === 'object') ? frame.meta : {};
                const frameMeta = {
                    ...boardMeta,
                    source: 'storyflow',
                    labels: [frame.title, frame.scene || fm.scene],
                    extraTokens: [
                        frame.description,
                        fm.scene,
                        fm.camera,
                        fm.artist,
                        fm.status,
                        fm.duration,
                        fm.notes,
                    ],
                };
                if (frame.image) upsertAsset(frame.image, frameMeta);
                if (frame.imageId) upsertAsset(frame.imageId, frameMeta);
            }
        } else if (p.type === 'moodgantt' && p.data && Array.isArray(p.data.groups)) {
            for (let g = 0; g < p.data.groups.length; g++) {
                const group = p.data.groups[g];
                if (!group || !Array.isArray(group.tasks)) continue;
                for (let k = 0; k < group.tasks.length; k++) {
                    const task = group.tasks[k];
                    if (!task || !task.attachment) continue;
                    upsertAsset(task.attachment, {
                        ...boardMeta,
                        source: 'moodgantt',
                        labels: [task.name, group.name],
                        extraTokens: [task.assignee, task.status, task.notes],
                    });
                }
            }
        }
    }

    // 2. Index Moodprompts
    const promptsList = (moodpromptsStore && Array.isArray(moodpromptsStore.prompts))
        ? moodpromptsStore.prompts
        : [];
    for (let i = 0; i < promptsList.length; i++) {
        const prompt = promptsList[i];
        if (!prompt || typeof prompt !== 'object') continue;
        const promptMeta = {
            source: 'moodprompts',
            projectGroupId: prompt.projectGroupId || null,
            labels: [prompt.title],
            extraTokens: [
                prompt.text,
                prompt.prompt,
                prompt.negativePrompt,
                prompt.platform,
                prompt.platformLabel,
                prompt.mediaType,
            ],
            tags: Array.isArray(prompt.tags) ? prompt.tags : [],
        };
        if (prompt.image1Id) upsertAsset(prompt.image1Id, promptMeta);
        if (prompt.image2Id) upsertAsset(prompt.image2Id, promptMeta);
        if (prompt.image1) upsertAsset(prompt.image1, promptMeta);
        if (prompt.image2) upsertAsset(prompt.image2, promptMeta);
    }

    // 3. Index remaining unreferenced session cache entries
    for (let i = 0; i < cacheKeys.length; i++) {
        const key = cacheKeys[i];
        const rawVal = safeCache[key];
        if (typeof rawVal !== 'string') continue;
        const trimmed = rawVal.trim();
        if (!safeCheck(trimmed)) continue;
        if (!entriesBySrc.has(trimmed)) {
            upsertAsset(key, { source: 'session' });
        }
    }

    // 4. Finalize entries
    const entries = [];
    const scopeSets = {
        all: new Set(),
        moodprompts: new Set(),
    };
    const sourceCounts = {
        all: 0,
        moodinfinite: 0,
        storyflow: 0,
        moodprompts: 0,
        moodgantt: 0,
        session: 0,
        ai: 0,
    };

    for (const rec of entriesBySrc.values()) {
        if (dimLookup) {
            const dims = dimLookup(rec.cacheKey, rec.src);
            const dw = _positiveDim(dims && dims.width);
            const dh = _positiveDim(dims && dims.height);
            if (dw > 0 && dh > 0) {
                rec.width = dw;
                rec.height = dh;
            }
        }

        const sources = Array.from(rec.sources);
        const primarySource = _pickPrimarySource(rec.sources);
        const boardIds = Array.from(rec.boardIds);
        const boardNames = Array.from(rec.boardNames);
        const projectGroupIds = Array.from(rec.projectGroupIds);
        const projectGroupNames = Array.from(rec.projectGroupNames);
        const labels = Array.from(rec.labels);
        const tags = Array.from(rec.tags);
        const extraTokens = Array.from(rec.extraTokens);

        const primaryLabel = labels[0] || boardNames[0] || projectGroupNames[0] || rec.cacheKey || '';
        const secondaryLabel = (labels[0] && boardNames[0] && labels[0] !== boardNames[0])
            ? boardNames[0]
            : (projectGroupNames[0] && projectGroupNames[0] !== primaryLabel ? projectGroupNames[0] : '');

        const orientation = classifyOrientation(rec.width, rec.height);
        const aspectLabel = formatAspectLabel(rec.width, rec.height);

        const searchParts = [
            rec.cacheKey,
            ...labels,
            ...boardNames,
            ...projectGroupNames,
            ...tags,
            ...extraTokens,
            ...sources,
            aspectLabel,
            orientation === 'unknown' ? '' : orientation,
        ];
        if (rec.hasGenMeta) searchParts.push('ai generated ia');

        const entry = {
            id: rec.cacheKey || `asset_${rec.orderIndex}`,
            cacheKey: rec.cacheKey,
            src: rec.src,
            sources,
            primarySource,
            boardIds,
            boardNames,
            projectGroupIds,
            projectGroupNames,
            primaryLabel,
            secondaryLabel,
            tags,
            hasGenMeta: rec.hasGenMeta,
            width: rec.width,
            height: rec.height,
            orientation,
            aspectLabel,
            timestamp: rec.timestamp,
            orderIndex: rec.orderIndex,
            searchText: normalizeSearchText(searchParts.filter(Boolean).join(' ')),
        };
        entries.push(entry);

        sourceCounts.all += 1;
        scopeSets.all.add(entry.src);
        if (rec.sources.has('moodprompts')) {
            scopeSets.moodprompts.add(entry.src);
        }
        for (let i = 0; i < sources.length; i++) {
            const s = sources[i];
            if (Object.prototype.hasOwnProperty.call(sourceCounts, s)) {
                sourceCounts[s] += 1;
            }
        }
        if (rec.hasGenMeta) sourceCounts.ai += 1;

        for (let i = 0; i < boardIds.length; i++) {
            const bid = boardIds[i];
            if (!scopeSets[bid]) scopeSets[bid] = new Set();
            scopeSets[bid].add(entry.src);
        }
        for (let i = 0; i < projectGroupIds.length; i++) {
            const pKey = `project:${projectGroupIds[i]}`;
            if (!scopeSets[pKey]) scopeSets[pKey] = new Set();
            scopeSets[pKey].add(entry.src);
        }
    }

    const scopeCounts = {};
    for (const [k, s] of Object.entries(scopeSets)) {
        scopeCounts[k] = s.size;
    }

    return {
        entries,
        sourceCounts,
        scopeCounts,
    };
}

export function filterAssetLibraryItems(entries, {
    scope = 'all',
    query = '',
    source = 'all',
    orientation = 'all',
    sort = 'newest',
} = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const normScope = String(scope || 'all');
    const normSource = String(source || 'all');
    const normOrient = String(orientation || 'all');
    const normSort = String(sort || 'newest');
    const normQuery = normalizeSearchText(query);
    const terms = normQuery ? normQuery.split(' ').filter(Boolean) : [];

    const filtered = list.filter((entry) => {
        if (!entry) return false;

        if (normScope !== 'all') {
            if (normScope === 'moodprompts') {
                if (!entry.sources.includes('moodprompts')) return false;
            } else if (normScope.startsWith('project:')) {
                const gid = normScope.slice('project:'.length);
                if (!entry.projectGroupIds.includes(gid)) return false;
            } else if (normScope.startsWith('board:')) {
                const bid = normScope.slice('board:'.length);
                if (!entry.boardIds.includes(bid)) return false;
            } else if (!entry.boardIds.includes(normScope)) {
                return false;
            }
        }

        if (normSource !== 'all') {
            if (normSource === 'ai') {
                if (!entry.hasGenMeta) return false;
            } else if (!entry.sources.includes(normSource)) {
                return false;
            }
        }

        if (normOrient !== 'all') {
            if (entry.orientation !== normOrient) return false;
        }

        if (terms.length > 0) {
            const hay = entry.searchText || '';
            for (let i = 0; i < terms.length; i++) {
                if (!hay.includes(terms[i])) return false;
            }
        }

        return true;
    });

    const out = filtered.slice();
    if (normSort === 'name') {
        out.sort((a, b) => {
            const la = a.primaryLabel || a.boardNames[0] || a.cacheKey || '';
            const lb = b.primaryLabel || b.boardNames[0] || b.cacheKey || '';
            const cmp = la.localeCompare(lb, undefined, { numeric: true, sensitivity: 'base' });
            if (cmp !== 0) return cmp;
            return (b.orderIndex || 0) - (a.orderIndex || 0);
        });
    } else if (normSort === 'oldest') {
        out.sort((a, b) => {
            const ta = a.timestamp || 0;
            const tb = b.timestamp || 0;
            if (ta !== tb) {
                if (ta === 0) return 1;
                if (tb === 0) return -1;
                return ta - tb;
            }
            return (a.orderIndex || 0) - (b.orderIndex || 0);
        });
    } else {
        out.sort((a, b) => {
            const ta = a.timestamp || 0;
            const tb = b.timestamp || 0;
            if (ta !== tb) return tb - ta;
            return (b.orderIndex || 0) - (a.orderIndex || 0);
        });
    }

    return out;
}
