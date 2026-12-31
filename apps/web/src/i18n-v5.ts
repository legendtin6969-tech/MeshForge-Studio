import type { Lang } from './i18n';

export interface V5Strings {
  navStudio: string;
  navShowcase: string;
  navAssets: string;
  navPricing: string;
  themeToggleLight: string;
  themeToggleDark: string;
  unknownRegionTitle: string;
  unknownRegionBody: string;
  // Showcase
  showcaseTitle: string;
  showcaseSub: string;
  showcaseAllCat: string;
  showcaseCats: Record<string, string>;
  showcaseLoadInteractive: string;
  showcaseUseRef: string;
  showcaseDownloadTier: string;
  showcaseRefLabel: string;
  showcaseEmpty: string;
  showcaseMetricTime: string;
  showcaseMetricTris: string;
  showcaseMetricTex: string;
  showcaseMetricSize: string;
  showcaseBackToGrid: string;
  // Pricing & Membership
  pricingTitle: string;
  pricingSub: string;
  pricingCurrencyLabel: string;
  pricingNoticeNoFiat: string;
  pricingNoticeNoAutoRenew: string;
  pricingTestnetBanner: string;
  pricingGasWarning: string;
  pricingQueueDisclaimer: string;
  pricingFreeTitle: string;
  pricingFreeDesc: string;
  pricingFreeResetNote: string;
  pricingPer30d: string;
  pricingCreditsLabel: (n: number) => string;
  pricingCanGen: (f: number, s: number, h: number) => string;
  pricingLimitedBadge: string;
  pricingSoldOut: string;
  pricingUltraSoldOut: string;
  pricingSelectPlan: string;
  pricingPayPerUseTitle: string;
  pricingPayPerUseSub: string;
  pricingSingleStd: string;
  pricingSingleHigh: string;
  pricingTopupPacksTitle: string;
  pricingTopupBuy: string;
  // Wallet (Payment Only)
  walletSectionTitle: string;
  walletPaymentOnlyNote: string;
  walletSignInFirst: string;
  walletConnectBtn: string;
  walletConnectedLabel: string;
  walletNotInstalled: string;
  walletInstallLink: string;
  walletWrongNetwork: string;
  walletSwitchSepolia: string;
  walletPayWith: (amount: string, token: string) => string;
  walletVerifying: string;
  walletOrdersTitle: string;
  walletNoOrders: string;
  // Account & Studio quota
  quotaMonthlyFree: (rem: number, lim: number) => string;
  quotaMemberCredits: (tier: string, rem: number, lim: number) => string;
  quotaTopupBal: (bal: string) => string;
  quotaResetPrefix: string;
  quotaExpiresPrefix: string;
  tierCostFree: string;
  tierCostCredits: (n: number) => string;
  tierCostSingle: (amt: string) => string;
}

