import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Box,
  Clock,
  Download,
  ExternalLink,
  Eye,
  Loader2,
  LogOut,
  RefreshCw,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { I18N, type Lang } from '../i18n';
import { V4_I18N } from '../i18n-v4';
import { V5_I18N } from '../i18n-v5';
import { api, formatBytes, type JobDto, type UserDto } from '../api';
import type { ThemeMode } from '../theme';

const Viewer3D = lazy(() => import('./Viewer3D'));

type StatusFilter = 'all' | 'succeeded' | 'active' | 'ended';
type TierFilter = 'all' | 'fast' | 'standard' | 'high';

function isJobExpired(job: JobDto, now: number): boolean {
  return Boolean(job.expiresAt && job.expiresAt <= now);
}

function formatRemainingTime(expiresAt: number | null | undefined, now: number, isZh: boolean): string {
  if (!expiresAt) return isZh ? '保留 24 小时' : '24h retention';
  const diffMs = expiresAt - now;
  if (diffMs <= 0) return isZh ? '已过期，文件已自动清理' : 'Expired (auto-cleaned)';
  const hours = Math.floor(diffMs / 3600_000);
  const mins = Math.floor((diffMs % 3600_000) / 60_000);
  if (hours >= 1) return isZh ? `剩余 ${hours} 小时 ${mins} 分钟` : `${hours}h ${mins}m left`;
  return isZh ? `剩余 ${Math.max(1, mins)} 分钟` : `${Math.max(1, mins)}m left`;
}

function formatQuotaBadge(job: JobDto, isZh: boolean): string {
  if (job.quotaSource === 'membership') {
    const c = job.creditCost ?? 1;
    return isZh ? `会员 ${c} 额度` : `${c} cr`;
  }
  if (job.quotaSource === 'topup_balance') {
    const amt = ((job.amountMicroCost ?? 0) / 1_000_000).toFixed(2);
    return isZh ? `余额 ${amt} USDT/C` : `${amt} USDT/C`;
  }
  return isZh ? '免费额度' : 'Free';
}

function statusDisplay(job: JobDto, expired: boolean, isZh: boolean): { text: string; tone: string } {
  if (job.removed) return { text: isZh ? '已下架' : 'Removed', tone: 'rose' };
  if (job.status === 'succeeded') {
    return expired
      ? { text: isZh ? '已过期' : 'Expired', tone: 'slate' }
      : { text: isZh ? '已完成' : 'Ready', tone: 'emerald' };
  }
  if (job.status === 'processing') return { text: isZh ? '生成中' : 'Processing', tone: 'cyan' };
  if (job.status === 'queued') return { text: isZh ? '排队中' : 'Queued', tone: 'cyan' };
  if (job.status === 'cancelled') return { text: isZh ? '已取消' : 'Cancelled', tone: 'slate' };
  if (job.status === 'timed_out') return { text: isZh ? '已超时' : 'Timed Out', tone: 'rose' };
  return { text: isZh ? '失败' : 'Failed', tone: 'rose' };
}

