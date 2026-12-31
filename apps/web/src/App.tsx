import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Download,
  Globe,
  Images,
  Loader2,
  LogOut,
  Moon,
  Play,
  Sparkles,
  Sun,
  UploadCloud,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { detectInitialLang, I18N, isRtlLang, LANG_LIST, localizeApiError, type Lang } from './i18n';
import { localizeErrorV4, V4_I18N } from './i18n-v4';
import { V5_I18N } from './i18n-v5';
import { applyTheme, getInitialTheme, type ThemeMode } from './theme';
import { api, formatBytes, type HealthDto, type JobDto, type UserDto } from './api';
import { ReportModal } from './components/ReportModal';
import { GenerationProgressOverlay } from './components/GenerationProgressOverlay';
import { TierCompareModal } from './components/TierCompareModal';

const Viewer3D = lazy(() => import('./components/Viewer3D'));
const AdminView = lazy(() => import('./components/AdminView').then((m) => ({ default: m.AdminView })));
const LegalPage = lazy(() => import('./components/LegalPage').then((m) => ({ default: m.LegalPage })));
const ShowcasePage = lazy(() => import('./components/ShowcasePage').then((m) => ({ default: m.ShowcasePage })));
const AssetsPage = lazy(() => import('./components/AssetsPage').then((m) => ({ default: m.AssetsPage })));
const PricingPage = lazy(() => import('./components/PricingPage').then((m) => ({ default: m.PricingPage })));

const SAMPLES = [
  {
    id: 'explorer',
    refUrl: '/samples/demo-a.png',
    thumbUrl: '/samples/demo-a.png',
    posterUrl: '/samples/demo-a.png',
    previewPbrUrl: '/samples/demo-pbr.glb',
    previewClayUrl: '/samples/demo-clay.glb',
    fullPbrUrl: '/samples/demo-pbr.glb',
    downloadName: 'meshforge-synthetic-demo-a.glb',
  },
  {
    id: 'owl',
    refUrl: '/samples/demo-b.png',
    thumbUrl: '/samples/demo-b.png',
    posterUrl: '/samples/demo-b.png',
    previewPbrUrl: '/samples/demo-pbr.glb',
    previewClayUrl: '/samples/demo-clay.glb',
    fullPbrUrl: '/samples/demo-pbr.glb',
    downloadName: 'meshforge-synthetic-demo-b.glb',
  },
] as const;

type Route = 'studio' | 'showcase' | 'assets' | 'pricing' | 'admin' | 'legal';

function resolveRoute(pathname: string): Route {
  if (pathname.startsWith('/admin')) return 'admin';
  if (pathname.startsWith('/legal')) return 'legal';
  if (pathname.startsWith('/showcase')) return 'showcase';
  if (pathname.startsWith('/assets') || pathname.startsWith('/account') || pathname.startsWith('/history')) return 'assets';
  if (pathname.startsWith('/pricing')) return 'pricing';
  return 'studio';
}

function GoogleIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.83z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.28 14.3a7.17 7.17 0 0 1 0-4.6V6.6H1.27a12 12 0 0 0 0 10.8l4.01-3.1z" />
      <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.6l4.01 3.1C6.23 6.86 8.88 4.75 12 4.75z" />
    </svg>
  );
}

