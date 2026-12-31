/**
 * MeshForge Studio V5 — Production 4-Chain EVM Payment Verification Module.
 *
 * Supported Mainnet Chains (owner-approved):
 *   - Arbitrum One (0xa4b1 / 42161): Native USDC (6 dec), Native USDT (6 dec)
 *   - Polygon PoS  (0x89 / 137):     Native USDC (6 dec), Native USDT (6 dec)
 *   - Base         (0x2105 / 8453):  Native USDC (6 dec), Bridged USDT (6 dec)
 *   - BNB Chain    (0x38 / 56):      Binance-Peg USDC (18 dec), Binance-Peg USDT (18 dec)
 *
 * Security invariants:
 * - Wallet is ONLY for payment — Google OAuth remains the sole login method.
 * - Strict chain ID & official token contract whitelist (rejects unlisted chains & testnets).
 * - Rejects zero/burn receiving addresses on both order creation and admin updates.
 * - Exact ERC-20 transfer(address,uint256) calldata only — NEVER unlimited approve().
 * - Server-side JSON-RPC verification with fallback endpoints checks receipt status,
 *   required confirmations, token contract, recipient, exact BigInt amount (6 or 18 dec),
 *   sender wallet, and unique (chain_id, tx_hash) replay protection.
 * - Every mismatch / revert / replay / expired payment is recorded in payment_anomalies
 *   and NEVER grants credits.
 */

import type { TokenSymbol } from './pricing.ts';

// keccak256("Transfer(address,address,uint256)")
export const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// transfer(address,uint256) selector
const ERC20_TRANSFER_SELECTOR = '0xa9059cbb';

export const FORBIDDEN_BURN_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);

export interface TokenConfig {
  symbol: TokenSymbol;
  address: string;
  decimals: number;
}

export interface ChainPaymentConfig {
  chainId: string;
  chainIdDecimal: number;
  chainName: string;
  shortName: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  rpcUrls: string[];
  explorerUrl: string;
  minConfirmations: number;
  tokens: Record<TokenSymbol, TokenConfig>;
}

export interface PaymentNetworksConfig {
  recipientAddress: string;
  orderTtlMinutes: number;
  chains: Record<string, ChainPaymentConfig>;
}

