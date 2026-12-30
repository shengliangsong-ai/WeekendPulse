import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HardDrive,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {trackingSessionController} from '../services/sessionManager';
import type {LiveTrackingSnapshot, SpeedUnit} from '../types/tracking';

interface TrackStatusBannersProps {
  snapshot: LiveTrackingSnapshot;
  speedUnit: SpeedUnit;
  hasActiveOrPaused: boolean;
  storagePersisted: boolean | null;
  storagePromptDismissed: boolean;
  onStoragePersisted: (granted: boolean) => void;
  onDismissStoragePrompt: () => void;
  onSessionCompleted: (sessionId: string) => void;
}

export function TrackStatusBanners({
  snapshot,
  speedUnit,
  hasActiveOrPaused,
  storagePersisted,
  storagePromptDismissed,
  onStoragePersisted,
  onDismissStoragePrompt,
  onSessionCompleted,
}: TrackStatusBannersProps) {
  return (
    <>
      {snapshot.recoverableSession && !hasActiveOrPaused && (
        <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <RotateCcw className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h2 className="text-base font-bold text-slate-900">
                Unfinished Session Found
              </h2>
              <p className="text-sm text-slate-700 mt-0.5">
                {snapshot.recoverableSession.title} ·{' '}
                {formatDistance(snapshot.recoverableSession.totalDistanceM, speedUnit)}{' '}
                {distanceUnitLabel(speedUnit)} ·{' '}
                {formatElapsedClock(snapshot.recoverableSession.totalDurationSec)}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    snapshot.recoverableSession &&
                    void trackingSessionController.recoverExistingSession(
                      snapshot.recoverableSession
                    )
                  }
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 text-white font-semibold text-sm hover:bg-amber-700 transition-colors"
                >
                  RESUME TRACKING
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!snapshot.recoverableSession) return;
                    void trackingSessionController
                      .stopRecoverableOrInterruptedSession(snapshot.recoverableSession)
                      .then((done) => {
                        if (done) onSessionCompleted(done.id);
                      });
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 font-semibold text-sm hover:bg-slate-100 transition-colors"
                >
                  STOP TRACKING
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {snapshot.interruptedSession && !hasActiveOrPaused && (
        <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h2 className="text-sm font-bold text-rose-950">
                Previous Session Was Interrupted (&gt; 1 Hour Ago)
              </h2>
              <p className="text-xs text-rose-900 mt-1">
                &ldquo;{snapshot.interruptedSession.title}&rdquo; (
                {formatDistance(snapshot.interruptedSession.totalDistanceM, speedUnit)}{' '}
                {distanceUnitLabel(speedUnit)}) will not merge into a new trip. Save &amp; complete
                it cleanly, or resume it separately.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!snapshot.interruptedSession) return;
                    void trackingSessionController
                      .stopRecoverableOrInterruptedSession(snapshot.interruptedSession)
                      .then((done) => {
                        if (done) onSessionCompleted(done.id);
                      });
                  }}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
                >
                  Complete &amp; Save
                </button>
                <button
                  type="button"
                  onClick={() =>
                    snapshot.interruptedSession &&
                    void trackingSessionController.recoverExistingSession(
                      snapshot.interruptedSession
                    )
                  }
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50"
                >
                  Resume Separately
                </button>
                <button
                  type="button"
                  onClick={() => trackingSessionController.dismissInterruptedSession()}
                  className="min-h-[40px] px-3 py-2 text-xs font-medium text-rose-800 hover:underline"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {snapshot.maxDurationWarning && (
        <div className="rounded-2xl border border-amber-400 bg-amber-50 px-4 py-3 flex items-start gap-2.5">
          <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <p className="text-xs sm:text-sm font-medium text-amber-950">
            {snapshot.maxDurationWarning}
          </p>
        </div>
      )}

      {storagePersisted === false && !storagePromptDismissed && !hasActiveOrPaused && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-950">
          <span className="inline-flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-sky-600 shrink-0" />
            <span>Protect offline trips &amp; photos from automatic browser cleanup.</span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={async () => {
                const granted = await idbCache.requestPersistentStorage();
                onStoragePersisted(granted);
                if (!granted) onDismissStoragePrompt();
              }}
              className="px-2.5 py-1 rounded-lg bg-sky-600 text-white font-semibold hover:bg-sky-700"
            >
              Keep Safe
            </button>
            <button
              type="button"
              onClick={onDismissStoragePrompt}
              className="text-sky-700 hover:underline font-medium"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {snapshot.maxDurationBanner && (
        <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-emerald-950">
              {snapshot.maxDurationBanner}
            </p>
          </div>
          <button
            type="button"
            onClick={() => trackingSessionController.clearMaxDurationBanner()}
            className="text-xs font-semibold text-emerald-800 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {snapshot.backgroundGapWarning && (
        <div className="rounded-2xl border border-amber-400 bg-amber-50 p-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <p className="text-xs sm:text-sm font-medium text-amber-950">
              {snapshot.backgroundGapWarning}
            </p>
          </div>
          <button
            type="button"
            onClick={() => trackingSessionController.dismissBackgroundGapWarning()}
            className="text-xs font-semibold text-amber-900 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {snapshot.errorMessage && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>{snapshot.errorMessage}</span>
        </div>
      )}
    </>
  );
}
