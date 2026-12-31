export interface MeshStats {
  vertices: number;
  triangles: number;
  meshes: number;
  materials: number;
  textures: number;
  hasPbrTextures: boolean;
  pbrMaps?: {
    baseColor?: boolean;
    metallicRoughness?: boolean;
    normal?: boolean;
    emissive?: boolean;
    occlusion?: boolean;
  };
  fullBytes?: number;
  previewBytes?: number;
}

export interface JobDto {
  id: string;
  status: 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out';
  quotaSource: 'free' | 'membership' | 'topup_balance' | 'paid_credit' | 'preview_only';
  creditCost?: number;
  amountMicroCost?: number;
  refundedAt?: number | null;
  entitlement: 'unlocked' | 'locked';
  queuePosition: number;
  qualityTier?: 'fast' | 'standard' | 'high';
  errorCode: string | null;
  errorMessage: string | null;
  meshStats: MeshStats | null;
  removed?: boolean;
  inputThumbUrl?: string | null;
  previewUrl: string | null;
  fullViewUrl: string | null;
  previewSize: number | null;
  fullSize: number | null;
  hasFullAsset: boolean;
  createdAt: number;
  claimedAt: number | null;
  completedAt: number | null;
  expiresAt?: number | null;
  elapsedSec: number;
  processingSec: number | null;
}

export interface UserDto {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  role: string;
  isInternal: boolean;
  isBanned: boolean;
  freeLimit: number;
  freeRemaining: number;
  freeReserved: number;
  freeResetMonth?: string;
  freeNextResetAt?: number;
  membershipTier?: 'free' | 'plus' | 'pro' | 'ultra' | string;
  membershipCreditsLimit?: number;
  membershipCreditsRemaining?: number;
  membershipCreditsReserved?: number;
  membershipExpiresAt?: number | null;
  membershipPricingVersion?: number | null;
  topupBalanceMicro?: number;
  topupBalanceFormatted?: string;
  topupReservedMicro?: number;
  createdAt: number;
  lastLoginAt: number;
}

export interface AuthMeDto {
  authenticated: boolean;
  googleOAuthConfigured: boolean;
  user: UserDto | null;
  recentJobs: JobDto[];
}

export interface QualityTierDto {
  id: 'fast' | 'standard' | 'high';
  labelEn: string;
  labelZh: string;
  status: 'active' | 'restricted' | 'coming_soon';
  enabled: boolean;
  estSec: number;
  creditCost?: number;
  singlePayFormatted?: string | null;
}

export interface QualityPresetAdminDto extends QualityTierDto {
  steps: number;
  octreeResolution: number;
  numChunks: number;
  guidanceScale: number;
  targetFaceNum: number;
  maxNumView: number;
  mvResolution: number;
  textureSize: number;
  jpegQuality: number;
}

export interface HealthDto {
  ok: boolean;
  timestamp?: number;
  serviceStatus: 'available' | 'busy' | 'maintenance';
  workerOnline: boolean;
  intakeEnabled: boolean;
  publicGenerationEnabled: boolean;
  googleOAuthConfigured: boolean;
  paymentsEnabled: boolean;
  mainnetPaymentsEnabled?: boolean;
  supportedChains?: string[];
  qualityTiers: QualityTierDto[];
  queueDepth: number;
  maxQueueDepth: number;
  dailyLimitReached: boolean;
  territoryRestricted: boolean;
  territoryReason?: 'allowed' | 'license_excluded' | 'unknown_region';
  config: {
    freeQuotaInitial: number;
    freeResetPolicy?: string;
    maxUploadBytes: number;
    maxImageDim: number;
    maxQueueDepth: number;
    stage1NoHumanPhotos: boolean;
  };
}

export interface PricingPlanDto {
  code: 'plus' | 'pro' | 'ultra';
  nameEn: string;
  nameZh: string;
  priceMicro: number;
  priceFormatted: string;
  durationDays: number;
  credits: number;
  limited: boolean;
  maxGenerations: { fast: number; standard: number; high: number };
  available: boolean;
  soldOut: boolean;
  soldOutReason: string | null;
}

export interface TopupPackDto {
  id: string;
  labelEn: string;
  labelZh: string;
  priceMicro: number;
  creditMicro: number;
  priceFormatted: string;
  available: boolean;
}

export interface TestnetTokenDto {
  symbol: 'USDT' | 'USDC';
  address: string;
  decimals: number;
}