export function AssetsPage({
  lang,
  theme,
  user,
  initialJobs,
  territoryRestricted,
  onSignInGoogle,
  onOpenInStudio,
  onDownloadJob,
  onCancelJob,
  onGoPricing,
  onLogout,
  onBack,
}: {
  lang: Lang;
  theme: ThemeMode;
  user: UserDto | null;
  initialJobs: JobDto[];
  territoryRestricted: boolean;
  onSignInGoogle: () => void;
  onOpenInStudio: (job: JobDto) => void;
  onDownloadJob: (job: JobDto) => Promise<void> | void;
  onCancelJob: (jobId: string) => Promise<void> | void;
  onGoPricing: () => void;
  onLogout: () => void;
  onBack: () => void;
}) {
  const t = I18N[lang];
  const v4 = V4_I18N[lang];
  const v5 = V5_I18N[lang];
  const isZh = lang === 'zh';

  const [jobs, setJobs] = useState<JobDto[]>(initialJobs);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'pbr' | 'clay'>('pbr');
  const [busyDownloadId, setBusyDownloadId] = useState<string | null>(null);

  useEffect(() => {
    setJobs(initialJobs);
  }, [initialJobs]);

  const fetchJobs = useCallback(async () => {
    if (!user) {
      setJobs([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.listJobs();
      setJobs(res.jobs || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : (isZh ? '加载生成历史失败。' : 'Failed to load asset history.'));
    } finally {
      setLoading(false);
    }
  }, [user, isZh]);

  useEffect(() => {
    if (user) {
      fetchJobs();
    }
  }, [user, fetchJobs]);

  const now = Date.now();

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      const tier = (j.qualityTier || 'fast') as TierFilter;
      if (tierFilter !== 'all' && tier !== tierFilter) return false;
      const expired = isJobExpired(j, now);
      if (statusFilter === 'succeeded') return j.status === 'succeeded' && !j.removed && !expired;
      if (statusFilter === 'active') return j.status === 'queued' || j.status === 'processing';
      if (statusFilter === 'ended') {
        return j.status === 'failed' || j.status === 'timed_out' || j.status === 'cancelled' || j.removed || (j.status === 'succeeded' && expired);
      }
      return true;
    });
  }, [jobs, statusFilter, tierFilter, now]);

  const selectedJob = useMemo(() => {
    if (!selectedJobId) return null;
    return jobs.find((j) => j.id === selectedJobId) || null;
  }, [jobs, selectedJobId]);

  const stats = useMemo(() => {
    let ready = 0;
    let active = 0;
    let ended = 0;
    for (const j of jobs) {
      const expired = isJobExpired(j, now);
      if (j.status === 'succeeded' && !j.removed && !expired) ready++;
      else if (j.status === 'queued' || j.status === 'processing') active++;
      else ended++;
    }
    return { total: jobs.length, ready, active, ended };
  }, [jobs, now]);

  const handleDownload = async (job: JobDto) => {
    setBusyDownloadId(job.id);
    try {
      await onDownloadJob(job);
    } finally {
      setBusyDownloadId(null);
    }
  };

  const memActive = Boolean(
    user &&
      user.membershipTier &&
      user.membershipTier !== 'free' &&
      user.membershipExpiresAt &&
      user.membershipExpiresAt > now,
  );

  const tierLabel = (tier?: string) =>
    tier === 'high' ? t.tierHigh : tier === 'standard' ? t.tierStandard : t.tierFast;

  return (
    <main className="mf-main" style={{ maxWidth: 1320 }}>
      <div className="hero-bar">
        <div>
          <button type="button" className="btn-ghost" onClick={onBack} style={{ paddingInlineStart: 0, marginBottom: 4 }}>
            <ArrowLeft size={14} />
            <span>{v5.navStudio}</span>
          </button>
          <h1 className="hero-title">{isZh ? '我的生成资产与历史' : 'My Generated Assets'}</h1>
          <p className="hero-sub">
            {isZh
              ? '所有生成任务均绑定您的 Google 账号私有保存，生成文件默认保留 24 小时后自动清理。'
              : 'All generation jobs are stored privately under your Google account and automatically cleaned up after 24 hours.'}
          </p>
        </div>

        {user && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn-outline" onClick={fetchJobs} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
              <span>{isZh ? '刷新记录' : 'Refresh'}</span>
            </button>
            <button type="button" className="btn-primary" onClick={onGoPricing}>
              <Sparkles size={14} />
              <span>{isZh ? '升级 / 购买额度' : 'Upgrade / Top Up'}</span>
            </button>
          </div>
        )}
      </div>

      {!user ? (
        <section className="panel" style={{ padding: 40, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, maxWidth: 520, margin: '24px auto' }}>
          <div className="mf-brand-mark" style={{ width: 48, height: 48, borderRadius: 14 }}>
            <User size={22} />
          </div>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {isZh ? '登录后查看您的专属 3D 资产历史' : 'Sign in to view your generated 3D assets'}
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
            {isZh
              ? '您的参考图缩略图、生成状态、3D 预览及 GLB 下载链接都会安全保存在当前 Google 账号下，并与其他用户完全隔离。'
              : 'Your reference thumbnails, job history, 3D previews, and signed GLB downloads are strictly isolated under your Google account.'}
          </p>
          <button type="button" className="btn-primary" onClick={onSignInGoogle}>
            <span>{v4.signInGoogle}</span>
          </button>
        </section>
      ) : (
        <>
          {/* Account & Quota Summary Bar */}
          <section className="panel assets-summary-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.displayName}
                  referrerPolicy="no-referrer"
                  style={{ width: 44, height: 44, borderRadius: '50%', objectFit: 'cover', border: '1px solid var(--border-strong)', flexShrink: 0 }}
                />
              ) : (
                <div className="mf-brand-mark" style={{ width: 44, height: 44, borderRadius: '50%', flexShrink: 0 }}>
                  <User size={18} />
                </div>
              )}
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user.displayName}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user.email || v4.accountTitle}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="tag slate mono">
                {v5.quotaMonthlyFree(user.freeRemaining, user.freeLimit)}
              </span>
              {user.freeNextResetAt && (
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {v5.quotaResetPrefix}: {new Date(user.freeNextResetAt).toISOString().slice(0, 10)}
                </span>
              )}
              {memActive ? (
                <span className="tag cyan">
                  {v5.quotaMemberCredits(String(user.membershipTier), user.membershipCreditsRemaining || 0, user.membershipCreditsLimit || 0)}
                </span>
              ) : (
                <span className="tag slate">{isZh ? '免费版' : 'Free Plan'}</span>
              )}
              {(user.topupBalanceMicro || 0) > 0 && (
                <span className="tag emerald mono">{v5.quotaTopupBal(user.topupBalanceFormatted || '0.00')}</span>
              )}
              <button type="button" className="btn-ghost" onClick={onLogout}>
                <LogOut size={14} />
                <span>{v4.signOutBtn}</span>
              </button>
            </div>
          </section>

          {territoryRestricted && (
            <div className="notice-box amber" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} />
              <span>
                {isZh
                  ? '当前网络地区受模型许可限制，缩略图预览、3D 加载与 GLB 下载暂不可用。'
                  : 'Previews and GLB downloads are restricted in your current region due to model licensing.'}
              </span>
            </div>
          )}

          {error && (
            <div className="notice-box rose" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          {/* Inline On-Demand 3D Inspector */}
          {selectedJob && selectedJob.status === 'succeeded' && !selectedJob.removed && !isJobExpired(selectedJob, now) && !territoryRestricted && (
            <section className="panel assets-inspector">
              <div className="assets-inspector-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0, fontSize: 16 }}>
                    {isZh ? '3D 在线预览' : 'Interactive 3D Preview'}
                  </h2>
                  <span className="tag cyan mono">#{selectedJob.id.slice(4, 12)}</span>
                  <span className="tag slate">{tierLabel(selectedJob.qualityTier)}</span>
                  {selectedJob.meshStats?.triangles ? (
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }} className="mono">
                      {selectedJob.meshStats.triangles.toLocaleString()} tris
                    </span>
                  ) : null}
                  {selectedJob.fullSize ? (
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }} className="mono">
                      {formatBytes(selectedJob.fullSize)}
                    </span>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn-outline" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => onOpenInStudio(selectedJob)}>
                    <ExternalLink size={13} />
                    <span>{isZh ? '在工作台打开' : 'Open in Studio'}</span>
                  </button>
                  <button type="button" className="btn-ghost" onClick={() => setSelectedJobId(null)} aria-label={t.close}>
                    <X size={16} />
                  </button>
                </div>
              </div>
              <div className="assets-inspector-viewer">
                <Suspense
                  fallback={
                    <div style={{ height: 420, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)' }}>
                      <Loader2 size={22} className="spin" />
                    </div>
                  }
                >
                  <Viewer3D
                    lang={lang}
                    theme={theme}
                    glbUrl={viewMode === 'pbr' ? selectedJob.fullViewUrl : selectedJob.previewUrl}
                    mode={viewMode}
                    canTogglePbr={true}
                    isLocked={false}
                    isSample={false}
                    meshStats={selectedJob.meshStats || null}
                    fileSize={viewMode === 'pbr' ? selectedJob.fullSize : selectedJob.previewSize}
                    onModeChange={setViewMode}
                    onPrimaryAction={() => handleDownload(selectedJob)}
                    primaryBusy={busyDownloadId === selectedJob.id}
                  />
                </Suspense>
              </div>
            </section>
          )}

          {/* Filter Bar */}
          <div className="assets-filter-bar">
            <div className="category-pills">
              {([
                { id: 'all', label: isZh ? `全部 (${stats.total})` : `All (${stats.total})` },
                { id: 'succeeded', label: isZh ? `已完成 (${stats.ready})` : `Ready (${stats.ready})` },
                { id: 'active', label: isZh ? `进行中 (${stats.active})` : `In Progress (${stats.active})` },
                { id: 'ended', label: isZh ? `已过期/失败 (${stats.ended})` : `Expired/Failed (${stats.ended})` },
              ] as const).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`cat-pill ${statusFilter === item.id ? 'active' : ''}`}
                  onClick={() => setStatusFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="seg-toggle" role="group" aria-label={isZh ? '按档位筛选' : 'Filter by tier'}>
              {([
                { id: 'all', label: isZh ? '全部档位' : 'All' },
                { id: 'fast', label: 'Fast' },
                { id: 'standard', label: 'Standard' },
                { id: 'high', label: 'High-Def' },
              ] as const).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`seg-btn ${tierFilter === item.id ? 'active' : ''}`}
                  onClick={() => setTierFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Asset Grid */}
          {loading && jobs.length === 0 ? (
            <div className="panel" style={{ padding: 48, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)' }}>
              <Loader2 size={24} className="spin" />
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="panel" style={{ padding: 48, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center', color: 'var(--text-secondary)' }}>
              <Box size={32} style={{ opacity: 0.5 }} />
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                {jobs.length === 0
                  ? (isZh ? '还没有生成记录' : 'No generated assets yet')
                  : (isZh ? '当前筛选条件下暂无记录' : 'No assets match this filter')}
              </div>
              <div style={{ fontSize: 12.5 }}>
                {isZh
                  ? '前往工作台上传图片即可生成 3D GLB 模型，所有资产都会在这里集中管理。'
                  : 'Head to Studio to upload an image and generate your first 3D GLB asset.'}
              </div>
              <button type="button" className="btn-primary" onClick={onBack}>
                <Sparkles size={14} />
                <span>{isZh ? '去工作台生成' : 'Open Studio'}</span>
              </button>
            </div>
          ) : (
            <div className="assets-grid">
              {filteredJobs.map((j) => {
                const expired = isJobExpired(j, now);
                const ready = j.status === 'succeeded' && !j.removed && !expired;
                const active = j.status === 'queued' || j.status === 'processing';
                const badge = statusDisplay(j, expired, isZh);
                const showImg = Boolean(j.inputThumbUrl && !brokenThumbs[j.id] && !expired && !j.removed && !territoryRestricted);

                return (
                  <article key={j.id} className={`panel asset-card ${selectedJobId === j.id ? 'selected' : ''}`}>
                    <div className="asset-card-media">
                      {showImg ? (
                        <img
                          src={j.inputThumbUrl!}
                          alt={`Asset ${j.id.slice(4, 12)}`}
                          loading="lazy"
                          onError={() => setBrokenThumbs((prev) => ({ ...prev, [j.id]: true }))}
                        />
                      ) : (
                        <div className="asset-card-placeholder">
                          <Box size={28} style={{ opacity: 0.55 }} />
                          <span>
                            {expired
                              ? (isZh ? '文件已过期清理' : 'Expired')
                              : j.removed
                                ? (isZh ? '已下架' : 'Removed')
                                : territoryRestricted
                                  ? (isZh ? '地区受限' : 'Restricted')
                                  : (isZh ? '暂无缩略图' : 'No Preview')}
                          </span>
                        </div>
                      )}
                      <div className="asset-card-badges">
                        <span className={`tag ${badge.tone}`}>{badge.text}</span>
                        <span className="tag slate">{tierLabel(j.qualityTier)}</span>
                      </div>
                    </div>

                    <div className="asset-card-body">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>
                          #{j.id.slice(4, 12)}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {formatQuotaBadge(j, isZh)}
                        </span>
                      </div>

                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        {new Date(j.createdAt).toLocaleString()}
                      </div>

                      <div className="asset-card-meta mono">
                        {j.processingSec != null && <span>{j.processingSec}s</span>}
                        {j.fullSize ? <span>{formatBytes(j.fullSize)}</span> : null}
                        {j.meshStats?.triangles ? <span>{j.meshStats.triangles.toLocaleString()} tris</span> : null}
                      </div>

                      {ready && (
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <Clock size={12} />
                          <span>{formatRemainingTime(j.expiresAt, now, isZh)}</span>
                        </div>
                      )}

                      {(j.status === 'failed' || j.status === 'timed_out' || j.status === 'cancelled') && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {j.errorMessage || (isZh ? '任务未完成' : 'Job did not complete')}
                          {j.refundedAt ? (isZh ? ' · 额度已退还' : ' · Refunded') : ''}
                        </div>
                      )}

                      <div className="asset-card-actions">
                        {active ? (
                          <>
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
                              onClick={() => onOpenInStudio(j)}
                            >
                              <Eye size={13} />
                              <span>{isZh ? '查看进度' : 'Track'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-ghost"
                              style={{ border: '1px solid var(--border-subtle)', padding: '7px 10px', fontSize: 12 }}
                              onClick={() => onCancelJob(j.id)}
                            >
                              <Trash2 size={13} />
                              <span>{t.cancelBtn}</span>
                            </button>
                          </>
                        ) : ready ? (
                          <>
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
                              disabled={territoryRestricted}
                              onClick={() => {
                                setSelectedJobId(j.id);
                                setViewMode('pbr');
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                            >
                              <Eye size={13} />
                              <span>{isZh ? '3D 预览' : 'Preview 3D'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-primary"
                              style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
                              disabled={territoryRestricted || busyDownloadId === j.id}
                              onClick={() => handleDownload(j)}
                            >
                              {busyDownloadId === j.id ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
                              <span>{isZh ? '下载 GLB' : 'GLB'}</span>
                            </button>
                          </>
                        ) : (
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {expired
                              ? (isZh ? '超过 24 小时已自动清理' : 'Auto-cleaned after 24h')
                              : j.removed
                                ? (isZh ? '资源已下架移除' : 'Asset removed')
                                : (isZh ? '无可用文件' : 'No file available')}
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </main>
  );
}
export default AssetsPage;
