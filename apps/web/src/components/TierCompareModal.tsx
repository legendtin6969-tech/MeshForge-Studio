import { Sparkles, X } from 'lucide-react';
import { I18N, type Lang } from '../i18n';
import { V4_I18N } from '../i18n-v4';
import type { QualityTierDto } from '../api';

export function TierCompareModal({
  lang,
  tiers,
  onClose,
}: {
  lang: Lang;
  tiers: QualityTierDto[];
  onClose: () => void;
}) {
  const t = I18N[lang];
  const v4 = V4_I18N[lang];
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card" style={{ maxWidth: 940 }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="mf-brand-mark">
              <Sparkles size={16} />
            </div>
            <div>
              <h2 className="modal-title">{v4.compareTiersTitle}</h2>
              <p className="modal-sub">{v4.compareTiersSub}</p>
            </div>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>

        <p>Archived source edition: the original generated comparison artwork is not redistributed. The bundled mock adapter uses synthetic placeholder geometry.</p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          {tiers.map((tier) => (
            <div key={tier.id} className="kpi-card" style={{ padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13.5 }}>
                  {tier.id === 'fast' ? t.tierFast : tier.id === 'standard' ? t.tierStandard : t.tierHigh}
                </strong>
                <span className={`tag ${tier.enabled ? 'emerald' : 'amber'}`}>
                  {tier.enabled ? `~${tier.estSec}s` : t.tierSoon}
                </span>
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                {tier.id === 'fast' ? v4.tierDescFast : tier.id === 'standard' ? v4.tierDescStandard : v4.tierDescHigh}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
export default TierCompareModal;
