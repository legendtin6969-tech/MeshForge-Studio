/**
 * MeshForge Studio V5 — Versioned USDT/USDC Pricing, Quota Engine & Anti-Oversell Capacity Control.
 *
 * All monetary amounts use integer micro-units: 1.00 USDT/USDC = 1_000_000 micro-units.
 * Paid prices are strictly USDT or USDC (choose one) — never fiat card charges.
 */

export type QualityTierId = 'fast' | 'standard' | 'high';
export type PlanCode = 'plus' | 'pro' | 'ultra';
export type TokenSymbol = 'USDT' | 'USDC';

export interface PlanConfig {
  nameEn: string;
  nameZh: string;
  priceMicro: number;
  durationDays: number;
  credits: number;
  limited: boolean;
}

export interface TopupPackConfig {
  id: string;
  labelEn: string;
  labelZh: string;
  priceMicro: number;
  creditMicro: number;
}

export interface PricingConfig {
  currencyOptions: TokenSymbol[];
  freeMonthlyFast: number;
  tierCredits: Record<QualityTierId, number>;
  plans: Record<PlanCode, PlanConfig>;
  singlePayMicro: { standard: number; high: number };
  topupPacks: TopupPackConfig[];
}

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  currencyOptions: ['USDT', 'USDC'],
  freeMonthlyFast: 3,
  tierCredits: { fast: 1, standard: 2, high: 3 },
  plans: {
    plus: { nameEn: 'Plus', nameZh: 'Plus 会员', priceMicro: 3_990_000, durationDays: 30, credits: 50, limited: false },
    pro: { nameEn: 'Pro', nameZh: 'Pro 会员', priceMicro: 9_990_000, durationDays: 30, credits: 160, limited: false },
    ultra: { nameEn: 'Ultra', nameZh: 'Ultra 会员', priceMicro: 19_990_000, durationDays: 30, credits: 400, limited: true },
  },
  singlePayMicro: { standard: 150_000, high: 290_000 },
  topupPacks: [
    { id: 'topup_150', labelEn: 'Mini Pack (1.50)', labelZh: '小额包 (1.50)', priceMicro: 1_500_000, creditMicro: 1_500_000 },
    { id: 'topup_300', labelEn: 'Starter Pack (3.00)', labelZh: '轻享包 (3.00)', priceMicro: 3_000_000, creditMicro: 3_000_000 },
  ],
};

export interface PricingState {
  version: number;
  config: PricingConfig;
  effectiveFrom: number;
  note: string | null;
}

export interface UserEntitlementRow {
  id: string;
  free_limit: number;
  free_remaining: number;
  free_reserved: number;
  free_reset_month?: string | null;
  membership_tier?: string | null;
  membership_credits_limit?: number | null;
  membership_credits_remaining?: number | null;
  membership_credits_reserved?: number | null;
  membership_expires_at?: number | null;
  membership_pricing_version?: number | null;
  topup_balance_micro?: number | null;
  topup_reserved_micro?: number | null;
}