export function App() {
  const [lang, setLang] = useState<Lang>(() => detectInitialLang());
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const t = I18N[lang];
  const v4 = V4_I18N[lang];
  const v5 = V5_I18N[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtlLang(lang) ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const [route, setRoute] = useState<Route>(() => resolveRoute(window.location.pathname));
  const [health, setHealth] = useState<HealthDto | null>(null);
  const [user, setUser] = useState<UserDto | null>(null);
  const [jobs, setJobs] = useState<JobDto[]>([]);
  const [sampleIdx, setSampleIdx] = useState<0 | 1>(0);
  const activeSample = SAMPLES[sampleIdx];

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFileUrl, setSelectedFileUrl] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [removeBg, setRemoveBg] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [authBanner, setAuthBanner] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [viewSource, setViewSource] = useState<'sample' | 'job'>('sample');
  const [viewMode, setViewMode] = useState<'clay' | 'pbr'>('pbr');
  const [interactive3dEnabled, setInteractive3dEnabled] = useState(false);
  const [qualityTier, setQualityTier] = useState<'fast' | 'standard' | 'high'>('fast');
  const [submittingStage, setSubmittingStage] = useState<'idle' | 'uploading' | 'moderating'>('idle');

  const [showCompareModal, setShowCompareModal] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idempotencyKeyRef = useRef('');
  const visitLoggedRef = useRef(false);

  const changeLang = (next: Lang) => {
    setLang(next);
    try {
      localStorage.setItem('mf_lang', next);
    } catch {
      // ignore storage errors
    }
  };

  const navigate = (target: Route) => {
    setRoute(target);
    const path =
      target === 'admin'
        ? '/admin'
        : target === 'legal'
          ? '/legal'
          : target === 'showcase'
            ? '/showcase'
            : target === 'assets'
              ? '/assets'
              : target === 'pricing'
                ? '/pricing'
                : '/';
    window.history.pushState({}, '', path);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  useEffect(() => {
    const onPop = () => setRoute(resolveRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Read OAuth redirect error query param if any
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    if (authErr) {
      setAuthBanner(v4.authErrors[authErr] || authErr);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [v4.authErrors]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const [h, me] = await Promise.all([api.getHealth(), api.getMe()]);
      setHealth(h);
      setUser(me.user);
      setJobs(me.recentJobs || []);
      if (!visitLoggedRef.current) {
        visitLoggedRef.current = true;
        api.trackVisit(window.innerWidth <= 640 ? 'mobile' : 'desktop').catch(() => {});
      }
      // If user clicked "Use Sample Image" before signing in, load it automatically
      try {
        if (me.user && sessionStorage.getItem('mf_pending_sample') === '1') {
          sessionStorage.removeItem('mf_pending_sample');
          const r = await fetch(SAMPLES[0].refUrl);
          if (r.ok) {
            const blob = await r.blob();
            const f = new File([blob], 'synthetic-demo-a.png', { type: 'image/png' });
            setSelectedFile(f);
            setSelectedFileUrl(URL.createObjectURL(f));
            setRemoveBg(false);
            idempotencyKeyRef.current = `idem_${crypto.randomUUID()}`;
          }
        }
      } catch {
        // ignore storage errors
      }
    } catch {
      // retry silently
    }
  }, []);

  useEffect(() => {
    refreshBootstrap();
  }, [refreshBootstrap]);

  // Periodic health polling (30s, pauses when tab is hidden)
  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden) return;
      api.getHealth().then(setHealth).catch(() => {});
    }, 30000);
    return () => clearInterval(id);
  }, []);

  // Soft prefetch pricing payload after initial studio paint so /pricing opens immediately
  useEffect(() => {
    const timer = setTimeout(() => {
      import('./components/PricingPage').then((m) => m.prefetchPricing()).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  const activeJob: JobDto | null = useMemo(() => {
    if (!activeJobId) return null;
    return jobs.find((j) => j.id === activeJobId) || null;
  }, [jobs, activeJobId]);

  useEffect(() => {
    if (!activeJob || (activeJob.status !== 'queued' && activeJob.status !== 'processing')) return;
    const timer = setInterval(async () => {
      try {
        const res = await api.getJob(activeJob.id);
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === res.job.id);
          return exists ? prev.map((j) => (j.id === res.job.id ? res.job : j)) : [res.job, ...prev];
        });
        if (res.job.status === 'succeeded') {
          setViewSource('job');
          setInteractive3dEnabled(true);
          setViewMode('pbr');
          api.getMe().then((me) => {
            setUser(me.user);
            setJobs(me.recentJobs || []);
          }).catch(() => {});
        } else if (res.job.status === 'failed' || res.job.status === 'cancelled' || res.job.status === 'timed_out') {
          api.getMe().then((me) => {
            setUser(me.user);
            setJobs(me.recentJobs || []);
          }).catch(() => {});
        }
      } catch {
        // ignore transient poll error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [activeJob]);

  const handleFileSelected = (file: File | null) => {
    setSubmitError(null);
    if (selectedFileUrl) URL.revokeObjectURL(selectedFileUrl);
    if (!file) {
      setSelectedFile(null);
      setSelectedFileUrl(null);
      idempotencyKeyRef.current = '';
      return;
    }
    const maxBytes = health?.config.maxUploadBytes || 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      setSubmitError(`Max ${Math.round(maxBytes / 1024 / 1024)} MB.`);
      return;
    }
    setSelectedFile(file);
    setSelectedFileUrl(URL.createObjectURL(file));
    idempotencyKeyRef.current = `idem_${crypto.randomUUID()}`;
  };

  const handleUseSampleFromShowcase = async (refUrl: string, slug: string) => {
    setSubmitError(null);
    if (!user) {
      try {
        sessionStorage.setItem('mf_pending_sample', refUrl);
      } catch {
        // ignore
      }
      navigate('studio');
      setAuthBanner(v4.samplePendingHint);
      return;
    }
    try {
      const r = await fetch(refUrl);
      if (!r.ok) throw new Error('Failed to load showcase reference image');
      const blob = await r.blob();
      const f = new File([blob], `${slug}.png`, { type: blob.type || 'image/png' });
      handleFileSelected(f);
      setRemoveBg(true);
      navigate('studio');
    } catch (err) {
      navigate('studio');
      setSubmitError(err instanceof Error ? err.message : 'Sample load failed.');
    }
  };

  const handleUseSampleImage = async () => {
    setSubmitError(null);
    if (!user) {
      try {
        sessionStorage.setItem('mf_pending_sample', '1');
      } catch {
        // ignore
      }
      setAuthBanner(v4.samplePendingHint);
      return;
    }
    try {
      const r = await fetch(activeSample.refUrl);
      if (!r.ok) throw new Error('Failed to load sample image');
      const blob = await r.blob();
      const f = new File([blob], `${activeSample.id}-ref.png`, { type: blob.type || 'image/png' });
      handleFileSelected(f);
      setRemoveBg(false);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Sample load failed.');
    }
  };

  const handleGoogleSignIn = () => {
    if (!health?.googleOAuthConfigured) {
      setAuthBanner(v4.oauthNotReady);
      return;
    }
    window.location.href = '/api/auth/google/start';
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setUser(null);
    setJobs([]);
    setActiveJobId(null);
    setViewSource('sample');
    refreshBootstrap();
  };

  const handleGenerate = async () => {
    if (!selectedFile || submitting || !user) return;
    setSubmitError(null);
    setSubmitting(true);
    setSubmittingStage('uploading');
    setInteractive3dEnabled(true);
    try {
      const modTimer = setTimeout(() => setSubmittingStage('moderating'), 600);
      const idemKey = idempotencyKeyRef.current || `idem_${crypto.randomUUID()}`;
      idempotencyKeyRef.current = idemKey;
      const res = await api.createJob(selectedFile, removeBg, idemKey, qualityTier);
      clearTimeout(modTimer);
      setSubmittingStage('idle');
      setActiveJobId(res.job.id);
      setViewSource('job');
      setViewMode('pbr');
      setUser(res.user);
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      if (!res.deduplicated) {
        idempotencyKeyRef.current = `idem_${crypto.randomUUID()}`;
      }
    } catch (e) {
      setSubmittingStage('idle');
      setSubmitError(localizeErrorV4(e, lang, localizeApiError));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (jobId: string) => {
    try {
      const res = await api.cancelJob(jobId);
      setUser(res.user);
      setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
    } catch (e) {
      setSubmitError(localizeErrorV4(e, lang, localizeApiError));
    }
  };

  const handleDownloadJob = async (job: JobDto) => {
    setDownloading(true);
    try {
      const tokenRes = await api.requestDownloadToken(job.id);
      const a = document.createElement('a');
      a.href = tokenRes.url;
      a.download = `meshforge-${job.id.slice(4, 12)}-pbr.glb`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setSubmitError(localizeErrorV4(e, lang, localizeApiError));
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadSampleFull = () => {
    if (health?.territoryRestricted) {
      setSubmitError(t.errors.TERRITORY_RESTRICTED);
      return;
    }
    api.trackSampleDownload().catch(() => {});
    const a = document.createElement('a');
    a.href = activeSample.fullPbrUrl;
    a.download = activeSample.downloadName;
    a.click();
  };

  const handleViewerPrimaryAction = async () => {
    if (viewSource === 'sample' || !activeJob) {
      handleDownloadSampleFull();
      return;
    }
    await handleDownloadJob(activeJob);
  };

  const freeRemaining = user?.freeRemaining ?? 0;
  const freeLimit = user?.freeLimit ?? 3;
  const serviceStatus = health?.serviceStatus ?? 'maintenance';
  const statusText =
    serviceStatus === 'available'
      ? t.statusAvailable
      : serviceStatus === 'busy'
        ? t.statusBusy
        : t.statusMaintenance;
  const statusDotCls = serviceStatus === 'available' ? '' : serviceStatus === 'busy' ? 'amber' : 'rose';
  const territoryRestricted = Boolean(health?.territoryRestricted);

  const isSampleView = viewSource === 'sample' || !activeJob || activeJob.status !== 'succeeded';
  const activeGlbUrl =
    territoryRestricted && isSampleView
      ? null
      : isSampleView
        ? viewMode === 'clay'
          ? activeSample.previewClayUrl
          : activeSample.previewPbrUrl
        : viewMode === 'pbr'
          ? activeJob.fullViewUrl
          : activeJob.previewUrl;

  const activeFileSize = isSampleView ? null : viewMode === 'pbr' ? activeJob.fullSize : activeJob.previewSize;

  const tierLabel = (id: 'fast' | 'standard' | 'high') =>
    id === 'fast' ? t.tierFast : id === 'standard' ? t.tierStandard : t.tierHigh;

  const publicTiers = health?.qualityTiers || [
    { id: 'fast' as const, labelEn: 'Fast', labelZh: '快速', status: 'active' as const, enabled: true, estSec: 75 },
    { id: 'standard' as const, labelEn: 'Standard', labelZh: '标准', status: 'coming_soon' as const, enabled: false, estSec: 95 },
    { id: 'high' as const, labelEn: 'High-Def', labelZh: '高清', status: 'coming_soon' as const, enabled: false, estSec: 130 },
  ];

  const stageOverlay =
    submittingStage !== 'idle' ||
    (viewSource === 'job' &&
      activeJob &&
      (activeJob.status === 'queued' ||
        activeJob.status === 'processing' ||
        activeJob.status === 'failed' ||
        activeJob.status === 'timed_out')) ? (
      <GenerationProgressOverlay
        lang={lang}
        job={submittingStage !== 'idle' ? null : activeJob}
        submittingStage={submittingStage}
        estimatedSec={publicTiers.find((q) => q.id === qualityTier)?.estSec || 75}
        onRetry={() => {
          setActiveJobId(null);
          setSubmitError(null);
          setViewSource('sample');
        }}
      />
    ) : null;

  return (
    <>
      <header className="mf-header">
        <div className="mf-header-inner">
          <button
            type="button"
            className="mf-brand"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
            onClick={() => navigate('studio')}
          >
            <div className="mf-brand-mark">
              <Box size={16} />
            </div>
            <span>{t.brand}</span>
          </button>

          <nav className="mf-nav-links" aria-label="Primary">
            <button type="button" className={`nav-tab ${route === 'studio' ? 'active' : ''}`} onClick={() => navigate('studio')}>
              {v5.navStudio}
            </button>
            <button type="button" className={`nav-tab ${route === 'showcase' ? 'active' : ''}`} onClick={() => navigate('showcase')}>
              {v5.navShowcase}
            </button>
            <button type="button" className={`nav-tab ${route === 'assets' ? 'active' : ''}`} onClick={() => navigate('assets')}>
              {v5.navAssets}
            </button>
            <button type="button" className={`nav-tab ${route === 'pricing' ? 'active' : ''}`} onClick={() => navigate('pricing')}>
              {v5.navPricing}
            </button>
          </nav>

          <div className="mf-header-actions">
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? v5.themeToggleLight : v5.themeToggleDark}
              title={theme === 'dark' ? v5.themeToggleLight : v5.themeToggleDark}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            {user ? (
              <button
                type="button"
                className={`quota-pill ${freeRemaining === 0 && !(user.membershipCreditsRemaining || 0) ? 'empty' : ''}`}
                onClick={() => navigate('assets')}
              >
                <span className={`dot ${freeRemaining === 0 && !(user.membershipCreditsRemaining || 0) ? 'amber' : ''}`} />
                <span>
                  {user.membershipTier && user.membershipTier !== 'free' && (user.membershipCreditsRemaining || 0) > 0
                    ? `${user.membershipTier.toUpperCase()} · ${user.membershipCreditsRemaining}`
                    : t.freeQuota(freeRemaining, freeLimit)}
                </span>
              </button>
            ) : (
              <button type="button" className="quota-pill hide-xs" onClick={handleGoogleSignIn}>
                <Sparkles size={12} />
                <span>{v4.signInGoogle}</span>
              </button>
            )}

            <label className="lang-select-wrap" aria-label="Language">
              <Globe size={13} />
              <select
                className="lang-select"
                value={lang}
                onChange={(e) => changeLang(e.target.value as Lang)}
                aria-label="Select language"
              >
                {LANG_LIST.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>

            {user && (
              <>
                <button type="button" className="btn-ghost hide-xs" onClick={() => navigate('assets')}>
                  <User size={14} />
                  <span>{v4.accountBtn}</span>
                </button>
                <button type="button" className="btn-ghost hide-xs" onClick={handleLogout}>
                  <LogOut size={14} />
                  <span>{v4.signOutBtn}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <Suspense
        fallback={
          <main className="mf-main" style={{ display: 'grid', placeItems: 'center', minHeight: 360 }}>
            <Loader2 size={24} className="spin" style={{ color: '#38bdf8' }} />
          </main>
        }
      >
        {route === 'admin' ? (
          <AdminView onBack={() => navigate('studio')} />
        ) : route === 'legal' ? (
          <LegalPage lang={lang} onBack={() => navigate('studio')} onOpenReport={() => setShowReport(true)} />
        ) : route === 'showcase' ? (
          <ShowcasePage
            lang={lang}
            theme={theme}
            territoryRestricted={territoryRestricted}
            onUseSampleImage={handleUseSampleFromShowcase}
            onBack={() => navigate('studio')}
          />
        ) : route === 'assets' ? (
          <AssetsPage
            lang={lang}
            theme={theme}
            user={user}
            initialJobs={jobs}
            territoryRestricted={territoryRestricted}
            onSignInGoogle={handleGoogleSignIn}
            onOpenInStudio={(job) => {
              setActiveJobId(job.id);
              setViewSource('job');
              setInteractive3dEnabled(true);
              setViewMode('pbr');
              navigate('studio');
            }}
            onDownloadJob={handleDownloadJob}
            onCancelJob={handleCancel}
            onGoPricing={() => navigate('pricing')}
            onLogout={handleLogout}
            onBack={() => navigate('studio')}
          />
        ) : route === 'pricing' ? (
          <PricingPage
            lang={lang}
            user={user}
            onUserUpdated={(u) => setUser(u)}
            onSignInGoogle={handleGoogleSignIn}
            onBack={() => navigate('studio')}
          />
        ) : (
          <main className="mf-main">
            <div className="hero-bar">
              <div>
                <h1 className="hero-title">{t.heroTitle}</h1>
                <p className="hero-sub">{t.heroSub}</p>
              </div>
              <div className="worker-badge">
                <span className={`dot ${statusDotCls}`} />
                <span>{statusText}</span>
                {health && health.queueDepth > 0 && (
                  <span style={{ color: '#fcd34d' }}>· {t.queueCount(health.queueDepth)}</span>
                )}
              </div>
            </div>

            {territoryRestricted && (
              <div className="status-card warning" style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start', color: 'var(--warn-text)' }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      {health?.territoryReason === 'unknown_region' ? v5.unknownRegionTitle : t.territoryTitle}
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 3, opacity: 0.92 }}>
                      {health?.territoryReason === 'unknown_region' ? v5.unknownRegionBody : t.territoryBody}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {authBanner && (
              <div className="status-card warning" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: '#fef3c7' }}>{authBanner}</span>
                <button type="button" className="btn-ghost" onClick={() => setAuthBanner(null)} aria-label={t.close}>
                  <X size={14} />
                </button>
              </div>
            )}

            <div className="studio-grid">
              {/* Left Controls Panel */}
              <aside className="panel controls-panel">
                {!user ? (
                  <>
                    <div className="section-label">
                      <span>{v4.signInCardTitle}</span>
                      <span className="tag emerald">3 FREE</span>
                    </div>

                    <div className="status-card" style={{ gap: 10, padding: 15, borderColor: 'rgba(56,189,248,0.28)' }}>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{v4.signInCardBody}</div>
                      <button type="button" className="google-btn" onClick={handleGoogleSignIn}>
                        <GoogleIcon />
                        <span>{v4.signInGoogle}</span>
                      </button>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>{v4.signInAutoNote}</div>
                    </div>

                    <div className="section-label" style={{ marginTop: 2 }}>
                      <span>{v4.refTo3dHeading}</span>
                    </div>

                    <div className="ref-compare-card">
                      <img
                        src={activeSample.thumbUrl}
                        alt={activeSample.id === 'explorer' ? v4.sampleExplorerLabel : v4.sampleOwlLabel}
                        width={256}
                        height={256}
                        style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', borderRadius: 8, background: '#141c2b' }}
                      />
                      <span style={{ color: '#38bdf8', fontWeight: 700, fontSize: 16 }}>
                        {isRtlLang(lang) ? '←' : '→'}
                      </span>
                      <img
                        src={activeSample.posterUrl}
                        alt="3D preview"
                        width={256}
                        height={256}
                        style={{ width: '100%', aspectRatio: '1/1', objectFit: 'cover', borderRadius: 8, background: '#0b101b' }}
                      />
                    </div>

                    <button type="button" className="use-sample-btn" onClick={handleUseSampleImage}>
                      <Sparkles size={14} />
                      <span>{v4.useSampleBtn}</span>
                    </button>

                    <button type="button" className="btn-outline" onClick={() => setShowCompareModal(true)} style={{ width: '100%' }}>
                      <Images size={14} />
                      <span>{v4.compareTiersBtn}</span>
                    </button>

                    <div className="section-label" style={{ marginTop: 2 }}>
                      <span>{t.showcaseSection}</span>
                    </div>
                    {SAMPLES.map((s, idx) => (
                      <button
                        key={s.id}
                        type="button"
                        className={`sample-card ${sampleIdx === idx && isSampleView ? 'active' : ''}`}
                        onClick={() => {
                          setSampleIdx(idx as 0 | 1);
                          setViewSource('sample');
                          setViewMode('pbr');
                        }}
                      >
                        <img src={s.thumbUrl} alt={s.id} width={48} height={48} className="sample-thumb" />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                            {s.id === 'explorer' ? v4.sampleExplorerLabel : v4.sampleOwlLabel}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{t.sampleSub}</div>
                        </div>
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    <div className="section-label">
                      <span>{t.uploadSection}</span>
                      <span style={{ fontSize: 11, textTransform: 'none', letterSpacing: 0 }}>PNG · JPG · WebP</span>
                    </div>

                    <div
                      className={`dropzone ${dragging ? 'dragging' : ''}`}
                      onClick={() => fileInputRef.current?.click()}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragging(false);
                        const f = e.dataTransfer.files?.[0];
                        if (f) handleFileSelected(f);
                      }}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        hidden
                        onChange={(e) => handleFileSelected(e.target.files?.[0] || null)}
                      />
                      {selectedFileUrl ? (
                        <>
                          <img src={selectedFileUrl} alt="Upload preview" className="dropzone-preview" />
                          <button
                            type="button"
                            className="dropzone-clear"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFileSelected(null);
                            }}
                            aria-label="Remove image"
                          >
                            <X size={14} />
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="dropzone-icon">
                            <UploadCloud size={22} />
                          </div>
                          <div className="dropzone-title">{t.dropTitle}</div>
                          <div className="dropzone-hint">{t.dropHint}</div>
                        </>
                      )}
                    </div>

                    <button type="button" className="use-sample-btn" onClick={handleUseSampleImage}>
                      <Sparkles size={14} />
                      <span>{v4.useSampleBtn}</span>
                    </button>

                    <div className="section-label">
                      <span>{t.qualityTierLabel}</span>
                      <button
                        type="button"
                        className="footer-link"
                        style={{ fontSize: 10.5, textTransform: 'none', letterSpacing: 0 }}
                        onClick={() => setShowCompareModal(true)}
                      >
                        {v4.compareTiersBtn}
                      </button>
                    </div>
                    <div className="tier-grid" role="radiogroup" aria-label={t.qualityTierLabel}>
                      {publicTiers.map((tier) => (
                        <button
                          key={tier.id}
                          type="button"
                          className={`tier-btn ${qualityTier === tier.id ? 'active' : ''}`}
                          disabled={!tier.enabled}
                          onClick={() => tier.enabled && setQualityTier(tier.id)}
                        >
                          <span className="tier-name">{tierLabel(tier.id)}</span>
                          <span className="tier-meta">
                            {!tier.enabled
                              ? t.tierSoon
                              : user?.membershipTier && user.membershipTier !== 'free' && (user.membershipCreditsRemaining || 0) > 0
                                ? `~${tier.estSec}s · ${v5.tierCostCredits(tier.creditCost || (tier.id === 'high' ? 3 : tier.id === 'standard' ? 2 : 1))}`
                                : tier.id === 'fast'
                                  ? `~${tier.estSec}s · ${v5.tierCostFree}`
                                  : `~${tier.estSec}s · ${v5.tierCostSingle(tier.singlePayFormatted || (tier.id === 'high' ? '0.29' : '0.15'))}`}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="toggle-row">
                      <span>{t.removeBg}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={removeBg}
                        className={`switch ${removeBg ? 'on' : ''}`}
                        onClick={() => setRemoveBg((v) => !v)}
                      >
                        <span className="switch-knob" />
                      </button>
                    </div>

                    {health && !health.intakeEnabled && (
                      <div className="status-card warning" style={{ fontSize: 12 }}>
                        <div style={{ display: 'flex', gap: 7, alignItems: 'flex-start', color: '#fcd34d' }}>
                          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>{t.intakeClosedNotice}</span>
                        </div>
                      </div>
                    )}

                    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 11.5, color: '#98a2b3', lineHeight: 1.45, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={rightsConfirmed}
                        onChange={(e) => setRightsConfirmed(e.target.checked)}
                        style={{ marginTop: 2 }}
                      />
                      <span>{t.rightsConfirm}</span>
                    </label>

                    <button
                      type="button"
                      className="btn-primary"
                      disabled={
                        !selectedFile ||
                        submitting ||
                        !rightsConfirmed ||
                        !health?.intakeEnabled ||
                        territoryRestricted ||
                        (qualityTier === 'fast' && freeRemaining <= 0 && (user.membershipCreditsRemaining || 0) < 1) ||
                        (qualityTier !== 'fast' &&
                          (user.membershipCreditsRemaining || 0) < (qualityTier === 'high' ? 3 : 2) &&
                          (user.topupBalanceMicro || 0) < (qualityTier === 'high' ? 290_000 : 150_000))
                      }
                      onClick={handleGenerate}
                      style={{ width: '100%' }}
                    >
                      {submitting ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                      <span>
                        {submitting
                          ? t.generatingBtn
                          : qualityTier === 'fast' && freeRemaining <= 0 && (user.membershipCreditsRemaining || 0) < 1
                            ? t.quotaUsedBtn
                            : t.generateBtn}
                      </span>
                    </button>

                    {submitError && (
                      <div className="status-card error">
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', color: '#fda4af', fontWeight: 600 }}>
                          <AlertTriangle size={14} />
                          <span>{submitError}</span>
                        </div>
                      </div>
                    )}

                    {activeJob && (
                      <div
                        className={`status-card ${
                          activeJob.status === 'failed' || activeJob.status === 'timed_out'
                            ? 'error'
                            : activeJob.status === 'succeeded'
                              ? 'success'
                              : ''
                        }`}
                      >
                        {activeJob.status === 'queued' && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontWeight: 600 }}>{t.stageQueued(activeJob.queuePosition)}</span>
                            <button type="button" className="btn-ghost" onClick={() => handleCancel(activeJob.id)}>
                              {t.cancelBtn}
                            </button>
                          </div>
                        )}
                        {activeJob.status === 'processing' && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                              <Loader2 size={13} className="spin" />
                              {t.stageProcessing}
                            </span>
                            <span className="mono" style={{ fontSize: 11.5, color: '#98a2b3' }}>
                              {activeJob.elapsedSec}s
                            </span>
                          </div>
                        )}
                        {(activeJob.status === 'failed' || activeJob.status === 'timed_out') && (
                          <div style={{ fontSize: 12, color: '#fecdd3' }}>
                            <XCircle size={14} style={{ verticalAlign: 'middle', marginInlineEnd: 5 }} />
                            {activeJob.errorMessage} {t.refundConfirmed}
                          </div>
                        )}
                        {activeJob.status === 'cancelled' && (
                          <div style={{ fontSize: 12, color: '#cbd5e1' }}>
                            <strong>{t.cancelledTitle}</strong> — {t.refundConfirmed}
                          </div>
                        )}
                        {activeJob.status === 'succeeded' && (
                          <div style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 12 }}>
                            <CheckCircle2 size={15} style={{ color: '#6ee7b7', flexShrink: 0 }} />
                            <span>{t.readyUnlocked}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="section-label" style={{ marginTop: 2 }}>
                      <span>{t.historySection}</span>
                      <button type="button" className="footer-link" style={{ fontSize: 10.5 }} onClick={() => navigate('assets')}>
                        {lang === 'zh' ? '查看全部' : v4.accountBtn}
                      </button>
                    </div>
                    {jobs.slice(0, 5).map((j) => (
                      <button
                        key={j.id}
                        type="button"
                        className={`history-item ${activeJobId === j.id && viewSource === 'job' ? 'active' : ''}`}
                        onClick={() => {
                          setActiveJobId(j.id);
                          setViewSource('job');
                          setInteractive3dEnabled(true);
                          setViewMode('pbr');
                        }}
                      >
                        <span className="mono">{j.id.slice(4, 12)}</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {j.fullSize ? <span style={{ color: '#667085' }}>{formatBytes(j.fullSize)}</span> : null}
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
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </aside>

              {/* Right Stage: Fast Static WebP Poster → On-Demand Lightweight 3D Preview → Separate Full PBR Download */}
              {interactive3dEnabled && !territoryRestricted ? (
                <Suspense
                  fallback={
                    <section className="panel stage-panel" aria-label="3D Asset Viewer">
                      <div className="stage-canvas-wrap">
                        <img src={activeSample.posterUrl} alt={v4.sampleExplorerLabel} className="stage-poster-img" />
                        {stageOverlay}
                        <div className="viewer-loading">
                          <Loader2 size={18} className="spin" />
                          <span>{t.decoding3d}</span>
                        </div>
                      </div>
                    </section>
                  }
                >
                  <Viewer3D
                    lang={lang}
                    theme={theme}
                    glbUrl={activeGlbUrl}
                    posterUrl={isSampleView ? activeSample.posterUrl : undefined}
                    mode={viewMode}
                    canTogglePbr={true}
                    isLocked={false}
                    isSample={isSampleView}
                    meshStats={isSampleView ? null : activeJob?.meshStats || null}
                    fileSize={activeFileSize}
                    onModeChange={setViewMode}
                    onPrimaryAction={handleViewerPrimaryAction}
                    primaryBusy={downloading}
                    overlay={stageOverlay}
                  />
                </Suspense>
              ) : (
                <section className="panel stage-panel" aria-label="3D Asset Preview">
                  <div className="stage-overlay-top">
                    <div className="hud-pill pbr">
                      <Sparkles size={13} />
                      <span>{t.posterBadge}</span>
                    </div>
                    <div className="hud-pill mono">
                      <Box size={13} style={{ opacity: 0.7 }} />
                      <span>GLB 2.0</span>
                    </div>
                  </div>
                  <div className="stage-canvas-wrap">
                    <img
                      src={activeSample.posterUrl}
                      alt={activeSample.id === 'explorer' ? v4.sampleExplorerLabel : v4.sampleOwlLabel}
                      width={800}
                      height={800}
                      fetchPriority="high"
                      className="stage-poster-img"
                    />
                    {stageOverlay}
                    {!territoryRestricted && !stageOverlay && (
                      <button
                        type="button"
                        className="btn-outline poster-load-btn"
                        onClick={() => setInteractive3dEnabled(true)}
                      >
                        <Play size={14} />
                        <span>{t.load3dBtn}</span>
                      </button>
                    )}
                  </div>
                  <div className="stage-footer-bar">
                    <div className="viewer-tools">
                      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {activeSample.id === 'explorer' ? v4.sampleExplorerLabel : v4.sampleOwlLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={handleDownloadSampleFull}
                      disabled={territoryRestricted}
                    >
                      <Download size={15} />
                      <span>{t.downloadFullBtn}</span>
                    </button>
                  </div>
                </section>
              )}
            </div>
          </main>
        )}
      </Suspense>

      <footer className="mf-footer">
        <div>{t.footerSummary}</div>
        <div className="mf-footer-links">
          <button type="button" className="footer-link" onClick={() => navigate('legal')}>
            {t.footerLegal}
          </button>
          <button type="button" className="footer-link" onClick={() => setShowReport(true)}>
            {t.footerReport}
          </button>
          <button type="button" className="footer-link" onClick={() => navigate('admin')}>
            {t.footerAdmin}
          </button>
        </div>
      </footer>

      {showCompareModal && (
        <TierCompareModal lang={lang} tiers={publicTiers} onClose={() => setShowCompareModal(false)} />
      )}
      {showReport && (
        <ReportModal lang={lang} activeJobId={activeJobId} onClose={() => setShowReport(false)} />
      )}
    </>
  );
}
export default App;
