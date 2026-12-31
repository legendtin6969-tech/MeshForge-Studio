-- Cloudflare D1 SQLite schema matching apps/server/src/db.mjs
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  recovery_code TEXT UNIQUE NOT NULL,
  wallet_address TEXT,
  ip_hash TEXT,
  ua_hash TEXT,
  free_remaining INTEGER NOT NULL DEFAULT 3,
  free_reserved INTEGER NOT NULL DEFAULT 0,
  paid_credits INTEGER NOT NULL DEFAULT 0,
  paid_reserved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_wallet ON sessions(wallet_address);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  idempotency_key TEXT,
  input_sha256 TEXT NOT NULL,
  input_ext TEXT NOT NULL,
  input_size INTEGER NOT NULL,
  remove_bg INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  quota_source TEXT NOT NULL,
  entitlement TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  worker_id TEXT,
  model_adapter TEXT,
  mesh_stats_json TEXT,
  preview_size INTEGER,
  full_size INTEGER,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  heartbeat_at INTEGER,
  completed_at INTEGER,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE INDEX IF NOT EXISTS idx_jobs_session ON jobs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_jobs_idem ON jobs(session_id, idempotency_key);

CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  job_id TEXT,
  sku TEXT NOT NULL,
  amount_usd TEXT NOT NULL,
  amount_test_eth TEXT NOT NULL,
  amount_wei_hex TEXT NOT NULL,
  chain_id TEXT NOT NULL,
  to_address TEXT NOT NULL,
  status TEXT NOT NULL,
  tx_hash TEXT UNIQUE,
  wallet_address TEXT,
  provider TEXT NOT NULL,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  model_adapter TEXT NOT NULL,
  status TEXT NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  jobs_completed INTEGER NOT NULL DEFAULT 0,
  jobs_failed INTEGER NOT NULL DEFAULT 0
);