export interface ChainConfigDto {
  chainId: string;
  chainIdDecimal: number;
  chainName: string;
  shortName: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  rpcUrls: string[];
  explorerUrl: string;
  minConfirmations: number;
  tokens: { USDC: TestnetTokenDto; USDT: TestnetTokenDto };
}

export interface PricingDto {
  version: number;
  effectiveFrom: number;
  currencyOptions: Array<'USDT' | 'USDC'>;
  fiatCardSupported: boolean;
  freeMonthlyFast: number;
  nextUtcResetAt: number;
  tierCredits: { fast: number; standard: number; high: number };
  tierEstSec: { fast: number; standard: number; high: number };
  plans: PricingPlanDto[];
  singlePay: {
    standard: { priceMicro: number; priceFormatted: string };
    high: { priceMicro: number; priceFormatted: string };
  };
  topupPacks: TopupPackDto[];
  capacity: {
    cap30dCredits: number;
    remainingSellableCredits: number;
    ultraActiveLimit: number;
    ultraSlotsRemaining: number;
    queueDepth: number;
    maxQueueDepth: number;
  };
  paymentStatus: {
    mode: string;
    livePaymentsEnabled: boolean;
    chains: ChainConfigDto[];
  };
  territoryRestricted: boolean;
  territoryReason?: string;
}

export interface PaymentOrderDto {
  id: string;
  orderType: 'membership' | 'topup';
  planCode: string;
  pricingVersion: number;
  creditsToGrant: number;
  topupMicroToGrant: number;
  topupFormatted: string;
  tokenSymbol: 'USDT' | 'USDC';
  tokenContract: string;
  tokenDecimals: number;
  amountMicro: number;
  amountFormatted: string;
  amountTokenUnits: string;
  chainId: string;
  chainName?: string;
  explorerUrl?: string | null;
  walletAddress: string | null;
  txHash: string | null;
  blockNumber: number | null;
  confirmations: number;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  isTestnet: boolean;
  createdAt: number;
  expiresAt: number;
  verifiedAt: number | null;
  fulfilledAt: number | null;
}

export interface ShowcaseTierMeta {
  thumbUrl: string;
  glbUrl: string;
  bytes: number;
  elapsedSec: number;
  triangles: number;
  vertices: number;
  textureRes: string;
}

export interface ShowcaseCaseDto {
  slug: string;
  category: string;
  titleEn: string;
  titleZh: string;
  seed: number;
  refThumbUrl: string;
  refFullUrl: string;
  tiers: {
    fast: ShowcaseTierMeta;
    standard: ShowcaseTierMeta;
    high: ShowcaseTierMeta;
  };
}

export interface ShowcaseCatalogDto {
  version: number;
  generatedAt: string;
  cases: ShowcaseCaseDto[];
}

export interface WorkerGpuStats {
  name?: string;
  memUsedMiB?: number;
  memFreeMiB?: number;
  utilPct?: number;
  tempC?: number;
}

