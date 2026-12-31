-- MeshForge Studio V4: Google OAuth users, persistent sessions, internal vs real analytics,
-- dynamic operational limits, complaint resolution, and least-privilege supervisor telemetry.
-- Strictly additive: preserves all V3 tables/columns for safe rollback to V3.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE NOT NULL,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  display_name TEXT,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  is_internal INTEGER NOT NULL DEFAULT 0,
  is_banned INTEGER NOT NULL DEFAULT 0,
  free_limit INTEGER NOT NULL DEFAULT 3,
  free_remaining INTEGER NOT NULL DEFAULT 3,
  free_reserved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_last_login ON users(last_login_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  return_to TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

ALTER TABLE jobs ADD COLUMN user_id TEXT;
ALTER TABLE jobs ADD COLUMN is_internal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN takedown_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);

ALTER TABLE visitor_pings ADD COLUMN is_internal INTEGER NOT NULL DEFAULT 0;

ALTER TABLE abuse_reports ADD COLUMN resolution_note TEXT;
ALTER TABLE abuse_reports ADD COLUMN resolved_at INTEGER;
ALTER TABLE abuse_reports ADD COLUMN resolved_by TEXT;

ALTER TABLE workers ADD COLUMN supervisor_heartbeat_at INTEGER;
ALTER TABLE workers ADD COLUMN supervisor_state TEXT;
ALTER TABLE workers ADD COLUMN worker_pid INTEGER;
ALTER TABLE workers ADD COLUMN last_error TEXT;

-- Operational switches (safe defaults; intake & quality tiers updated via /admin after verification)
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('worker_desired_state', 'running', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('free_quota_default', '3', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('max_queue_depth', '10', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('daily_job_limit', '50', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('public_registration_enabled', '1', 0);
