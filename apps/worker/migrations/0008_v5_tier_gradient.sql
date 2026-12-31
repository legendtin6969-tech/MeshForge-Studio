-- MeshForge Studio V5.1: Update credit deduction gradient to Fast=1 / Standard=2 / High-Def=3.
-- Strictly additive & non-retroactive: inserts Pricing Version 2 and preserves all active V1 memberships.

INSERT OR IGNORE INTO pricing_versions (version, config_json, effective_from, created_by, note) VALUES (
  2,
  '{"currencyOptions":["USDT","USDC"],"freeMonthlyFast":3,"tierCredits":{"fast":1,"standard":2,"high":3},"plans":{"plus":{"nameEn":"Plus","nameZh":"Plus 会员","priceMicro":3990000,"durationDays":30,"credits":50,"limited":false},"pro":{"nameEn":"Pro","nameZh":"Pro 会员","priceMicro":9990000,"durationDays":30,"credits":160,"limited":false},"ultra":{"nameEn":"Ultra","nameZh":"Ultra 会员","priceMicro":19990000,"durationDays":30,"credits":400,"limited":true}},"singlePayMicro":{"standard":150000,"high":290000},"topupPacks":[{"id":"topup_150","labelEn":"Mini Pack (1.50)","labelZh":"小额包 (1.50)","priceMicro":1500000,"creditMicro":1500000},{"id":"topup_300","labelEn":"Starter Pack (3.00)","labelZh":"轻享包 (3.00)","priceMicro":3000000,"creditMicro":3000000}]}',
  strftime('%s', 'now') * 1000,
  'system',
  'V5.1 credit gradient: Fast=1, Standard=2, High-Def=3'
);

INSERT INTO app_settings (key, value, updated_at)
VALUES ('pricing_current_version', '2', strftime('%s', 'now') * 1000)
ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
