import { useState } from 'react';
import { CheckCircle2, Flag, X } from 'lucide-react';
import { I18N, localizeApiError, type Lang } from '../i18n';
import { api } from '../api';

export function ReportModal({
  lang,
  activeJobId,
  onClose,
}: {
  lang: Lang;
  activeJobId: string | null;
  onClose: () => void;
}) {
  const t = I18N[lang];
  const [reportType, setReportType] = useState<'copyright' | 'illegal_content' | 'privacy' | 'other'>('copyright');
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticketId, setTicketId] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.submitReport({
        reportType,
        description,
        contact: contact.trim() || undefined,
        jobId: activeJobId || undefined,
      });
      setTicketId(res.reportId);
    } catch (err) {
      setError(localizeApiError(err, lang));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card" style={{ maxWidth: 510 }}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="mf-brand-mark">
              <Flag size={16} />
            </div>
            <div>
              <h2 className="modal-title">{t.reportTitle}</h2>
              <p className="modal-sub">{t.reportSub}</p>
            </div>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>

        <div className="notice-box">{t.reportNotice}</div>

        {ticketId ? (
          <div className="notice-box emerald" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <CheckCircle2 size={16} />
            <div>
              <div>{t.reportSuccess}</div>
              <div className="mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                Ticket ID: {ticketId}
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <select
              className="input-field"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as typeof reportType)}
            >
              <option value="copyright">{t.reportTypeCopyright}</option>
              <option value="illegal_content">{t.reportTypeIllegal}</option>
              <option value="privacy">{t.reportTypePrivacy}</option>
              <option value="other">{t.reportTypeOther}</option>
            </select>
            <textarea
              className="input-field"
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.reportDescPlaceholder}
              required
            />
            <input
              className="input-field"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder={t.reportContactPlaceholder}
            />
            {error && <div className="notice-box rose">{error}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn-outline" onClick={onClose}>
                {t.cancel}
              </button>
              <button type="submit" className="btn-primary" disabled={busy || description.trim().length < 10}>
                {t.reportSubmit}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
