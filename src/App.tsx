import {
  Camera,
  Compass,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Navigation,
  Radio,
  RefreshCw,
  Settings,
  ShieldAlert,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import {lazy, Suspense, useEffect, useRef, useState} from 'react';
import {ErrorBoundary} from './components/ErrorBoundary';
import {PWAInstallButton} from './components/PWAInstallButton';
import {TrackScreen} from './components/TrackScreen';

const TripsScreen = lazy(() =>
  import('./components/TripsScreen').then((m) => ({default: m.TripsScreen}))
);
const LiveRoomScreen = lazy(() =>
  import('./components/LiveRoomScreen').then((m) => ({default: m.LiveRoomScreen}))
);
const MediaGalleryScreen = lazy(() =>
  import('./components/MediaGalleryScreen').then((m) => ({default: m.MediaGalleryScreen}))
);
const SafetyModeScreen = lazy(() =>
  import('./components/SafetyModeScreen').then((m) => ({default: m.SafetyModeScreen}))
);
const SettingsScreen = lazy(() =>
  import('./components/SettingsScreen').then((m) => ({default: m.SettingsScreen}))
);
const LegalPage = lazy(() =>
  import('./components/LegalPage').then((m) => ({default: m.LegalPage}))
);
import {useOnlineStatus} from './hooks/usePWAInstall';
import {formatElapsedClock} from './services/gpsFilter';
import {idbCache} from './services/indexedDb';
import {liveRoomClient} from './services/liveRoomClient';
import {
  multiRoomPool,
  type CompanionRoomStatus,
} from './services/multiRoomPool';
import {
  APP_VERSION,
  reloadToLatestVersion,
  subscribePwaUpdate,
} from './services/pwaUpdate';
import {safetyClient} from './services/safetyClient';
import {trackingSessionController} from './services/sessionManager';
import {parseSyncLinkInput, type ParsedSyncLink} from './services/syncCrypto';
import {isTripSynced, loadSyncedTripTimestamps} from './services/syncSettingsBundle';
import {initYouTubeAuth} from './services/youtubeAuth';
import type {LiveRoomStateSnapshot} from './types/liveRoom';
import type {SafetyClientSnapshot, SafetyRole} from './types/safety';
import type {
  LiveTrackingSnapshot,
  UserPreferences,
} from './types/tracking';

type ActiveTab = 'track' | 'trips' | 'live' | 'media' | 'settings' | 'safety';

const DEFAULT_PREFS: UserPreferences = {
  unit: 'mph',
  enableOptionalGoogleElevation: false,
  enableOptionalReverseGeocode: true,
  preferMp4Video: true,
  keepScreenAwake: true,
  autoPause: false,
  maxDurationHours: 3,
};

function readLegalRouteFromLocation(): 'privacy' | 'terms' | null {
  if (typeof window === 'undefined') return null;
  const p = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  if (p === '/privacy') return 'privacy';
  if (p === '/terms') return 'terms';
  return null;
}

export default function App() {
  const [legalRoute, setLegalRoute] = useState<'privacy' | 'terms' | null>(() =>
    readLegalRouteFromLocation()
  );
  const [initialSyncLink, setInitialSyncLink] = useState<ParsedSyncLink | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('sync') && !params.has('pair')) return null;
    return parseSyncLinkInput(window.location.href);
  });
  const [initialTripParam] = useState<{id: string; focus: 'video' | 'showcase' | null} | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const id = params.get('trip')?.trim() ?? '';
    if (!id) return null;
    const view = params.get('view');
    return {
      id,
      focus: view === 'showcase' ? 'showcase' : view === 'video' ? 'video' : null,
    };
  });
  const [initialRoomCode, setInitialRoomCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('room') ?? '';
    const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    return cleaned.length >= 3 ? cleaned : null;
  });
  const [initialSafetyParams, setInitialSafetyParams] = useState<{
    code: string | null;
    role: SafetyRole | null;
    sos: boolean;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const rawCode = params.get('safety') ?? '';
    const cleanCode = rawCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    const hasSos = params.get('sos') === '1' || params.get('sos') === 'true';
    if (cleanCode.length < 4 && !hasSos) return null;
    return {
      code: cleanCode.length >= 4 ? cleanCode : null,
      role: hasSos ? 'child' : 'parent',
      sos: hasSos,
    };
  });
  const [initialTabParam] = useState<ActiveTab | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = (new URLSearchParams(window.location.search).get('tab') ?? '').trim().toLowerCase();
    if (
      raw === 'track' ||
      raw === 'trips' ||
      raw === 'live' ||
      raw === 'media' ||
      raw === 'settings' ||
      raw === 'safety'
    ) {
      return raw;
    }
    return null;
  });
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    initialSafetyParams
      ? 'safety'
      : initialRoomCode
        ? 'live'
        : initialSyncLink || initialTripParam
          ? 'trips'
          : initialTabParam ?? 'track'
  );
  const [selectedTripId, setSelectedTripId] = useState<string | null>(
    () => initialTripParam?.id ?? null
  );
  const [initialTripFocus, setInitialTripFocus] = useState<'video' | 'showcase' | null>(
    () => initialTripParam?.focus ?? null
  );
  const [initialYouTubeClipId, setInitialYouTubeClipId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFS);
  const [snapshot, setSnapshot] = useState<LiveTrackingSnapshot>(() =>
    trackingSessionController.getSnapshot()
  );
  const [liveRoomSnap, setLiveRoomSnap] = useState<LiveRoomStateSnapshot>(() =>
    liveRoomClient.getSnapshot()
  );
  const [joinedRooms, setJoinedRooms] = useState<CompanionRoomStatus[]>(() =>
    multiRoomPool.getStatuses()
  );
  const [safetySnap, setSafetySnap] = useState<SafetyClientSnapshot>(() =>
    safetyClient.getSnapshot()
  );
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [stripNowMs, setStripNowMs] = useState(() => Date.now());
  const [autoStartOnCountdown, setAutoStartOnCountdown] = useState<boolean>(() => {
    try {
      const raw = window.localStorage.getItem('weekend_pulse_auto_start_countdown');
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  });
  const triggeredStartAtRef = useRef<number | null>(null);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    const onSettingsImported = () => {
      void idbCache.getPreferences().then((saved) => {
        if (saved) {
          setPrefs(saved);
          trackingSessionController.updatePreferences({
            allowOnlineGoogleElevation: saved.enableOptionalGoogleElevation,
            allowOnlineReverseGeocode: saved.enableOptionalReverseGeocode,
            keepScreenAwake: saved.keepScreenAwake,
            autoPause: saved.autoPause,
            maxDurationHours: saved.maxDurationHours ?? 3,
          });
        }
      });
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    window.addEventListener('wp-settings-imported', onSettingsImported);
    const unsubUpdate = subscribePwaUpdate(setUpdateAvailable);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
      window.removeEventListener('wp-settings-imported', onSettingsImported);
      unsubUpdate();
    };
  }, []);

  useEffect(() => {
    if (
      (initialSyncLink || initialRoomCode || initialSafetyParams || initialTabParam) &&
      typeof window !== 'undefined'
    ) {
      const url = new URL(window.location.href);
      let scrubHash = false;
      if (initialSyncLink) {
        url.searchParams.delete('sync');
        url.searchParams.delete('pair');
        scrubHash = true;
      }
      if (initialRoomCode) url.searchParams.delete('room');
      if (initialTabParam) url.searchParams.delete('tab');
      if (initialSafetyParams) {
        url.searchParams.delete('safety');
        url.searchParams.delete('sos');
      }
      window.history.replaceState({}, '', url.pathname + url.search + (scrubHash ? '' : url.hash));
    }
  }, [initialSyncLink, initialRoomCode, initialSafetyParams, initialTabParam]);

  useEffect(() => {
    liveRoomClient.setChatViewed(activeTab === 'live');
  }, [activeTab]);

  useEffect(() => {
    if (!liveRoomSnap.eventStart) return;
    setStripNowMs(Date.now());
    const id = window.setInterval(() => setStripNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [liveRoomSnap.eventStart]);

  // Global synchronized event auto-start across tabs & time zones using server UTC offset
  useEffect(() => {
    const ev = liveRoomSnap.eventStart;
    if (!ev) return;
    const serverNowMs = stripNowMs + liveRoomSnap.serverClockOffsetMs;
    const remainingMs = ev.startAtMs - serverNowMs;
    if (remainingMs <= 0 && triggeredStartAtRef.current !== ev.startAtMs) {
      triggeredStartAtRef.current = ev.startAtMs;
      if (
        autoStartOnCountdown &&
        (snapshot.status === 'IDLE' ||
          snapshot.status === 'COMPLETED' ||
          snapshot.status === 'INTERRUPTED')
      ) {
        const title = liveRoomSnap.groupLabel
          ? `${liveRoomSnap.groupLabel} — ${liveRoomSnap.roomId ?? 'Live Event'}`
          : `${ev.label}${liveRoomSnap.roomId ? ` (${liveRoomSnap.roomId})` : ''}`;
        void trackingSessionController.startNewSession(title);
      }
    }
    if (remainingMs < -8_000) {
      liveRoomClient.clearEventStart();
    }
  }, [
    liveRoomSnap.eventStart,
    liveRoomSnap.serverClockOffsetMs,
    liveRoomSnap.groupLabel,
    liveRoomSnap.roomId,
    stripNowMs,
    autoStartOnCountdown,
    snapshot.status,
  ]);

  const handleToggleAutoStart = (next: boolean) => {
    setAutoStartOnCountdown(next);
    try {
      window.localStorage.setItem('weekend_pulse_auto_start_countdown', next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    const unsubPool = multiRoomPool.subscribe(setJoinedRooms);
    const unsubLoc = liveRoomClient.subscribeLocation((lat, lng, accuracyM) => {
      multiRoomPool.broadcastLocation(lat, lng, accuracyM);
    });
    return () => {
      unsubPool();
      unsubLoc();
    };
  }, []);

  useEffect(() => {
    multiRoomPool.syncActiveRoom({
      activeRoomId: liveRoomSnap.roomId,
      displayName: liveRoomSnap.displayName,
      shareLocationEnabled: liveRoomSnap.shareLocationEnabled,
    });
    setJoinedRooms(multiRoomPool.getStatuses());
  }, [
    liveRoomSnap.roomId,
    liveRoomSnap.displayName,
    liveRoomSnap.shareLocationEnabled,
    liveRoomSnap.peers,
  ]);

  useEffect(() => {
    if (joinedRooms.length === 0) return;
    const id = window.setInterval(() => {
      setJoinedRooms(multiRoomPool.getStatuses());
    }, 15_000);
    return () => window.clearInterval(id);
  }, [joinedRooms.length]);

  useEffect(() => {
    if (
      liveRoomSnap.shareLocationEnabled &&
      liveRoomSnap.connectionStatus === 'connected' &&
      snapshot.lastPoint
    ) {
      liveRoomClient.syncLocation(
        snapshot.lastPoint.latitude,
        snapshot.lastPoint.longitude,
        snapshot.gpsAccuracyM
      );
      multiRoomPool.broadcastLocation(
        snapshot.lastPoint.latitude,
        snapshot.lastPoint.longitude,
        snapshot.gpsAccuracyM
      );
    }
  }, [
    liveRoomSnap.shareLocationEnabled,
    liveRoomSnap.connectionStatus,
    snapshot.lastPoint,
    snapshot.gpsAccuracyM,
  ]);

  useEffect(() => {
    if (
      !liveRoomSnap.shareStatsEnabled ||
      liveRoomSnap.connectionStatus !== 'connected'
    ) {
      return;
    }
    const mappedStatus =
      snapshot.status === 'RECORDING'
        ? 'RECORDING'
        : snapshot.status === 'PAUSED'
          ? 'PAUSED'
          : 'IDLE';
    // Only broadcast automatically when tracking is active/paused OR when the user explicitly labels their group
    if (mappedStatus === 'IDLE' && snapshot.totalDistanceM === 0 && !liveRoomSnap.groupLabel) {
      return;
    }
    liveRoomClient.syncLiveStats({
      distanceM: snapshot.totalDistanceM,
      speedMps: snapshot.currentSpeedMps,
      avgSpeedMps: snapshot.averageSpeedMps,
      elevationGainM: snapshot.elevationGainM,
      elapsedSec: snapshot.elapsedSec,
      status: mappedStatus,
    });
  }, [
    liveRoomSnap.shareStatsEnabled,
    liveRoomSnap.connectionStatus,
    liveRoomSnap.groupLabel,
    snapshot.status,
    snapshot.totalDistanceM,
    snapshot.currentSpeedMps,
    snapshot.averageSpeedMps,
    snapshot.elevationGainM,
    snapshot.elapsedSec,
  ]);

  useEffect(() => {
    if (
      safetySnap.role === 'child' &&
      safetySnap.roomState?.active &&
      safetySnap.connectionStatus === 'connected' &&
      snapshot.lastPoint
    ) {
      void safetyClient.syncChildLocation(
        snapshot.lastPoint.latitude,
        snapshot.lastPoint.longitude,
        snapshot.gpsAccuracyM
      );
    }
  }, [
    safetySnap.role,
    safetySnap.roomState?.active,
    safetySnap.connectionStatus,
    snapshot.lastPoint,
    snapshot.gpsAccuracyM,
  ]);

  useEffect(() => {
    const unsubTrack = trackingSessionController.subscribe(setSnapshot);
    const unsubLive = liveRoomClient.subscribe(setLiveRoomSnap);
    const unsubSafety = safetyClient.subscribe(setSafetySnap);
    const unsubYt = initYouTubeAuth();

    void (async () => {
      const savedPrefs = await idbCache.getPreferences();
      setPrefs(savedPrefs);
      trackingSessionController.updatePreferences({
        allowOnlineGoogleElevation: savedPrefs.enableOptionalGoogleElevation,
        allowOnlineReverseGeocode: savedPrefs.enableOptionalReverseGeocode,
        keepScreenAwake: savedPrefs.keepScreenAwake,
        autoPause: savedPrefs.autoPause,
        maxDurationHours: savedPrefs.maxDurationHours ?? 3,
      });
      await trackingSessionController.init();
    })();

    return () => {
      unsubTrack();
      unsubLive();
      unsubSafety();
      unsubYt();
    };
  }, []);

  const [unsyncedTripCount, setUnsyncedTripCount] = useState(0);

  useEffect(() => {
    let active = true;
    const refreshUnsyncedCount = async () => {
      try {
        const all = await idbCache.getAllTrackingSessions();
        if (!active) return;
        const map = loadSyncedTripTimestamps();
        setUnsyncedTripCount(all.filter((s) => !isTripSynced(s, map)).length);
      } catch {
        // Ignore storage read errors
      }
    };
    void refreshUnsyncedCount();
    const onSyncChanged = () => void refreshUnsyncedCount();
    window.addEventListener('wp-synced-trips-updated', onSyncChanged);
    return () => {
      active = false;
      window.removeEventListener('wp-synced-trips-updated', onSyncChanged);
    };
  }, [activeTab, snapshot.status]);

  const handleSessionCompleted = (sessionId: string) => {
    setSelectedTripId(sessionId);
    setActiveTab('trips');
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const isLiveOrPaused =
    snapshot.status === 'RECORDING' || snapshot.status === 'PAUSED';

  const isLiveRoomConnected =
    liveRoomSnap.roomId !== null && liveRoomSnap.connectionStatus === 'connected';

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    icon: typeof Navigation;
  }> = [
    {id: 'track', label: 'Track', icon: Navigation},
    {id: 'trips', label: 'Trips', icon: FolderOpen},
    {id: 'live', label: 'Live', icon: Radio},
    {id: 'media', label: 'Media', icon: Camera},
    {id: 'settings', label: 'Settings', icon: Settings},
  ];

  useEffect(() => {
    const onPopState = () => setLegalRoute(readLegalRouteFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (legalRoute) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-50" />}>
        <LegalPage
          kind={legalRoute}
          onBack={() => {
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', '/');
            }
            setLegalRoute(null);
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-10">
        {mapsQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}
        {updateAvailable && (
          <div className="bg-slate-900 text-white px-4 py-2 text-xs flex flex-wrap items-center justify-center gap-3 sticky top-0 z-50">
            <span>A new version of Weekend Pulse is ready.</span>
            <button
              type="button"
              onClick={() => void reloadToLatestVersion()}
              className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3 h-3" />
              Update Now
            </button>
          </div>
        )}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded-lg focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white focus:shadow-lg print:hidden"
        >
          Skip to main content
        </a>
        {/* Compact Top Header */}
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur print:hidden">
          <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center">
                <Compass className="w-4 h-4" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-bold tracking-tight text-slate-900 text-base">
                  Weekend Pulse
                </span>
                <span
                  className="text-[11px] font-mono text-slate-400"
                  aria-label={`Version ${APP_VERSION}`}
                >
                  v{APP_VERSION}
                </span>
              </div>
            </div>

            {/* Desktop Tab Bar */}
            <nav
              aria-label="Primary navigation"
              className="hidden md:flex items-center gap-1"
            >
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      if (item.id !== 'trips') setSelectedTripId(null);
                      setActiveTab(item.id);
                    }}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-sm font-semibold inline-flex items-center gap-2 transition-colors ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                    {item.id === 'trips' && unsyncedTripCount > 0 && (
                      <span
                        title={`${unsyncedTripCount} trip(s) waiting to sync`}
                        className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold font-mono leading-none"
                      >
                        {unsyncedTripCount > 99 ? '99+' : unsyncedTripCount}
                      </span>
                    )}
                    {item.id === 'live' && isLiveRoomConnected && (
                      liveRoomSnap.unreadCount > 0 ? (
                        <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold font-mono leading-none">
                          {liveRoomSnap.unreadCount > 9 ? '9+' : liveRoomSnap.unreadCount}
                        </span>
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      )
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              {!isOnline && (
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 whitespace-nowrap">
                  <WifiOff className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Offline</span>
                </div>
              )}
              <button
                type="button"
                aria-current={activeTab === 'safety' ? 'page' : undefined}
                onClick={() => {
                  setSelectedTripId(null);
                  setActiveTab('safety');
                }}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                  safetySnap.role === 'parent' && safetySnap.roomState?.active
                    ? 'bg-rose-600 border-rose-700 text-white animate-pulse'
                    : activeTab === 'safety'
                      ? 'bg-slate-900 border-slate-900 text-amber-400'
                      : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
                aria-label={
                  safetySnap.role === 'parent' ? 'Open Monitor' : 'Open Photo Album'
                }
              >
                {safetySnap.role === 'parent' && safetySnap.roomState?.active ? (
                  <ShieldAlert className="w-3.5 h-3.5" />
                ) : (
                  <ImageIcon className="w-3.5 h-3.5" />
                )}
                <span>{safetySnap.role === 'parent' ? 'Monitor' : 'Album'}</span>
              </button>
              <PWAInstallButton compact />
            </div>
          </div>

          {/* Persistent Child Safety Alert Strip — PARENT VIEW ONLY (never revealed on child device) */}
          {safetySnap.role === 'parent' &&
            safetySnap.roomState?.active &&
            activeTab !== 'safety' && (
              <button
                type="button"
                onClick={() => setActiveTab('safety')}
                className="w-full border-t border-rose-700 bg-rose-600 hover:bg-rose-700 text-white px-4 py-1.5 text-xs font-bold flex items-center justify-between gap-3 transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 animate-pulse shrink-0" />
                  <span>
                    {`SAFETY ALERT: ${safetySnap.roomState.childName || 'Child'} needs attention`}
                  </span>
                </span>
                <span className="underline shrink-0">Open Monitor</span>
              </button>
            )}

          {/* Persistent Recording Status Strip across all tabs — hidden during discreet child alert */}
          {isLiveOrPaused &&
            !(safetySnap.role === 'child' && safetySnap.roomState?.active) && (
            <button
              type="button"
              onClick={() => setActiveTab('track')}
              className={`w-full border-t px-4 py-1.5 text-xs font-mono tabular-nums flex items-center justify-between gap-3 transition-colors ${
                snapshot.status === 'RECORDING' && !snapshot.isAutoPaused
                  ? 'border-rose-200 bg-rose-950 text-white hover:bg-rose-900'
                  : 'border-amber-200 bg-amber-100 text-amber-950 hover:bg-amber-200'
              }`}
            >
              <span className="inline-flex items-center gap-2 font-sans font-bold">
                {snapshot.status === 'RECORDING' && !snapshot.isAutoPaused ? (
                  <>
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
                    RECORDING
                  </>
                ) : snapshot.isAutoPaused ? (
                  <>
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-600" />
                    AUTO-PAUSED
                  </>
                ) : (
                  <>
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-600" />
                    PAUSED
                  </>
                )}
                {snapshot.isStale && (
                  <span className="text-amber-300 font-semibold">
                    · GPS STALE ({snapshot.lastFixAgeSec}s)
                  </span>
                )}
              </span>

              <span className="flex items-center gap-3">
                <span>
                  {snapshot.gpsStatus === 'locked'
                    ? `GPS ±${Math.round(snapshot.gpsAccuracyM ?? 0)}m`
                    : snapshot.gpsStatus.toUpperCase()}
                </span>
                <span className="font-bold">
                  {formatElapsedClock(snapshot.elapsedSec)}
                </span>
              </span>
            </button>
          )}
          {/* Persistent Live Walkie-Talkie Strip when away from Live tab */}
          {isLiveRoomConnected && activeTab !== 'live' && (() => {
            const speaker = liveRoomSnap.peers.find(
              (p) => p.id === liveRoomSnap.activeSpeakerId
            );
            const iAmTalking =
              Boolean(liveRoomSnap.selfPeerId) &&
              liveRoomSnap.activeSpeakerId === liveRoomSnap.selfPeerId;
            const ev = liveRoomSnap.eventStart;
            const countdownMs = ev
              ? ev.startAtMs - (stripNowMs + liveRoomSnap.serverClockOffsetMs)
              : -1;
            const countdownActive = Boolean(ev && countdownMs > -3000);
            const countdownSec = Math.max(0, Math.ceil(countdownMs / 1000));
            const separatedRoom = joinedRooms.find((r) => r.selfIsolated) ?? null;
            const activeRoomMeta = joinedRooms.find((r) => r.roomId === liveRoomSnap.roomId);
            return (
              <div
                className={`w-full border-t text-white px-4 py-1.5 text-xs flex items-center justify-between gap-3 ${
                  separatedRoom
                    ? 'border-rose-700 bg-rose-600'
                    : 'border-slate-200 bg-slate-900'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveTab('live')}
                  className="flex items-center gap-2 min-w-0 hover:text-amber-200 transition-colors"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      separatedRoom
                        ? 'bg-white animate-ping'
                        : countdownActive
                          ? 'bg-amber-400 animate-ping'
                          : speaker
                            ? 'bg-rose-500 animate-pulse'
                            : 'bg-emerald-400'
                    }`}
                  />
                  <span className="font-mono font-bold text-amber-300 shrink-0">
                    {separatedRoom
                      ? separatedRoom.label || separatedRoom.roomId
                      : activeRoomMeta?.label || liveRoomSnap.roomId}
                  </span>
                  <span className="truncate text-slate-100">
                    {separatedRoom
                      ? separatedRoom.alertSummary || 'Out of team range — walk back'
                      : countdownActive
                        ? countdownMs > 0
                          ? `Starting in ${countdownSec}…`
                          : 'GO! Event started'
                        : iAmTalking
                          ? 'You are talking'
                          : speaker
                            ? `${speaker.name} is talking`
                            : 'Channel open'}
                  </span>
                  {liveRoomSnap.unreadCount > 0 && !separatedRoom && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold font-mono shrink-0">
                      {liveRoomSnap.unreadCount} new
                    </span>
                  )}
                </button>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => liveRoomClient.toggleSpeakerMuted()}
                    className="p-1 rounded hover:bg-white/10 text-slate-200"
                    aria-label={liveRoomSnap.speakerMuted ? 'Unmute room audio' : 'Mute room audio'}
                  >
                    {liveRoomSnap.speakerMuted ? (
                      <VolumeX className="w-4 h-4 text-rose-400" />
                    ) : (
                      <Volume2 className="w-4 h-4 text-emerald-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('live')}
                    className="text-[11px] font-semibold text-amber-300 hover:underline"
                  >
                    Open
                  </button>
                </div>
              </div>
            );
          })()}
        </header>

        {/* Main Screen Container */}
        <main id="main-content" tabIndex={-1} className="max-w-5xl mx-auto px-4 py-5 focus:outline-none">
          <ErrorBoundary
            scopeLabel={activeTab}
            resetKey={activeTab}
            onResetToTrips={
              activeTab !== 'trips'
                ? () => {
                    setSelectedTripId(null);
                    setActiveTab('trips');
                  }
                : undefined
            }
          >
          {activeTab === 'track' && (
            <TrackScreen
              snapshot={snapshot}
              speedUnit={prefs.unit}
              autoPause={prefs.autoPause}
              onToggleAutoPause={async (next) => {
                const updated = {...prefs, autoPause: next};
                setPrefs(updated);
                await idbCache.savePreferences(updated);
                trackingSessionController.updatePreferences({
                  allowOnlineGoogleElevation: updated.enableOptionalGoogleElevation,
                  allowOnlineReverseGeocode: updated.enableOptionalReverseGeocode,
                  keepScreenAwake: updated.keepScreenAwake,
                  autoPause: next,
                  maxDurationHours: updated.maxDurationHours ?? 3,
                });
              }}
              onSessionCompleted={handleSessionCompleted}
              onOpenMedia={() => setActiveTab('media')}
            />
          )}

          <Suspense
            fallback={
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                Loading view…
              </div>
            }
          >
            {activeTab === 'trips' && (
              <TripsScreen
                speedUnit={prefs.unit}
                selectedSessionId={selectedTripId}
                onSelectSession={setSelectedTripId}
                onStartNewTrip={() => setActiveTab('track')}
                onFollowCourse={() => setActiveTab('track')}
                initialSyncLink={initialSyncLink}
                onConsumeSyncLink={() => setInitialSyncLink(null)}
                initialTripFocus={initialTripFocus}
                onConsumeTripFocus={() => setInitialTripFocus(null)}
                initialYouTubeClipId={initialYouTubeClipId}
                onConsumeYouTubeClip={() => setInitialYouTubeClipId(null)}
              />
            )}

            {activeTab === 'live' && (
              <LiveRoomScreen
                snapshot={liveRoomSnap}
                trackingSnapshot={snapshot}
                speedUnit={prefs.unit}
                autoStartOnCountdown={autoStartOnCountdown}
                onToggleAutoStart={handleToggleAutoStart}
                initialRoomCode={initialRoomCode}
                onConsumeRoomCode={() => setInitialRoomCode(null)}
              />
            )}

            {activeTab === 'media' && (
              <MediaGalleryScreen
                onPublishClipToYouTube={(trackingId, clipId) => {
                  setSelectedTripId(trackingId);
                  setInitialYouTubeClipId(clipId);
                  setActiveTab('trips');
                }}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsScreen prefs={prefs} onUpdatePrefs={setPrefs} />
            )}

            {activeTab === 'safety' && (
              <SafetyModeScreen
                snapshot={safetySnap}
                trackingSnapshot={snapshot}
                speedUnit={prefs.unit}
                initialCode={initialSafetyParams?.code ?? null}
                initialRole={initialSafetyParams?.role ?? null}
                autoTriggerSos={Boolean(initialSafetyParams?.sos)}
                onConsumeParams={() => setInitialSafetyParams(null)}
                onOpenLiveRoom={() => setActiveTab('live')}
              />
            )}
          </Suspense>
          </ErrorBoundary>
        </main>

        <footer className="max-w-5xl mx-auto px-4 pt-2 pb-6 text-center text-xs text-slate-500 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 print:hidden">
          <span className="font-mono">Weekend Pulse v{APP_VERSION}</span>
          <span className="text-slate-300">·</span>
          <a
            href="https://github.com/shengliangsong-ai/WeekendPulse"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-amber-700 hover:underline"
          >
            <span>Source &amp; Clone on GitHub</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </footer>

        {/* Mobile Bottom Tab Bar */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur grid grid-cols-5 pb-[env(safe-area-inset-bottom)] print:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (item.id !== 'trips') setSelectedTripId(null);
                  setActiveTab(item.id);
                }}
                className={`relative min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
                  active ? 'text-slate-950' : 'text-slate-500'
                }`}
              >
                <Icon
                  className={`w-5 h-5 ${active ? 'text-amber-600' : 'text-slate-400'}`}
                />
                {item.id === 'trips' && unsyncedTripCount > 0 && (
                  <span
                    title={`${unsyncedTripCount} trip(s) waiting to sync`}
                    className="absolute top-1.5 right-3 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center"
                  >
                    {unsyncedTripCount > 99 ? '99+' : unsyncedTripCount}
                  </span>
                )}
                {item.id === 'live' && isLiveRoomConnected && (
                  liveRoomSnap.unreadCount > 0 ? (
                    <span className="absolute top-1.5 right-3 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-[9px] font-bold font-mono flex items-center justify-center">
                      {liveRoomSnap.unreadCount > 9 ? '9+' : liveRoomSnap.unreadCount}
                    </span>
                  ) : (
                    <span className="absolute top-2 right-4 w-2 h-2 rounded-full bg-emerald-500" />
                  )
                )}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
  );
}
