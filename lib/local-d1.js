import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'migrations');

function normalizeParam(value) {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
}

function isRowReturningSql(sql) {
    const trimmed = String(sql || '').trim();
    return /^(SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
}

class SqliteD1Statement {
    constructor(db, sql, params = []) {
        this._db = db;
        this._sql = sql;
        this._params = params;
    }

    bind(...params) {
        return new SqliteD1Statement(this._db, this._sql, params.map(normalizeParam));
    }

    async first() {
        const stmt = this._db.prepare(this._sql);
        const row = stmt.get(...this._params);
        return row === undefined ? null : { ...row };
    }

    async all() {
        const stmt = this._db.prepare(this._sql);
        const rows = stmt.all(...this._params).map((row) => ({ ...row }));
        return { results: rows, success: true };
    }

    async run() {
        const stmt = this._db.prepare(this._sql);
        const info = stmt.run(...this._params);
        return {
            success: true,
            meta: {
                changes: Number(info.changes || 0),
                last_row_id: Number(info.lastInsertRowid || 0),
            },
        };
    }

    _executeSyncForBatch() {
        const stmt = this._db.prepare(this._sql);
        if (isRowReturningSql(this._sql)) {
            const rows = stmt.all(...this._params).map((row) => ({ ...row }));
            return {
                results: rows,
                success: true,
                meta: { changes: 0, last_row_id: 0 },
            };
        }
        const info = stmt.run(...this._params);
        return {
            results: [],
            success: true,
            meta: {
                changes: Number(info.changes || 0),
                last_row_id: Number(info.lastInsertRowid || 0),
            },
        };
    }
}

export function createMemoryD1Fallback() {
    const shares = new Map();
    const reviews = [];
    const rateLimits = new Map();
    const oauthSessions = new Map();
    const shareComments = new Map();
    const metricsVisitors = new Map();
    const metricsRollup = new Map();

    const makeResult = (rows, meta = { changes: 0, last_row_id: 0 }) => ({
        results: rows,
        success: true,
        meta,
    });

    const cloneMap = (m) => {
        const out = new Map();
        for (const [k, v] of m.entries()) out.set(k, { ...v });
        return out;
    };

    const restoreMap = (target, snapshot) => {
        target.clear();
        for (const [k, v] of snapshot.entries()) target.set(k, v);
    };

    const dbApi = {
        prepare(rawSql) {
            const sql = rawSql.replace(/\s+/g, ' ').trim();
            const exec = (params = []) => {
                const bound = params.map(normalizeParam);
                const boundStmt = {
                    _sql: sql,
                    _params: bound,
                    async first() {
                        // ── share_rate_limits ──
                        if (sql.startsWith('SELECT count, window_start FROM share_rate_limits')) {
                            const row = rateLimits.get(bound[0]);
                            return row ? { count: row.count, window_start: row.window_start } : null;
                        }

                        // ── consolidated d1Totals (shares + share_reviews + oauth_sessions) ──
                        if (sql.includes('AS total_shares') && sql.includes('AS total_reviews') && sql.includes('AS active_sessions')) {
                            const shareList = Array.from(shares.values());
                            const owners = new Set(shareList.map((s) => s.owner_sub));
                            const oauthList = Array.from(oauthSessions.values());
                            const oauthUsers = new Set(oauthList.map((s) => s.google_sub));
                            return {
                                total_shares: shareList.length,
                                active_shares: shareList.filter((s) => Number(s.active) === 1).length,
                                pin_shares: shareList.filter((s) => Number(s.active) === 1 && s.passcode_hash != null).length,
                                unique_share_owners: owners.size,
                                approved_shares: shareList.filter((s) => Number(s.active) === 1 && s.approval_status === 'approved').length,
                                total_reviews: reviews.length,
                                active_sessions: oauthList.length,
                                unique_users: oauthUsers.size,
                            };
                        }

                        // ── shares ──
                        if (sql.startsWith('SELECT * FROM shares WHERE owner_sub = ? AND drive_file_id = ?')) {
                            for (const row of shares.values()) {
                                if (row.owner_sub === bound[0] && row.drive_file_id === bound[1]) return { ...row };
                            }
                            return null;
                        }
                        if (sql.startsWith('SELECT * FROM shares WHERE id = ?')) {
                            const row = shares.get(bound[0]);
                            return row ? { ...row } : null;
                        }
                        if (sql.startsWith('SELECT * FROM share_comments WHERE id = ? AND share_id = ?')) {
                            const row = shareComments.get(bound[0]);
                            return (row && row.share_id === bound[1]) ? { ...row } : null;
                        }
                        if (sql.includes('AS total_shares') && sql.includes('FROM shares')) {
                            const list = Array.from(shares.values());
                            const owners = new Set(list.map((s) => s.owner_sub));
                            return {
                                total_shares: list.length,
                                active_shares: list.filter((s) => Number(s.active) === 1).length,
                                pin_shares: list.filter((s) => Number(s.active) === 1 && s.passcode_hash != null).length,
                                unique_share_owners: owners.size,
                                approved_shares: list.filter((s) => Number(s.active) === 1 && s.approval_status === 'approved').length,
                            };
                        }

                        // ── share_reviews ──
                        if (sql.includes('AS total_reviews') && sql.includes('FROM share_reviews')) {
                            return { total_reviews: reviews.length };
                        }

                        // ── oauth_sessions ──
                        if (sql.includes('FROM oauth_sessions') && sql.includes('WHERE token_hash = ?')) {
                            const row = oauthSessions.get(bound[0]);
                            return row ? { ...row } : null;
                        }
                        if (sql.includes('FROM oauth_sessions') && sql.includes('WHERE google_sub = ?')) {
                            const matching = Array.from(oauthSessions.values())
                                .filter((s) => s.google_sub === bound[0])
                                .sort((a, b) => String(b.last_used_at).localeCompare(String(a.last_used_at)));
                            return matching[0] ? { ...matching[0] } : null;
                        }
                        if (sql.includes('AS active_sessions') && sql.includes('FROM oauth_sessions')) {
                            const list = Array.from(oauthSessions.values());
                            const users = new Set(list.map((s) => s.google_sub));
                            return {
                                active_sessions: list.length,
                                unique_users: users.size,
                            };
                        }

                        // ── metrics_daily_visitors ──
                        if (sql.includes('FROM metrics_daily_visitors')) {
                            // Consolidated DAU/WAU/MAU/overview query
                            if (sql.includes('AS dau_today') || sql.includes('AS wau_7d')) {
                                const todayDay = bound[0];
                                const day7Ago = bound[1];
                                const day30Ago = bound[2];
                                const fromDay = bound[3];
                                const maxDay = bound.length >= 9 ? bound[8] : todayDay;
                                const allRows = Array.from(metricsVisitors.values());
                                const distinctIn = (minD, maxD, pred = null) => {
                                    const set = new Set();
                                    for (const r of allRows) {
                                        if (r.day >= minD && r.day <= maxD && (!pred || pred(r))) {
                                            set.add(r.visitor_hash);
                                        }
                                    }
                                    return set.size;
                                };
                                let totalSessions = 0;
                                for (const r of allRows) {
                                    if (r.day >= fromDay && r.day <= maxDay) totalSessions += Number(r.visits) || 0;
                                }
                                return {
                                    dau_today: distinctIn(todayDay, todayDay),
                                    wau_7d: distinctIn(day7Ago, maxDay),
                                    mau_30d: distinctIn(day30Ago, maxDay),
                                    unique_visitors: distinctIn(fromDay, maxDay),
                                    total_sessions: totalSessions,
                                    logged_in_visitors: distinctIn(fromDay, maxDay, (r) => Number(r.logged_in) === 1),
                                    pwa_visitors: distinctIn(fromDay, maxDay, (r) => Number(r.pwa) === 1),
                                };
                            }
                            if (sql.includes('WHERE day = ?')) {
                                const day = bound[0];
                                const set = new Set();
                                for (const r of metricsVisitors.values()) {
                                    if (r.day === day) set.add(r.visitor_hash);
                                }
                                return { cnt: set.size };
                            }
                            if (sql.includes('AS unique_visitors') && sql.includes('AS total_sessions')) {
                                const [fromDay, toDay] = bound;
                                const uniq = new Set();
                                const logged = new Set();
                                const pwa = new Set();
                                let totalSessions = 0;
                                for (const r of metricsVisitors.values()) {
                                    if (r.day >= fromDay && r.day <= toDay) {
                                        uniq.add(r.visitor_hash);
                                        totalSessions += Number(r.visits) || 0;
                                        if (Number(r.logged_in) === 1) logged.add(r.visitor_hash);
                                        if (Number(r.pwa) === 1) pwa.add(r.visitor_hash);
                                    }
                                }
                                return {
                                    unique_visitors: uniq.size,
                                    total_sessions: totalSessions,
                                    logged_in_visitors: logged.size,
                                    pwa_visitors: pwa.size,
                                };
                            }
                            if (sql.includes('COUNT(DISTINCT visitor_hash) AS cnt') && sql.includes('day >= ? AND day <= ?')) {
                                const [fromDay, toDay] = bound;
                                const set = new Set();
                                for (const r of metricsVisitors.values()) {
                                    if (r.day >= fromDay && r.day <= toDay) set.add(r.visitor_hash);
                                }
                                return { cnt: set.size };
                            }
                        }

                        return null;
                    },

                    async all() {
                        // ── shares ──
                        if (sql.includes('FROM shares s WHERE s.owner_sub = ?')) {
                            const ownerSub = bound[0];
                            const activeOnly = sql.includes('s.active = 1');
                            const owned = [...shares.values()]
                                .filter((s) => s.owner_sub === ownerSub && (!activeOnly || Number(s.active) === 1))
                                .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
                                .map((s) => {
                                    const sReviews = reviews
                                        .filter((r) => r.share_id === s.id)
                                        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b._seq - a._seq);
                                    const latest = sReviews[0] || null;
                                    return {
                                        ...s,
                                        review_count: sReviews.length,
                                        current_round_review_count: sReviews.filter((r) => r.round_number === s.current_round).length,
                                        latest_review_at: latest ? latest.created_at : null,
                                        latest_reviewer_name: latest ? latest.reviewer_name : null,
                                        latest_decision: latest ? latest.decision : null,
                                    };
                                });
                            return makeResult(owned);
                        }

                        // ── share_reviews ──
                        if (sql.includes('FROM share_reviews WHERE share_id = ?')) {
                            const list = reviews
                                .filter((r) => r.share_id === bound[0])
                                .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b._seq - a._seq)
                                .map(({ _seq, ...rest }) => ({ ...rest }));
                            return makeResult(list);
                        }

                        // ── share_comments ──
                        if (sql.includes('FROM share_comments WHERE share_id = ?')) {
                            const hasBoard = sql.includes('AND board_id = ?');
                            const list = Array.from(shareComments.values())
                                .filter((c) => c.share_id === bound[0] && (!hasBoard || c.board_id === bound[1]))
                                .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
                                .map((c) => ({ ...c }));
                            return makeResult(list);
                        }

                        // ── oauth_sessions ──
                        if (sql.includes('FROM oauth_sessions') && sql.includes('WHERE google_sub = ?')) {
                            const list = Array.from(oauthSessions.values())
                                .filter((s) => s.google_sub === bound[0])
                                .sort((a, b) => String(b.last_used_at).localeCompare(String(a.last_used_at)))
                                .map((s) => ({ ...s }));
                            return makeResult(list);
                        }

                        // ── metrics_daily_visitors ──
                        if (sql.includes('FROM metrics_daily_visitors') && sql.includes('GROUP BY day')) {
                            const [fromDay, toDay] = bound;
                            const byDay = new Map();
                            for (const r of metricsVisitors.values()) {
                                if (r.day < fromDay || r.day > toDay) continue;
                                if (!byDay.has(r.day)) byDay.set(r.day, { uniq: new Set(), sessions: 0 });
                                const bucket = byDay.get(r.day);
                                bucket.uniq.add(r.visitor_hash);
                                bucket.sessions += Number(r.visits) || 0;
                            }
                            const rows = Array.from(byDay.entries())
                                .sort(([a], [b]) => a.localeCompare(b))
                                .map(([day, data]) => ({
                                    day,
                                    unique_visitors: data.uniq.size,
                                    sessions: data.sessions,
                                }));
                            return makeResult(rows);
                        }
                        if (sql.includes('FROM metrics_daily_visitors') && sql.includes('GROUP BY country')) {
                            const [fromDay, toDay] = bound;
                            const byCountry = new Map();
                            for (const r of metricsVisitors.values()) {
                                if (r.day < fromDay || r.day > toDay) continue;
                                const country = r.country || 'ZZ';
                                if (!byCountry.has(country)) byCountry.set(country, { uniq: new Set(), sessions: 0 });
                                const bucket = byCountry.get(country);
                                bucket.uniq.add(r.visitor_hash);
                                bucket.sessions += Number(r.visits) || 0;
                            }
                            const rows = Array.from(byCountry.entries())
                                .map(([country, data]) => ({
                                    country,
                                    unique_visitors: data.uniq.size,
                                    sessions: data.sessions,
                                }))
                                .sort((a, b) => (
                                    b.sessions - a.sessions
                                    || b.unique_visitors - a.unique_visitors
                                    || (a.country < b.country ? -1 : (a.country > b.country ? 1 : 0))
                                ))
                                .slice(0, 30);
                            return makeResult(rows);
                        }

                        // ── metrics_daily_rollup ──
                        if (sql.includes('FROM metrics_daily_rollup') && sql.includes('GROUP BY day, metric, dim')) {
                            const [fromDay, toDay] = bound;
                            const grouped = new Map();
                            for (const r of metricsRollup.values()) {
                                if (r.day < fromDay || r.day > toDay) continue;
                                const matchFilter = (r.metric === 'mode' && r.dim === 'share_viewer') || r.metric === 'event';
                                if (!matchFilter) continue;
                                const k = `${r.day}|${r.metric}|${r.dim}`;
                                const prev = grouped.get(k) || { day: r.day, metric: r.metric, dim: r.dim, total: 0 };
                                prev.total += Number(r.count) || 0;
                                grouped.set(k, prev);
                            }
                            return makeResult(Array.from(grouped.values()));
                        }
                        if (sql.includes('FROM metrics_daily_rollup') && sql.includes('GROUP BY metric, dim')) {
                            const [fromDay, toDay] = bound;
                            let allowedMetrics = null;
                            const inMatch = sql.match(/metric\s+IN\s*\(([^)]+)\)/i);
                            if (inMatch) {
                                allowedMetrics = new Set(
                                    inMatch[1]
                                        .split(',')
                                        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
                                        .filter(Boolean)
                                );
                            }
                            const grouped = new Map();
                            for (const r of metricsRollup.values()) {
                                if (r.day < fromDay || r.day > toDay) continue;
                                if (allowedMetrics && !allowedMetrics.has(r.metric)) continue;
                                const k = `${r.metric}|${r.dim}`;
                                const prev = grouped.get(k) || { metric: r.metric, dim: r.dim, total: 0 };
                                prev.total += Number(r.count) || 0;
                                grouped.set(k, prev);
                            }
                            const rows = Array.from(grouped.values()).sort((a, b) => {
                                if (a.metric !== b.metric) return a.metric < b.metric ? -1 : 1;
                                if (b.total !== a.total) return b.total - a.total;
                                const da = String(a.dim || '');
                                const db = String(b.dim || '');
                                return da < db ? -1 : (da > db ? 1 : 0);
                            });
                            return makeResult(rows);
                        }
                        if (sql.includes('FROM metrics_daily_rollup') && sql.includes('AND metric = ?')) {
                            const [fromDay, toDay, metric, limit] = bound;
                            const grouped = new Map();
                            for (const r of metricsRollup.values()) {
                                if (r.day < fromDay || r.day > toDay || r.metric !== metric) continue;
                                grouped.set(r.dim, (grouped.get(r.dim) || 0) + (Number(r.count) || 0));
                            }
                            const rows = Array.from(grouped.entries())
                                .map(([dim, total]) => ({ dim, total }))
                                .sort((a, b) => b.total - a.total || String(a.dim).localeCompare(String(b.dim)))
                                .slice(0, Number(limit) || 20);
                            return makeResult(rows);
                        }

                        // Fall back to single-row SELECT routing so .all() and .batch()
                        // return { results: [row] } for single-row SELECT statements.
                        const singleRow = await boundStmt.first();
                        return makeResult(singleRow ? [singleRow] : []);
                    },

                    async run() {
                        // ── share_rate_limits ──
                        if (sql.startsWith('INSERT INTO share_rate_limits')) {
                            const [bucketKey, now, _n1, windowMs] = bound;
                            const existing = rateLimits.get(bucketKey);
                            if (!existing || (now - existing.window_start) >= windowMs) {
                                rateLimits.set(bucketKey, { bucket_key: bucketKey, count: 1, window_start: now });
                            } else {
                                existing.count += 1;
                            }
                            return { success: true, meta: { changes: 1, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM share_rate_limits WHERE bucket_key = ?')) {
                            const existed = rateLimits.delete(bound[0]);
                            return { success: true, meta: { changes: existed ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM share_rate_limits WHERE bucket_key >= ? AND bucket_key < ?')) {
                            const [startKey, endKey] = bound;
                            let deleted = 0;
                            for (const key of Array.from(rateLimits.keys())) {
                                if (key >= startKey && key < endKey) {
                                    rateLimits.delete(key);
                                    deleted += 1;
                                }
                            }
                            return { success: true, meta: { changes: deleted, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM share_rate_limits WHERE bucket_key IN')) {
                            const [cutoff, limit] = bound;
                            const expired = Array.from(rateLimits.values())
                                .filter((entry) => Number(entry.window_start) < Number(cutoff))
                                .sort((a, b) => Number(a.window_start) - Number(b.window_start))
                                .slice(0, Number(limit) || 100);
                            for (const entry of expired) {
                                rateLimits.delete(entry.bucket_key);
                            }
                            return { success: true, meta: { changes: expired.length, last_row_id: 0 } };
                        }

                        // ── shares ──
                        if (sql.startsWith('INSERT INTO shares')) {
                            const [
                                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                                created_at, updated_at,
                            ] = bound;
                            for (const row of shares.values()) {
                                if (row.id === id || (row.owner_sub === owner_sub && row.drive_file_id === drive_file_id)) {
                                    throw new Error('UNIQUE constraint failed');
                                }
                            }
                            shares.set(id, {
                                id, drive_file_id, owner_sub, owner_email, board_title, board_type,
                                access_mode, allow_approval, passcode_hash, passcode_salt, passcode_version,
                                cache_version: 1,
                                approval_status: 'pending', current_round: 1, active: 1, created_at, updated_at,
                            });
                            return { success: true, meta: { changes: 1, last_row_id: shares.size } };
                        }
                        if (sql.startsWith('UPDATE shares SET owner_email = ?')) {
                            const [
                                owner_email, board_title, board_type, access_mode, allow_approval,
                                passcode_hash, passcode_salt, passcode_version, updated_at, id,
                            ] = bound;
                            const row = shares.get(id);
                            if (row) {
                                Object.assign(row, {
                                    owner_email, board_title, board_type, access_mode, allow_approval,
                                    passcode_hash, passcode_salt, passcode_version,
                                    cache_version: Math.max(1, Number(row.cache_version) || 1) + 1,
                                    active: 1, updated_at,
                                });
                            }
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('UPDATE shares SET board_title = ?')) {
                            const [
                                board_title, board_type, access_mode, allow_approval,
                                passcode_hash, passcode_salt, passcode_version,
                                cache_version, current_round, approval_status, active, updated_at, id,
                            ] = bound;
                            const row = shares.get(id);
                            if (row) {
                                Object.assign(row, {
                                    board_title, board_type, access_mode, allow_approval,
                                    passcode_hash, passcode_salt, passcode_version,
                                    cache_version, current_round, approval_status, active, updated_at,
                                });
                            }
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('UPDATE shares SET active = 0')) {
                            const [updated_at, id] = bound;
                            const row = shares.get(id);
                            if (row) {
                                row.active = 0;
                                row.passcode_version = Number(row.passcode_version || 0) + 1;
                                row.cache_version = Math.max(1, Number(row.cache_version) || 1) + 1;
                                row.updated_at = updated_at;
                            }
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('INSERT INTO share_reviews')) {
                            const [id, share_id, round_number, reviewer_name, reviewer_contact, decision, comment, created_at] = bound;
                            reviews.push({
                                _seq: reviews.length + 1,
                                id, share_id, round_number, reviewer_name, reviewer_contact, decision, comment, created_at,
                            });
                            return { success: true, meta: { changes: 1, last_row_id: reviews.length } };
                        }
                        if (sql.startsWith('UPDATE shares SET approval_status = ?')) {
                            const [approval_status, updated_at, id] = bound;
                            const row = shares.get(id);
                            if (row) {
                                row.approval_status = approval_status;
                                row.updated_at = updated_at;
                            }
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }

                        // ── share_comments ──
                        if (sql.startsWith('INSERT INTO share_comments')) {
                            const [id, share_id, board_id, x, y, author_name, author_role, body, resolved, created_at, updated_at] = bound;
                            shareComments.set(id, {
                                id,
                                share_id,
                                board_id,
                                x: Number(x) || 0,
                                y: Number(y) || 0,
                                author_name,
                                author_role,
                                body,
                                resolved: Number(resolved) ? 1 : 0,
                                created_at,
                                updated_at,
                            });
                            return { success: true, meta: { changes: 1, last_row_id: shareComments.size } };
                        }
                        if (sql.startsWith('UPDATE share_comments SET resolved = ?, body = ?, updated_at = ?')) {
                            const [resolved, body, updated_at, id, share_id] = bound;
                            const row = shareComments.get(id);
                            if (row && row.share_id === share_id) {
                                row.resolved = Number(resolved) ? 1 : 0;
                                row.body = body;
                                row.updated_at = updated_at;
                                return { success: true, meta: { changes: 1, last_row_id: 0 } };
                            }
                            return { success: true, meta: { changes: 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('UPDATE share_comments SET resolved = ?, updated_at = ?')) {
                            const [resolved, updated_at, id, share_id] = bound;
                            const row = shareComments.get(id);
                            if (row && row.share_id === share_id) {
                                row.resolved = Number(resolved) ? 1 : 0;
                                row.updated_at = updated_at;
                                return { success: true, meta: { changes: 1, last_row_id: 0 } };
                            }
                            return { success: true, meta: { changes: 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM share_comments WHERE id = ? AND share_id = ?')) {
                            const [id, share_id] = bound;
                            const row = shareComments.get(id);
                            if (row && row.share_id === share_id) {
                                shareComments.delete(id);
                                return { success: true, meta: { changes: 1, last_row_id: 0 } };
                            }
                            return { success: true, meta: { changes: 0, last_row_id: 0 } };
                        }

                        // ── oauth_sessions ──
                        if (sql.startsWith('INSERT INTO oauth_sessions')) {
                            const [
                                token_hash, google_sub, email, name, picture,
                                refresh_token_enc, refresh_token_iv, created_at, last_used_at,
                            ] = bound;
                            if (oauthSessions.has(token_hash)) {
                                throw new Error('UNIQUE constraint failed');
                            }
                            oauthSessions.set(token_hash, {
                                token_hash, google_sub, email, name, picture,
                                refresh_token_enc, refresh_token_iv, created_at, last_used_at,
                            });
                            return { success: true, meta: { changes: 1, last_row_id: oauthSessions.size } };
                        }
                        if (sql.startsWith('UPDATE oauth_sessions SET refresh_token_enc = ?')) {
                            const [refresh_token_enc, refresh_token_iv, last_used_at, token_hash] = bound;
                            const row = oauthSessions.get(token_hash);
                            if (row) {
                                row.refresh_token_enc = refresh_token_enc;
                                row.refresh_token_iv = refresh_token_iv;
                                row.last_used_at = last_used_at;
                            }
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('UPDATE oauth_sessions SET last_used_at = ?')) {
                            const [last_used_at, token_hash] = bound;
                            const row = oauthSessions.get(token_hash);
                            if (row) row.last_used_at = last_used_at;
                            return { success: true, meta: { changes: row ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM oauth_sessions WHERE token_hash = ?')) {
                            const existed = oauthSessions.delete(bound[0]);
                            return { success: true, meta: { changes: existed ? 1 : 0, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM oauth_sessions WHERE google_sub = ?')) {
                            let deleted = 0;
                            for (const [k, v] of Array.from(oauthSessions.entries())) {
                                if (v.google_sub === bound[0]) {
                                    oauthSessions.delete(k);
                                    deleted += 1;
                                }
                            }
                            return { success: true, meta: { changes: deleted, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM oauth_sessions WHERE token_hash IN') && sql.includes('last_used_at < ?')) {
                            const [cutoffIso, limit] = bound;
                            const expired = Array.from(oauthSessions.values())
                                .filter((s) => String(s.last_used_at) < String(cutoffIso))
                                .sort((a, b) => String(a.last_used_at).localeCompare(String(b.last_used_at)))
                                .slice(0, Number(limit) || 100);
                            for (const row of expired) oauthSessions.delete(row.token_hash);
                            return { success: true, meta: { changes: expired.length, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM oauth_sessions WHERE token_hash IN') && sql.includes('OFFSET ?')) {
                            const [googleSub, maxSessions] = bound;
                            const excess = Array.from(oauthSessions.values())
                                .filter((s) => s.google_sub === googleSub)
                                .sort((a, b) => String(b.last_used_at).localeCompare(String(a.last_used_at)))
                                .slice(Number(maxSessions) || 25);
                            for (const row of excess) oauthSessions.delete(row.token_hash);
                            return { success: true, meta: { changes: excess.length, last_row_id: 0 } };
                        }

                        // ── metrics_daily_visitors ──
                        if (sql.startsWith('INSERT INTO metrics_daily_visitors')) {
                            const [day, visitor_hash, country, region, city, mode, device, pwa, logged_in] = bound;
                            const key = `${day}|${visitor_hash}`;
                            const existing = metricsVisitors.get(key);
                            if (existing) {
                                existing.visits = (Number(existing.visits) || 0) + 1;
                                existing.logged_in = Math.max(Number(existing.logged_in) || 0, Number(logged_in) || 0);
                                existing.pwa = Math.max(Number(existing.pwa) || 0, Number(pwa) || 0);
                            } else {
                                metricsVisitors.set(key, {
                                    day,
                                    visitor_hash,
                                    country: country || 'ZZ',
                                    region: region || '',
                                    city: city || '',
                                    mode: mode || 'editor',
                                    device: device || 'desktop',
                                    pwa: Number(pwa) || 0,
                                    logged_in: Number(logged_in) || 0,
                                    visits: 1,
                                });
                            }
                            return { success: true, meta: { changes: 1, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM metrics_daily_visitors')) {
                            const [cutoffDay, limit] = bound;
                            const stale = Array.from(metricsVisitors.entries())
                                .filter(([, row]) => String(row.day) < String(cutoffDay))
                                .sort(([, a], [, b]) => String(a.day).localeCompare(String(b.day)))
                                .slice(0, Number(limit) || 200);
                            for (const [k] of stale) metricsVisitors.delete(k);
                            return { success: true, meta: { changes: stale.length, last_row_id: 0 } };
                        }

                        // ── metrics_daily_rollup ──
                        if (sql.startsWith('INSERT INTO metrics_daily_rollup')) {
                            const [day, metric, dim, delta] = bound;
                            const key = `${day}|${metric}|${dim}`;
                            const existing = metricsRollup.get(key);
                            if (existing) {
                                existing.count = (Number(existing.count) || 0) + (Number(delta) || 0);
                            } else {
                                metricsRollup.set(key, {
                                    day,
                                    metric,
                                    dim,
                                    count: Number(delta) || 0,
                                });
                            }
                            return { success: true, meta: { changes: 1, last_row_id: 0 } };
                        }
                        if (sql.startsWith('DELETE FROM metrics_daily_rollup')) {
                            const [cutoffDay, limit] = bound;
                            const stale = Array.from(metricsRollup.entries())
                                .filter(([, row]) => String(row.day) < String(cutoffDay))
                                .sort(([, a], [, b]) => String(a.day).localeCompare(String(b.day)))
                                .slice(0, Number(limit) || 200);
                            for (const [k] of stale) metricsRollup.delete(k);
                            return { success: true, meta: { changes: stale.length, last_row_id: 0 } };
                        }

                        return { success: true, meta: { changes: 0, last_row_id: 0 } };
                    },
                };
                return boundStmt;
            };
            const unbound = exec([]);
            return {
                _sql: sql,
                _params: [],
                bind: (...params) => exec(params),
                first: () => unbound.first(),
                all: () => unbound.all(),
                run: () => unbound.run(),
            };
        },

        async batch(statements) {
            if (!Array.isArray(statements) || statements.length === 0) return [];
            const snapShares = cloneMap(shares);
            const snapReviews = reviews.map((r) => ({ ...r }));
            const snapComments = cloneMap(shareComments);
            const snapRateLimits = cloneMap(rateLimits);
            const snapOAuth = cloneMap(oauthSessions);
            const snapVisitors = cloneMap(metricsVisitors);
            const snapRollup = cloneMap(metricsRollup);

            const results = [];
            try {
                for (const stmt of statements) {
                    if (isRowReturningSql(stmt._sql)) {
                        const res = await stmt.all();
                        results.push({
                            results: res.results || [],
                            success: true,
                            meta: { changes: 0, last_row_id: 0 },
                        });
                    } else {
                        const res = await stmt.run();
                        results.push({
                            results: [],
                            success: true,
                            meta: res.meta || { changes: 0, last_row_id: 0 },
                        });
                    }
                }
                return results;
            } catch (err) {
                restoreMap(shares, snapShares);
                reviews.length = 0;
                reviews.push(...snapReviews);
                restoreMap(shareComments, snapComments);
                restoreMap(rateLimits, snapRateLimits);
                restoreMap(oauthSessions, snapOAuth);
                restoreMap(metricsVisitors, snapVisitors);
                restoreMap(metricsRollup, snapRollup);
                throw err;
            }
        },
    };

    return dbApi;
}

export async function createLocalD1(options = {}) {
    const dbPath = options.dbPath || path.join(ROOT, '.mood-share-local.sqlite');
    try {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(dbPath);
        db.exec('PRAGMA foreign_keys = ON;');
        if (dbPath !== ':memory:') {
            db.exec('PRAGMA journal_mode = WAL;');
        }
        db.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);');
        const checkAppliedStmt = db.prepare('SELECT 1 FROM _local_migrations WHERE name = ?');
        const recordAppliedStmt = db.prepare('INSERT INTO _local_migrations (name, applied_at) VALUES (?, ?)');
        const migrationFiles = fs.readdirSync(MIGRATIONS_DIR)
            .filter((name) => name.endsWith('.sql'))
            .sort();
        for (const fileName of migrationFiles) {
            if (checkAppliedStmt.get(fileName)) continue;
            const migrationSql = fs.readFileSync(path.join(MIGRATIONS_DIR, fileName), 'utf8');
            if (fileName === '0003_share_cache_and_cleanup.sql') {
                const columns = db.prepare('PRAGMA table_info(shares)').all();
                const hasCacheVersion = columns.some((col) => col && col.name === 'cache_version');
                if (hasCacheVersion) {
                    const statements = migrationSql
                        .split(';')
                        .map((stmt) => stmt.trim())
                        .filter((stmt) => stmt && !/^ALTER\s+TABLE\s+shares\s+ADD\s+COLUMN\s+cache_version\b/i.test(stmt));
                    for (const stmt of statements) {
                        db.exec(`${stmt};`);
                    }
                } else {
                    db.exec(migrationSql);
                }
            } else {
                db.exec(migrationSql);
            }
            recordAppliedStmt.run(fileName, new Date().toISOString());
        }

        return {
            prepare(sql) {
                return new SqliteD1Statement(db, sql);
            },
            async batch(statements) {
                if (!Array.isArray(statements) || statements.length === 0) return [];
                db.exec('BEGIN');
                try {
                    const results = [];
                    for (const stmt of statements) {
                        if (!(stmt instanceof SqliteD1Statement)) {
                            throw new TypeError('D1 batch() expects prepared statements');
                        }
                        results.push(stmt._executeSyncForBatch());
                    }
                    db.exec('COMMIT');
                    return results;
                } catch (err) {
                    try {
                        db.exec('ROLLBACK');
                    } catch {
                        // ignore rollback error if transaction already closed
                    }
                    throw err;
                }
            },
            close() {
                db.close();
            },
        };
    } catch (err) {
        console.warn('[LocalD1] node:sqlite unavailable, using in-memory fallback:', err?.message || err);
        return createMemoryD1Fallback();
    }
}
