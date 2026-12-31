-- MeshForge Studio V5: Monthly Free reset, USDT/USDC memberships (Plus/Pro/Ultra),
-- non-member top-up balance, pricing version immutability, anti-oversell capacity control,
-- 4-chain production mainnet EVM payments (Arbitrum One, Polygon PoS, Base, BNB Smart Chain),
-- payment anomalies ledger, and disabled ads placeholder config.
-- Strictly additive: preserves all V4 tables/columns for safe rollback to V4.

ALTER TABLE users ADD COLUMN free_reset_month TEXT;
ALTER TABLE users ADD COLUMN membership_tier TEXT NOT NULL DEFAULT 'free';
ALTER TABLE users ADD COLUMN membership_credits_limit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN membership_credits_remaining INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN membership_credits_reserved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN membership_expires_at INTEGER;
ALTER TABLE users ADD COLUMN membership_pricing_version INTEGER;
ALTER TABLE users ADD COLUMN topup_balance_micro INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN topup_reserved_micro INTEGER NOT NULL DEFAULT 0;

UPDATE users SET free_reset_month = strftime('%Y-%m', 'now') WHERE free_reset_month IS NULL;

ALTER TABLE jobs ADD COLUMN credit_cost INTEGER NOT NULL DEFAULT 1;
ALTER TABLE jobs ADD COLUMN amount_micro_cost INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN pricing_version INTEGER;
ALTER TABLE jobs ADD COLUMN refunded_at INTEGER;

CREATE TABLE IF NOT EXISTS pricing_versions (
  version INTEGER PRIMARY KEY,
  config_json TEXT NOT NULL,
  effective_from INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS user_memberships (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  order_id TEXT,
  plan_code TEXT NOT NULL,
  pricing_version INTEGER NOT NULL,
  credits_granted INTEGER NOT NULL,
  credits_remaining INTEGER NOT NULL,
  price_micro INTEGER NOT NULL,
  token_symbol TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  superseded_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_memberships_user ON user_memberships(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_memberships_status ON user_memberships(status, expires_at);

CREATE TABLE IF NOT EXISTS payment_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  idempotency_key TEXT,
  order_type TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  pricing_version INTEGER NOT NULL,
  credits_to_grant INTEGER NOT NULL DEFAULT 0,
  topup_micro_to_grant INTEGER NOT NULL DEFAULT 0,
  token_symbol TEXT NOT NULL,
  token_contract TEXT NOT NULL,
  token_decimals INTEGER NOT NULL DEFAULT 6,
  amount_micro INTEGER NOT NULL,
  amount_token_units TEXT NOT NULL,
  chain_id TEXT NOT NULL,
  recipient_address TEXT NOT NULL,
  wallet_address TEXT,
  tx_hash TEXT,
  block_number INTEGER,
  confirmations INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  is_testnet INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_at INTEGER,
  fulfilled_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_chain_tx ON payment_orders(chain_id, tx_hash) WHERE tx_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_anomalies (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  user_id TEXT,
  chain_id TEXT,
  tx_hash TEXT,
  anomaly_type TEXT NOT NULL,
  expected_json TEXT,
  actual_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  resolution_note TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_anomalies_status ON payment_anomalies(status, created_at DESC);

-- Seed V5 initial pricing version (all paid prices strictly USDT or USDC, micro-units: 1.00 = 1_000_000)
INSERT OR IGNORE INTO pricing_versions (version, config_json, effective_from, created_by, note) VALUES (
  1,
  '{"currencyOptions":["USDT","USDC"],"freeMonthlyFast":3,"tierCredits":{"fast":1,"standard":2,"high":3},"plans":{"plus":{"nameEn":"Plus","nameZh":"Plus 会员","priceMicro":3990000,"durationDays":30,"credits":50,"limited":false},"pro":{"nameEn":"Pro","nameZh":"Pro 会员","priceMicro":9990000,"durationDays":30,"credits":160,"limited":false},"ultra":{"nameEn":"Ultra","nameZh":"Ultra 会员","priceMicro":19990000,"durationDays":30,"credits":400,"limited":true}},"singlePayMicro":{"standard":150000,"high":290000},"topupPacks":[{"id":"topup_150","labelEn":"Mini Pack (1.50)","labelZh":"小额包 (1.50)","priceMicro":1500000,"creditMicro":1500000},{"id":"topup_300","labelEn":"Starter Pack (3.00)","labelZh":"轻享包 (3.00)","priceMicro":3000000,"creditMicro":3000000}]}',
  0,
  'system',
  'V5 initial USDT/USDC pricing'
);

-- Seed operational V5 settings (4-chain mainnet config; recipient wallet is set at
-- runtime via the admin API — the public template ships without an owner wallet)
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('pricing_current_version', '1', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('paid_credits_30d_cap', '800', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('ultra_active_limit', '1', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('reserved_free_retry_monthly', '300', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('payment_mode', 'mainnet_live', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('mainnet_payments_enabled', '1', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('ads_config_json', '{"enabled":false,"provider":"none","slots":[]}', 0);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (
  'payment_networks_config_json',
  '{"recipientAddress":"","orderTtlMinutes":30,"chains":{"0xa4b1":{"chainId":"0xa4b1","chainIdDecimal":42161,"chainName":"Arbitrum One","shortName":"Arbitrum","nativeCurrency":{"name":"Ether","symbol":"ETH","decimals":18},"rpcUrls":["https://arbitrum-one-rpc.publicnode.com","https://arb1.arbitrum.io/rpc"],"explorerUrl":"https://arbiscan.io","minConfirmations":2,"tokens":{"USDC":{"symbol":"USDC","address":"0xaf88d065e77c8cC2239327C5EDb3A432268e5831","decimals":6},"USDT":{"symbol":"USDT","address":"0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9","decimals":6}}},"0x89":{"chainId":"0x89","chainIdDecimal":137,"chainName":"Polygon PoS","shortName":"Polygon","nativeCurrency":{"name":"POL","symbol":"POL","decimals":18},"rpcUrls":["https://polygon-bor-rpc.publicnode.com","https://polygon-rpc.com"],"explorerUrl":"https://polygonscan.com","minConfirmations":5,"tokens":{"USDC":{"symbol":"USDC","address":"0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359","decimals":6},"USDT":{"symbol":"USDT","address":"0xc2132D05D31c914a87C6611C10748AEb04B58e8F","decimals":6}}},"0x2105":{"chainId":"0x2105","chainIdDecimal":8453,"chainName":"Base","shortName":"Base","nativeCurrency":{"name":"Ether","symbol":"ETH","decimals":18},"rpcUrls":["https://base-rpc.publicnode.com","https://mainnet.base.org"],"explorerUrl":"https://basescan.org","minConfirmations":2,"tokens":{"USDC":{"symbol":"USDC","address":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","decimals":6},"USDT":{"symbol":"USDT","address":"0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2","decimals":6}}},"0x38":{"chainId":"0x38","chainIdDecimal":56,"chainName":"BNB Smart Chain","shortName":"BSC","nativeCurrency":{"name":"BNB","symbol":"BNB","decimals":18},"rpcUrls":["https://bsc-rpc.publicnode.com","https://bsc-dataseed.binance.org"],"explorerUrl":"https://bscscan.com","minConfirmations":3,"tokens":{"USDC":{"symbol":"USDC","address":"0x8AC76a51cc950d9822D68b83fe1ad97B32Cd580d","decimals":18},"USDT":{"symbol":"USDT","address":"0x55d398326f99059fF775485246999027B3197955","decimals":18}}}}}',
  0
);
