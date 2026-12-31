-- 30-day Pilot analytics: privacy-preserving real visitors, trial requests, and download telemetry
CREATE TABLE IF NOT EXISTS visitor_pings (
  visitor_hash TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  page_views INTEGER NOT NULL DEFAULT 1,
  is_tester INTEGER NOT NULL DEFAULT 0,
  last_device TEXT
);

CREATE INDEX IF NOT EXISTS idx_visitor_last_seen ON visitor_pings(last_seen_at DESC);

CREATE TABLE IF NOT EXISTS trial_requests (
  id TEXT PRIMARY KEY,
  visitor_hash TEXT,
  use_case TEXT NOT NULL,
  contact TEXT,
  region TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trial_created ON trial_requests(created_at DESC);

CREATE TABLE IF NOT EXISTS download_events (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  session_id TEXT,
  asset_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_downloads_created ON download_events(created_at DESC);
