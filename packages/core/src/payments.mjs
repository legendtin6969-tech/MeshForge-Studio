import { ALLOWED_TESTNETS, FORBIDDEN_MAINNET_IDS } from './config.mjs';

/**
 * Normalizes a chain ID (number, decimal string, or hex string) to lowercase 0x-hex.
 */
export function normalizeChainId(chainId) {
  if (chainId === undefined || chainId === null || chainId === '') return '';
  const s = String(chainId).trim().toLowerCase();
  if (s.startsWith('0x')) return s;
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) {
    return '0x' + Math.trunc(n).toString(16);
  }
  return s;
}

export function validateTestnetChainId(rawChainId) {
  const normalized = normalizeChainId(rawChainId || '0xaa36a7');
  if (FORBIDDEN_MAINNET_IDS.has(normalized) || FORBIDDEN_MAINNET_IDS.has(String(rawChainId))) {
    return {
      ok: false,
      code: 'MAINNET_FORBIDDEN',
      error:
        'Production mainnets are strictly blocked in this MVP test environment. Switch MetaMask to Sepolia, Base Sepolia, Polygon Amoy, or a local testnet.',
    };
  }
  const chain = ALLOWED_TESTNETS[normalized];
  if (!chain) {
    return {
      ok: false,
      code: 'UNSUPPORTED_CHAIN',
      error: `Unsupported chain ID (${rawChainId}). Allowed testnets: ${Object.values(ALLOWED_TESTNETS)
        .map((c) => `${c.name} (${c.chainId})`)
        .join(', ')}.`,
    };
  }
  return { ok: true, chain };
}

/**
 * Pluggable payment provider base class.
 * Replace with a licensed Merchant-of-Record / fiat provider once entity, tax, and compliance are cleared.
 */
export class PaymentProvider {
  constructor(config) {
    this.config = config;
    this.name = 'base';
  }
  createIntentParams() {
    throw new Error('Not implemented');
  }
  async verifyTransaction() {
    throw new Error('Not implemented');
  }
}

export class TestnetMetaMaskProvider extends PaymentProvider {
  constructor(config) {
    super(config);
    this.name = config.paymentMode === 'testnet_rpc' ? 'metamask_testnet_rpc' : 'metamask_testnet_sim';
  }

  createIntentParams({ sku, chainId }) {
    const skuCfg = this.config.skus[sku];
    if (!skuCfg) {
      const err = new Error(`Unknown SKU: ${sku}`);
      err.code = 'INVALID_SKU';
      err.status = 400;
      throw err;
    }
    const chainCheck = validateTestnetChainId(chainId || '0xaa36a7');
    if (!chainCheck.ok) {
      const err = new Error(chainCheck.error);
      err.code = chainCheck.code;
      err.status = 400;
      throw err;
    }
    return {
      sku: skuCfg.id,
      amountUsd: skuCfg.priceUsd,
      amountTestEth: skuCfg.priceTestEth,
      amountWeiHex: skuCfg.amountWeiHex,
      chainId: chainCheck.chain.chainId,
      chainName: chainCheck.chain.name,
      toAddress: this.config.testnetSinkAddress,
      provider: this.name,
      creditsToGrant: skuCfg.credits,
    };
  }

  async verifyTransaction({ intent, txHash, walletAddress, chainId, simulated = false }) {
    const chainCheck = validateTestnetChainId(chainId || intent.chain_id);
    if (!chainCheck.ok) {
      return { ok: false, code: chainCheck.code, error: chainCheck.error };
    }
    if (!txHash || typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return {
        ok: false,
        code: 'INVALID_TX_HASH',
        error: 'Transaction hash must be a valid 32-byte hex string (0x...).',
      };
    }
    if (walletAddress && !/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) {
      return {
        ok: false,
        code: 'INVALID_WALLET_ADDRESS',
        error: 'Wallet address must be a valid 20-byte hex address (0x...).',
      };
    }

    // In strict testnet_rpc mode, refuse simulated proofs and query Sepolia JSON-RPC.
    if (this.config.paymentMode === 'testnet_rpc') {
      if (simulated) {
        return {
          ok: false,
          code: 'SIMULATION_DISABLED',
          error: 'Simulated payments are disabled when PAYMENT_MODE=testnet_rpc.',
        };
      }
      try {
        const res = await fetch(this.config.sepoliaRpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'eth_getTransactionReceipt',
            params: [txHash],
          }),
        });
        const data = await res.json();
        const receipt = data?.result;
        if (!receipt) {
          return { ok: false, code: 'TX_PENDING', error: 'Transaction receipt not yet confirmed on testnet.' };
        }
        if (receipt.status !== '0x1') {
          return { ok: false, code: 'TX_REVERTED', error: 'Testnet transaction reverted on-chain.' };
        }
        if (receipt.to && receipt.to.toLowerCase() !== intent.to_address.toLowerCase()) {
          return { ok: false, code: 'TX_WRONG_RECIPIENT', error: 'Transaction recipient does not match intent.' };
        }
        return { ok: true, mode: 'testnet_rpc', chainId: chainCheck.chain.chainId, txHash };
      } catch (e) {
        return { ok: false, code: 'RPC_ERROR', error: `Failed to verify testnet receipt: ${e.message}` };
      }
    }

    // Default testnet_sim mode: accepts both real testnet MetaMask hashes and built-in simulator hashes
    return {
      ok: true,
      mode: simulated ? 'simulated_testnet' : 'metamask_testnet_unverified_sim',
      chainId: chainCheck.chain.chainId,
      txHash,
    };
  }
}

export class DisabledLiveProvider extends PaymentProvider {
  constructor(config) {
    super(config);
    this.name = 'disabled_live';
  }
  createIntentParams() {
    const err = new Error(
      'Live commercial payments are disabled pending business entity registration, tax compliance, and payment processor approval.',
    );
    err.code = 'LIVE_PAYMENTS_DISABLED';
    err.status = 503;
    throw err;
  }
  async verifyTransaction() {
    return {
      ok: false,
      code: 'LIVE_PAYMENTS_DISABLED',
      error: 'Live payments are not enabled in this preview build.',
    };
  }
}

export function createPaymentProvider(config) {
  if (config.paymentMode === 'disabled_live') {
    return new DisabledLiveProvider(config);
  }
  return new TestnetMetaMaskProvider(config);
}
