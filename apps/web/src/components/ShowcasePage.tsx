import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Download,
  Loader2,
  Play,
  Sparkles,
} from 'lucide-react';
import type { Lang } from '../i18n';
import { V5_I18N } from '../i18n-v5';
import { api, formatBytes, type ShowcaseCaseDto } from '../api';
import { Viewer3D } from './Viewer3D';
import type { ThemeMode } from '../theme';

type TierId = 'fast' | 'standard' | 'high';

const CATEGORY_ORDER = ['all', 'mecha', 'prop', 'character', 'animal', 'furniture', 'vehicle', 'machinery', 'architecture'];

let cachedShowcaseCases: ShowcaseCaseDto[] | null = null;

export function ShowcasePage({
  lang,
  theme,
  territoryRestricted,
  onUseSampleImage,
  onBack,
}: {
  lang: Lang;
  theme: ThemeMode;
  territoryRestricted: boolean;
  onUseSampleImage: (refUrl: string, slug: string) => void;
  onBack: () => void;
}) {
  const v5 = V5_I18N[lang];
  const isZh = lang === 'zh';

  const [cases, setCases] = useState<ShowcaseCaseDto[]>(() => cachedShowcaseCases || []);
  const [loading, setLoading] = useState(() => !cachedShowcaseCases);
  const [selectedCat, setSelectedCat] = useState('all');
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [activeTier, setActiveTier] = useState<TierId>('high');
  const [interactiveLoaded, setInteractiveLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!cachedShowcaseCases) setLoading(true);
    api
      .getShowcaseCatalog()
      .then((cat) => {
        if (!alive) return;
        const list = Array.isArray(cat.cases) ? cat.cases : [];
        if (list.length > 0) cachedShowcaseCases = list;
        setCases(list);
      })
      .catch(() => {
        if (!alive || cachedShowcaseCases) return;
        setCases([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    if (selectedCat === 'all') return cases;
    return cases.filter((c) => c.category === selectedCat);
  }, [cases, selectedCat]);

  const activeCase = useMemo(() => {
    if (!activeSlug) return null;
    return cases.find((c) => c.slug === activeSlug) || null;
  }, [cases, activeSlug]);

  const selectCase = (slug: string) => {
    setActiveSlug(slug);
    setActiveTier('standard');
    setInteractiveLoaded(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (activeCase) {
    const tierData = activeCase.tiers[activeTier];
    const title = isZh ? activeCase.titleZh : activeCase.titleEn;

    return (
      <main className="mf-main" style={{ maxWidth: 1320 }}>
        <div className="hero-bar">
          <div>
            <button
              type="button"
              className="btn-ghost"
              style={{ paddingInlineStart: 0, marginBottom: 6 }}
              onClick={() => {
                setActiveSlug(null);
                setInteractiveLoaded(false);
              }}
            >
              <ArrowLeft size={14} />
              <span>{v5.showcaseBackToGrid}</span>
            </button>
            <h1 className="hero-title">{title}</h1>
            <p className="hero-sub">
              {v5.showcaseCats[activeCase.category] || activeCase.category} · Seed {activeCase.seed}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary"
              onClick={() => onUseSampleImage(activeCase.refFullUrl, activeCase.slug)}
            >
              <Sparkles size={14} />
              <span>{v5.showcaseUseRef}</span>
            </button>
          </div>
        </div>

        <div className="showcase-detail-grid">
          <aside className="panel" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="section-label">
              <span>{v5.showcaseRefLabel}</span>
            </div>
            <img
              src={activeCase.refThumbUrl}
              alt={title}
              className="showcase-ref-img"
            />

            <div className="section-label">
              <span>{isZh ? '切换真实生成档位' : 'Select Real Tier Output'}</span>
            </div>
            <div className="showcase-tier-cards">
              {(['fast', 'standard', 'high'] as TierId[]).map((tid) => {
                const tm = activeCase.tiers[tid];
                const label = tid === 'fast' ? 'Fast' : tid === 'standard' ? 'Standard' : 'High-Def';
                return (
                  <button
                    key={tid}
                    type="button"
                    className={`showcase-tier-item ${activeTier === tid ? 'active' : ''}`}
                    onClick={() => setActiveTier(tid)}
                  >
                    <img src={tm.thumbUrl} alt={`${title} ${label}`} width={52} height={52} className="sample-thumb" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {tm.elapsedSec}s · {tm.triangles.toLocaleString()} tris · {tm.textureRes}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="metrics-mini-grid">
              <div className="metric-mini">
                <span>{v5.showcaseMetricTime}</span>
                <strong className="mono">{tierData.elapsedSec}s</strong>
              </div>
              <div className="metric-mini">
                <span>{v5.showcaseMetricTris}</span>
                <strong className="mono">{tierData.triangles.toLocaleString()}</strong>
              </div>
              <div className="metric-mini">
                <span>{v5.showcaseMetricTex}</span>
                <strong className="mono">{tierData.textureRes}</strong>
              </div>
              <div className="metric-mini">
                <span>{v5.showcaseMetricSize}</span>
                <strong className="mono">{formatBytes(tierData.bytes)}</strong>
              </div>
            </div>

            <a
              href={territoryRestricted ? undefined : tierData.glbUrl}
              download={territoryRestricted ? undefined : `${activeCase.slug}-${activeTier}.glb`}
              className="btn-outline"
              style={{
                width: '100%',
                textDecoration: 'none',
                opacity: territoryRestricted ? 0.45 : 1,
                pointerEvents: territoryRestricted ? 'none' : 'auto',
              }}
            >
              <Download size={14} />
              <span>{v5.showcaseDownloadTier}</span>
            </a>
          </aside>

          {interactiveLoaded && !territoryRestricted ? (
            <Viewer3D
              lang={lang}
              theme={theme}
              glbUrl={tierData.glbUrl}
              posterUrl={tierData.thumbUrl}
              mode="pbr"
              canTogglePbr={false}
              isLocked={false}
              isSample={true}
              meshStats={{
                vertices: tierData.vertices,
                triangles: tierData.triangles,
                meshes: 1,
                materials: 1,
                textures: 1,
                hasPbrTextures: true,
              }}
              fileSize={tierData.bytes}
              onModeChange={() => {}}
              onPrimaryAction={() => {
                const a = document.createElement('a');
                a.href = tierData.glbUrl;
                a.download = `${activeCase.slug}-${activeTier}.glb`;
                a.click();
              }}
            />
          ) : (
            <section className="panel stage-panel" aria-label="Showcase Preview">
              <div className="stage-overlay-top">
                <div className="hud-pill pbr">
                  <Sparkles size={13} />
                  <span>{activeTier.toUpperCase()} · WebP</span>
                </div>
                <div className="hud-pill mono">
                  <Box size={13} />
                  <span>{formatBytes(tierData.bytes)}</span>
                </div>
              </div>
              <div className="stage-canvas-wrap">
                <img src={tierData.thumbUrl} alt={title} className="stage-poster-img" />
                {!territoryRestricted && (
                  <button
                    type="button"
                    className="btn-outline poster-load-btn"
                    onClick={() => setInteractiveLoaded(true)}
                  >
                    <Play size={14} />
                    <span>{v5.showcaseLoadInteractive}</span>
                  </button>
                )}
              </div>
              <div className="stage-footer-bar">
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {title} — {activeTier.toUpperCase()} ({tierData.triangles.toLocaleString()} tris, {tierData.textureRes})
                </span>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={territoryRestricted}
                  onClick={() => setInteractiveLoaded(true)}
                >
                  <Play size={14} />
                  <span>{v5.showcaseLoadInteractive}</span>
                </button>
              </div>
            </section>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="mf-main" style={{ maxWidth: 1360 }}>
      <div className="hero-bar">
        <div>
          <button type="button" className="btn-ghost" onClick={onBack} style={{ paddingInlineStart: 0, marginBottom: 6 }}>
            <ArrowLeft size={14} />
            <span>{v5.navStudio}</span>
          </button>
          <h1 className="hero-title">{v5.showcaseTitle}</h1>
          <p className="hero-sub">{v5.showcaseSub}</p>
        </div>
        <div className="worker-badge mono">
          <span>{cases.length} / 20</span>
        </div>
      </div>

      <div className="category-pills">
        {CATEGORY_ORDER.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`cat-pill ${selectedCat === cat ? 'active' : ''}`}
            onClick={() => setSelectedCat(cat)}
          >
            {cat === 'all' ? v5.showcaseAllCat : v5.showcaseCats[cat] || cat}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="panel" style={{ padding: 48, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)' }}>
          <Loader2 size={24} className="spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="panel" style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)' }}>
          {v5.showcaseEmpty}
        </div>
      ) : (
        <div className="showcase-grid">
          {filtered.map((c) => {
            const title = isZh ? c.titleZh : c.titleEn;
            return (
              <article key={c.slug} className="showcase-card panel">
                <button
                  type="button"
                  className="showcase-card-media"
                  onClick={() => selectCase(c.slug)}
                >
                  <img
                    src={c.refThumbUrl}
                    alt={`${title} reference`}
                    loading="lazy"
                    width={256}
                    height={256}
                  />
                  <img
                    src={c.tiers.high.thumbUrl}
                    alt={`${title} 3D high-def`}
                    loading="lazy"
                    width={256}
                    height={256}
                  />
                </button>
                <div className="showcase-card-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{title}</h2>
                    <span className="tag slate">{v5.showcaseCats[c.category] || c.category}</span>
                  </div>
                  <div className="showcase-card-meta mono">
                    <span>F: {c.tiers.fast.elapsedSec}s</span>
                    <span>S: {c.tiers.standard.elapsedSec}s</span>
                    <span>H: {c.tiers.high.elapsedSec}s</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn-outline" style={{ flex: 1, padding: '7px 10px', fontSize: 12 }} onClick={() => selectCase(c.slug)}>
                      {v5.showcaseLoadInteractive}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ border: '1px solid var(--border-subtle)', padding: '7px 10px', fontSize: 12 }}
                      onClick={() => onUseSampleImage(c.refFullUrl, c.slug)}
                      title={v5.showcaseUseRef}
                    >
                      <Sparkles size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
export default ShowcasePage;
