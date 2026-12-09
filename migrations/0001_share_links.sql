CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    drive_file_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    owner_email TEXT,
    board_title TEXT NOT NULL,
    board_type TEXT NOT NULL DEFAULT 'moodinfinite',
    access_mode TEXT NOT NULL DEFAULT 'view' CHECK (access_mode IN ('view', 'copy')),
    allow_approval INTEGER NOT NULL DEFAULT 1 CHECK (allow_approval IN (0, 1)),
    passcode_hash TEXT,
    passcode_salt TEXT,
    passcode_version INTEGER NOT NULL DEFAULT 0,
    approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'changes_requested')),
    current_round INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(owner_sub, drive_file_id)
);

CREATE INDEX IF NOT EXISTS idx_shares_owner_updated ON shares(owner_sub, updated_at DESC);

CREATE TABLE IF NOT EXISTS share_reviews (
    id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    round_number INTEGER NOT NULL,
    reviewer_name TEXT NOT NULL,
    reviewer_contact TEXT,
    decision TEXT NOT NULL CHECK (decision IN ('approved', 'changes_requested')),
    comment TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_share_created ON share_reviews(share_id, created_at DESC);

CREATE TABLE IF NOT EXISTS share_rate_limits (
    bucket_key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    window_start INTEGER NOT NULL
);
