import {Check, Copy, Download, Share, Smartphone, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {usePWAInstall} from '../hooks/usePWAInstall';
import {copyTextToClipboard} from '../services/clipboard';

export function PWAInstallButton({compact = false}: {compact?: boolean}) {
  const {isInstallable, isInstalled, isIOS, iosBrowser, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowIOSGuide(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showIOSGuide]);

  if (isInstalled) return null;

  const currentUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    const ok = await copyTextToClipboard(currentUrl);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    }
  };

  return (
    <>
      {isInstallable ? (
        <button
          type="button"
          onClick={() => void install()}
          className={`inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'px-2.5 py-1.5 text-xs min-h-[36px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
          }`}
        >
          <Download className="w-3.5 h-3.5 text-amber-600" />
          <span>Install App</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'px-2.5 py-1.5 text-xs min-h-[36px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
          }`}
        >
          <Smartphone className="w-3.5 h-3.5 text-amber-600" />
          <span>{compact ? 'Install App' : isIOS ? 'Add to Home Screen' : 'Phone App'}</span>
        </button>
      )}

      {showIOSGuide && (
        <div
          className="mt-2 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-4 shadow-md text-left"
          role="region"
          aria-labelledby="ios-pwa-title"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3
                id="ios-pwa-title"
                className="text-sm font-semibold text-slate-900"
              >
                Install to Home Screen
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Run Weekend Pulse full-screen with offline storage.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              aria-label="Close guide"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {isIOS && iosBrowser === 'inapp' && (
            <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Open this URL in <strong>Safari</strong> first to add it to your Home Screen.
            </div>
          )}

          <ol className="mt-3 space-y-2 text-xs text-slate-700">
            <li className="flex items-start gap-2">
              <span className="font-mono text-[11px] font-semibold text-amber-700 mt-0.5">
                01
              </span>
              <span>
                Open in <strong>Safari</strong> (iPhone) or <strong>Chrome</strong> (Android).
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-mono text-[11px] font-semibold text-amber-700 mt-0.5">
                02
              </span>
              <span className="flex items-center gap-1.5 flex-wrap">
                Tap <Share className="w-3.5 h-3.5 text-sky-600 inline" /> <strong>Share</strong>
                {iosBrowser === 'chrome' ? ' (top-right).' : '.'}
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-mono text-[11px] font-semibold text-amber-700 mt-0.5">
                03
              </span>
              <span>
                Tap <strong>Add to Home Screen</strong>.
              </span>
            </li>
          </ol>

          {currentUrl && (
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5 flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono text-slate-600 truncate">
                {currentUrl}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1 shrink-0"
              >
                {copiedUrl ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    Copy URL
                  </>
                )}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="mt-3 w-full min-h-[38px] rounded-xl bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
          >
            Done
          </button>
        </div>
      )}
    </>
  );
}
