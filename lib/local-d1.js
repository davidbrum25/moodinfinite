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
}

function createMemoryD1Fallback() {
    const shares = new Map();
    const reviews = [];
    const rateLimits = new Map();

    const makeResult = (rows) => ({ results: rows, success: true });

    return {
        prepare(rawSql) {
            const sql = rawSql.replace(/\s+/g, ' ').trim();
            const exec = (params = []) => {
                const bound = params.map(normalizeParam);
                return {
                    async first() {
                        if (sql.startsWith('SELECT count, window_start FROM share_rate_limits')) {
                            return rateLimits.get(bound[0]) || null;
                        }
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
                        return null;
                    },
                    async all() {
                        if (sql.includes('FROM shares s WHERE s.owner_sub = ?')) {
                            const ownerSub = bound[0];
                            const owned = [...shares.values()]
                                .filter((s) => s.owner_sub === ownerSub)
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
                        if (sql.includes('FROM share_reviews WHERE share_id = ?')) {
                            const list = reviews
                                .filter((r) => r.share_id === bound[0])
                                .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b._seq - a._seq)
                                .map(({ _seq, ...rest }) => ({ ...rest }));
                            return makeResult(list);
                        }
                        return makeResult([]);
                    },
                    async run() {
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
                        return { success: true, meta: { changes: 0, last_row_id: 0 } };
                    },
                };
            };
            return {
                bind: (...params) => exec(params),
                first: () => exec([]).first(),
                all: () => exec([]).all(),
                run: () => exec([]).run(),
            };
        },
    };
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
            close() {
                db.close();
            },
        };
    } catch (err) {
        console.warn('[LocalD1] node:sqlite unavailable, using in-memory fallback:', err?.message || err);
        return createMemoryD1Fallback();
    }
}
