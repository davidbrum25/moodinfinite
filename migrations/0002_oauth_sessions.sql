CREATE TABLE IF NOT EXISTS oauth_sessions (
    token_hash TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL,
    email TEXT,
    name TEXT,
    picture TEXT,
    refresh_token_enc TEXT NOT NULL,
    refresh_token_iv TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_sessions_sub ON oauth_sessions(google_sub);
