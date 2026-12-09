ALTER TABLE shares ADD COLUMN cache_version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_share_rate_limits_window ON share_rate_limits(window_start);
CREATE INDEX IF NOT EXISTS idx_oauth_sessions_last_used ON oauth_sessions(last_used_at);
