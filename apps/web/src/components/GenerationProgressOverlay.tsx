import { AlertTriangle, CheckCircle2, RotateCcw, Sparkles } from 'lucide-react';
import { I18N, type Lang } from '../i18n';
import type { JobDto } from '../api';

interface GenerationProgressOverlayProps {
  lang: Lang;
  job: JobDto | null;
  submittingStage: 'idle' | 'uploading' | 'moderating';
  estimatedSec: number;
  emailNotifyEnabled?: boolean;
  onRetry: () => void;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function GenerationProgressOverlay({
  lang,
  job,
  submittingStage,
  estimatedSec,
  onRetry,
}: GenerationProgressOverlayProps) {
  const t = I18N[lang];

  if (submittingStage === 'idle' && (!job || job.status === 'cancelled')) return null;

  const isFailed = job && (job.status === 'failed' || job.status === 'timed_out');
  const isDone = job && job.status === 'succeeded';

  const elapsed = job ? job.processingSec ?? job.elapsedSec ?? 0 : 0;
  let stageIdx = 0;
  let pct = 5;
  let isOvertime = false;

  if (submittingStage === 'uploading') {
    stageIdx = 0;
    pct = 8;
  } else if (submittingStage === 'moderating') {
    stageIdx = 1;
    pct = 16;
  } else if (job?.status === 'queued') {
    stageIdx = 2;
    pct = 24;
  } else if (job?.status === 'processing') {
    stageIdx = elapsed >= estimatedSec * 0.88 ? 4 : 3;
    const ratio = estimatedSec > 0 ? elapsed / estimatedSec : 0;
    if (ratio >= 1) {
      pct = 94;
      isOvertime = true;
    } else {
      pct = Math.min(93, Math.round(26 + ratio * 67));
    }
  } else if (isDone) {
    stageIdx = 5;
    pct = 100;
  }

  const stageTitle = isFailed
    ? t.stageFailed
    : isDone
      ? t.stageDone
      : submittingStage === 'uploading'
        ? t.stageUploading
        : submittingStage === 'moderating'
          ? t.stageModerating
          : job?.status === 'queued'
            ? t.stageQueued(job.queuePosition || 1)
            : isOvertime
              ? t.stageOvertime
              : stageIdx === 4
                ? t.stageFinalizing
                : t.stageProcessing;

  const r = 68;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);
  const liquidTop = 100 - pct;

  return (
    <div className={`gen-overlay ${isDone ? 'done-fade' : ''}`} role="status" aria-live="polite">
      <div className="wire-orbit" aria-hidden="true">
        <div className="wire-ring r1" />
        <div className="wire-ring r2" />
        <div className="wire-ring r3" />
      </div>

      <div className="gen-card">
        {isFailed ? (
          <div className="gen-fail-icon">
            <AlertTriangle size={34} />
          </div>
        ) : (
          <div className="progress-orb">
            <svg viewBox="0 0 160 160" className="progress-svg">
              <defs>
                <linearGradient id="mfCyanGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#7dd3fc" />
                  <stop offset="55%" stopColor="#38bdf8" />
                  <stop offset="100%" stopColor="#0284c7" />
                </linearGradient>
                <clipPath id="orbInnerClip">
                  <circle cx="80" cy="80" r="59" />
                </clipPath>
              </defs>
              <g clipPath="url(#orbInnerClip)">
                <rect x="0" y="0" width="160" height="160" fill="rgba(12,17,28,0.88)" />
                <g
                  style={{
                    transform: `translateY(${(liquidTop / 100) * 118 + 20}px)`,
                    transition: 'transform 0.9s cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                >
                  <path
                    className="liquid-wave w1"
                    d="M -160 8 Q -120 -6 -80 8 T 0 8 T 80 8 T 160 8 T 240 8 T 320 8 V 180 H -160 Z"
                    fill="rgba(14,165,233,0.28)"
                  />
                  <path
                    className="liquid-wave w2"
                    d="M -160 12 Q -120 24 -80 12 T 0 12 T 80 12 T 160 12 T 240 12 T 320 12 V 180 H -160 Z"
                    fill="rgba(56,189,248,0.22)"
                  />
                </g>
              </g>
              <circle cx="80" cy="80" r={r} fill="none" stroke="rgba(148,179,214,0.16)" strokeWidth="7" />
              <circle
                cx="80"
                cy="80"
                r={r}
                fill="none"
                stroke="url(#mfCyanGrad)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={circ}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 80 80)"
                style={{ transition: 'stroke-dashoffset 0.8s ease' }}
              />
            </svg>
            <div className="progress-orb-center">
              {isDone ? (
                <CheckCircle2 size={32} style={{ color: '#38bdf8' }} />
              ) : (
                <>
                  <span className="progress-pct mono">{pct}%</span>
                  <span className="progress-est-tag">{t.estTag}</span>
                </>
              )}
            </div>
          </div>
        )}

        <div className="gen-title">{stageTitle}</div>

        {isFailed ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
            <div className="gen-sub" style={{ color: '#fca5a5' }}>
              {job?.errorMessage || t.refundConfirmed}
            </div>
            <button type="button" className="btn-primary" onClick={onRetry}>
              <RotateCcw size={15} />
              <span>{t.retryBtn}</span>
            </button>
          </div>
        ) : (
          <>
            <div className="gen-times mono">
              <span>
                {t.elapsedLabel}: <strong>{fmtTime(elapsed)}</strong>
              </span>
              <span style={{ opacity: 0.4 }}>·</span>
              <span>
                {t.estLabel}: <strong>~{fmtTime(estimatedSec)}</strong>
              </span>
            </div>

            <div className="gen-stages">
              {t.stages.map((label, i) => (
                <div
                  key={label}
                  className={`gen-stage-pill ${i < stageIdx || isDone ? 'done' : i === stageIdx ? 'active' : ''}`}
                >
                  {label}
                </div>
              ))}
            </div>

            <div className="gen-disclaimer">
              <Sparkles size={12} style={{ color: '#38bdf8', flexShrink: 0 }} />
              <span>{t.progressDisclaimer}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
