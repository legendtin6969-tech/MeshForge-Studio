import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Cpu,
  LogOut,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { api, formatBytes, type AdminMetricsDto, type QualityPresetAdminDto } from '../api';

function fmtAgo(ts: number | undefined): string {
  if (!ts) return '从未';
  const diff = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  return `${Math.floor(diff / 3600)}小时前`;
}

const SERVICE_STATUS_LABELS: Record<string, string> = {
  available: '可用',
  busy: '繁忙',
  maintenance: '维护中',
};

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  processing: '生成中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '超时',
};

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: '待支付',
  confirming: '确认中',
  fulfilled: '已到账',
  rejected: '已拒绝',
  expired: '已过期',
};

const REPORT_STATUS_LABELS: Record<string, string> = {
  open: '待处理',
  investigating: '核查中',
  resolved: '已处理',
  dismissed: '已驳回',
};

const WORKER_STATUS_LABELS: Record<string, string> = {
  idle: '空闲',
  busy: '运行中',
  yielding_gpu: '让出显存',
  draining: '收尾中',
  offline: '离线',
};

const SUPERVISOR_STATE_LABELS: Record<string, string> = {
  running: '运行中',
  draining: '收尾中',
  stopped: '已停止',
};

const labelOf = (map: Record<string, string>, key: string | undefined | null): string =>
  (key && map[key]) || key || '未知';