export const DEFAULT_PAYMENT_NETWORKS_CONFIG: PaymentNetworksConfig = {
  // Public template ships WITHOUT an owner wallet: configure the receiving
  // address at runtime via `POST /api/admin/payments/config` (persisted to D1).
  // Orders return `503 UNSAFE_RECIPIENT` until a valid address is set.
  recipientAddress: '',
  orderTtlMinutes: 30,
  chains: {
    '0xa4b1': {
      chainId: '0xa4b1',
      chainIdDecimal: 42161,
      chainName: 'Arbitrum One',
      shortName: 'Arbitrum',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'],
      explorerUrl: 'https://arbiscan.io',
      minConfirmations: 2,
      tokens: {
        USDC: { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
        USDT: { symbol: 'USDT', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
      },
    },
    '0x89': {
      chainId: '0x89',
      chainIdDecimal: 137,
      chainName: 'Polygon PoS',
      shortName: 'Polygon',
      nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
      rpcUrls: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon-rpc.com'],
      explorerUrl: 'https://polygonscan.com',
      minConfirmations: 5,
      tokens: {
        USDC: { symbol: 'USDC', address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6 },
        USDT: { symbol: 'USDT', address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', decimals: 6 },
      },
    },
    '0x2105': {
      chainId: '0x2105',
      chainIdDecimal: 8453,
      chainName: 'Base',
      shortName: 'Base',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
      explorerUrl: 'https://basescan.org',
      minConfirmations: 2,
      tokens: {
        USDC: { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
        USDT: { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
      },
    },
    '0x38': {
      chainId: '0x38',
      chainIdDecimal: 56,
      chainName: 'BNB Smart Chain',
      shortName: 'BSC',
      nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
      rpcUrls: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.binance.org'],
      explorerUrl: 'https://bscscan.com',
      minConfirmations: 3,
      tokens: {
        USDC: { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fe1ad97B32Cd580d', decimals: 18 },
        USDT: { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
      },
    },
  },
};

export function normalizeChainId(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  const s = String(raw).trim().toLowerCase();
  if (s.startsWith('0x')) {
    const stripped = s.slice(2).replace(/^0+/, '');
    return '0x' + (stripped || '0');
  }
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) {
    return '0x' + Math.trunc(n).toString(16);
  }
  return s;
}

export function isValidEthAddress(addr: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(addr);
}

export function isSafeRecipientAddress(addr: string): boolean {
  if (!isValidEthAddress(addr)) return false;
  return !FORBIDDEN_BURN_ADDRESSES.has(addr.trim().toLowerCase());
}

export function isValidTxHash(hash: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(hash);
}

export function microToTokenUnits(amountMicro: number, decimals: number): bigint {
  const base = BigInt(Math.round(amountMicro));
  if (decimals === 6) return base;
  if (decimals > 6) return base * 10n ** BigInt(decimals - 6);
  return base / 10n ** BigInt(6 - decimals);
}

export function encodeErc20Transfer(recipient: string, amountUnits: bigint): string {
  const addrHex = recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const amtHex = amountUnits.toString(16).padStart(64, '0');
  return `${ERC20_TRANSFER_SELECTOR}${addrHex}${amtHex}`;
}

function topicToAddress(topic: string): string {
  return '0x' + topic.toLowerCase().replace(/^0x/, '').slice(-40);
}

export async function getPaymentNetworksConfig(
  DB: D1Database,
  rpcOverrideUrl?: string,
  preloadedRaw?: string | null,
): Promise<PaymentNetworksConfig> {
  let rawValue = preloadedRaw;
  if (rawValue === undefined) {
    const row = await DB.prepare(
      "SELECT value FROM app_settings WHERE key = 'payment_networks_config_json'",
    ).first<{ value: string }>();
    rawValue = row?.value ?? null;
  }

  let parsed: Partial<PaymentNetworksConfig> = {};
  if (rawValue) {
    try {
      parsed = JSON.parse(rawValue) as Partial<PaymentNetworksConfig>;
    } catch {
      parsed = {};
    }
  }

  const chains: Record<string, ChainPaymentConfig> = {};
  const srcChains = parsed.chains && typeof parsed.chains === 'object'
    ? parsed.chains
    : DEFAULT_PAYMENT_NETWORKS_CONFIG.chains;

  for (const [k, def] of Object.entries(DEFAULT_PAYMENT_NETWORKS_CONFIG.chains)) {
    const ov = srcChains[k];
    const normalizedId = normalizeChainId(ov?.chainId || def.chainId);
    chains[normalizedId] = {
      ...def,
      ...(ov || {}),
      chainId: normalizedId,
      rpcUrls: rpcOverrideUrl?.trim()
        ? [rpcOverrideUrl.trim()]
        : Array.isArray(ov?.rpcUrls) && ov.rpcUrls.length > 0
          ? ov.rpcUrls
          : def.rpcUrls,
      tokens: {
        USDC: { ...def.tokens.USDC, ...(ov?.tokens?.USDC || {}) },
        USDT: { ...def.tokens.USDT, ...(ov?.tokens?.USDT || {}) },
      },
    };
  }

  return {
    recipientAddress: isSafeRecipientAddress(String(parsed.recipientAddress || ''))
      ? String(parsed.recipientAddress).trim()
      : DEFAULT_PAYMENT_NETWORKS_CONFIG.recipientAddress,
    orderTtlMinutes: Math.max(5, Math.min(120, Math.floor(Number(parsed.orderTtlMinutes || DEFAULT_PAYMENT_NETWORKS_CONFIG.orderTtlMinutes)))),
    chains,
  };
}

export async function logPaymentAnomaly(
  DB: D1Database,
  data: {
    orderId?: string | null;
    userId?: string | null;
    chainId?: string | null;
    txHash?: string | null;
    anomalyType: string;
    expected?: unknown;
    actual?: unknown;
  },
) {
  const id = `pan_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await DB.prepare(
    `INSERT INTO payment_anomalies (id, order_id, user_id, chain_id, tx_hash, anomaly_type, expected_json, actual_json, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
  ).bind(
    id,
    data.orderId || null,
    data.userId || null,
    data.chainId || null,
    data.txHash || null,
    data.anomalyType.slice(0, 64),
    data.expected ? JSON.stringify(data.expected) : null,
    data.actual ? JSON.stringify(data.actual) : null,
    Date.now(),
  ).run().catch(() => {});
  return id;
}

async function rpcCallWithFallback<T>(rpcUrls: string[], method: string, params: unknown[]): Promise<T> {
  let lastErr: unknown = new Error('No RPC URLs configured');
  for (const rpcUrl of rpcUrls) {
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const payload = (await res.json()) as { result?: T; error?: { message?: string } };
      if (payload.error) throw new Error(payload.error.message || 'RPC error');
      return payload.result as T;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

interface TxReceipt {
  status?: string;
  blockNumber?: string;
  from?: string;
  to?: string;
  logs?: Array<{
    address?: string;
    topics?: string[];
    data?: string;
  }>;
}

interface TxDetail {
  from?: string;
  to?: string;
  chainId?: string;
}

export interface VerifyOnChainResult {
  outcome: 'verified' | 'confirming' | 'pending' | 'rejected';
  code: string;
  message: string;
  blockNumber?: number;
  confirmations?: number;
  fromAddress?: string;
  anomalyType?: string;
  actual?: Record<string, unknown>;
}

/**
 * Strictly verifies an ERC-20 Transfer on the order's whitelisted mainnet chain via JSON-RPC.
 * Supports both 6-decimal (Arbitrum/Polygon/Base) and 18-decimal (BSC) tokens using BigInt.
 */
export async function verifyErc20PaymentOnChain(
  rpcUrls: string[],
  order: {
    chain_id: string;
    token_contract: string;
    recipient_address: string;
    amount_token_units: string;
    wallet_address?: string | null;
  },
  txHash: string,
  minConfirmations: number,
  expectedChainId: string,
): Promise<VerifyOnChainResult> {
  const normalizedChain = normalizeChainId(expectedChainId);
  if (!isSafeRecipientAddress(order.recipient_address)) {
    return {
      outcome: 'rejected',
      code: 'UNSAFE_RECIPIENT',
      message: 'Order recipient address is invalid or unsafe.',
      anomalyType: 'unsafe_recipient',
    };
  }
  if (!isValidTxHash(txHash)) {
    return { outcome: 'rejected', code: 'INVALID_TX_HASH', message: 'Invalid transaction hash format.' };
  }

  let receipt: TxReceipt | null = null;
  let tx: TxDetail | null = null;
  let latestBlockHex: string | null = null;
  try {
    [receipt, tx, latestBlockHex] = await Promise.all([
      rpcCallWithFallback<TxReceipt | null>(rpcUrls, 'eth_getTransactionReceipt', [txHash]),
      rpcCallWithFallback<TxDetail | null>(rpcUrls, 'eth_getTransactionByHash', [txHash]),
      rpcCallWithFallback<string>(rpcUrls, 'eth_blockNumber', []),
    ]);
  } catch (err) {
    return {
      outcome: 'pending',
      code: 'RPC_UNAVAILABLE',
      message: `Unable to reach chain RPC: ${err instanceof Error ? err.message : 'network error'}`,
    };
  }

  if (!receipt || !receipt.blockNumber) {
    return { outcome: 'pending', code: 'TX_PENDING', message: 'Transaction not yet mined on-chain.' };
  }

  if (tx?.chainId && normalizeChainId(tx.chainId) !== normalizedChain) {
    return {
      outcome: 'rejected',
      code: 'WRONG_CHAIN',
      message: 'Transaction chain ID does not match order network.',
      anomalyType: 'wrong_chain',
      actual: { txChainId: tx.chainId },
    };
  }

  const txBlock = parseInt(receipt.blockNumber, 16);
  const latestBlock = parseInt(latestBlockHex || receipt.blockNumber, 16);
  const confirmations = Math.max(0, latestBlock - txBlock + 1);

  if (receipt.status !== '0x1') {
    return {
      outcome: 'rejected',
      code: 'TX_REVERTED',
      message: 'On-chain transaction reverted.',
      blockNumber: txBlock,
      confirmations,
      anomalyType: 'tx_reverted',
      actual: { status: receipt.status },
    };
  }

  const expectedToken = order.token_contract.toLowerCase();
  const expectedRecipient = order.recipient_address.toLowerCase();
  const expectedAmount = BigInt(order.amount_token_units);
  const expectedSender = order.wallet_address ? order.wallet_address.toLowerCase() : null;

  const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
  const transferLogs = logs.filter(
    (l) =>
      l.address &&
      Array.isArray(l.topics) &&
      l.topics.length >= 3 &&
      l.topics[0].toLowerCase() === ERC20_TRANSFER_TOPIC,
  );

  const tokenLogs = transferLogs.filter((l) => l.address!.toLowerCase() === expectedToken);
  if (tokenLogs.length === 0) {
    return {
      outcome: 'rejected',
      code: 'WRONG_TOKEN_CONTRACT',
      message: 'No whitelisted token Transfer event found in receipt.',
      blockNumber: txBlock,
      confirmations,
      anomalyType: 'wrong_token',
      actual: { tokenContractsSeen: transferLogs.map((l) => l.address) },
    };
  }

  const recipientLogs = tokenLogs.filter((l) => topicToAddress(l.topics![2]) === expectedRecipient);
  if (recipientLogs.length === 0) {
    return {
      outcome: 'rejected',
      code: 'WRONG_RECIPIENT',
      message: 'Token transfer recipient does not match receiving address.',
      blockNumber: txBlock,
      confirmations,
      anomalyType: 'wrong_recipient',
      actual: { recipientsSeen: tokenLogs.map((l) => topicToAddress(l.topics![2])) },
    };
  }

  let matchedLog: (typeof recipientLogs)[number] | null = null;
  const amountsSeen: string[] = [];
  for (const log of recipientLogs) {
    const val = log.data && log.data !== '0x' ? BigInt(log.data) : 0n;
    amountsSeen.push(val.toString());
    if (val === expectedAmount) {
      matchedLog = log;
      break;
    }
  }
  if (!matchedLog) {
    return {
      outcome: 'rejected',
      code: 'WRONG_AMOUNT',
      message: 'Token transfer amount does not match exact order amount.',
      blockNumber: txBlock,
      confirmations,
      anomalyType: 'wrong_amount',
      actual: { amountsSeen, expectedAmount: expectedAmount.toString() },
    };
  }

  const fromAddr = topicToAddress(matchedLog.topics![1]);
  if (expectedSender && fromAddr !== expectedSender && receipt.from?.toLowerCase() !== expectedSender) {
    return {
      outcome: 'rejected',
      code: 'SENDER_MISMATCH',
      message: 'Transaction sender does not match the bound wallet address.',
      blockNumber: txBlock,
      confirmations,
      fromAddress: fromAddr,
      anomalyType: 'sender_mismatch',
      actual: { fromAddr, receiptFrom: receipt.from },
    };
  }

  if (confirmations < Math.max(1, minConfirmations)) {
    return {
      outcome: 'confirming',
      code: 'TX_CONFIRMING',
      message: `Waiting for confirmations (${confirmations}/${Math.max(1, minConfirmations)}).`,
      blockNumber: txBlock,
      confirmations,
      fromAddress: fromAddr,
    };
  }

  return {
    outcome: 'verified',
    code: 'VERIFIED',
    message: 'On-chain ERC-20 payment verified.',
    blockNumber: txBlock,
    confirmations,
    fromAddress: fromAddr,
  };
}
