import {
  Check,
  CloudDownload,
  Copy,
  Download,
  RefreshCw,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import {useEffect, useState} from 'react';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';
import {idbCache} from '../services/indexedDb';
import {precacheForOfflineRide} from '../services/offlineSync';

export function PWAInstallButton({compact = false}: {compact?: boolean}) {
  const {isInstallable, isInstalled, isIOS, iosBrowser, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (isInstalled) return null;

  const currentUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard rejection
    }
  };

  return (
    <>
      {isInstallable ? (
        <button
          type="button"
          onClick={() => void install()}
          className={`inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'px-3 py-1.5 text-xs min-h-[38px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
          }`}
        >
          <Download className="w-4 h-4 text-amber-600" />
          Install Phone App
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'px-3 py-1.5 text-xs min-h-[38px]' : 'px-3.5 py-2 text-xs min-h-[40px]'
          }`}
        >
          <Smartphone className="w-4 h-4 text-amber-600" />
          {isIOS ? 'Add to iPhone Home' : 'iPhone Home App'}
        </button>
      )}

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-pwa-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3
                  id="ios-pwa-title"
                  className="text-lg font-semibold text-slate-900"
                >
                  Install to iPhone Home Screen
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Run Weekend Pulse full-screen from your Home Screen with live GPS &amp; offline trailhead cache
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                aria-label="Close guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS && iosBrowser === 'inapp' && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                In-app browsers (Gmail, Slack, Messages) hide iOS Home Screen installation. Copy the URL below and open it in <strong>Safari</strong> first.
              </div>
            )}

            {isIOS && iosBrowser === 'chrome' && (
              <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2.5 text-xs text-sky-900">
                Using Chrome on iPhone? Tap the <Share className="w-3.5 h-3.5 inline text-sky-700" /> <strong>Share</strong> icon in the top-right address bar, or open the copied URL in <strong>Safari</strong> for the best offline trailhead cache.
              </div>
            )}

            <ol className="mt-4 space-y-3 text-sm text-slate-700">
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-semibold text-amber-700 mt-0.5">
                  01
                </span>
                <span>
                  Open this Weekend Pulse URL in <strong>Safari</strong> on your iPhone (or iOS Chrome 16.4+).
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-semibold text-amber-700 mt-0.5">
                  02
                </span>
                <span className="flex items-center gap-1.5 flex-wrap">
                  Tap the <Share className="w-4 h-4 text-sky-600 inline" />{' '}
                  <strong>Share</strong> button in{' '}
                  {iosBrowser === 'chrome'
                    ? 'the top-right URL bar'
                    : "Safari's bottom toolbar"}
                  .
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono text-xs font-semibold text-amber-700 mt-0.5">
                  03
                </span>
                <span>
                  Scroll down, tap <strong>Add to Home Screen</strong>, and tap <strong>Add</strong>.
                </span>
              </li>
            </ol>

            {currentUrl && (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-slate-600 truncate">
                  {currentUrl}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1 shrink-0"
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
              className="mt-5 w-full min-h-[44px] rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflinePrepButton({
  variant = 'light',
}: {
  variant?: 'light' | 'dark-hero';
}) {
  const isOnline = useOnlineStatus();
  const [preparing, setPreparing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [summaryMsg, setSummaryMsg] = useState<string | null>(null);

  useEffect(() => {
    void idbCache.getLastOfflinePrepAt().then(setLastSyncedAt);
  }, []);

  const handlePrepare = async () => {
    if (!isOnline) return;
    setPreparing(true);
    try {
      const res = await precacheForOfflineRide();
      setLastSyncedAt(res.timestamp);
      setSummaryMsg(`Offline Ready (${res.routesCount} routes, ${res.eventsCount} rides)`);
      window.setTimeout(() => setSummaryMsg(null), 4000);
    } catch {
      setSummaryMsg('Offline cache unavailable');
      window.setTimeout(() => setSummaryMsg(null), 3000);
    } finally {
      setPreparing(false);
    }
  };

  const buttonClass =
    variant === 'dark-hero'
      ? 'inline-flex items-center gap-2 rounded-lg border border-white/30 bg-white/10 backdrop-blur-sm px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap shrink-0 min-h-[40px]'
      : 'inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]';

  return (
    <button
      type="button"
      disabled={!isOnline || preparing}
      onClick={() => void handlePrepare()}
      title={
        lastSyncedAt
          ? `Last cached for offline rides: ${new Date(lastSyncedAt).toLocaleString()}`
          : 'Download all routes, events, images, and roster into IndexedDB for 100% offline use'
      }
      className={buttonClass}
    >
      {summaryMsg ? (
        <>
          <Check className="w-4 h-4 text-emerald-400" />
          <span>{summaryMsg}</span>
        </>
      ) : (
        <>
          <CloudDownload
            className={`w-4 h-4 ${
              variant === 'dark-hero' ? 'text-emerald-400' : 'text-emerald-600'
            } ${preparing ? 'animate-pulse' : ''}`}
          />
          <span>
            {preparing
              ? 'Caching Offline...'
              : lastSyncedAt
                ? 'Offline Ready'
                : 'Prepare Offline'}
          </span>
        </>
      )}
    </button>
  );
}

export function OfflineIndicator({
  pendingSyncCount = 0,
  isSyncing = false,
  onSyncNow,
}: {
  pendingSyncCount?: number;
  isSyncing?: boolean;
  onSyncNow?: () => void;
}) {
  const isOnline = useOnlineStatus();

  if (isOnline && pendingSyncCount === 0) return null;

  return (
    <div
      className={`fixed bottom-20 md:bottom-4 left-4 z-50 flex items-center gap-2.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white shadow-lg ${
        !isOnline ? 'bg-amber-700' : 'bg-slate-900'
      }`}
    >
      {!isOnline ? (
        <>
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>
            100% Offline Mode · IndexedDB Active
            {pendingSyncCount > 0 ? ` (${pendingSyncCount} queued)` : ''}
          </span>
        </>
      ) : (
        <>
          <RefreshCw
            className={`w-3.5 h-3.5 shrink-0 ${isSyncing ? 'animate-spin' : ''}`}
          />
          <span>{pendingSyncCount} offline update(s) ready to sync</span>
          {onSyncNow && (
            <button
              type="button"
              disabled={isSyncing}
              onClick={onSyncNow}
              className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-500"
            >
              {isSyncing ? 'Syncing...' : 'Sync Now'}
            </button>
          )}
        </>
      )}
    </div>
  );
}