export interface AdminMetricsDto {
  generatedAt: number;
  serviceStatus: 'available' | 'busy' | 'maintenance';
  intakeEnabled: boolean;
  publicRegistrationEnabled: boolean;
  googleOAuthConfigured: boolean;
  paymentsEnabled: boolean;
  mainnetPaymentsEnabled?: boolean;
  paymentMode?: string;
  paymentConfig?: {
    recipientAddress: string;
    chains: Array<{
      chainId: string;
      chainName: string;
      shortName: string;
      minConfirmations: number;
      explorerUrl: string;
      tokens: { USDC: TestnetTokenDto; USDT: TestnetTokenDto };
    }>;
  };
  pricingVersion?: number;
  pricingConfig?: {
    currencyOptions: Array<'USDT' | 'USDC'>;
    freeMonthlyFast: number;
    tierCredits: { fast: number; standard: number; high: number };
    plans: Record<'plus' | 'pro' | 'ultra', { nameEn: string; nameZh: string; priceMicro: number; durationDays: number; credits: number; limited: boolean }>;
    singlePayMicro: { standard: number; high: number };
    topupPacks: Array<{ id: string; labelEn: string; labelZh: string; priceMicro: number; creditMicro: number }>;
  };
  pricingHistory?: Array<{
    version: number;
    effectiveFrom: number;
    createdBy: string;
    note: string | null;
  }>;
  capacity?: {
    paidCredits30dCap: number;
    ultraActiveLimit: number;
    reservedFreeRetryMonthly: number;
    dailyJobLimit: number;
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
  };
  membershipsSummary?: Record<string, number>;
  paymentOrders?: Array<{
    id: string;
    userId: string;
    orderType: string;
    planCode: string;
    pricingVersion: number;
    creditsToGrant: number;
    topupFormatted: string;
    tokenSymbol: string;
    amountFormatted: string;
    chainId: string;
    txHash: string | null;
    confirmations: number;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
    isTestnet: boolean;
    createdAt: number;
    fulfilledAt: number | null;
  }>;
  paymentAnomalies?: Array<{
    id: string;
    orderId: string | null;
    userId: string | null;
    chainId: string | null;
    txHash: string | null;
    anomalyType: string;
    expectedJson: string | null;
    actualJson: string | null;
    status: string;
    resolutionNote: string | null;
    resolvedAt: number | null;
    createdAt: number;
  }>;
  adsConfig?: { enabled: boolean; provider: string; slots: unknown[] };
  workerDesiredState: 'running' | 'stopped';
  freeQuotaDefault: number;
  maxQueueDepth: number;
  dailyJobLimit: number;
  jobsToday: number;
  jobsReal: number;
  jobsInternal: number;
  jobsByTier: Record<string, number>;
  gpuConcurrency: number;
  queueDepth: number;
  policyRegion: string;
  territoryRestrictedPolicy: string;
  rateLimitEvents24h: number;
  qualityPresets: Record<'fast' | 'standard' | 'high', QualityPresetAdminDto>;
  counts: Record<string, number>;
  successRate: number;
  failureReasons: Record<string, number>;
  latency: { avgSec: number; p50Sec: number; p95Sec: number };
  visitors: {
    uniqueRealVisitors: number;
    internalVisitors: number;
    last24hVisitors: number;
    last7dVisitors: number;
    totalPageViews: number;
    internalPageViews?: number;
    desktopVisitors: number;
    mobileVisitors: number;
    otherDeviceVisitors?: number;
  };
  userStats: {
    totalUsers: number;
    realUsers: number;
    internalUsers: number;
    bannedUsers: number;
    active24h: number;
    active7d: number;
  };
  users: UserDto[];
  downloads: {
    generatedFullDownloads: number;
    uniqueJobsDownloaded: number;
    internalFullDownloads?: number;
    sampleDownloads: number;
  };
  moderation: { allow: number; reject: number; error: number; byCategory: Record<string, number> };
  reports: Array<{
    id: string;
    jobId: string | null;
    reportType: string;
    description: string;
    contact: string | null;
    status: string;
    resolutionNote: string | null;
    resolvedAt: number | null;
    createdAt: number;
  }>;
  workers: Array<{
    id: string;
    modelAdapter: string;
    status: string;
    online: boolean;
    lastHeartbeatAt: number;
    supervisorOnline: boolean;
    supervisorHeartbeatAt: number;
    supervisorState: string;
    workerPid: number | null;
    lastError: string | null;
    jobsCompleted: number;
    jobsFailed: number;
    gpuStats?: WorkerGpuStats | null;
  }>;
  recentJobs: Array<{
    id: string;
    userId: string | null;
    userDisplayName?: string | null;
    userEmail?: string | null;
    isInternal: boolean;
    status: string;
    qualityTier: string;
    entitlement: string;
    modelAdapter: string | null;
    errorCode: string | null;
    previewSize: number | null;
    fullSize: number | null;
    removed: boolean;
    durationSec: number | null;
    createdAt: number;
  }>;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string; status?: number };
    err.code = data.code;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  getHealth: () => reqJson<HealthDto>('/api/health'),
  getPricing: () => reqJson<PricingDto>('/api/pricing'),
  getShowcaseCatalog: () => reqJson<ShowcaseCatalogDto>('/samples/showcase/catalog.json?v=20', { cache: 'no-cache' }),
  getMe: () => reqJson<AuthMeDto>('/api/auth/me'),
  logout: () => reqJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  trackVisit: (device: 'mobile' | 'desktop') =>
    reqJson<{ ok: boolean }>('/api/analytics/visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device }),
    }),
  trackSampleDownload: () => reqJson<{ ok: boolean }>('/api/analytics/sample-download', { method: 'POST' }),
  createJob: async (
    file: File,
    removeBg: boolean,
    idempotencyKey: string,
    qualityTier: 'fast' | 'standard' | 'high' = 'fast',
  ) => {
    const fd = new FormData();
    fd.append('image', file);
    fd.append('removeBg', String(removeBg));
    fd.append('qualityTier', qualityTier);
    return reqJson<{
      deduplicated: boolean;
      workerOnline?: boolean;
      job: JobDto;
      user: UserDto;
    }>('/api/jobs', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: fd,
    });
  },
  getJob: (jobId: string) => reqJson<{ workerOnline: boolean; job: JobDto }>(`/api/jobs/${jobId}`),
  listJobs: () => reqJson<{ jobs: JobDto[] }>('/api/jobs'),
  cancelJob: (jobId: string) =>
    reqJson<{ cancelled: boolean; refunded: boolean; job: JobDto; user: UserDto }>(`/api/jobs/${jobId}/cancel`, {
      method: 'POST',
    }),
  requestDownloadToken: (jobId: string) =>
    reqJson<{ token: string; url: string; expiresAt: number; ttlSeconds: number }>(
      `/api/jobs/${jobId}/download-token`,
      { method: 'POST' },
    ),
  getPaymentOrders: () => reqJson<{ orders: PaymentOrderDto[] }>('/api/payments/orders'),
  createPaymentOrder: (
    payload: { itemCode: string; tokenSymbol: 'USDT' | 'USDC'; chainId: string; walletAddress?: string },
    idempotencyKey: string,
  ) =>
    reqJson<{
      deduplicated: boolean;
      order: PaymentOrderDto;
      txRequest: { to: string; data: string; value: string; chainId: string };
    }>('/api/payments/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    }),
  verifyPaymentOrder: (orderId: string, payload: { txHash: string; walletAddress?: string }) =>
    reqJson<{ ok: boolean; pending?: boolean; code?: string; message?: string; order: PaymentOrderDto; user?: UserDto }>(
      `/api/payments/orders/${orderId}/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  submitReport: (payload: {
    reportType: 'copyright' | 'illegal_content' | 'privacy' | 'other';
    description: string;
    contact?: string;
    jobId?: string;
  }) =>
    reqJson<{ ok: boolean; reportId: string; status: string }>('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  adminLogin: (token: string) =>
    reqJson<{ ok: boolean }>('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  adminLogout: () => reqJson<{ ok: boolean }>('/api/admin/logout', { method: 'POST' }),
  getAdminMetrics: () => reqJson<AdminMetricsDto>('/api/admin/metrics'),
  updateAdminSettings: (payload: {
    intakeEnabled?: boolean;
    publicRegistrationEnabled?: boolean;
    freeQuotaDefault?: number;
    maxQueueDepth?: number;
    dailyJobLimit?: number;
    qualityPresets?: Partial<Record<'fast' | 'standard' | 'high', Partial<QualityPresetAdminDto>>>;
  }) =>
    reqJson<{ ok: boolean; intakeEnabled: boolean }>('/api/admin/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateAdminPricing: (payload: { config: NonNullable<AdminMetricsDto['pricingConfig']>; note: string }) =>
    reqJson<{ ok: boolean }>('/api/admin/pricing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateAdminCapacity: (payload: { paidCredits30dCap?: number; ultraActiveLimit?: number; reservedFreeRetryMonthly?: number }) =>
    reqJson<{ ok: boolean }>('/api/admin/capacity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateAdminPaymentConfig: (payload: { paymentMode?: 'mainnet_live' | 'paused'; recipientAddress?: string }) =>
    reqJson<{ ok: boolean }>('/api/admin/payments/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  resolvePaymentAnomaly: (anomalyId: string, payload: { status: string; resolutionNote: string }) =>
    reqJson<{ ok: boolean }>(`/api/admin/payments/anomalies/${anomalyId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateAdminAds: (payload: { enabled: boolean; provider: string; slots: unknown[] }) =>
    reqJson<{ ok: boolean }>('/api/admin/ads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  controlWorker: (action: 'start' | 'stop') =>
    reqJson<{ ok: boolean; workerDesiredState: 'running' | 'stopped' }>('/api/admin/worker-control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }),
  updateUser: (
    userId: string,
    payload: { freeLimit?: number; freeRemaining?: number; isInternal?: boolean; isBanned?: boolean },
  ) =>
    reqJson<{ ok: boolean; user: UserDto }>(`/api/admin/users/${userId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateJob: (jobId: string, payload: { isInternal: boolean }) =>
    reqJson<{ ok: boolean; jobId: string; isInternal: boolean }>(`/api/admin/jobs/${jobId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateReport: (
    reportId: string,
    payload: { status: 'open' | 'investigating' | 'resolved' | 'dismissed'; resolutionNote?: string; purgeJobAssets?: boolean },
  ) =>
    reqJson<{ ok: boolean; reportId: string; status: string; purged: boolean }>(`/api/admin/reports/${reportId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
};

export function formatBytes(bytes?: number | null): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
