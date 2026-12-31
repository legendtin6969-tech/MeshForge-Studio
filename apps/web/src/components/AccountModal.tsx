import { Download, Eye, LogOut, Trash2, User, X } from 'lucide-react';
import { I18N, type Lang } from '../i18n';
import { V4_I18N } from '../i18n-v4';
import { V5_I18N } from '../i18n-v5';
import { formatBytes, type JobDto, type UserDto } from '../api';

export function AccountModal({
  lang,
  user,
  jobs,
  onClose,
  onViewJob,
  onDownloadJob,
  onCancelJob,
  onLogout,
}: {
  lang: Lang;
  user: UserDto;
  jobs: JobDto[];
  onClose: () => void;
  onViewJob: (job: JobDto) => void;
  onDownloadJob: (job: JobDto) => void;
  onCancelJob: (jobId: string) => void;
  onLogout: () => void;
}) {
  const t = I18N[lang];
  const v4 = V4_I18N[lang];
  const v5 = V5_I18N[lang];
  const memActive = Boolean(user.membershipTier && user.membershipTier !== 'free' && user.membershipExpiresAt && user.membershipExpiresAt > Date.now());
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card" style={{ maxWidth: 680, maxHeight: '88vh', overflowY: 'auto' }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.displayName}
                referrerPolicy="no-referrer"
                style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover', border: '1px solid rgba(56,189,248,0.4)' }}
              />
            ) : (
              <div className="mf-brand-mark" style={{ width: 42, height: 42, borderRadius: '50%' }}>
                <User size={18} />
              </div>
            )}
            <div>
              <h2 className="modal-title">{user.displayName}</h2>
              <p className="modal-sub">{user.email || v4.accountTitle}</p>
            </div>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>

        <div className="account-quota-card">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{v4.accountQuotaLabel}</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
              {v5.quotaMonthlyFree(user.freeRemaining, user.freeLimit)}
              {user.freeReserved > 0 && (
                <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--accent-amber)', marginInlineStart: 8 }}>
                  ({user.freeReserved} {v4.accountReserved})
                </span>
              )}
            </div>
            {user.freeNextResetAt && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {v5.quotaResetPrefix}: {new Date(user.freeNextResetAt).toISOString().slice(0, 10)} UTC
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
              {memActive ? (
                <span className="tag cyan">
                  {v5.quotaMemberCredits(String(user.membershipTier), user.membershipCreditsRemaining || 0, user.membershipCreditsLimit || 0)}
                  {user.membershipExpiresAt ? ` · ${v5.quotaExpiresPrefix} ${new Date(user.membershipExpiresAt).toISOString().slice(0, 10)}` : ''}
                </span>
              ) : (
                <span className="tag slate">Free Plan</span>
              )}
              {(user.topupBalanceMicro || 0) > 0 && (
                <span className="tag emerald mono">{v5.quotaTopupBal(user.topupBalanceFormatted || '0.00')}</span>
              )}
            </div>
          </div>
          <button type="button" className="btn-outline" onClick={onLogout}>
            <LogOut size={14} />
            <span>{v4.signOutBtn}</span>
          </button>
        </div>

        <div className="notice-box" style={{ fontSize: 12 }}>
          {v4.accountRetentionNote}
        </div>

        <div className="section-label" style={{ marginTop: 4 }}>
          <span>{t.historySection}</span>
          <span className="mono">{jobs.length}</span>
        </div>

        {jobs.length === 0 ? (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 13, color: '#98a2b3', border: '1px dashed rgba(148,179,214,0.2)', borderRadius: 12 }}>
            {v4.accountNoJobs}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {jobs.map((j) => {
              const tierLabel =
                j.qualityTier === 'high' ? t.tierHigh : j.qualityTier === 'standard' ? t.tierStandard : t.tierFast;
              const isExpired = j.expiresAt ? Date.now() > j.expiresAt : false;
              return (
                <div key={j.id} className="account-job-row">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {j.id.slice(4, 12)}
                      </span>
                      <span
                        className={`tag ${
                          j.status === 'succeeded'
                            ? 'emerald'
                            : j.status === 'failed' || j.status === 'timed_out'
                              ? 'rose'
                              : j.status === 'cancelled'
                                ? 'slate'
                                : 'cyan'
                        }`}
                      >
                        {j.status}
                      </span>
                      <span className="tag slate">{tierLabel}</span>
                      {j.removed && <span className="tag rose">{v4.accountRemoved}</span>}
                    </div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 3 }}>
                      {new Date(j.createdAt).toLocaleString()}
                      {j.processingSec != null ? ` · ${j.processingSec}s` : ''}
                      {j.fullSize ? ` · ${formatBytes(j.fullSize)}` : ''}
                      {j.meshStats?.triangles ? ` · ${j.meshStats.triangles.toLocaleString()} tris` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    {(j.status === 'queued' || j.status === 'processing') && (
                      <button
                        type="button"
                        className="btn-outline"
                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                        onClick={() => onCancelJob(j.id)}
                      >
                        <Trash2 size={12} />
                        <span>{t.cancelBtn}</span>
                      </button>
                    )}
                    {j.status === 'succeeded' && !j.removed && !isExpired && (
                      <>
                        <button
                          type="button"
                          className="btn-outline"
                          style={{ padding: '5px 10px', fontSize: 11.5 }}
                          onClick={() => {
                            onViewJob(j);
                            onClose();
                          }}
                        >
                          <Eye size={12} />
                          <span>{v4.accountViewBtn}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          style={{ padding: '5px 10px', fontSize: 11.5 }}
                          onClick={() => onDownloadJob(j)}
                        >
                          <Download size={12} />
                          <span>GLB</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
export default AccountModal;
