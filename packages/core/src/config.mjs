import path from 'node:path';
import fs from 'node:fs';

/**
 * Lightweight .env loader (no external dotenv dependency needed).
 */
export function loadEnvFile(envPath = path.resolve(process.cwd(), '.env')) {
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

export const ALLOWED_TESTNETS = Object.freeze({
  '0xaa36a7': {
    chainId: '0xaa36a7',
    decimalId: 11155111,
    name: 'Ethereum Sepolia',
    currencySymbol: 'SepoliaETH',
    explorerTxBase: 'https://sepolia.etherscan.io/tx/',
  },
  '0x14a34': {
    chainId: '0x14a34',
    decimalId: 84532,
    name: 'Base Sepolia',
    currencySymbol: 'ETH',
    explorerTxBase: 'https://sepolia.basescan.org/tx/',
  },
  '0x13882': {
    chainId: '0x13882',
    decimalId: 80002,
    name: 'Polygon Amoy',
    currencySymbol: 'POL',
    explorerTxBase: 'https://amoy.polygonscan.com/tx/',
  },
  '0x7a69': {
    chainId: '0x7a69',
    decimalId: 31337,
    name: 'Local Testnet (Hardhat/Anvil)',
    currencySymbol: 'ETH',
    explorerTxBase: '',
  },
});

export const FORBIDDEN_MAINNET_IDS = new Set([
  '0x1',
  '1',
  '0x89',
  '137',
  '0x2105',
  '8453',
  '0xa4b1',
  '42161',
  '0x38',
  '56',
  '0xa',
  '10',
]);

function ethToWeiHex(ethString) {
  const [whole, frac = ''] = String(ethString).split('.');
  const padded = (frac + '000000000000000000').slice(0, 18);
  const wei = BigInt(whole || '0') * 1000000000000000000n + BigInt(padded);
  return '0x' + wei.toString(16);
}

export function getConfig(overrides = {}) {
  const env = process.env;
  const singleUnlockUsd = overrides.singleUnlockUsd ?? env.SINGLE_UNLOCK_USD ?? '1.99';
  const creditPack5Usd = overrides.creditPack5Usd ?? env.CREDIT_PACK_5_USD ?? '6.99';
  const singleUnlockTestEth = overrides.singleUnlockTestEth ?? env.SINGLE_UNLOCK_TEST_ETH ?? '0.001';
  const creditPack5TestEth = overrides.creditPack5TestEth ?? env.CREDIT_PACK_5_TEST_ETH ?? '0.003';
  const paymentMode = overrides.paymentMode ?? env.PAYMENT_MODE ?? 'testnet_sim';
  const testnetSinkAddress =
    overrides.testnetSinkAddress ?? env.TESTNET_SINK_ADDRESS ?? '0x000000000000000000000000000000000000dEaD';

  const skus = {
    single_unlock: {
      id: 'single_unlock',
      labelEn: 'Single Full PBR GLB Unlock',
      labelZh: '单个完整 PBR GLB 解锁',
      descriptionEn: 'Unlock and download the full-resolution textured PBR GLB for one generated asset.',
      descriptionZh: '解锁并下载当前生成资产的完整分辨率 PBR 贴图 GLB 文件。',
      priceUsd: singleUnlockUsd,
      priceTestEth: singleUnlockTestEth,
      amountWeiHex: ethToWeiHex(singleUnlockTestEth),
      credits: 0,
    },
    credit_pack_5: {
      id: 'credit_pack_5',
      labelEn: '5 Full Generation Credits',
      labelZh: '5 次完整生成额度包',
      descriptionEn: 'Includes 5 full PBR GLB generations and downloads. Failed jobs are never charged.',
      descriptionZh: '包含 5 次完整 PBR GLB 生成与下载权限，失败任务绝不扣费。',
      priceUsd: creditPack5Usd,
      priceTestEth: creditPack5TestEth,
      amountWeiHex: ethToWeiHex(creditPack5TestEth),
      credits: 5,
    },
  };

  return {
    host: overrides.host ?? env.HOST ?? '127.0.0.1',
    port: Number(overrides.port ?? env.PORT ?? 8788),
    dataDir: path.resolve(overrides.dataDir ?? env.DATA_DIR ?? './data'),
    storageDir: path.resolve(overrides.storageDir ?? env.STORAGE_DIR ?? './storage'),
    webDistDir: path.resolve(overrides.webDistDir ?? env.WEB_DIST_DIR ?? './apps/web/dist'),

    // Server-side secrets (never serialized to client responses)
    sessionSecret: overrides.sessionSecret ?? env.SESSION_SECRET ?? 'dev-session-secret-change-in-production-32chars',
    downloadTokenSecret:
      overrides.downloadTokenSecret ?? env.DOWNLOAD_TOKEN_SECRET ?? 'dev-download-secret-change-in-production-32chars',
    workerSecret: overrides.workerSecret ?? env.WORKER_SECRET ?? 'dev-worker-secret-change-in-production-32chars',
    adminToken: overrides.adminToken ?? env.ADMIN_TOKEN ?? 'dev-admin-token-change-in-production',
    previewAccessCode: overrides.previewAccessCode ?? env.PREVIEW_ACCESS_CODE ?? '',

    // Safety moderation & testing window control
    policyRegion: overrides.policyRegion ?? env.POLICY_REGION ?? 'sg_strict',
    moderationUrl: overrides.moderationUrl ?? env.MODERATION_URL ?? '',
    moderationSecret: overrides.moderationSecret ?? env.MODERATION_SECRET ?? '',
    moderationRequired:
      overrides.moderationRequired ??
      (env.MODERATION_REQUIRED ? env.MODERATION_REQUIRED !== 'false' : Boolean(overrides.moderationUrl ?? env.MODERATION_URL)),
    defaultIntakeEnabled:
      overrides.defaultIntakeEnabled ??
      (env.DEFAULT_INTAKE_ENABLED ? env.DEFAULT_INTAKE_ENABLED === 'true' : true),

    // Quotas & resource protection
    freeQuotaInitial: Number(overrides.freeQuotaInitial ?? env.FREE_QUOTA_INITIAL ?? 3),
    maxUploadBytes: Number(overrides.maxUploadBytes ?? env.MAX_UPLOAD_BYTES ?? 10 * 1024 * 1024),
    maxImageDim: Number(overrides.maxImageDim ?? env.MAX_IMAGE_DIM ?? 4096),
    maxImagePixels: Number(overrides.maxImagePixels ?? env.MAX_IMAGE_PIXELS ?? 16_777_216),
    maxQueueDepth: Number(overrides.maxQueueDepth ?? env.MAX_QUEUE_DEPTH ?? 10),
    jobTimeoutSeconds: Number(overrides.jobTimeoutSeconds ?? env.JOB_TIMEOUT_SECONDS ?? 420),
    jobTtlHours: Number(overrides.jobTtlHours ?? env.JOB_TTL_HOURS ?? 24),
    downloadTokenTtlSeconds: Number(overrides.downloadTokenTtlSeconds ?? env.DOWNLOAD_TOKEN_TTL_SECONDS ?? 120),
    rateLimitJobsPerHour: Number(overrides.rateLimitJobsPerHour ?? env.RATE_LIMIT_JOBS_PER_HOUR ?? 20),
    rateLimitPreviewOnlyPerHour: Number(
      overrides.rateLimitPreviewOnlyPerHour ?? env.RATE_LIMIT_PREVIEW_ONLY_PER_HOUR ?? 5,
    ),
    workerOnlineWindowMs: Number(overrides.workerOnlineWindowMs ?? env.WORKER_ONLINE_WINDOW_MS ?? 25000),
    dedupeWindowMs: Number(overrides.dedupeWindowMs ?? env.DEDUPE_WINDOW_MS ?? 60000),

    // Payments (testnet-only in MVP)
    paymentMode,
    testnetSinkAddress,
    sepoliaRpcUrl: overrides.sepoliaRpcUrl ?? env.SEPOLIA_RPC_URL ?? 'https://rpc.sepolia.org',
    allowedTestnets: Object.values(ALLOWED_TESTNETS),
    skus,
  };
}

export function getPublicPricingConfig(config) {
  return {
    paymentMode: config.paymentMode,
    livePaymentsEnabled: false,
    testnetOnly: true,
    testnetSinkAddress: config.testnetSinkAddress,
    allowedTestnets: config.allowedTestnets,
    freeQuotaInitial: config.freeQuotaInitial,
    maxUploadBytes: config.maxUploadBytes,
    maxImageDim: config.maxImageDim,
    maxQueueDepth: config.maxQueueDepth,
    policyRegion: config.policyRegion,
    stage1NoHumanPhotos: true,
    skus: config.skus,
  };
}