export const V5_I18N: Record<Lang, V5Strings> = {
  en: {
    navStudio: 'Studio',
    navShowcase: 'Showcase',
    navAssets: 'My Assets',
    navPricing: 'Membership',
    themeToggleLight: 'Switch to light theme',
    themeToggleDark: 'Switch to dark theme',
    unknownRegionTitle: 'Region Could Not Be Verified',
    unknownRegionBody: 'To comply with underlying model licensing rules, generation and 3D downloads are safely paused when your network region cannot be verified.',
    showcaseTitle: 'Showcase catalog',
    showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'All',
    showcaseCats: {
      mecha: 'Mecha',
      prop: 'Props',
      character: 'Characters',
      animal: 'Animals',
      furniture: 'Furniture',
      vehicle: 'Vehicles',
      machinery: 'Machinery',
      architecture: 'Architecture',
    },
    showcaseLoadInteractive: 'Load Interactive 3D',
    showcaseUseRef: 'Use This Image in Studio',
    showcaseDownloadTier: 'Download GLB',
    showcaseRefLabel: 'Original Reference',
    showcaseEmpty: 'No showcase assets are bundled.',
    showcaseMetricTime: 'Gen Time',
    showcaseMetricTris: 'Triangles',
    showcaseMetricTex: 'Texture',
    showcaseMetricSize: 'File Size',
    showcaseBackToGrid: 'All 20 Cases',
    pricingTitle: 'Plans & USDT / USDC Pricing',
    pricingSub: 'All paid plans and top-ups are settled strictly in USDT or USDC (choose one) — never bank card USD charges.',
    pricingCurrencyLabel: 'Settlement Token',
    pricingNoticeNoFiat: 'USDT or USDC only (no credit card / fiat billing).',
    pricingNoticeNoAutoRenew: 'No auto-renewal · Unused plan credits expire after 30 days and do not roll over.',
    pricingTestnetBanner: 'Live On-Chain Checkout Active — Arbitrum One / Polygon / Base / BNB Smart Chain.',
    pricingGasWarning: 'Network gas fees are paid separately by your wallet and are never hidden in the order price.',
    pricingQueueDisclaimer: 'Live queue capacity is capped to protect output quality. Instant generation is never guaranteed.',
    pricingFreeTitle: 'Free',
    pricingFreeDesc: '3 Fast generations per UTC calendar month. Non-cumulative.',
    pricingFreeResetNote: 'Resets automatically on the 1st of each UTC month.',
    pricingPer30d: '/ 30 days',
    pricingCreditsLabel: (n) => `${n} credits`,
    pricingCanGen: (f, s, h) => `Up to ${f} Fast · ${s} Standard · ${h} High-Def`,
    pricingLimitedBadge: 'Limited',
    pricingSoldOut: 'Sold Out (Capacity Cap)',
    pricingUltraSoldOut: 'Ultra Slot Sold Out',
    pricingSelectPlan: 'Pay on Testnet',
    pricingPayPerUseTitle: 'Non-Member Single-Use & Prepaid Packs',
    pricingPayPerUseSub: 'Preload a small USDT/USDC pack to reduce wallet confirmation & network gas fees per generation.',
    pricingSingleStd: 'Standard (non-member)',
    pricingSingleHigh: 'High-Def (non-member)',
    pricingTopupPacksTitle: 'Small Prepaid Packs',
    pricingTopupBuy: 'Top Up (Testnet)',
    walletSectionTitle: 'MetaMask On-Chain Checkout',
    walletPaymentOnlyNote: 'Wallet is used strictly for payment. Google OAuth remains the only login method.',
    walletSignInFirst: 'Please sign in with Google before creating a payment order.',
    walletConnectBtn: 'Connect MetaMask',
    walletConnectedLabel: 'Connected',
    walletNotInstalled: 'MetaMask extension was not detected in this browser.',
    walletInstallLink: 'Install MetaMask',
    walletWrongNetwork: 'Wrong network detected. Please switch to Ethereum Sepolia Testnet.',
    walletSwitchSepolia: 'Switch to Sepolia',
    walletPayWith: (amt, tok) => `Confirm ${amt} ${tok} Transfer (Testnet)`,
    walletVerifying: 'Verifying on-chain receipt…',
    walletOrdersTitle: 'Your Testnet Orders',
    walletNoOrders: 'No orders yet.',
    quotaMonthlyFree: (rem, lim) => `Free Fast: ${rem}/${lim}`,
    quotaMemberCredits: (tier, rem, lim) => `${tier.toUpperCase()}: ${rem}/${lim} credits`,
    quotaTopupBal: (bal) => `Top-up: ${bal} USDT/USDC`,
    quotaResetPrefix: 'UTC Reset',
    quotaExpiresPrefix: 'Expires',
    tierCostFree: '1 Free / 1 cr',
    tierCostCredits: (n) => `${n} cr`,
    tierCostSingle: (amt) => `${amt} USDT/C`,
  },
  zh: {
    navStudio: '工作台',
    navShowcase: '真实案例',
    navAssets: '我的资产',
    navPricing: '会员与定价',
    themeToggleLight: '切换至浅色主题',
    themeToggleDark: '切换至深色主题',
    unknownRegionTitle: '未能确认访问地区',
    unknownRegionBody: '为遵守底层模型许可协议，当系统无法安全确认您的网络地区时，将暂时限制生成与 3D 模型下载。',
    showcaseTitle: 'Showcase catalog',
    showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: '全部',
    showcaseCats: {
      mecha: '科幻机甲',
      prop: '道具',
      character: '卡通角色',
      animal: '动物',
      furniture: '家具',
      vehicle: '车辆',
      machinery: '机械',
      architecture: '建筑',
    },
    showcaseLoadInteractive: '加载互动 3D 模型',
    showcaseUseRef: '一键使用此示例图',
    showcaseDownloadTier: '下载此档 GLB',
    showcaseRefLabel: '原创参考图',
    showcaseEmpty: 'No showcase assets are bundled.',
    showcaseMetricTime: '真实耗时',
    showcaseMetricTris: '三角面数',
    showcaseMetricTex: '贴图尺寸',
    showcaseMetricSize: '文件大小',
    showcaseBackToGrid: '返回 20 组案例',
    pricingTitle: '会员方案与 USDT / USDC 定价',
    pricingSub: '所有付费价格明确为 USDT 或 USDC（二选一），不支持银行卡美元收款。',
    pricingCurrencyLabel: '支付代币',
    pricingNoticeNoFiat: '仅支持 USDT 或 USDC 链上结算（无银行卡扣款）。',
    pricingNoticeNoAutoRenew: '到期不累计 · 不自动扣费，30 天周期内有效。',
    pricingTestnetBanner: '正式链上收款已开启 — 支持 Arbitrum One / Polygon / Base / BNB Smart Chain。',
    pricingGasWarning: '区块链网络手续费（Gas）由您的钱包另行支付，本平台不隐藏任何网络费用。',
    pricingQueueDisclaimer: '全站按 30 天实际产能动态限售并保留免费/重试产能，不承诺即时生成。',
    pricingFreeTitle: 'Free 免费版',
    pricingFreeDesc: '每自然月 3 次 Fast 生成，不累计。',
    pricingFreeResetNote: '每月 1 日 00:00 UTC 自动重置。',
    pricingPer30d: '/ 30 天',
    pricingCreditsLabel: (n) => `${n} 额度`,
    pricingCanGen: (f, s, h) => `最高可生成 ${f} 次 Fast · ${s} 次 Standard · ${h} 次 High-Def`,
    pricingLimitedBadge: '限量',
    pricingSoldOut: '已售罄（产能保护）',
    pricingUltraSoldOut: 'Ultra 名额已售罄',
    pricingSelectPlan: '测试网下单体验',
    pricingPayPerUseTitle: '非会员单次付费与小额预购包',
    pricingPayPerUseSub: '可预购小额 USDT/USDC 余额包减少重复支付次数与链上手续费。',
    pricingSingleStd: 'Standard 单次（非会员）',
    pricingSingleHigh: 'High-Def 单次（非会员）',
    pricingTopupPacksTitle: '小额预购余额包',
    pricingTopupBuy: '测试网充值',
    walletSectionTitle: 'MetaMask 小狐狸钱包支付',
    walletPaymentOnlyNote: '钱包仅用于支付，Google 仍是唯一登录入口，不使用钱包登录。',
    walletSignInFirst: '请先使用 Google 账号登录，再创建支付订单。',
    walletConnectBtn: '连接 MetaMask 钱包',
    walletConnectedLabel: '已连接',
    walletNotInstalled: '当前浏览器未检测到 MetaMask 钱包插件。',
    walletInstallLink: '前往官网安装',
    walletWrongNetwork: '当前网络不匹配，请切换至 Ethereum Sepolia 测试网。',
    walletSwitchSepolia: '切换到 Sepolia',
    walletPayWith: (amt, tok) => `确认支付 ${amt} ${tok}（测试网）`,
    walletVerifying: '正在进行服务端链上回执核验…',
    walletOrdersTitle: '我的测试网订单记录',
    walletNoOrders: '暂无订单记录。',
    quotaMonthlyFree: (rem, lim) => `本月免费 Fast: ${rem}/${lim}`,
    quotaMemberCredits: (tier, rem, lim) => `${tier.toUpperCase()}: ${rem}/${lim} 额度`,
    quotaTopupBal: (bal) => `余额: ${bal} USDT/USDC`,
    quotaResetPrefix: 'UTC 重置',
    quotaExpiresPrefix: '到期时间',
    tierCostFree: '免费/1额度',
    tierCostCredits: (n) => `${n} 额度`,
    tierCostSingle: (amt) => `${amt} USDT/C`,
  },
  es: {
    navStudio: 'Estudio', navShowcase: 'Galería', navAssets: 'Mis activos', navPricing: 'Planes',
    themeToggleLight: 'Modo claro', themeToggleDark: 'Modo oscuro',
    unknownRegionTitle: 'Región no verificada', unknownRegionBody: 'Por licencia del modelo, el servicio se restringe cuando no se puede verificar la región.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'Todos', showcaseCats: { mecha: 'Mecha', prop: 'Accesorios', character: 'Personajes', animal: 'Animales', furniture: 'Muebles', vehicle: 'Vehículos', machinery: 'Maquinaria', architecture: 'Arquitectura' },
    showcaseLoadInteractive: 'Cargar 3D Interactivo', showcaseUseRef: 'Usar en Estudio', showcaseDownloadTier: 'Descargar GLB', showcaseRefLabel: 'Referencia Original',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'Tiempo', showcaseMetricTris: 'Triángulos', showcaseMetricTex: 'Textura', showcaseMetricSize: 'Tamaño', showcaseBackToGrid: 'Todos los casos',
    pricingTitle: 'Planes en USDT / USDC', pricingSub: 'Todos los pagos son estrictamente en USDT o USDC (sin tarjetas bancarias).',
    pricingCurrencyLabel: 'Token', pricingNoticeNoFiat: 'Solo USDT o USDC.', pricingNoticeNoAutoRenew: 'Sin renovación automática · No acumulable.',
    pricingTestnetBanner: 'Modo Testnet — Pagos reales en mainnet desactivados. NO envíes fondos reales.', pricingGasWarning: 'El gas de red se paga por separado en tu billetera.',
    pricingQueueDisclaimer: 'Capacidad limitada mensualmente para cuidar la calidad.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast por mes UTC.', pricingFreeResetNote: 'Reinicio el 1 de cada mes UTC.',
    pricingPer30d: '/ 30 días', pricingCreditsLabel: (n) => `${n} créditos`, pricingCanGen: (f, s, h) => `Hasta ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'Limitado', pricingSoldOut: 'Agotado', pricingUltraSoldOut: 'Ultra Agotado', pricingSelectPlan: 'Probar en Testnet',
    pricingPayPerUseTitle: 'Pago único y paquetes', pricingPayPerUseSub: 'Precompra paquetes pequeños para reducir comisiones de red.',
    pricingSingleStd: 'Standard único', pricingSingleHigh: 'High-Def único', pricingTopupPacksTitle: 'Paquetes pequeños', pricingTopupBuy: 'Recargar (Testnet)',
    walletSectionTitle: 'MetaMask Testnet', walletPaymentOnlyNote: 'Solo para pagos; Google sigue siendo el único inicio de sesión.', walletSignInFirst: 'Inicia sesión con Google primero.',
    walletConnectBtn: 'Conectar MetaMask', walletConnectedLabel: 'Conectado', walletNotInstalled: 'MetaMask no detectado.', walletInstallLink: 'Instalar MetaMask',
    walletWrongNetwork: 'Red incorrecta. Cambia a Sepolia.', walletSwitchSepolia: 'Cambiar a Sepolia', walletPayWith: (a, t) => `Confirmar ${a} ${t} (Testnet)`,
    walletVerifying: 'Verificando en cadena…', walletOrdersTitle: 'Tus órdenes', walletNoOrders: 'Sin órdenes.',
    quotaMonthlyFree: (r, l) => `Fast gratis: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `Saldo: ${b} USDT/C`,
    quotaResetPrefix: 'Reinicio UTC', quotaExpiresPrefix: 'Expira', tierCostFree: 'Gratis / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  pt: {
    navStudio: 'Estúdio', navShowcase: 'Galeria', navAssets: 'Meus ativos', navPricing: 'Planos',
    themeToggleLight: 'Tema claro', themeToggleDark: 'Tema escuro',
    unknownRegionTitle: 'Região não verificada', unknownRegionBody: 'Por conformidade de licença, regiões desconhecidas ficam restritas.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'Todos', showcaseCats: { mecha: 'Mecha', prop: 'Objetos', character: 'Personagens', animal: 'Animais', furniture: 'Móveis', vehicle: 'Veículos', machinery: 'Máquinas', architecture: 'Arquitetura' },
    showcaseLoadInteractive: 'Carregar 3D', showcaseUseRef: 'Usar no Estúdio', showcaseDownloadTier: 'Baixar GLB', showcaseRefLabel: 'Referência',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'Tempo', showcaseMetricTris: 'Triângulos', showcaseMetricTex: 'Textura', showcaseMetricSize: 'Tamanho', showcaseBackToGrid: 'Todos os casos',
    pricingTitle: 'Planos em USDT / USDC', pricingSub: 'Pagamentos exclusivamente em USDT ou USDC (sem cartão).',
    pricingCurrencyLabel: 'Token', pricingNoticeNoFiat: 'Somente USDT ou USDC.', pricingNoticeNoAutoRenew: 'Sem renovação automática · Não acumulativo.',
    pricingTestnetBanner: 'Modo Testnet — Mainnet desativada. NÃO envie fundos reais.', pricingGasWarning: 'Taxas de gás são pagas separadamente.',
    pricingQueueDisclaimer: 'Capacidade limitada para proteger a qualidade.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast por mês UTC.', pricingFreeResetNote: 'Reinicia dia 1 UTC.',
    pricingPer30d: '/ 30 dias', pricingCreditsLabel: (n) => `${n} créditos`, pricingCanGen: (f, s, h) => `Até ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'Limitado', pricingSoldOut: 'Esgotado', pricingUltraSoldOut: 'Ultra Esgotado', pricingSelectPlan: 'Testar na Testnet',
    pricingPayPerUseTitle: 'Uso avulso e pacotes', pricingPayPerUseSub: 'Pacotes pequenos reduzem taxas de transação.',
    pricingSingleStd: 'Standard avulso', pricingSingleHigh: 'High-Def avulso', pricingTopupPacksTitle: 'Pacotes pré-pagos', pricingTopupBuy: 'Recarregar (Testnet)',
    walletSectionTitle: 'MetaMask Testnet', walletPaymentOnlyNote: 'Carteira apenas para pagamento; Google é o único login.', walletSignInFirst: 'Entre com Google primeiro.',
    walletConnectBtn: 'Conectar MetaMask', walletConnectedLabel: 'Conectado', walletNotInstalled: 'MetaMask não encontrado.', walletInstallLink: 'Instalar MetaMask',
    walletWrongNetwork: 'Rede incorreta. Use Sepolia.', walletSwitchSepolia: 'Mudar para Sepolia', walletPayWith: (a, t) => `Confirmar ${a} ${t} (Testnet)`,
    walletVerifying: 'Verificando na blockchain…', walletOrdersTitle: 'Seus pedidos', walletNoOrders: 'Sem pedidos.',
    quotaMonthlyFree: (r, l) => `Fast grátis: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `Saldo: ${b} USDT/C`,
    quotaResetPrefix: 'Reinício UTC', quotaExpiresPrefix: 'Expira', tierCostFree: 'Grátis / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  fr: {
    navStudio: 'Studio', navShowcase: 'Galerie', navAssets: 'Mes actifs', navPricing: 'Tarifs',
    themeToggleLight: 'Thème clair', themeToggleDark: 'Thème sombre',
    unknownRegionTitle: 'Région non vérifiée', unknownRegionBody: 'Accès temporairement restreint lorsque la région ne peut pas être vérifiée.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'Tous', showcaseCats: { mecha: 'Mecha', prop: 'Accessoires', character: 'Personnages', animal: 'Animaux', furniture: 'Mobilier', vehicle: 'Véhicules', machinery: 'Machines', architecture: 'Architecture' },
    showcaseLoadInteractive: 'Charger 3D Interactif', showcaseUseRef: 'Utiliser dans le Studio', showcaseDownloadTier: 'Télécharger GLB', showcaseRefLabel: 'Référence',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'Temps', showcaseMetricTris: 'Triangles', showcaseMetricTex: 'Texture', showcaseMetricSize: 'Taille', showcaseBackToGrid: 'Tous les cas',
    pricingTitle: 'Forfaits USDT / USDC', pricingSub: 'Règlement uniquement en USDT ou USDC (pas de carte bancaire).',
    pricingCurrencyLabel: 'Jeton', pricingNoticeNoFiat: 'USDT ou USDC uniquement.', pricingNoticeNoAutoRenew: 'Sans renouvellement auto · Non cumulable.',
    pricingTestnetBanner: 'Mode Testnet — Paiements mainnet désactivés. N’envoyez pas de vrais fonds.', pricingGasWarning: 'Les frais de gaz sont payés séparément.',
    pricingQueueDisclaimer: 'Capacité limitée pour préserver la qualité.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast / mois UTC.', pricingFreeResetNote: 'Réinitialisation le 1er UTC.',
    pricingPer30d: '/ 30 jours', pricingCreditsLabel: (n) => `${n} crédits`, pricingCanGen: (f, s, h) => `Jusqu’à ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'Limité', pricingSoldOut: 'Épuisé', pricingUltraSoldOut: 'Ultra Épuisé', pricingSelectPlan: 'Tester sur Testnet',
    pricingPayPerUseTitle: 'À l’unité et packs', pricingPayPerUseSub: 'Petits packs prépayés pour réduire les frais de réseau.',
    pricingSingleStd: 'Standard unique', pricingSingleHigh: 'High-Def unique', pricingTopupPacksTitle: 'Petits packs', pricingTopupBuy: 'Recharger (Testnet)',
    walletSectionTitle: 'MetaMask Testnet', walletPaymentOnlyNote: 'Portefeuille uniquement pour payer ; Google reste le seul login.', walletSignInFirst: 'Connectez-vous avec Google.',
    walletConnectBtn: 'Connecter MetaMask', walletConnectedLabel: 'Connecté', walletNotInstalled: 'MetaMask non détecté.', walletInstallLink: 'Installer MetaMask',
    walletWrongNetwork: 'Mauvais réseau. Passez sur Sepolia.', walletSwitchSepolia: 'Passer sur Sepolia', walletPayWith: (a, t) => `Confirmer ${a} ${t} (Testnet)`,
    walletVerifying: 'Vérification on-chain…', walletOrdersTitle: 'Vos commandes', walletNoOrders: 'Aucune commande.',
    quotaMonthlyFree: (r, l) => `Fast gratuit: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `Solde: ${b} USDT/C`,
    quotaResetPrefix: 'Reset UTC', quotaExpiresPrefix: 'Expire', tierCostFree: 'Gratuit / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  de: {
    navStudio: 'Studio', navShowcase: 'Galerie', navAssets: 'Meine Assets', navPricing: 'Preise',
    themeToggleLight: 'Helles Design', themeToggleDark: 'Dunkles Design',
    unknownRegionTitle: 'Region nicht verifiziert', unknownRegionBody: 'Aus Lizenzgründen vorübergehend eingeschränkt, wenn die Region unbekannt ist.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'Alle', showcaseCats: { mecha: 'Mecha', prop: 'Requisiten', character: 'Charaktere', animal: 'Tiere', furniture: 'Möbel', vehicle: 'Fahrzeuge', machinery: 'Maschinen', architecture: 'Architektur' },
    showcaseLoadInteractive: 'Interaktives 3D laden', showcaseUseRef: 'Im Studio nutzen', showcaseDownloadTier: 'GLB laden', showcaseRefLabel: 'Referenz',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'Zeit', showcaseMetricTris: 'Dreiecke', showcaseMetricTex: 'Textur', showcaseMetricSize: 'Größe', showcaseBackToGrid: 'Alle Beispiele',
    pricingTitle: 'Pläne in USDT / USDC', pricingSub: 'Alle Zahlungen ausschließlich in USDT oder USDC (keine Kreditkarte).',
    pricingCurrencyLabel: 'Token', pricingNoticeNoFiat: 'Nur USDT oder USDC.', pricingNoticeNoAutoRenew: 'Keine automatische Verlängerung.',
    pricingTestnetBanner: 'Testnet-Modus — Mainnet-Zahlungen sind deaktiviert. KEINE echten Assets senden.', pricingGasWarning: 'Netzwerk-Gasgebühren werden separat bezahlt.',
    pricingQueueDisclaimer: 'Kapazität begrenzt zum Qualitätsschutz.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast / UTC-Monat.', pricingFreeResetNote: 'Reset am 1. UTC-Monat.',
    pricingPer30d: '/ 30 Tage', pricingCreditsLabel: (n) => `${n} Credits`, pricingCanGen: (f, s, h) => `Bis zu ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'Limitiert', pricingSoldOut: 'Ausverkauft', pricingUltraSoldOut: 'Ultra Ausverkauft', pricingSelectPlan: 'Auf Testnet testen',
    pricingPayPerUseTitle: 'Einzelnutzung & Pakete', pricingPayPerUseSub: 'Kleine Pakete reduzieren Transaktionsgebühren.',
    pricingSingleStd: 'Standard einzeln', pricingSingleHigh: 'High-Def einzeln', pricingTopupPacksTitle: 'Guthaben-Pakete', pricingTopupBuy: 'Aufladen (Testnet)',
    walletSectionTitle: 'MetaMask Testnet', walletPaymentOnlyNote: 'Wallet nur zum Bezahlen; Google bleibt der einzige Login.', walletSignInFirst: 'Bitte zuerst mit Google anmelden.',
    walletConnectBtn: 'MetaMask verbinden', walletConnectedLabel: 'Verbunden', walletNotInstalled: 'MetaMask nicht erkannt.', walletInstallLink: 'MetaMask installieren',
    walletWrongNetwork: 'Falsches Netzwerk. Zu Sepolia wechseln.', walletSwitchSepolia: 'Zu Sepolia', walletPayWith: (a, t) => `${a} ${t} bestätigen (Testnet)`,
    walletVerifying: 'On-Chain-Prüfung…', walletOrdersTitle: 'Ihre Bestellungen', walletNoOrders: 'Keine Bestellungen.',
    quotaMonthlyFree: (r, l) => `Gratis Fast: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `Guthaben: ${b} USDT/C`,
    quotaResetPrefix: 'UTC-Reset', quotaExpiresPrefix: 'Läuft ab', tierCostFree: 'Gratis / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  ja: {
    navStudio: 'スタジオ', navShowcase: '作例一覧', navAssets: 'マイ資産', navPricing: '料金・会員',
    themeToggleLight: 'ライトテーマ', themeToggleDark: 'ダークテーマ',
    unknownRegionTitle: '地域を確認できません', unknownRegionBody: 'ライセンス遵守のため、地域が不明な場合は一時的に制限されます。',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'すべて', showcaseCats: { mecha: 'メカ', prop: 'プロップ', character: 'キャラ', animal: '動物', furniture: '家具', vehicle: '乗り物', machinery: '機械', architecture: '建築' },
    showcaseLoadInteractive: '3D プレビューを読み込む', showcaseUseRef: 'この画像をスタジオで使う', showcaseDownloadTier: 'GLB をダウンロード', showcaseRefLabel: '元画像',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: '生成時間', showcaseMetricTris: '三角形数', showcaseMetricTex: 'テクスチャ', showcaseMetricSize: '容量', showcaseBackToGrid: '一覧に戻る',
    pricingTitle: 'プランと USDT / USDC 料金', pricingSub: '有料プランは USDT または USDC のみ対応（クレジットカード決済ではありません）。',
    pricingCurrencyLabel: '支払いトークン', pricingNoticeNoFiat: 'USDT または USDC のみ。', pricingNoticeNoAutoRenew: '自動更新なし・翌月繰越なし。',
    pricingTestnetBanner: 'テストネット検証モード — 本番決済は無効です。実資産を送らないでください。', pricingGasWarning: 'ガス代はウォレット側で別途発生します。',
    pricingQueueDisclaimer: '品質保護のため月間販売枠を制限しています。', pricingFreeTitle: 'Free', pricingFreeDesc: 'UTC 毎月 3 回 Fast 無料。', pricingFreeResetNote: '毎月1日 UTC リセット。',
    pricingPer30d: '/ 30日', pricingCreditsLabel: (n) => `${n} クレジット`, pricingCanGen: (f, s, h) => `最大 ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: '数量限定', pricingSoldOut: '売切（枠上限）', pricingUltraSoldOut: 'Ultra 売切', pricingSelectPlan: 'テストネットで購入',
    pricingPayPerUseTitle: '非会員の都度払い・小額パック', pricingPayPerUseSub: '少額パックで送金回数とガス代を節約できます。',
    pricingSingleStd: 'Standard 都度払い', pricingSingleHigh: 'High-Def 都度払い', pricingTopupPacksTitle: 'プリペイドパック', pricingTopupBuy: 'チャージ (Testnet)',
    walletSectionTitle: 'MetaMask テストネット決済', walletPaymentOnlyNote: 'ウォレットは決済専用です。ログインは Google のみ。', walletSignInFirst: '先に Google でログインしてください。',
    walletConnectBtn: 'MetaMask を接続', walletConnectedLabel: '接続済み', walletNotInstalled: 'MetaMask が見つかりません。', walletInstallLink: 'MetaMask を導入',
    walletWrongNetwork: 'ネットワークが異なります。Sepolia に切り替えてください。', walletSwitchSepolia: 'Sepolia へ切替', walletPayWith: (a, t) => `${a} ${t} 送金を確認 (Testnet)`,
    walletVerifying: 'オンチェーン検証中…', walletOrdersTitle: '注文履歴', walletNoOrders: '注文はありません。',
    quotaMonthlyFree: (r, l) => `無料 Fast: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `残高: ${b} USDT/C`,
    quotaResetPrefix: 'UTC リセット', quotaExpiresPrefix: '有効期限', tierCostFree: '無料 / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  id: {
    navStudio: 'Studio', navShowcase: 'Galeri', navAssets: 'Aset Saya', navPricing: 'Harga',
    themeToggleLight: 'Tema terang', themeToggleDark: 'Tema gelap',
    unknownRegionTitle: 'Wilayah tidak terverifikasi', unknownRegionBody: 'Demi kepatuhan lisensi, wilayah tak dikenal dibatasi sementara.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'Semua', showcaseCats: { mecha: 'Mecha', prop: 'Properti', character: 'Karakter', animal: 'Hewan', furniture: 'Furnitur', vehicle: 'Kendaraan', machinery: 'Mesin', architecture: 'Arsitektur' },
    showcaseLoadInteractive: 'Muat 3D Interaktif', showcaseUseRef: 'Gunakan di Studio', showcaseDownloadTier: 'Unduh GLB', showcaseRefLabel: 'Referensi',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'Waktu', showcaseMetricTris: 'Segitiga', showcaseMetricTex: 'Tekstur', showcaseMetricSize: 'Ukuran', showcaseBackToGrid: 'Semua Contoh',
    pricingTitle: 'Paket USDT / USDC', pricingSub: 'Semua pembayaran hanya USDT atau USDC (bukan kartu kredit).',
    pricingCurrencyLabel: 'Token', pricingNoticeNoFiat: 'Hanya USDT atau USDC.', pricingNoticeNoAutoRenew: 'Tanpa perpanjangan otomatis.',
    pricingTestnetBanner: 'Mode Testnet — Mainnet dinonaktifkan. JANGAN kirim aset asli.', pricingGasWarning: 'Biaya gas dibayar terpisah.',
    pricingQueueDisclaimer: 'Kapasitas dibatasi demi kualitas.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast per bulan UTC.', pricingFreeResetNote: 'Reset tgl 1 UTC.',
    pricingPer30d: '/ 30 hari', pricingCreditsLabel: (n) => `${n} kredit`, pricingCanGen: (f, s, h) => `Hingga ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'Terbatas', pricingSoldOut: 'Habis', pricingUltraSoldOut: 'Ultra Habis', pricingSelectPlan: 'Uji di Testnet',
    pricingPayPerUseTitle: 'Bayar sekali & Paket kecil', pricingPayPerUseSub: 'Paket prabayar mengurangi biaya gas.',
    pricingSingleStd: 'Standard tunggal', pricingSingleHigh: 'High-Def tunggal', pricingTopupPacksTitle: 'Paket kecil', pricingTopupBuy: 'Isi ulang (Testnet)',
    walletSectionTitle: 'MetaMask Testnet', walletPaymentOnlyNote: 'Dompet hanya untuk pembayaran; login tetap Google.', walletSignInFirst: 'Masuk dengan Google dulu.',
    walletConnectBtn: 'Hubungkan MetaMask', walletConnectedLabel: 'Terhubung', walletNotInstalled: 'MetaMask tidak ditemukan.', walletInstallLink: 'Pasang MetaMask',
    walletWrongNetwork: 'Jaringan salah. Pindah ke Sepolia.', walletSwitchSepolia: 'Ke Sepolia', walletPayWith: (a, t) => `Konfirmasi ${a} ${t} (Testnet)`,
    walletVerifying: 'Memverifikasi transaksi…', walletOrdersTitle: 'Pesanan Anda', walletNoOrders: 'Belum ada pesanan.',
    quotaMonthlyFree: (r, l) => `Fast gratis: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `Saldo: ${b} USDT/C`,
    quotaResetPrefix: 'Reset UTC', quotaExpiresPrefix: 'Kedaluwarsa', tierCostFree: 'Gratis / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  hi: {
    navStudio: 'स्टूडियो', navShowcase: 'शोकेस', navAssets: 'मेरी संपत्तियाँ', navPricing: 'सदस्यता',
    themeToggleLight: 'लाइट थीम', themeToggleDark: 'डार्क थीम',
    unknownRegionTitle: 'क्षेत्र सत्यापित नहीं', unknownRegionBody: 'लाइसेंस अनुपालन के लिए अज्ञात क्षेत्र अस्थायी रूप से सीमित हैं।',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'सभी', showcaseCats: { mecha: 'मेका', prop: 'प्रॉप्स', character: 'किरदार', animal: 'जानवर', furniture: 'फ़र्नीचर', vehicle: 'वाहन', machinery: 'मशीनरी', architecture: 'वास्तुकला' },
    showcaseLoadInteractive: '3D लोड करें', showcaseUseRef: 'स्टूडियो में उपयोग करें', showcaseDownloadTier: 'GLB डाउनलोड', showcaseRefLabel: 'मूल संदर्भ',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'समय', showcaseMetricTris: 'त्रिभुज', showcaseMetricTex: 'टेक्सचर', showcaseMetricSize: 'आकार', showcaseBackToGrid: 'सभी उदाहरण',
    pricingTitle: 'USDT / USDC योजनाएँ', pricingSub: 'सभी भुगतान केवल USDT या USDC में (बैंक कार्ड नहीं)।',
    pricingCurrencyLabel: 'टोकन', pricingNoticeNoFiat: 'केवल USDT या USDC।', pricingNoticeNoAutoRenew: 'स्वतः नवीनीकरण नहीं।',
    pricingTestnetBanner: 'टेस्टनेट मोड — मेननेट भुगतान बंद हैं। असली फंड न भेजें।', pricingGasWarning: 'गैस शुल्क अलग से देना होगा।',
    pricingQueueDisclaimer: 'गुणवत्ता सुरक्षा के लिए क्षमता सीमित है।', pricingFreeTitle: 'Free', pricingFreeDesc: '3 Fast / UTC माह।', pricingFreeResetNote: 'हर UTC माह की 1 तारीख को रीसेट।',
    pricingPer30d: '/ 30 दिन', pricingCreditsLabel: (n) => `${n} क्रेडिट`, pricingCanGen: (f, s, h) => `${f} Fast · ${s} Std · ${h} HD तक`,
    pricingLimitedBadge: 'सीमित', pricingSoldOut: 'बिक गया', pricingUltraSoldOut: 'Ultra समाप्त', pricingSelectPlan: 'टेस्टनेट पर आज़माएं',
    pricingPayPerUseTitle: 'सिंगल-यूज़ व पैक', pricingPayPerUseSub: 'छोटे पैक नेटवर्क शुल्क घटाते हैं।',
    pricingSingleStd: 'Standard सिंगल', pricingSingleHigh: 'High-Def सिंगल', pricingTopupPacksTitle: 'प्रीपेड पैक', pricingTopupBuy: 'टॉप-अप (Testnet)',
    walletSectionTitle: 'MetaMask टेस्टनेट', walletPaymentOnlyNote: 'वॉलेट केवल भुगतान हेतु है; लॉगिन केवल Google से।', walletSignInFirst: 'पहले Google से साइन इन करें।',
    walletConnectBtn: 'MetaMask जोड़ें', walletConnectedLabel: 'कनेक्टेड', walletNotInstalled: 'MetaMask नहीं मिला।', walletInstallLink: 'MetaMask इंस्टॉल करें',
    walletWrongNetwork: 'गलत नेटवर्क। Sepolia चुनें।', walletSwitchSepolia: 'Sepolia पर स्विच', walletPayWith: (a, t) => `${a} ${t} भुगतान पुष्टि`,
    walletVerifying: 'ऑन-चेन जांच जारी…', walletOrdersTitle: 'आपके ऑर्डर', walletNoOrders: 'कोई ऑर्डर नहीं।',
    quotaMonthlyFree: (r, l) => `मुफ़्त Fast: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `बैलेंस: ${b} USDT/C`,
    quotaResetPrefix: 'UTC रीसेट', quotaExpiresPrefix: 'समाप्ति', tierCostFree: 'मुफ़्त / 1 cr', tierCostCredits: (n) => `${n} cr`, tierCostSingle: (a) => `${a} USDT/C`,
  },
  ar: {
    navStudio: 'الاستوديو', navShowcase: 'المعرض', navAssets: 'أصولي', navPricing: 'الباقات',
    themeToggleLight: 'الوضع الفاتح', themeToggleDark: 'الوضع الداكن',
    unknownRegionTitle: 'تعذّر التحقق من المنطقة', unknownRegionBody: 'التزاماً بشروط الترخيص، تُقيّد الخدمة مؤقتاً عند تعذّر التحقق من المنطقة.',
    showcaseTitle: 'Showcase catalog', showcaseSub: 'Add assets you have permission to redistribute. The original generated assets have been excluded from this source edition.',
    showcaseAllCat: 'الكل', showcaseCats: { mecha: 'ميكا', prop: 'أدوات', character: 'شخصيات', animal: 'حيوانات', furniture: 'أثاث', vehicle: 'مركبات', machinery: 'آلات', architecture: 'عمارة' },
    showcaseLoadInteractive: 'تحميل ثلاثي الأبعاد تفاعلي', showcaseUseRef: 'استخدام في الاستوديو', showcaseDownloadTier: 'تحميل GLB', showcaseRefLabel: 'الصورة المرجعية',
    showcaseEmpty: 'No showcase assets are bundled.', showcaseMetricTime: 'الوقت', showcaseMetricTris: 'المثلثات', showcaseMetricTex: 'الخامة', showcaseMetricSize: 'الحجم', showcaseBackToGrid: 'جميع النماذج',
    pricingTitle: 'الباقات وأسعار USDT / USDC', pricingSub: 'جميع المدفوعات بعملة USDT أو USDC فقط (بدون بطاقات بنكية).',
    pricingCurrencyLabel: 'العملة', pricingNoticeNoFiat: 'USDT أو USDC فقط.', pricingNoticeNoAutoRenew: 'بدون تجديد تلقائي · غير تراكمي.',
    pricingTestnetBanner: 'وضع الشبكة التجريبية — المدفوعات الحقيقية مغلقة. لا ترسل أصولاً حقيقية.', pricingGasWarning: 'رسوم الشبكة تُدفع بشكل منفصل.',
    pricingQueueDisclaimer: 'السعة محدودة شهرياً لحماية الجودة.', pricingFreeTitle: 'Free', pricingFreeDesc: '3 عمليات Fast شهرياً (UTC).', pricingFreeResetNote: 'إعادة تعيين في بداية كل شهر UTC.',
    pricingPer30d: '/ 30 يوماً', pricingCreditsLabel: (n) => `${n} رصيد`, pricingCanGen: (f, s, h) => `حتى ${f} Fast · ${s} Std · ${h} HD`,
    pricingLimitedBadge: 'محدود', pricingSoldOut: 'نفدت الكمية', pricingUltraSoldOut: 'نفدت باقة Ultra', pricingSelectPlan: 'تجربة على Testnet',
    pricingPayPerUseTitle: 'الدفع الفردي والباقات الصغيرة', pricingPayPerUseSub: 'باقات صغيرة مسبقة الدفع لتقليل رسوم التحويل.',
    pricingSingleStd: 'Standard فردي', pricingSingleHigh: 'High-Def فردي', pricingTopupPacksTitle: 'باقات شحن صغيرة', pricingTopupBuy: 'شحن (Testnet)',
    walletSectionTitle: 'دفع MetaMask التجريبي', walletPaymentOnlyNote: 'المحفظة للدفع فقط؛ Google هو طريقة الدخول الوحيدة.', walletSignInFirst: 'سجّل الدخول عبر Google أولاً.',
    walletConnectBtn: 'ربط MetaMask', walletConnectedLabel: 'متصل', walletNotInstalled: 'لم يتم اكتشاف MetaMask.', walletInstallLink: 'تثبيت MetaMask',
    walletWrongNetwork: 'شبكة خاطئة. انتقل إلى Sepolia.', walletSwitchSepolia: 'التبديل إلى Sepolia', walletPayWith: (a, t) => `تأكيد دفع ${a} ${t} (Testnet)`,
    walletVerifying: 'جارٍ التحقق على السلسلة…', walletOrdersTitle: 'طلباتك', walletNoOrders: 'لا توجد طلبات.',
    quotaMonthlyFree: (r, l) => `Fast مجاني: ${r}/${l}`, quotaMemberCredits: (ti, r, l) => `${ti.toUpperCase()}: ${r}/${l}`, quotaTopupBal: (b) => `الرصيد: ${b} USDT/C`,
    quotaResetPrefix: 'إعادة UTC', quotaExpiresPrefix: 'تنتهي', tierCostFree: 'مجاني / 1', tierCostCredits: (n) => `${n} رصيد`, tierCostSingle: (a) => `${a} USDT/C`,
  },
};
