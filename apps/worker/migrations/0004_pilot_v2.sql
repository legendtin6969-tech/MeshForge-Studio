-- Pilot v2: 3-tier quality presets, optional queue-wait email notification, fair anti-abuse rate limits
ALTER TABLE jobs ADD COLUMN quality_tier TEXT NOT NULL DEFAULT 'fast';
ALTER TABLE jobs ADD COLUMN notify_email TEXT;
ALTER TABLE jobs ADD COLUMN notify_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE jobs ADD COLUMN notify_sent_at INTEGER;

CREATE TABLE IF NOT EXISTS rate_limit_events (
  id TEXT PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  event_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rl_ip_type_time ON rate_limit_events(ip_hash, event_type, created_at DESC);

-- Default 3-tier presets (estSec calibrated from real 170HX fixed-seed=42 benchmark)
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (
  'quality_presets_json',
  '{"fast":{"enabled":true,"status":"active","labelEn":"Fast","labelZh":"快速","estSec":85,"steps":15,"octreeResolution":192,"numChunks":8000,"guidanceScale":5},"standard":{"enabled":false,"status":"coming_soon","labelEn":"Standard","labelZh":"标准","estSec":95,"steps":30,"octreeResolution":256,"numChunks":8000,"guidanceScale":5},"high":{"enabled":false,"status":"coming_soon","labelEn":"High-Def","labelZh":"高清","estSec":120,"steps":45,"octreeResolution":384,"numChunks":16000,"guidanceScale":5}}',
  0
);