export function getUtcMonthKey(ts = Date.now()): string {
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getNextUtcMonthResetMs(ts = Date.now()): number {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
}

export function formatMicro(micro: number): string {
  const n = Math.max(0, Math.round(Number(micro || 0)));
  return (n / 1_000_000).toFixed(2);
}

export function validatePricingConfig(raw: unknown): { ok: true; config: PricingConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Pricing config must be an object.' };
  const input = raw as Partial<PricingConfig>;
  const plans = input.plans || DEFAULT_PRICING_CONFIG.plans;
  const normalizedPlans: Record<PlanCode, PlanConfig> = {
    plus: { ...DEFAULT_PRICING_CONFIG.plans.plus, ...(plans.plus || {}) },
    pro: { ...DEFAULT_PRICING_CONFIG.plans.pro, ...(plans.pro || {}) },
    ultra: { ...DEFAULT_PRICING_CONFIG.plans.ultra, ...(plans.ultra || {}) },
  };
  for (const code of ['plus', 'pro', 'ultra'] as PlanCode[]) {
    const p = normalizedPlans[code];
    if (!Number.isFinite(p.priceMicro) || p.priceMicro < 10_000 || p.priceMicro > 1_000_000_000) {
      return { ok: false, error: `Invalid priceMicro for ${code}.` };
    }
    if (!Number.isFinite(p.credits) || p.credits < 1 || p.credits > 10_000) {
      return { ok: false, error: `Invalid credits for ${code}.` };
    }
    if (!Number.isFinite(p.durationDays) || p.durationDays < 1 || p.durationDays > 365) {
      return { ok: false, error: `Invalid durationDays for ${code}.` };
    }
    p.priceMicro = Math.round(p.priceMicro);
    p.credits = Math.floor(p.credits);
    p.durationDays = Math.floor(p.durationDays);
    p.limited = Boolean(p.limited);
  }
  const tierCredits = {
    fast: Math.max(1, Math.min(20, Math.floor(Number(input.tierCredits?.fast ?? DEFAULT_PRICING_CONFIG.tierCredits.fast)))),
    standard: Math.max(1, Math.min(20, Math.floor(Number(input.tierCredits?.standard ?? DEFAULT_PRICING_CONFIG.tierCredits.standard)))),
    high: Math.max(1, Math.min(40, Math.floor(Number(input.tierCredits?.high ?? DEFAULT_PRICING_CONFIG.tierCredits.high)))),
  };
  const singlePayMicro = {
    standard: Math.max(10_000, Math.min(100_000_000, Math.round(Number(input.singlePayMicro?.standard ?? DEFAULT_PRICING_CONFIG.singlePayMicro.standard)))),
    high: Math.max(10_000, Math.min(100_000_000, Math.round(Number(input.singlePayMicro?.high ?? DEFAULT_PRICING_CONFIG.singlePayMicro.high)))),
  };
  const freeMonthlyFast = Math.max(0, Math.min(50, Math.floor(Number(input.freeMonthlyFast ?? DEFAULT_PRICING_CONFIG.freeMonthlyFast))));
  const topupPacks: TopupPackConfig[] = Array.isArray(input.topupPacks) && input.topupPacks.length > 0
    ? input.topupPacks.slice(0, 6).map((tp, idx) => ({
        id: String(tp.id || `topup_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32),
        labelEn: String(tp.labelEn || `Pack ${idx + 1}`).slice(0, 48),
        labelZh: String(tp.labelZh || tp.labelEn || `充值包 ${idx + 1}`).slice(0, 48),
        priceMicro: Math.max(100_000, Math.min(500_000_000, Math.round(Number(tp.priceMicro || 1_500_000)))),
        creditMicro: Math.max(100_000, Math.min(500_000_000, Math.round(Number(tp.creditMicro || tp.priceMicro || 1_500_000)))),
      }))
    : DEFAULT_PRICING_CONFIG.topupPacks;

  return {
    ok: true,
    config: {
      currencyOptions: ['USDT', 'USDC'],
      freeMonthlyFast,
      tierCredits,
      plans: normalizedPlans,
      singlePayMicro,
      topupPacks,
    },
  };
}

export async function getCurrentPricing(DB: D1Database): Promise<PricingState> {
  const row = await DB.prepare(
    'SELECT version, config_json, effective_from, note FROM pricing_versions ORDER BY version DESC LIMIT 1',
  ).first<{ version: number; config_json: string; effective_from: number; note: string | null }>();
  if (!row) {
    return { version: 1, config: DEFAULT_PRICING_CONFIG, effectiveFrom: 0, note: 'default' };
  }
  try {
    const parsed = JSON.parse(row.config_json) as PricingConfig;
    const val = validatePricingConfig(parsed);
    return {
      version: Number(row.version || 1),
      config: val.ok ? val.config : DEFAULT_PRICING_CONFIG,
      effectiveFrom: Number(row.effective_from || 0),
      note: row.note || null,
    };
  } catch {
    return { version: Number(row.version || 1), config: DEFAULT_PRICING_CONFIG, effectiveFrom: Number(row.effective_from || 0), note: row.note || null };
  }
}

export async function getPricingHistory(DB: D1Database, limit = 15) {
  const rows = (
    await DB.prepare(
      'SELECT version, config_json, effective_from, created_by, note FROM pricing_versions ORDER BY version DESC LIMIT ?',
    ).bind(limit).all()
  ).results as Array<{ version: number; config_json: string; effective_from: number; created_by: string; note: string | null }>;
  return rows.map((r) => {
    let config: PricingConfig | null = null;
    try { config = JSON.parse(r.config_json) as PricingConfig; } catch { config = null; }
    return {
      version: Number(r.version),
      effectiveFrom: Number(r.effective_from),
      createdBy: r.created_by,
      note: r.note || null,
      config,
    };
  });
}

export async function createPricingVersion(
  DB: D1Database,
  config: PricingConfig,
  createdBy: string,
  note: string,
  now = Date.now(),
): Promise<PricingState> {
  const maxRow = await DB.prepare('SELECT COALESCE(MAX(version), 0) AS max_v FROM pricing_versions').first<{ max_v: number }>();
  const nextVersion = Number(maxRow?.max_v || 0) + 1;
  await DB.prepare(
    'INSERT INTO pricing_versions (version, config_json, effective_from, created_by, note) VALUES (?, ?, ?, ?, ?)',
  ).bind(nextVersion, JSON.stringify(config), now, createdBy.slice(0, 64), note.slice(0, 200)).run();
  await DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('pricing_current_version', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(String(nextVersion), now).run();
  return { version: nextVersion, config, effectiveFrom: now, note };
}

/**
 * Synchronizes monthly UTC free quota reset (non-cumulative) and membership expiration.
 * Legacy V4 users with NULL free_reset_month are migrated cleanly without wiping mid-month usage.
 */
export async function syncUserEntitlements<T extends UserEntitlementRow>(
  DB: D1Database,
  user: T,
  freeMonthlyDefault: number,
  now = Date.now(),
): Promise<T> {
  const currentMonth = getUtcMonthKey(now);
  let mutated = false;

  if (!user.free_reset_month) {
    // Legacy V4 migration: preserve current month balance, stamp free_reset_month
    await DB.prepare(
      'UPDATE users SET free_reset_month = ?, updated_at = ? WHERE id = ? AND free_reset_month IS NULL',
    ).bind(currentMonth, now, user.id).run();
    mutated = true;
  } else if (user.free_reset_month !== currentMonth) {
    // New UTC month: reset free quota to configured limit (non-cumulative; never exceeds limit)
    await DB.prepare(
      `UPDATE users
       SET free_limit = ?,
           free_remaining = ?,
           free_reset_month = ?,
           updated_at = ?
       WHERE id = ? AND (free_reset_month IS NULL OR free_reset_month != ?)`,
    ).bind(freeMonthlyDefault, freeMonthlyDefault, currentMonth, now, user.id, currentMonth).run();
    mutated = true;
  }

  const memExp = Number(user.membership_expires_at || 0);
  if (user.membership_tier && user.membership_tier !== 'free' && memExp > 0 && memExp <= now) {
    // Membership expired: strictly non-cumulative
    await DB.prepare(
      `UPDATE users
       SET membership_tier = 'free',
           membership_credits_limit = 0,
           membership_credits_remaining = 0,
           membership_credits_reserved = 0,
           membership_expires_at = NULL,
           updated_at = ?
       WHERE id = ? AND membership_expires_at IS NOT NULL AND membership_expires_at <= ?`,
    ).bind(now, user.id, now).run();
    await DB.prepare(
      `UPDATE user_memberships SET status = 'expired', credits_remaining = 0 WHERE user_id = ? AND status = 'active' AND expires_at <= ?`,
    ).bind(user.id, now).run();
    mutated = true;
  }

  if (!mutated) return user;
  const fresh = await DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<T>();
  return fresh || user;
}

export interface CapacitySettings {
  paidCredits30dCap: number;
  ultraActiveLimit: number;
  reservedFreeRetryMonthly: number;
  dailyJobLimit: number;
}

export interface PlanAvailability {
  available: boolean;
  soldOut: boolean;
  reason: string | null;
}

export interface CapacityState extends CapacitySettings {
  maxSafeCap: number;
  effectiveCap: number;
  monthlyGrossCapacity: number;
  sold30dCredits: number;
  activeUnconsumedCredits: number;
  pendingOrderCredits: number;
  effectiveCommittedCredits: number;
  remainingSellableCredits: number;
  activeUltraCount: number;
  pendingUltraOrders: number;
  plans: Record<PlanCode, PlanAvailability>;
  topupAvailable: boolean;
}

export async function getSettingNumber(DB: D1Database, key: string, fallback: number): Promise<number> {
  const row = await DB.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first<{ value: string }>();
  const n = Number(row?.value ?? fallback);
  return Number.isFinite(n) ? n : fallback;
}

export async function computeCapacityState(
  DB: D1Database,
  pricing: PricingConfig,
  dailyJobLimit: number,
  now = Date.now(),
  settingsMap?: Record<string, string>,
): Promise<CapacityState> {
  const numFromMap = async (key: string, fallback: number) => {
    if (settingsMap && key in settingsMap) {
      const n = Number(settingsMap[key]);
      return Number.isFinite(n) ? n : fallback;
    }
    return getSettingNumber(DB, key, fallback);
  };
  const [paidRaw, ultraRaw, reservedRaw] = await Promise.all([
    numFromMap('paid_credits_30d_cap', 800),
    numFromMap('ultra_active_limit', 1),
    numFromMap('reserved_free_retry_monthly', 300),
  ]);
  const paidCredits30dCap = Math.max(0, Math.floor(paidRaw));
  const ultraActiveLimit = Math.max(0, Math.floor(ultraRaw));
  const reservedFreeRetryMonthly = Math.max(0, Math.floor(reservedRaw));

  const monthlyGrossCapacity = Math.max(0, Math.floor(dailyJobLimit) * 30);
  const maxSafeCap = Math.max(0, monthlyGrossCapacity - reservedFreeRetryMonthly);
  const effectiveCap = Math.min(paidCredits30dCap, maxSafeCap);

  const windowStart = now - 30 * 86400 * 1000;
  // Pure read path: expired pending orders are excluded via expires_at > ? with zero DB writes.
  const [soldRow, activeMemRow, pendingRow, ultraActiveRow] = await Promise.all([
    DB.prepare(
      `SELECT COALESCE(SUM(credits_to_grant), 0) AS mem_credits,
              COALESCE(SUM(topup_micro_to_grant), 0) AS topup_micro
       FROM payment_orders
       WHERE status = 'fulfilled' AND fulfilled_at >= ?`,
    ).bind(windowStart).first<{ mem_credits: number; topup_micro: number }>(),
    DB.prepare(
      `SELECT COALESCE(SUM(membership_credits_remaining + membership_credits_reserved), 0) AS mem_rem,
              COALESCE(SUM(topup_balance_micro + topup_reserved_micro), 0) AS topup_rem
       FROM users
       WHERE (membership_expires_at > ? AND membership_tier != 'free')
          OR topup_balance_micro > 0
          OR topup_reserved_micro > 0`,
    ).bind(now).first<{ mem_rem: number; topup_rem: number }>(),
    DB.prepare(
      `SELECT COALESCE(SUM(credits_to_grant), 0) AS mem_credits,
              COALESCE(SUM(topup_micro_to_grant), 0) AS topup_micro,
              SUM(CASE WHEN plan_code = 'ultra' THEN 1 ELSE 0 END) AS ultra_cnt
       FROM payment_orders
       WHERE status IN ('pending', 'confirming') AND expires_at > ?`,
    ).bind(now).first<{ mem_credits: number; topup_micro: number; ultra_cnt: number }>(),
    DB.prepare(
      `SELECT COUNT(*) AS cnt FROM users WHERE membership_tier = 'ultra' AND membership_expires_at > ?`,
    ).bind(now).first<{ cnt: number }>(),
  ]);

  const minSingleMicro = Math.max(10_000, pricing.singlePayMicro.standard);
  const soldTopupEquiv = Math.ceil(Number(soldRow?.topup_micro || 0) / minSingleMicro);
  const sold30dCredits = Number(soldRow?.mem_credits || 0) + soldTopupEquiv;

  const activeTopupEquiv = Math.ceil(Number(activeMemRow?.topup_rem || 0) / minSingleMicro);
  const activeUnconsumedCredits = Number(activeMemRow?.mem_rem || 0) + activeTopupEquiv;

  const pendingTopupEquiv = Math.ceil(Number(pendingRow?.topup_micro || 0) / minSingleMicro);
  const pendingOrderCredits = Number(pendingRow?.mem_credits || 0) + pendingTopupEquiv;

  const effectiveCommittedCredits = Math.max(sold30dCredits, activeUnconsumedCredits) + pendingOrderCredits;
  const remainingSellableCredits = Math.max(0, effectiveCap - effectiveCommittedCredits);

  const activeUltraCount = Number(ultraActiveRow?.cnt || 0);
  const pendingUltraOrders = Number(pendingRow?.ultra_cnt || 0);

  const buildPlanAvail = (code: PlanCode): PlanAvailability => {
    const needed = pricing.plans[code].credits;
    if (code === 'ultra' && activeUltraCount + pendingUltraOrders >= ultraActiveLimit) {
      return { available: false, soldOut: true, reason: 'ultra_quota_reached' };
    }
    if (remainingSellableCredits < needed) {
      return { available: false, soldOut: true, reason: 'capacity_sold_out' };
    }
    return { available: true, soldOut: false, reason: null };
  };

  const minTopupCredits = pricing.topupPacks.length > 0
    ? Math.ceil(Math.min(...pricing.topupPacks.map((p) => p.creditMicro)) / minSingleMicro)
    : 10;

  return {
    paidCredits30dCap,
    ultraActiveLimit,
    reservedFreeRetryMonthly,
    dailyJobLimit,
    maxSafeCap,
    effectiveCap,
    monthlyGrossCapacity,
    sold30dCredits,
    activeUnconsumedCredits,
    pendingOrderCredits,
    effectiveCommittedCredits,
    remainingSellableCredits,
    activeUltraCount,
    pendingUltraOrders,
    plans: {
      plus: buildPlanAvail('plus'),
      pro: buildPlanAvail('pro'),
      ultra: buildPlanAvail('ultra'),
    },
    topupAvailable: remainingSellableCredits >= minTopupCredits,
  };
}

export interface ReservationResult {
  ok: true;
  quotaSource: 'membership' | 'free' | 'topup_balance';
  creditCost: number;
  amountMicroCost: number;
  pricingVersion: number;
}

export interface ReservationFailure {
  ok: false;
  code: 'QUOTA_EXHAUSTED' | 'PAID_TIER_REQUIRED' | 'INSUFFICIENT_CREDITS';
  error: string;
}

/**
 * Atomic, concurrency-safe quota reservation priority:
 *  1. Active membership credits (Fast=1, Standard=2, High-Def=3)
 *  2. Free monthly quota ONLY for Fast (1)
 *  3. Prepaid USDT/USDC top-up balance ONLY for Standard (0.15) or High-Def (0.29)
 */
export async function reserveJobQuota(
  DB: D1Database,
  user: UserEntitlementRow,
  qualityTier: QualityTierId,
  pricing: PricingState,
  now = Date.now(),
): Promise<ReservationResult | ReservationFailure> {
  const tierCreditCost = pricing.config.tierCredits[qualityTier];
  const hasActiveMembership =
    Boolean(user.membership_tier && user.membership_tier !== 'free') &&
    Number(user.membership_expires_at || 0) > now;

  // 1. Try active membership credits atomically
  if (hasActiveMembership && Number(user.membership_credits_remaining || 0) >= tierCreditCost) {
    const res = await DB.prepare(
      `UPDATE users
       SET membership_credits_remaining = membership_credits_remaining - ?,
           membership_credits_reserved = membership_credits_reserved + ?,
           updated_at = ?
       WHERE id = ?
         AND membership_expires_at > ?
         AND membership_tier != 'free'
         AND membership_credits_remaining >= ?`,
    ).bind(tierCreditCost, tierCreditCost, now, user.id, now, tierCreditCost).run();
    if (res.meta.changes === 1) {
      await DB.prepare(
        `UPDATE user_memberships
         SET credits_remaining = MAX(0, credits_remaining - ?)
         WHERE user_id = ? AND status = 'active' AND expires_at > ?`,
      ).bind(tierCreditCost, user.id, now).run().catch(() => {});
      return {
        ok: true,
        quotaSource: 'membership',
        creditCost: tierCreditCost,
        amountMicroCost: 0,
        pricingVersion: Number(user.membership_pricing_version || pricing.version),
      };
    }
  }

  // 2. Free monthly quota (Fast tier ONLY)
  if (qualityTier === 'fast') {
    const res = await DB.prepare(
      `UPDATE users
       SET free_remaining = free_remaining - 1,
           free_reserved = free_reserved + 1,
           updated_at = ?
       WHERE id = ? AND free_remaining >= 1`,
    ).bind(now, user.id).run();
    if (res.meta.changes === 1) {
      return {
        ok: true,
        quotaSource: 'free',
        creditCost: 1,
        amountMicroCost: 0,
        pricingVersion: pricing.version,
      };
    }
    return {
      ok: false,
      code: hasActiveMembership ? 'INSUFFICIENT_CREDITS' : 'QUOTA_EXHAUSTED',
      error: hasActiveMembership
        ? 'Insufficient membership credits for this generation.'
        : 'Monthly free Fast quota exhausted. It resets at the start of next UTC month.',
    };
  }

  // 3. Non-member single-use top-up balance (Standard / High-Def ONLY)
  const microCost = qualityTier === 'high' ? pricing.config.singlePayMicro.high : pricing.config.singlePayMicro.standard;
  const res = await DB.prepare(
    `UPDATE users
     SET topup_balance_micro = topup_balance_micro - ?,
         topup_reserved_micro = topup_reserved_micro + ?,
         updated_at = ?
     WHERE id = ? AND topup_balance_micro >= ?`,
  ).bind(microCost, microCost, now, user.id, microCost).run();
  if (res.meta.changes === 1) {
    return {
      ok: true,
      quotaSource: 'topup_balance',
      creditCost: 0,
      amountMicroCost: microCost,
      pricingVersion: pricing.version,
    };
  }

  return {
    ok: false,
    code: hasActiveMembership ? 'INSUFFICIENT_CREDITS' : 'PAID_TIER_REQUIRED',
    error: hasActiveMembership
      ? `Need ${tierCreditCost} membership credits or ${formatMicro(microCost)} USDT/USDC balance for ${qualityTier}.`
      : `${qualityTier === 'high' ? 'High-Def' : 'Standard'} requires a membership plan or ${formatMicro(microCost)} USDT/USDC top-up balance.`,
  };
}

/**
 * Releases reservation marker once a job succeeds.
 */
export async function commitJobQuota(DB: D1Database, job: Record<string, unknown>, now = Date.now()): Promise<void> {
  const source = String(job.quota_source || 'free');
  const userId = job.user_id ? String(job.user_id) : null;
  if (!userId) {
    if (source === 'free' && job.session_id) {
      await DB.prepare('UPDATE sessions SET free_reserved = MAX(0, free_reserved - 1), updated_at = ? WHERE id = ?')
        .bind(now, job.session_id).run();
    }
    return;
  }
  if (source === 'free') {
    await DB.prepare('UPDATE users SET free_reserved = MAX(0, free_reserved - 1), updated_at = ? WHERE id = ?')
      .bind(now, userId).run();
  } else if (source === 'membership') {
    const cost = Math.max(1, Number(job.credit_cost || 1));
    await DB.prepare('UPDATE users SET membership_credits_reserved = MAX(0, membership_credits_reserved - ?), updated_at = ? WHERE id = ?')
      .bind(cost, now, userId).run();
  } else if (source === 'topup_balance') {
    const micro = Math.max(0, Number(job.amount_micro_cost || 0));
    await DB.prepare('UPDATE users SET topup_reserved_micro = MAX(0, topup_reserved_micro - ?), updated_at = ? WHERE id = ?')
      .bind(micro, now, userId).run();
  }
}

/**
 * Strictly idempotent refund on failure / timeout / cancellation / policy takedown.
 * Stamps jobs.refunded_at atomically so duplicate refund calls can never double-credit.
 */
export async function refundJobQuota(DB: D1Database, job: Record<string, unknown>, now = Date.now()): Promise<boolean> {
  const jobId = String(job.id || '');
  if (jobId) {
    const guard = await DB.prepare(
      'UPDATE jobs SET refunded_at = ? WHERE id = ? AND refunded_at IS NULL',
    ).bind(now, jobId).run();
    if (guard.meta.changes !== 1) return false;
  }

  const source = String(job.quota_source || 'free');
  const userId = job.user_id ? String(job.user_id) : null;
  if (!userId) {
    if (source === 'free' && job.session_id) {
      await DB.prepare('UPDATE sessions SET free_remaining = MIN(3, free_remaining + 1), free_reserved = MAX(0, free_reserved - 1), updated_at = ? WHERE id = ?')
        .bind(now, job.session_id).run();
    }
    return true;
  }

  if (source === 'free') {
    await DB.prepare(
      'UPDATE users SET free_remaining = MIN(free_limit, free_remaining + 1), free_reserved = MAX(0, free_reserved - 1), updated_at = ? WHERE id = ?',
    ).bind(now, userId).run();
  } else if (source === 'membership') {
    const cost = Math.max(1, Number(job.credit_cost || 1));
    await DB.prepare(
      `UPDATE users
       SET membership_credits_remaining = CASE WHEN membership_expires_at > ? THEN MIN(membership_credits_limit, membership_credits_remaining + ?) ELSE membership_credits_remaining END,
           membership_credits_reserved = MAX(0, membership_credits_reserved - ?),
           updated_at = ?
       WHERE id = ?`,
    ).bind(now, cost, cost, now, userId).run();
    await DB.prepare(
      `UPDATE user_memberships
       SET credits_remaining = credits_remaining + ?
       WHERE user_id = ? AND status = 'active' AND expires_at > ?`,
    ).bind(cost, userId, now).run().catch(() => {});
  } else if (source === 'topup_balance') {
    const micro = Math.max(0, Number(job.amount_micro_cost || 0));
    await DB.prepare(
      'UPDATE users SET topup_balance_micro = topup_balance_micro + ?, topup_reserved_micro = MAX(0, topup_reserved_micro - ?), updated_at = ? WHERE id = ?',
    ).bind(micro, micro, now, userId).run();
  }
  return true;
}
