-- Anchored spatial (x, y) comments on shared Moodinfinite boards and project bundles
CREATE TABLE IF NOT EXISTS share_comments (
    id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL,
    board_id TEXT,
    x REAL NOT NULL,
    y REAL NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL DEFAULT 'viewer',
    body TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_comments_share_id
    ON share_comments(share_id, created_at);
