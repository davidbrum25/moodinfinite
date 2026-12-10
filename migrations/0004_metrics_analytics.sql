CREATE TABLE IF NOT EXISTS metrics_daily_visitors (
    day TEXT NOT NULL,
    visitor_hash TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT 'ZZ',
    region TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'editor' CHECK (mode IN ('editor', 'share_viewer')),
    device TEXT NOT NULL DEFAULT 'desktop' CHECK (device IN ('desktop', 'mobile', 'tablet')),
    pwa INTEGER NOT NULL DEFAULT 0 CHECK (pwa IN (0, 1)),
    logged_in INTEGER NOT NULL DEFAULT 0 CHECK (logged_in IN (0, 1)),
    visits INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (day, visitor_hash)
);

CREATE INDEX IF NOT EXISTS idx_metrics_visitors_day ON metrics_daily_visitors(day);

CREATE TABLE IF NOT EXISTS metrics_daily_rollup (
    day TEXT NOT NULL,
    metric TEXT NOT NULL,
    dim TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, metric, dim)
);

CREATE INDEX IF NOT EXISTS idx_metrics_rollup_day_metric ON metrics_daily_rollup(day, metric);
