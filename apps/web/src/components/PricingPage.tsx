import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Wallet,
} from 'lucide-react';
import type { Lang } from '../i18n';
import { V5_I18N } from '../i18n-v5';
import {
  api,
  type ChainConfigDto,
  type PaymentOrderDto,
  type PricingDto,
  type UserDto,
} from '../api';

declare global {
  interface Window {
    ethereum?: {
      isMetaMask?: boolean;
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
      on?: (event: string, listener: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
    };
  }
}

// Module-level memory cache so switching to /pricing renders instantly with zero blank spinner.
let cachedPricing: { data: PricingDto; at: number } | null = null;
const CACHE_TTL_MS = 30_000;

export function prefetchPricing(): void {
  if (cachedPricing && Date.now() - cachedPricing.at < CACHE_TTL_MS) return;
  api.getPricing()
    .then((p) => {
      cachedPricing = { data: p, at: Date.now() };
    })
    .catch(() => {});
}

export function PricingPage({
  lang,
  user,
  onUserUpdated,
  onSignInGoogle,
  onBack,
}: {
  lang: Lang;
  user: UserDto | null;
  onUserUpdated: (user: UserDto) => void;
  onSignInGoogle: () => void;
  onBack: () => void;
}) {
  const v5 = V5_I18N[lang];
  const isZh = lang === 'zh';

  const [pricing, setPricing] = useState<PricingDto | null>(() => cachedPricing?.data || null);
  const [orders, setOrders] = useState<PaymentOrderDto[]>([]);
  const [token, setToken] = useState<'USDT' | 'USDC'>('USDC');
  const [selectedChainId, setSelectedChainId] = useState<string>('0xa4b1');
  const [loading, setLoading] = useState(() => !cachedPricing);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletChainId, setWalletChainId] = useState<string | null>(null);
  const hasMetaMask = typeof window !== 'undefined' && Boolean(window.ethereum);

  const loadData = useCallback(async (silent = false) => {
    if (!silent && !cachedPricing) setLoading(true);
    try {
      const [p, oRes] = await Promise.all([
        api.getPricing(),
        user ? api.getPaymentOrders().catch(() => ({ orders: [] })) : Promise.resolve({ orders: [] }),
      ]);
      cachedPricing = { data: p, at: Date.now() };
      setPricing(p);
      setSelectedChainId((prev) =>
        p.paymentStatus.chains.some((c) => c.chainId === prev)
          ? prev
          : p.paymentStatus.chains[0]?.chainId || prev,
      );
      setOrders(oRes.orders || []);
    } catch (e) {
      if (!cachedPricing) {
        setErrorMsg(e instanceof Error ? e.message : 'Failed to load pricing.');
      }
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const isFresh = Boolean(cachedPricing && Date.now() - cachedPricing.at < CACHE_TTL_MS);
    loadData(isFresh);
  }, [loadData]);

  useEffect(() => {
    if (!window.ethereum) return;
    window.ethereum.request({ method: 'eth_chainId' }).then((cid) => {
      if (typeof cid === 'string') setWalletChainId(cid.toLowerCase());
    }).catch(() => {});
    window.ethereum.request({ method: 'eth_accounts' }).then((accs) => {
      if (Array.isArray(accs) && typeof accs[0] === 'string') setWalletAddress(accs[0]);
    }).catch(() => {});

    const onChain = (cid: unknown) => {
      if (typeof cid === 'string') setWalletChainId(cid.toLowerCase());
    };
    const onAccs = (accs: unknown) => {
      if (Array.isArray(accs) && typeof accs[0] === 'string') setWalletAddress(accs[0]);
      else setWalletAddress(null);
    };
    window.ethereum.on?.('chainChanged', onChain);
    window.ethereum.on?.('accountsChanged', onAccs);
    return () => {
      window.ethereum?.removeListener?.('chainChanged', onChain);
      window.ethereum?.removeListener?.('accountsChanged', onAccs);
    };
  }, []);

  const activeChain: ChainConfigDto | null = useMemo(() => {
    if (!pricing?.paymentStatus.chains.length) return null;
    return pricing.paymentStatus.chains.find((c) => c.chainId === selectedChainId) || pricing.paymentStatus.chains[0];
  }, [pricing, selectedChainId]);

  const wrongNetwork = Boolean(walletAddress && walletChainId && activeChain && walletChainId !== activeChain.chainId.toLowerCase());

  const connectWallet = async () => {
    setErrorMsg(null);
    if (!window.ethereum) {
      setErrorMsg(v5.walletNotInstalled);
      return;
    }
    try {
      const accs = (await window.ethereum.request({ method: 'eth_requestAccounts' })) as string[];
      if (accs?.[0]) setWalletAddress(accs[0]);
      const cid = (await window.ethereum.request({ method: 'eth_chainId' })) as string;
      if (cid) setWalletChainId(cid.toLowerCase());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Wallet connection cancelled.');
    }
  };

  const switchToChain = async (chain: ChainConfigDto) => {
    if (!window.ethereum) return;
    setErrorMsg(null);
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: chain.chainId }],
      });
      setWalletChainId(chain.chainId.toLowerCase());
    } catch (err) {
      const code = (err as { code?: number })?.code;
      if (code === 4902) {
        try {
          await window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [
              {
                chainId: chain.chainId,
                chainName: chain.chainName,
                nativeCurrency: chain.nativeCurrency,
                rpcUrls: chain.rpcUrls,
                blockExplorerUrls: [chain.explorerUrl],
              },
            ],
          });
          setWalletChainId(chain.chainId.toLowerCase());
          return;
        } catch (addErr) {
          setErrorMsg(addErr instanceof Error ? addErr.message : 'Failed to add network in MetaMask.');
          return;
        }
      }
      setErrorMsg(err instanceof Error ? err.message : 'Could not switch network.');
    }
  };

  const handleCheckout = async (itemCode: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!user) {
      setErrorMsg(v5.walletSignInFirst);
      return;
    }
    if (pricing?.territoryRestricted) {
      setErrorMsg(isZh ? '当前地区受限，无法创建订单。' : 'Unavailable in your current region.');
      return;
    }
    if (!activeChain) return;
    if (!window.ethereum) {
      setErrorMsg(v5.walletNotInstalled);
      return;
    }
    setBusyItem(itemCode);
    try {
      let addr = walletAddress;
      if (!addr) {
        const accs = (await window.ethereum.request({ method: 'eth_requestAccounts' })) as string[];
        addr = accs?.[0] || null;
        setWalletAddress(addr);
      }
      let cid = String(await window.ethereum.request({ method: 'eth_chainId' })).toLowerCase();
      setWalletChainId(cid);
      if (cid !== activeChain.chainId.toLowerCase()) {
        await switchToChain(activeChain);
        cid = String(await window.ethereum.request({ method: 'eth_chainId' })).toLowerCase();
        setWalletChainId(cid);
        if (cid !== activeChain.chainId.toLowerCase()) {
          return;
        }
      }

      const idemKey = `ord_${crypto.randomUUID()}`;
      const created = await api.createPaymentOrder(
        {
          itemCode,
          tokenSymbol: token,
          chainId: activeChain.chainId,
          walletAddress: addr || undefined,
        },
        idemKey,
      );

      setStatusMsg(
        isZh
          ? `请在 MetaMask 中核对网络（${activeChain.chainName}）、代币（${token}）与金额后确认转账…`
          : `Please review network (${activeChain.chainName}), token (${token}), and exact amount in MetaMask…`,
      );
      const txHash = String(
        await window.ethereum.request({
          method: 'eth_sendTransaction',
          params: [
            {
              from: addr,
              to: created.txRequest.to,
              data: created.txRequest.data,
              value: created.txRequest.value,
            },
          ],
        }),
      );

      setStatusMsg(
        isZh
          ? `交易已广播，正在服务端核验链上回执（${txHash.slice(0, 12)}…）`
          : `Transaction broadcast. Verifying on-chain receipt (${txHash.slice(0, 12)}…)`,
      );
      let lastRes = await api.verifyPaymentOrder(created.order.id, { txHash, walletAddress: addr || undefined });
      for (let i = 0; i < 12 && lastRes.pending; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        lastRes = await api.verifyPaymentOrder(created.order.id, { txHash, walletAddress: addr || undefined });
      }
      if (lastRes.ok && lastRes.user) {
        onUserUpdated(lastRes.user);
        setStatusMsg(isZh ? '链上核验通过，会员 / 余额已到账！' : 'On-chain payment verified and credited!');
      } else if (lastRes.pending) {
        setStatusMsg(
          isZh
            ? `交易正在等待区块确认，请稍后刷新查看（${lastRes.message || 'confirming'}）`
            : lastRes.message || 'Waiting for confirmations…',
        );
      } else {
        setErrorMsg(lastRes.message || 'Verification rejected.');
      }
      cachedPricing = null;
      await loadData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Checkout cancelled or failed.');
    } finally {
      setBusyItem(null);
    }
  };

  const tc = pricing?.tierCredits || { fast: 1, standard: 2, high: 3 };

  return (
    <main className="mf-main" style={{ maxWidth: 1180 }}>
      <div className="hero-bar">
        <div>
          <button type="button" className="btn-ghost" onClick={onBack} style={{ paddingInlineStart: 0, marginBottom: 4 }}>
            <ArrowLeft size={14} />
            <span>{v5.navStudio}</span>
          </button>
          <h1 className="hero-title">{isZh ? '会员与定价' : 'Plans & Pricing'}</h1>
          <p className="hero-sub">
            {isZh
              ? '仅支持 USDT / USDC 链上结算 · 无银行卡扣款 · 到期不自动续费'
              : 'USDT / USDC on-chain only · No card charges · No auto-renewal'}
          </p>
        </div>
      </div>

      {loading || !pricing ? (
        <div className="panel" style={{ padding: 48, display: 'grid', placeItems: 'center' }}>
          <Loader2 size={24} className="spin" />
        </div>
      ) : (
        <>
          {/* Single Compact Control Bar: Token Toggle + 4 Networks + Capacity Pill */}
          <div className="panel pricing-control-bar">
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="seg-toggle" role="group" aria-label={v5.pricingCurrencyLabel}>
                <button
                  type="button"
                  className={`seg-btn ${token === 'USDC' ? 'active' : ''}`}
                  aria-pressed={token === 'USDC'}
                  onClick={() => setToken('USDC')}
                >
                  USDC
                </button>
                <button
                  type="button"
                  className={`seg-btn ${token === 'USDT' ? 'active' : ''}`}
                  aria-pressed={token === 'USDT'}
                  onClick={() => setToken('USDT')}
                >
                  USDT
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {pricing.paymentStatus.chains.map((ch) => (
                  <button
                    key={ch.chainId}
                    type="button"
                    className={`cat-pill ${selectedChainId === ch.chainId ? 'active' : ''}`}
                    style={{ padding: '5px 12px', fontSize: 12 }}
                    onClick={() => setSelectedChainId(ch.chainId)}
                  >
                    {ch.shortName || ch.chainName}
                  </button>
                ))}
              </div>
            </div>

            <span className="tag cyan mono">
              {isZh
                ? `剩余产能 ${pricing.capacity.remainingSellableCredits}/${pricing.capacity.cap30dCredits}`
                : `Left ${pricing.capacity.remainingSellableCredits}/${pricing.capacity.cap30dCredits} cr`}
            </span>
          </div>

          {/* 4-Column Plan Grid */}
          <div className="pricing-grid">
            <article className="panel pricing-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ margin: 0, fontSize: 17 }}>Free</h2>
                <span className="tag slate">{isZh ? '免费' : 'Free'}</span>
              </div>
              <div className="pricing-amount mono">
                0 <span className="pricing-unit">{token}</span>
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                {pricing.freeMonthlyFast} Fast / {isZh ? '月' : 'month'}
              </div>
              <div className="pricing-details">
                <div>• {isZh ? '每月 1 日 UTC 重置' : 'Resets 1st UTC monthly'}</div>
                <div>• {isZh ? '不累计，不含付费档位' : 'Non-cumulative · Fast only'}</div>
              </div>
              <button type="button" className="btn-outline" style={{ width: '100%', marginTop: 'auto' }} onClick={onBack}>
                {isZh ? '开始使用' : 'Start Free'}
              </button>
            </article>

            {pricing.plans.map((p) => {
              const label = isZh ? p.nameZh.replace(' 会员', '') : p.nameEn;
              const disabled =
                p.soldOut ||
                !pricing.paymentStatus.livePaymentsEnabled ||
                pricing.territoryRestricted ||
                busyItem === p.code;
              return (
                <article key={p.code} className={`panel pricing-card ${p.code === 'pro' ? 'featured' : ''}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 17 }}>{label}</h2>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {p.code === 'pro' && !p.soldOut && <span className="tag cyan">{isZh ? '推荐' : 'Popular'}</span>}
                      {p.limited && !p.soldOut && <span className="tag amber">{v5.pricingLimitedBadge}</span>}
                      {p.soldOut && <span className="tag rose">{v5.pricingSoldOut}</span>}
                    </div>
                  </div>
                  <div className="pricing-amount mono">
                    {p.priceFormatted} <span className="pricing-unit">{token} / 30d</span>
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-cyan)' }}>
                    {v5.pricingCreditsLabel(p.credits)}
                  </div>
                  <div className="pricing-details">
                    <div>
                      • Fast {p.maxGenerations.fast} · Std {p.maxGenerations.standard} · HD {p.maxGenerations.high}
                    </div>
                    <div>
                      • {isZh ? `扣费：${tc.fast} / ${tc.standard} / ${tc.high} 额度` : `Cost: ${tc.fast} / ${tc.standard} / ${tc.high} cr`}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={p.code === 'pro' ? 'btn-primary' : 'btn-outline'}
                    style={{ width: '100%', marginTop: 'auto' }}
                    disabled={disabled}
                    onClick={() => handleCheckout(p.code)}
                  >
                    {busyItem === p.code ? <Loader2 size={14} className="spin" /> : null}
                    <span>
                      {p.soldOut
                        ? p.code === 'ultra'
                          ? v5.pricingUltraSoldOut
                          : v5.pricingSoldOut
                        : `${isZh ? '购买' : 'Buy'} ${p.priceFormatted} ${token}`}
                    </span>
                  </button>
                </article>
              );
            })}
          </div>

          {/* Compact Non-Member Single-Use & Top-Up Strip */}
          <section className="panel pricing-strip">
            <div className="pricing-strip-rates">
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                {isZh ? '非会员单次' : 'Pay-per-use'}
              </div>
              <div className="pricing-strip-item">
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Standard</span>
                <span className="mono" style={{ fontSize: 15, fontWeight: 700 }}>
                  {pricing.singlePay.standard.priceFormatted} {token}
                </span>
              </div>
              <div className="pricing-strip-item">
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>High-Def</span>
                <span className="mono" style={{ fontSize: 15, fontWeight: 700 }}>
                  {pricing.singlePay.high.priceFormatted} {token}
                </span>
              </div>
            </div>

            <div className="pricing-strip-packs">
              {pricing.topupPacks.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  className="btn-outline"
                  style={{ padding: '7px 14px', fontSize: 12.5 }}
                  disabled={
                    !pack.available ||
                    !pricing.paymentStatus.livePaymentsEnabled ||
                    pricing.territoryRestricted ||
                    busyItem === pack.id
                  }
                  onClick={() => handleCheckout(pack.id)}
                >
                  {busyItem === pack.id ? <Loader2 size={13} className="spin" /> : null}
                  <span>
                    {pack.available
                      ? `${isZh ? '充值' : 'Top up'} ${pack.priceFormatted} ${token}`
                      : v5.pricingSoldOut}
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Compact MetaMask Status Bar */}
          <section className="panel metamask-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
              <Wallet size={16} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
              <span>
                {isZh
                  ? 'MetaMask 仅用于支付（Google 为唯一登录）· Gas 费由钱包另付 · 不含任何隐藏费用'
                  : 'MetaMask is for payment only (Google sign-in required) · Gas paid by your wallet'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {!user ? (
                <button type="button" className="btn-primary" style={{ padding: '8px 14px', fontSize: 12.5 }} onClick={onSignInGoogle}>
                  {isZh ? 'Google 登录' : 'Sign in'}
                </button>
              ) : !hasMetaMask ? (
                <a
                  href="https://metamask.io/"
                  target="_blank"
                  rel="noreferrer"
                  className="btn-outline"
                  style={{ textDecoration: 'none', padding: '7px 12px', fontSize: 12.5 }}
                >
                  <span>{v5.walletInstallLink}</span>
                  <ExternalLink size={13} />
                </a>
              ) : !walletAddress ? (
                <button type="button" className="btn-primary" style={{ padding: '8px 14px', fontSize: 12.5 }} onClick={connectWallet}>
                  <Wallet size={14} />
                  <span>{v5.walletConnectBtn}</span>
                </button>
              ) : wrongNetwork && activeChain ? (
                <button type="button" className="btn-amber" style={{ padding: '8px 14px', fontSize: 12.5 }} onClick={() => switchToChain(activeChain)}>
                  {isZh ? `切换至 ${activeChain.shortName || activeChain.chainName}` : `Switch to ${activeChain.shortName || activeChain.chainName}`}
                </button>
              ) : (
                <span className="tag emerald mono">
                  {walletAddress.slice(0, 6)}…{walletAddress.slice(-4)}
                </span>
              )}
            </div>
          </section>

          {statusMsg && (
            <div className="notice-box emerald" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CheckCircle2 size={14} />
              <span>{statusMsg}</span>
            </div>
          )}
          {errorMsg && (
            <div className="notice-box rose" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={14} />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Orders table only appears if the user actually has orders */}
          {user && orders.length > 0 && (
            <section className="panel" style={{ padding: 16 }}>
              <div className="section-label" style={{ marginBottom: 8 }}>
                <span>{isZh ? '我的订单' : 'Your Orders'}</span>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Network</th>
                      <th>Item</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => (
                      <tr key={o.id}>
                        <td className="mono">{o.id.slice(0, 12)}</td>
                        <td>{o.chainName || o.chainId}</td>
                        <td>{o.planCode} (v{o.pricingVersion})</td>
                        <td className="mono">{o.amountFormatted} {o.tokenSymbol}</td>
                        <td>
                          <span
                            className={`tag ${
                              o.status === 'fulfilled'
                                ? 'emerald'
                                : o.status === 'rejected' || o.status === 'expired'
                                  ? 'rose'
                                  : 'amber'
                            }`}
                          >
                            {o.status}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: 11.5 }}>
                          {o.txHash ? (
                            <a
                              href={`${o.explorerUrl || 'https://arbiscan.io'}/tx/${o.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                              style={{ color: 'var(--accent-cyan)' }}
                            >
                              {o.txHash.slice(0, 10)}…
                            </a>
                          ) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
export default PricingPage;
