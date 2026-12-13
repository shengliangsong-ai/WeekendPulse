import {Check, Copy, Download, QrCode, Share2, X} from 'lucide-react';
import QRCode from 'qrcode';
import {useEffect, useState} from 'react';

interface ShareQrModalProps {
  title: string;
  subtitle?: string;
  url: string;
  onClose: () => void;
}

export function ShareQrModal({title, subtitle, url, onClose}: ShareQrModalProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [qrError, setQrError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setQrError(null);
    QRCode.toDataURL(url, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((generated) => {
        if (!cancelled) setDataUrl(generated);
      })
      .catch(() => {
        if (!cancelled) setQrError('Could not render QR code for this link.');
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  const handleDownloadPng = () => {
    if (!dataUrl) return;
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${slug || 'weekend-pulse'}-qr.png`;
    a.click();
  };

  const handleNativeShare = async () => {
    if (!navigator.share) return;
    try {
      await navigator.share({
        title: `${title} — Weekend Pulse`,
        text: subtitle || 'Join our weekend outdoor crew session',
        url,
      });
    } catch {
      // User dismissed share sheet
    }
  };

  const canNativeShare = typeof navigator !== 'undefined' && 'share' in navigator;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`QR Code for ${title}`}
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 mb-1">
              <QrCode className="w-3.5 h-3.5" />
              Meetup QR Share
            </div>
            <h3 className="text-base font-bold text-slate-900 truncate">{title}</h3>
            {subtitle && (
              <p className="text-xs text-slate-500 mt-0.5 truncate">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR dialog"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col items-center justify-center">
          {qrError ? (
            <p className="text-xs text-red-700 text-center py-8">{qrError}</p>
          ) : dataUrl ? (
            <img
              src={dataUrl}
              alt={`QR code linking to ${url}`}
              className="w-56 h-56 rounded-lg bg-white p-2 border border-slate-200"
            />
          ) : (
            <div className="w-56 h-56 rounded-lg bg-slate-200 animate-pulse" />
          )}
          <p className="mt-3 text-[11px] text-slate-500 text-center">
            Point an iPhone or Android camera here at Saturday meetup to open this link directly.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-mono text-slate-600 truncate">
          {url}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Link
              </>
            )}
          </button>
          <button
            type="button"
            disabled={!dataUrl}
            onClick={handleDownloadPng}
            className="min-h-[40px] rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Save QR PNG
          </button>
        </div>

        {canNativeShare && (
          <button
            type="button"
            onClick={() => void handleNativeShare()}
            className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share via Phone Sheet
          </button>
        )}
      </div>
    </div>
  );
}