export function AdminView({ onBack }: { onBack: () => void }) {
  const [token, setToken] = useState('');
  const [authed, setAuthed] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [metrics, setMetrics] = useState<AdminMetricsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 可编辑运营限额
  const [limitQuota, setLimitQuota] = useState('3');
  const [limitQueue, setLimitQueue] = useState('10');
  const [limitDaily, setLimitDaily] = useState('50');

  // V5 产能与定价草稿
  const [cap30d, setCap30d] = useState('800');
  const [ultraLimit, setUltraLimit] = useState('1');
  const [reserveMonthly, setReserveMonthly] = useState('300');
  const [pricingNote, setPricingNote] = useState('');
  const [priceDraft, setPriceDraft] = useState<{
    plusPrice: string; plusCredits: string;
    proPrice: string; proCredits: string;
    ultraPrice: string; ultraCredits: string;
    stdSingle: string; highSingle: string;
    freeMonthly: string;
  } | null>(null);
  const [anomalyNotes, setAnomalyNotes] = useState<Record<string, string>>({});
  const [testnetRecipient, setTestnetRecipient] = useState('');

  // 可编辑三档参数草稿
  const [presetDraft, setPresetDraft] = useState<Record<'fast' | 'standard' | 'high', QualityPresetAdminDto> | null>(null);

  // 投诉处理备注输入
  const [reportNotes, setReportNotes] = useState<Record<string, string>>({});

  const handleAuthExpired = useCallback((msg = '登录会话已过期，请重新输入 ADMIN_TOKEN 登录。') => {
    setAuthed(false);
    setMetrics(null);
    setToken('');
    setError(msg);
  }, []);

  const loadMetrics = useCallback(async (silentExpired = false) => {
    setBusy(true);
    if (!silentExpired) setError(null);
    try {
      const m = await api.getAdminMetrics();
      setMetrics(m);
      setLimitQuota(String(m.freeQuotaDefault ?? 3));
      setLimitQueue(String(m.maxQueueDepth ?? 10));
      setLimitDaily(String(m.dailyJobLimit ?? 50));
      if (m.capacity) {
        setCap30d(String(m.capacity.paidCredits30dCap));
        setUltraLimit(String(m.capacity.ultraActiveLimit));
        setReserveMonthly(String(m.capacity.reservedFreeRetryMonthly));
      }
      if (m.pricingConfig) {
        const pc = m.pricingConfig;
        setPriceDraft({
          plusPrice: (pc.plans.plus.priceMicro / 1_000_000).toFixed(2),
          plusCredits: String(pc.plans.plus.credits),
          proPrice: (pc.plans.pro.priceMicro / 1_000_000).toFixed(2),
          proCredits: String(pc.plans.pro.credits),
          ultraPrice: (pc.plans.ultra.priceMicro / 1_000_000).toFixed(2),
          ultraCredits: String(pc.plans.ultra.credits),
          stdSingle: (pc.singlePayMicro.standard / 1_000_000).toFixed(2),
          highSingle: (pc.singlePayMicro.high / 1_000_000).toFixed(2),
          freeMonthly: String(pc.freeMonthlyFast),
        });
      }
      if (m.paymentConfig) {
        setTestnetRecipient(m.paymentConfig.recipientAddress || '');
      }
      setPresetDraft(m.qualityPresets);
      setAuthed(true);
      setError(null);
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 401 || err.status === 403) {
        setAuthed(false);
        setMetrics(null);
        if (!silentExpired) {
          setError(err.status === 403 ? '普通用户账号无权访问管理后台，请使用 ADMIN_TOKEN 登录。' : '管理员会话无效或已过期。');
        }
      } else {
        setError(err.message || '加载运营数据失败。');
      }
    } finally {
      setBusy(false);
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    loadMetrics(true);
  }, [loadMetrics]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.adminLogin(token.trim());
      setToken('');
      await loadMetrics(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '管理员令牌无效。');
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    await api.adminLogout().catch(() => {});
    setAuthed(false);
    setMetrics(null);
    setToken('');
    setError(null);
  };

  const runAction = async (fn: () => Promise<void>, okMsg: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(okMsg);
      await loadMetrics(false);
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 401 || err.status === 403) {
        handleAuthExpired();
      } else {
        setError(err.message || '操作失败，请重试。');
      }
      setBusy(false);
    }
  };

  const updateDraftField = (tier: 'fast' | 'standard' | 'high', field: keyof QualityPresetAdminDto, val: number | boolean | string) => {
    setPresetDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [tier]: {
          ...prev[tier],
          [field]: val,
        },
      };
    });
  };

  return (
    <main className="mf-main" style={{ maxWidth: 1280 }} dir="ltr">
      <div className="hero-bar">
        <div>
          <button type="button" className="btn-ghost" onClick={onBack} style={{ paddingLeft: 0, marginBottom: 6 }}>
            <ArrowLeft size={14} />
            <span>返回工作台</span>
          </button>
          <h1 className="hero-title">运营管理后台</h1>
          <p className="hero-sub">严格管理员权限控制（RBAC）。不展示用户私人图片、原始文件名及明文 IP。</p>
        </div>
        {authed && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-outline" onClick={() => loadMetrics(false)} disabled={busy}>
              <RefreshCw size={14} className={busy ? 'spin' : ''} />
              <span>刷新</span>
            </button>
            <button type="button" className="btn-ghost" onClick={handleLogout}>
              <LogOut size={14} />
              <span>退出登录</span>
            </button>
          </div>
        )}
      </div>

      {checkingAuth ? (
        <div className="panel" style={{ padding: 28, maxWidth: 420, color: 'var(--text-secondary)', fontSize: 13 }}>
          正在校验管理员登录状态…
        </div>
      ) : !authed ? (
        <form onSubmit={handleLogin} className="panel" style={{ maxWidth: 440, padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--accent-cyan)', fontSize: 13, fontWeight: 600 }}>
            <ShieldCheck size={16} />
            <span>受保护的管理控制台（RBAC 权限校验）</span>
          </div>
          <label className="section-label" htmlFor="mf-admin-token">
            <span>管理员令牌</span>
          </label>
          <input
            id="mf-admin-token"
            type="password"
            className="input-field mono"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="请输入 ADMIN_TOKEN"
            autoComplete="off"
          />
          {error && <div className="notice-box rose">{error}</div>}
          <button type="submit" className="btn-primary" disabled={busy || !token.trim()}>
            {busy ? '登录中…' : '登录'}
          </button>
        </form>
      ) : metrics ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {error && (
            <div className="notice-box rose" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="notice-box emerald" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CheckCircle2 size={15} />
              <span>{notice}</span>
            </div>
          )}

          {/* 顶部核心控制栏：接单开关与 GPU 节点启停 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>
            <section
              className="panel"
              style={{
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 12,
                borderColor: metrics.intakeEnabled ? 'rgba(45,212,191,0.4)' : 'rgba(251,191,36,0.4)',
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                  接单开关：{' '}
                  <span style={{ color: metrics.intakeEnabled ? '#5eead4' : '#fcd34d' }}>
                    {metrics.intakeEnabled ? '已开启（接收任务）' : '已暂停（紧急止损）'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                  服务状态：<strong className="mono">{labelOf(SERVICE_STATUS_LABELS, metrics.serviceStatus)}</strong> • Google 登录：{' '}
                  <strong style={{ color: metrics.googleOAuthConfigured ? '#5eead4' : '#fcd34d' }}>
                    {metrics.googleOAuthConfigured ? '已配置' : '待配置凭据'}
                  </strong>{' '}
                  • 链上支付：{' '}
                  <strong style={{ color: metrics.mainnetPaymentsEnabled ? '#5eead4' : '#fcd34d' }}>
                    {metrics.mainnetPaymentsEnabled ? '四链主网已开启' : '已暂停'}
                  </strong>{' '}
                  • 受限地区：<span className="mono">{metrics.territoryRestrictedPolicy}</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={metrics.intakeEnabled ? 'btn-amber' : 'btn-primary'}
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      async () => {
                        await api.updateAdminSettings({ intakeEnabled: !metrics.intakeEnabled });
                      },
                      metrics.intakeEnabled ? '已暂停接收新任务。' : '已恢复接收新任务。',
                    )
                  }
                >
                  {metrics.intakeEnabled ? '暂停接单' : '恢复接单'}
                </button>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      async () => {
                        await api.updateAdminSettings({ publicRegistrationEnabled: !metrics.publicRegistrationEnabled });
                      },
                      metrics.publicRegistrationEnabled ? '已暂停新用户注册。' : '已开放新用户注册。',
                    )
                  }
                >
                  {metrics.publicRegistrationEnabled ? '暂停新注册' : '开放注册'}
                </button>
              </div>
            </section>

            <section
              className="panel"
              style={{
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 12,
                borderColor: metrics.workers.some((w) => w.online) ? 'rgba(56,189,248,0.4)' : 'rgba(251,191,36,0.35)',
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Cpu size={15} style={{ color: 'var(--accent-cyan)' }} />
                  <span>
                    GPU 节点控制：{' '}
                    <span style={{ color: metrics.workerDesiredState === 'running' ? '#5eead4' : '#fcd34d' }}>
                      目标状态 {labelOf(SUPERVISOR_STATE_LABELS, metrics.workerDesiredState)}
                    </span>
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                  通过鉴权出站守护进程通信（零 SSH、零公网 :8195 暴露）。平滑停止会等待当前任务完成后退出，不影响工作站其他 AI 服务。
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || metrics.workerDesiredState === 'running'}
                  onClick={() =>
                    runAction(
                      async () => {
                        await api.controlWorker('start');
                      },
                      '已向 GPU 守护进程发送启动信号。',
                    )
                  }
                >
                  <Play size={14} />
                  <span>启动 GPU 节点</span>
                </button>
                <button
                  type="button"
                  className="btn-amber"
                  disabled={busy || metrics.workerDesiredState === 'stopped'}
                  onClick={() =>
                    runAction(
                      async () => {
                        await api.controlWorker('stop');
                      },
                      '已发送平滑停止信号，当前任务完成后节点将自动退出。',
                    )
                  }
                >
                  <Square size={14} />
                  <span>平滑停止节点</span>
                </button>
              </div>
            </section>
          </div>

          {/* 核心指标卡片：真实访客 vs 内部测试 */}
          <div className="admin-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))' }}>
            <div className="kpi-card">
              <div className="kpi-label">真实访客</div>
              <div className="kpi-value">{metrics.visitors.uniqueRealVisitors}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                24小时：{metrics.visitors.last24hVisitors} • 内部：{metrics.visitors.internalVisitors}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                桌面：{metrics.visitors.desktopVisitors} / 手机：{metrics.visitors.mobileVisitors}
                {(metrics.visitors.otherDeviceVisitors || 0) > 0 ? ` / 其他：${metrics.visitors.otherDeviceVisitors}` : ''}
                {' '}• 浏览量：{metrics.visitors.totalPageViews}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">真实注册用户</div>
              <div className="kpi-value" style={{ color: 'var(--accent-cyan)' }}>
                {metrics.userStats.realUsers}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                24小时活跃：{metrics.userStats.active24h} • 7日活跃：{metrics.userStats.active7d}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                内部：{metrics.userStats.internalUsers} • 封禁：{metrics.userStats.bannedUsers}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">真实生成任务</div>
              <div className="kpi-value">{metrics.jobsReal}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                今日配额：{metrics.jobsToday}/{metrics.dailyJobLimit}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                内部：{metrics.jobsInternal} • 总计：{metrics.counts.total || 0}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">成功率</div>
              <div className="kpi-value" style={{ color: '#5eead4' }}>
                {metrics.successRate}%
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                均值 {metrics.latency.avgSec}秒 • p50 {metrics.latency.p50Sec}秒 • p95 {metrics.latency.p95Sec}秒
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">真实模型下载</div>
              <div className="kpi-value">{metrics.downloads.generatedFullDownloads}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                独立任务：{metrics.downloads.uniqueJobsDownloaded} • 示例下载：{metrics.downloads.sampleDownloads}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                内部下载：{metrics.downloads.internalFullDownloads ?? 0}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">队列与节点</div>
              <div className="kpi-value">
                {metrics.queueDepth}/{metrics.maxQueueDepth}
              </div>
              <div style={{ fontSize: 11.5, color: metrics.workers.some((w) => w.online) ? '#5eead4' : '#fcd34d', marginTop: 4 }}>
                {metrics.workers.some((w) => w.online) ? '节点在线（单卡串行）' : '节点离线'}
              </div>
            </div>
          </div>

          {/* 运营限额与全局配额 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 12 }}>
              <span>运营限额与全局配额</span>
            </div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                默认免费额度
                <input type="number" min={0} max={50} className="input-field mono" style={{ width: 120 }} value={limitQuota} onChange={(e) => setLimitQuota(e.target.value)} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                最大队列长度
                <input type="number" min={1} max={50} className="input-field mono" style={{ width: 120 }} value={limitQueue} onChange={(e) => setLimitQueue(e.target.value)} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                每日任务上限
                <input type="number" min={1} max={1000} className="input-field mono" style={{ width: 120 }} value={limitDaily} onChange={(e) => setLimitDaily(e.target.value)} />
              </label>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    async () => {
                      await api.updateAdminSettings({
                        freeQuotaDefault: Number(limitQuota),
                        maxQueueDepth: Number(limitQueue),
                        dailyJobLimit: Number(limitDaily),
                      });
                    },
                    '运营限额已保存。',
                  )
                }
              >
                保存限额
              </button>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginInlineStart: 'auto' }}>
                24小时限流次数：{metrics.rateLimitEvents24h} • 各档用量：Fast:{metrics.jobsByTier?.fast || 0} / Std:{metrics.jobsByTier?.standard || 0} / HD:{metrics.jobsByTier?.high || 0}
              </span>
            </div>
          </section>

          {/* GPU 节点与守护进程监控 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 12 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Activity size={13} />
                GPU 节点与守护进程监控
              </span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>节点 ID</th>
                    <th>守护进程</th>
                    <th>工作进程</th>
                    <th>PID</th>
                    <th>GPU 与显存</th>
                    <th>利用率与温度</th>
                    <th>完成 / 失败</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.workers.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ color: 'var(--text-muted)' }}>暂无节点上报。</td>
                    </tr>
                  ) : (
                    metrics.workers.map((w) => (
                      <tr key={w.id}>
                        <td className="mono">{w.id}</td>
                        <td>
                          <span className={`tag ${w.supervisorOnline ? 'emerald' : 'rose'}`}>
                            {w.supervisorOnline
                              ? `${labelOf(SUPERVISOR_STATE_LABELS, w.supervisorState)} · ${fmtAgo(w.supervisorHeartbeatAt)}`
                              : `离线 · ${fmtAgo(w.supervisorHeartbeatAt)}`}
                          </span>
                        </td>
                        <td>
                          <span className={`tag ${w.online ? (w.status === 'yielding_gpu' || w.status === 'draining' ? 'amber' : 'emerald') : 'slate'}`}>
                            {w.online
                              ? `${labelOf(WORKER_STATUS_LABELS, w.status)} · ${fmtAgo(w.lastHeartbeatAt)}`
                              : `已停止 · ${fmtAgo(w.lastHeartbeatAt)}`}
                          </span>
                        </td>
                        <td className="mono">{w.workerPid || '—'}</td>
                        <td className="mono" style={{ fontSize: 11.5 }}>
                          {w.gpuStats?.name ? `${w.gpuStats.name} · ${w.gpuStats.memUsedMiB ?? '?'} / ${((w.gpuStats.memUsedMiB ?? 0) + (w.gpuStats.memFreeMiB ?? 0)) || '?'} MiB` : '—'}
                        </td>
                        <td className="mono" style={{ fontSize: 11.5 }}>
                          {w.gpuStats ? `${w.gpuStats.utilPct ?? 0}% · ${w.gpuStats.tempC ?? 0}°C` : '—'}
                        </td>
                        <td className="mono">{w.jobsCompleted} / {w.jobsFailed}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 三档生成参数配置 */}
          {presetDraft && (
            <section className="panel" style={{ padding: 18 }}>
              <div className="section-label" style={{ marginBottom: 12 }}>
                <span>三档生成参数配置（仅管理员可见，不对公网暴露）</span>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>档位</th>
                      <th>状态</th>
                      <th>预计耗时(秒)</th>
                      <th>步数</th>
                      <th>八叉树</th>
                      <th>目标面数</th>
                      <th>视角/分辨率</th>
                      <th>贴图(px)</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(['fast', 'standard', 'high'] as const).map((tierId) => {
                      const p = presetDraft[tierId];
                      if (!p) return null;
                      return (
                        <tr key={tierId}>
                          <td><strong>{p.labelZh}</strong>（{p.labelEn}）</td>
                          <td>
                            <button
                              type="button"
                              className={`tag ${p.enabled ? 'emerald' : 'amber'}`}
                              style={{ border: 'none', cursor: 'pointer' }}
                              disabled={busy}
                              onClick={() =>
                                runAction(
                                  async () => {
                                    await api.updateAdminSettings({
                                      qualityPresets: {
                                        [tierId]: { enabled: !p.enabled, status: !p.enabled ? 'active' : 'coming_soon' },
                                      },
                                    });
                                  },
                                  `${p.labelZh}档位已${!p.enabled ? '开启' : '关闭'}。`,
                                )
                              }
                            >
                              {p.enabled ? '已开启' : '已关闭'}
                            </button>
                          </td>
                          <td><input type="number" className="input-field mono" style={{ width: 64, padding: '4px 6px', fontSize: 12 }} value={p.estSec} onChange={(e) => updateDraftField(tierId, 'estSec', Number(e.target.value))} /></td>
                          <td><input type="number" className="input-field mono" style={{ width: 58, padding: '4px 6px', fontSize: 12 }} value={p.steps} onChange={(e) => updateDraftField(tierId, 'steps', Number(e.target.value))} /></td>
                          <td><input type="number" className="input-field mono" style={{ width: 66, padding: '4px 6px', fontSize: 12 }} value={p.octreeResolution} onChange={(e) => updateDraftField(tierId, 'octreeResolution', Number(e.target.value))} /></td>
                          <td><input type="number" className="input-field mono" style={{ width: 82, padding: '4px 6px', fontSize: 12 }} value={p.targetFaceNum} onChange={(e) => updateDraftField(tierId, 'targetFaceNum', Number(e.target.value))} /></td>
                          <td className="mono" style={{ fontSize: 11.5 }}>{p.maxNumView} / {p.mvResolution}</td>
                          <td><input type="number" className="input-field mono" style={{ width: 72, padding: '4px 6px', fontSize: 12 }} value={p.textureSize} onChange={(e) => updateDraftField(tierId, 'textureSize', Number(e.target.value))} /></td>
                          <td>
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ padding: '4px 9px', fontSize: 11.5 }}
                              disabled={busy}
                              onClick={() =>
                                runAction(
                                  async () => {
                                    await api.updateAdminSettings({
                                      qualityPresets: { [tierId]: p },
                                    });
                                  },
                                  `已保存${p.labelZh}档位参数。`,
                                )
                              }
                            >
                              保存
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* 注册账号管理 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 12 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Users size={13} />
                注册账号管理（{metrics.userStats.totalUsers}）
              </span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>用户</th>
                    <th>邮箱</th>
                    <th>免费额度（剩余/上限）</th>
                    <th>类型</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.users.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ color: 'var(--text-muted)' }}>暂无注册的 Google 账号。</td>
                    </tr>
                  ) : (
                    metrics.users.map((u) => (
                      <tr key={u.id}>
                        <td>{u.displayName}</td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{u.email || '—'}</td>
                        <td className="mono">{u.freeRemaining} / {u.freeLimit}</td>
                        <td>
                          <span className={`tag ${u.isInternal ? 'cyan' : 'slate'}`}>
                            {u.isInternal ? '内部测试' : '真实用户'}
                          </span>
                        </td>
                        <td>
                          <span className={`tag ${u.isBanned ? 'rose' : 'emerald'}`}>
                            {u.isBanned ? '已封禁' : '正常'}
                          </span>
                        </td>
                        <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ padding: '3px 8px', fontSize: 11 }}
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                async () => {
                                  await api.updateUser(u.id, { freeRemaining: u.freeRemaining + 1, freeLimit: Math.max(u.freeLimit, u.freeRemaining + 1) });
                                },
                                `已为 ${u.displayName} 增加 1 次免费额度。`,
                              )
                            }
                          >
                            +1 额度
                          </button>
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ padding: '3px 8px', fontSize: 11 }}
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                async () => {
                                  await api.updateUser(u.id, { isInternal: !u.isInternal });
                                },
                                `已将 ${u.displayName} 标记为${!u.isInternal ? '内部测试' : '真实用户'}。`,
                              )
                            }
                          >
                            {u.isInternal ? '标为真实' : '标为内部'}
                          </button>
                          <button
                            type="button"
                            className="btn-outline"
                            style={{ padding: '3px 8px', fontSize: 11, borderColor: u.isBanned ? 'rgba(52,211,153,0.4)' : 'rgba(251,113,133,0.4)' }}
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                async () => {
                                  await api.updateUser(u.id, { isBanned: !u.isBanned });
                                },
                                `${u.displayName} 已${!u.isBanned ? '封禁并吊销会话' : '解除封禁'}。`,
                              )
                            }
                          >
                            {u.isBanned ? '解封' : '封禁'}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 内容安全审核与失败原因 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
            <section className="panel" style={{ padding: 18 }}>
              <div className="section-label" style={{ marginBottom: 10 }}>
                <span>内容安全审核</span>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12.5 }}>
                <span className="tag emerald">通过：{metrics.moderation.allow}</span>
                <span className="tag amber">拒绝：{metrics.moderation.reject}</span>
                <span className="tag rose">异常（故障封闭）：{metrics.moderation.error}</span>
                {Object.entries(metrics.moderation.byCategory || {}).map(([cat, cnt]) => (
                  <span key={cat} className="tag slate">{cat}: {cnt}</span>
                ))}
              </div>
            </section>
            <section className="panel" style={{ padding: 18 }}>
              <div className="section-label" style={{ marginBottom: 10 }}>
                <span>失败与取消原因</span>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {Object.keys(metrics.failureReasons || {}).length === 0 ? (
                  <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>暂无失败记录。</span>
                ) : (
                  Object.entries(metrics.failureReasons).map(([code, cnt]) => (
                    <span key={code} className="tag rose mono">{code}: {cnt}</span>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* 投诉与下架工单 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 12 }}>
              <span>投诉与下架工单（{metrics.reports.length}）</span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>工单号</th>
                    <th>类型与任务</th>
                    <th>描述</th>
                    <th>状态</th>
                    <th>处理</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.reports.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ color: 'var(--text-muted)' }}>暂无投诉工单。</td>
                    </tr>
                  ) : (
                    metrics.reports.map((r) => (
                      <tr key={r.id}>
                        <td className="mono" style={{ fontSize: 11.5 }}>{r.id.slice(0, 12)}</td>
                        <td style={{ fontSize: 12 }}>
                          <div><span className="tag cyan">{r.reportType}</span></div>
                          {r.jobId && <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{r.jobId}</div>}
                        </td>
                        <td style={{ maxWidth: 280, fontSize: 12 }}>{r.description}</td>
                        <td>
                          <span className={`tag ${r.status === 'resolved' ? 'emerald' : r.status === 'dismissed' ? 'slate' : 'amber'}`}>
                            {labelOf(REPORT_STATUS_LABELS, r.status)}
                          </span>
                        </td>
                        <td style={{ minWidth: 230 }}>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              className="input-field"
                              style={{ padding: '4px 8px', fontSize: 11.5, minWidth: 120 }}
                              placeholder={r.resolutionNote || '处理备注…'}
                              value={reportNotes[r.id] ?? ''}
                              onChange={(e) => setReportNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                            />
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              disabled={busy}
                              onClick={() =>
                                runAction(
                                  async () => {
                                    await api.updateReport(r.id, { status: 'resolved', resolutionNote: reportNotes[r.id] || '已核查并处理。' });
                                  },
                                  `工单 ${r.id} 已标记处理。`,
                                )
                              }
                            >
                              标为已处理
                            </button>
                            {r.jobId && (
                              <button
                                type="button"
                                className="btn-outline"
                                style={{ padding: '3px 8px', fontSize: 11, borderColor: 'rgba(251,113,133,0.45)', color: '#fda4af' }}
                                disabled={busy}
                                onClick={() =>
                                  runAction(
                                    async () => {
                                      await api.updateReport(r.id, {
                                        status: 'resolved',
                                        resolutionNote: reportNotes[r.id] || '已清除文件并下架。',
                                        purgeJobAssets: true,
                                      });
                                    },
                                    `已清除任务 ${r.jobId} 的文件并完结工单。`,
                                  )
                                }
                              >
                                <Trash2 size={11} />
                                <span>清除文件并下架</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* V5 产能保护与防超卖控制 */}
          {metrics.capacity && (
            <section className="panel" style={{ padding: 18 }}>
              <div className="section-label" style={{ marginBottom: 10 }}>
                <span>产能保护与防超卖控制（30 天滚动窗口）</span>
                <span className="tag cyan mono">
                  剩余可售：{metrics.capacity.remainingSellableCredits} / {metrics.capacity.effectiveCap} 额度
                </span>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
                <span>月度总产能：<strong className="mono">{metrics.capacity.monthlyGrossCapacity}</strong></span>
                <span>安全上限：<strong className="mono">{metrics.capacity.maxSafeCap}</strong></span>
                <span>近30天已售：<strong className="mono">{metrics.capacity.sold30dCredits}</strong></span>
                <span>有效未消费：<strong className="mono">{metrics.capacity.activeUnconsumedCredits}</strong></span>
                <span>待确认订单：<strong className="mono">{metrics.capacity.pendingOrderCredits}</strong></span>
                <span>在用 Ultra：<strong className="mono">{metrics.capacity.activeUltraCount}/{metrics.capacity.ultraActiveLimit}</strong></span>
                <span>有效会员：<strong className="mono">Plus:{metrics.membershipsSummary?.plus || 0} / Pro:{metrics.membershipsSummary?.pro || 0} / Ultra:{metrics.membershipsSummary?.ultra || 0}</strong></span>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                  30 天付费额度上限
                  <input type="number" className="input-field mono" style={{ width: 140 }} value={cap30d} onChange={(e) => setCap30d(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                  月度预留免费/重试产能
                  <input type="number" className="input-field mono" style={{ width: 160 }} value={reserveMonthly} onChange={(e) => setReserveMonthly(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                  Ultra 同时在线上限
                  <input type="number" className="input-field mono" style={{ width: 130 }} value={ultraLimit} onChange={(e) => setUltraLimit(e.target.value)} />
                </label>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      async () => {
                        await api.updateAdminCapacity({
                          paidCredits30dCap: Number(cap30d),
                          reservedFreeRetryMonthly: Number(reserveMonthly),
                          ultraActiveLimit: Number(ultraLimit),
                        });
                      },
                      '产能上限已更新（已通过安全上限校验）。',
                    )
                  }
                >
                  保存产能设置
                </button>
              </div>
            </section>
          )}

          {/* V5 USDT/USDC 版本化定价管理 */}
          {priceDraft && metrics.pricingConfig && (
            <section className="panel" style={{ padding: 18 }}>
              <div className="section-label" style={{ marginBottom: 10 }}>
                <span>USDT / USDC 版本化定价管理（不追溯旧订单）</span>
                <span className="tag emerald mono">当前版本 v{metrics.pricingVersion || 1}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 12 }}>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>每月免费 Fast 次数
                  <input type="number" className="input-field mono" value={priceDraft.freeMonthly} onChange={(e) => setPriceDraft({ ...priceDraft, freeMonthly: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Plus 价格（USDT/C）
                  <input type="number" step="0.01" className="input-field mono" value={priceDraft.plusPrice} onChange={(e) => setPriceDraft({ ...priceDraft, plusPrice: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Plus 额度
                  <input type="number" className="input-field mono" value={priceDraft.plusCredits} onChange={(e) => setPriceDraft({ ...priceDraft, plusCredits: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Pro 价格（USDT/C）
                  <input type="number" step="0.01" className="input-field mono" value={priceDraft.proPrice} onChange={(e) => setPriceDraft({ ...priceDraft, proPrice: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Pro 额度
                  <input type="number" className="input-field mono" value={priceDraft.proCredits} onChange={(e) => setPriceDraft({ ...priceDraft, proCredits: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Ultra 价格（USDT/C）
                  <input type="number" step="0.01" className="input-field mono" value={priceDraft.ultraPrice} onChange={(e) => setPriceDraft({ ...priceDraft, ultraPrice: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Ultra 额度
                  <input type="number" className="input-field mono" value={priceDraft.ultraCredits} onChange={(e) => setPriceDraft({ ...priceDraft, ultraCredits: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>单次 Standard（USDT/C）
                  <input type="number" step="0.01" className="input-field mono" value={priceDraft.stdSingle} onChange={(e) => setPriceDraft({ ...priceDraft, stdSingle: e.target.value })} />
                </label>
                <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>单次 High-Def（USDT/C）
                  <input type="number" step="0.01" className="input-field mono" value={priceDraft.highSingle} onChange={(e) => setPriceDraft({ ...priceDraft, highSingle: e.target.value })} />
                </label>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="input-field"
                  style={{ maxWidth: 320 }}
                  placeholder="版本变更说明…"
                  value={pricingNote}
                  onChange={(e) => setPricingNote(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      async () => {
                        const base = metrics.pricingConfig!;
                        await api.updateAdminPricing({
                          note: pricingNote || '管理员后台调价',
                          config: {
                            ...base,
                            freeMonthlyFast: Number(priceDraft.freeMonthly),
                            singlePayMicro: {
                              standard: Math.round(Number(priceDraft.stdSingle) * 1_000_000),
                              high: Math.round(Number(priceDraft.highSingle) * 1_000_000),
                            },
                            plans: {
                              plus: { ...base.plans.plus, priceMicro: Math.round(Number(priceDraft.plusPrice) * 1_000_000), credits: Number(priceDraft.plusCredits) },
                              pro: { ...base.plans.pro, priceMicro: Math.round(Number(priceDraft.proPrice) * 1_000_000), credits: Number(priceDraft.proCredits) },
                              ultra: { ...base.plans.ultra, priceMicro: Math.round(Number(priceDraft.ultraPrice) * 1_000_000), credits: Number(priceDraft.ultraCredits) },
                            },
                          },
                        });
                        setPricingNote('');
                      },
                      '已发布新定价版本（不影响现有有效会员权益）。',
                    )
                  }
                >
                  发布新定价版本
                </button>
              </div>
              {metrics.pricingHistory && metrics.pricingHistory.length > 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 10 }}>
                  历史版本：{metrics.pricingHistory.slice(0, 5).map((h) => `v${h.version}（${h.note || '—'}）`).join(' · ')}
                </div>
              )}
            </section>
          )}

          {/* V5 四链主网收款与广告配置 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 10 }}>
              <span>四链主网收款（USDT / USDC）与广告配置</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <span className={`tag ${metrics.mainnetPaymentsEnabled ? 'emerald' : 'amber'}`}>
                  {metrics.mainnetPaymentsEnabled ? '主网已开启' : '已暂停'}
                </span>
                <span className={`tag ${metrics.adsConfig?.enabled ? 'amber' : 'slate'}`}>
                  广告：{metrics.adsConfig?.enabled ? '开启' : '关闭（默认）'}
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', flex: '1 1 280px' }}>
                收款 EVM 钱包地址（Arbitrum / Polygon / Base / BSC）
                <input className="input-field mono" value={testnetRecipient} onChange={(e) => setTestnetRecipient(e.target.value)} />
              </label>
              <button
                type="button"
                className="btn-outline"
                disabled={busy}
                onClick={() =>
                  runAction(
                    async () => {
                      await api.updateAdminPaymentConfig({ recipientAddress: testnetRecipient.trim() });
                    },
                    '收款钱包地址已更新。',
                  )
                }
              >
                保存地址
              </button>
              <button
                type="button"
                className={metrics.mainnetPaymentsEnabled ? 'btn-amber' : 'btn-primary'}
                disabled={busy}
                onClick={() =>
                  runAction(
                    async () => {
                      await api.updateAdminPaymentConfig({
                        paymentMode: metrics.mainnetPaymentsEnabled ? 'paused' : 'mainnet_live',
                      });
                    },
                    metrics.mainnetPaymentsEnabled ? '主网支付已暂停。' : '主网支付已恢复。',
                  )
                }
              >
                {metrics.mainnetPaymentsEnabled ? '暂停支付' : '恢复支付'}
              </button>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>订单号</th>
                    <th>项目与版本</th>
                    <th>金额</th>
                    <th>状态</th>
                    <th>交易哈希</th>
                  </tr>
                </thead>
                <tbody>
                  {!metrics.paymentOrders || metrics.paymentOrders.length === 0 ? (
                    <tr><td colSpan={5} style={{ color: 'var(--text-muted)' }}>暂无链上订单。</td></tr>
                  ) : (
                    metrics.paymentOrders.slice(0, 20).map((o) => (
                      <tr key={o.id}>
                        <td className="mono">{o.id.slice(0, 12)}</td>
                        <td>{o.planCode}（v{o.pricingVersion}）</td>
                        <td className="mono">{o.amountFormatted} {o.tokenSymbol}</td>
                        <td>
                          <span className={`tag ${o.status === 'fulfilled' ? 'emerald' : o.status === 'rejected' ? 'rose' : 'amber'}`}>
                            {labelOf(ORDER_STATUS_LABELS, o.status)}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: 11.5 }}>{o.txHash ? `${o.txHash.slice(0, 14)}…` : '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {metrics.paymentAnomalies && metrics.paymentAnomalies.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <div className="section-label" style={{ marginBottom: 8 }}>
                  <span>异常订单记录（{metrics.paymentAnomalies.length}）</span>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>编号</th><th>类型</th><th>订单与交易</th><th>状态</th><th>处理</th></tr>
                    </thead>
                    <tbody>
                      {metrics.paymentAnomalies.map((a) => (
                        <tr key={a.id}>
                          <td className="mono">{a.id.slice(0, 12)}</td>
                          <td><span className="tag rose">{a.anomalyType}</span></td>
                          <td className="mono" style={{ fontSize: 11 }}>{a.orderId || '—'} / {a.txHash ? `${a.txHash.slice(0, 10)}…` : '—'}</td>
                          <td>
                            <span className={`tag ${a.status === 'resolved' || a.status === 'refunded_manual' ? 'emerald' : 'amber'}`}>
                              {a.status === 'refunded_manual' ? '已人工退款' : labelOf(REPORT_STATUS_LABELS, a.status)}
                            </span>
                          </td>
                          <td style={{ display: 'flex', gap: 5 }}>
                            <input
                              className="input-field"
                              style={{ padding: '3px 7px', fontSize: 11, minWidth: 110 }}
                              placeholder="处理备注…"
                              value={anomalyNotes[a.id] ?? ''}
                              onChange={(e) => setAnomalyNotes((prev) => ({ ...prev, [a.id]: e.target.value }))}
                            />
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              disabled={busy}
                              onClick={() =>
                                runAction(
                                  async () => {
                                    await api.resolvePaymentAnomaly(a.id, { status: 'resolved', resolutionNote: anomalyNotes[a.id] || '已人工核查处理。' });
                                  },
                                  `异常记录 ${a.id} 已标记处理。`,
                                )
                              }
                            >
                              标为已处理
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          {/* 最近任务记录 */}
          <section className="panel" style={{ padding: 18 }}>
            <div className="section-label" style={{ marginBottom: 12 }}>
              <span>最近任务记录（仅元数据）</span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>任务 ID</th>
                    <th>档位</th>
                    <th>来源</th>
                    <th>状态</th>
                    <th>耗时</th>
                    <th>预览/完整大小</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.recentJobs.map((j) => (
                    <tr key={j.id}>
                      <td className="mono">{j.id.slice(0, 14)}…{j.removed ? '（已下架）' : ''}</td>
                      <td><span className="tag slate">{j.qualityTier}</span></td>
                      <td><span className={`tag ${j.isInternal ? 'cyan' : 'slate'}`}>{j.isInternal ? '内部' : '真实'}</span></td>
                      <td>
                        <span
                          className={`tag ${
                            j.status === 'succeeded' ? 'emerald' : j.status === 'failed' || j.status === 'timed_out' ? 'rose' : j.status === 'cancelled' ? 'slate' : 'cyan'
                          }`}
                        >
                          {labelOf(JOB_STATUS_LABELS, j.status)}
                        </span>
                      </td>
                      <td className="mono">{j.durationSec != null ? `${j.durationSec}秒` : '—'}</td>
                      <td className="mono">{formatBytes(j.previewSize)} / {formatBytes(j.fullSize)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn-outline"
                          style={{ padding: '3px 8px', fontSize: 11 }}
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              async () => {
                                await api.updateJob(j.id, { isInternal: !j.isInternal });
                              },
                              `已将任务 ${j.id.slice(0, 12)}… 标记为${!j.isInternal ? '内部测试' : '真实任务'}。`,
                            )
                          }
                        >
                          {j.isInternal ? '标为真实' : '标为内部'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}
export default AdminView;
