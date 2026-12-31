-- Safety moderation, testing-window switch, and copyright/abuse reports
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Default testing window CLOSED (operator must explicitly open test sessions)
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('intake_enabled', '0', 0);

CREATE TABLE IF NOT EXISTS moderation_events (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  stage TEXT NOT NULL,
  decision TEXT NOT NULL,
  category TEXT,
  reason_code TEXT,
  policy_region TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mod_events_created ON moderation_events(created_at DESC);

CREATE TABLE IF NOT EXISTS abuse_reports (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  job_id TEXT,
  report_type TEXT NOT NULL,
  description TEXT NOT NULL,
  contact TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);
