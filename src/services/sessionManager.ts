import {
  formatElevationSourceLabel,
  resolveElevation,
} from './elevationService';
import {resolveOptionalAddress} from './geocodingService';
import {
  computeGainLossMeters,
  evaluateGpsFix,
  formatElapsedClock,
} from './gpsFilter';
import {idbCache} from './indexedDb';
import {startNativeBackgroundGeolocation} from './nativeBridge';
import {
  connectBleCadenceSensor,
  connectBleHeartRateMonitor,
  connectBlePowerMeter,
  type BleCadenceSession,
  type BleHeartRateSession,
  type BlePowerSession,
} from './wearableBluetooth';
import type {
  ActivityType,
  ElevationSource,
  GpsPointRecord,
  LiveTrackingSnapshot,
  TrackingSession,
  TrackingStatus,
} from '../types/tracking';

export const MAX_TRACKING_DURATION_MS = 3 * 60 * 60 * 1000; // default 3 hours
export const MAX_DURATION_WARNING_LEAD_MS = 10 * 60 * 1000; // warn 10 minutes before limit
export const SESSION_RECOVERY_MAX_AGE_MS = 1 * 60 * 60 * 1000; // 1 hour auto-recovery window
export const STALE_GPS_THRESHOLD_MS = 22_000; // mark GPS stale after 22s without update

export function hoursToMaxDurationMs(hours?: 3 | 6 | 12 | 0): number {
  if (hours === 0) return 0; // unlimited
  if (hours === 6 || hours === 12 || hours === 3) return hours * 60 * 60 * 1000;
  return MAX_TRACKING_DURATION_MS;
}

export function formatMaxDurationLabel(hours?: 3 | 6 | 12 | 0): string {
  if (hours === 0) return 'Unlimited';
  const h = hours === 6 || hours === 12 || hours === 3 ? hours : 3;
  return `${h}-hour`;
}

export function generateDefaultTripTitle(startMs: number): string {
  const dt = new Date(startMs);
  const formatted = dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `Weekend Activity — ${formatted}`;
}

export function computeElapsedSec(
  session: Pick<TrackingSession, 'startTime' | 'pausedTotalMs' | 'pauseStartedAt' | 'status' | 'endTime'>,
  nowMs = Date.now(),
  maxDurationMs: number = MAX_TRACKING_DURATION_MS
): number {
  const capSec = maxDurationMs > 0 ? Math.floor(maxDurationMs / 1000) : Infinity;
  if (session.status === 'COMPLETED' && session.endTime) {
    return Math.min(
      capSec,
      Math.max(
        0,
        Math.floor((session.endTime - session.startTime - session.pausedTotalMs) / 1000)
      )
    );
  }
  const activeEnd =
    session.pauseStartedAt != null
      ? session.pauseStartedAt
      : session.status === 'INTERRUPTED'
        ? Math.min(nowMs, (session as TrackingSession).lastUpdated || nowMs)
        : nowMs;
  const elapsedMs = Math.max(0, activeEnd - session.startTime - session.pausedTotalMs);
  return Math.min(capSec, Math.floor(elapsedMs / 1000));
}

/**
 * Pure helper classifying any unfinished IndexedDB session at startup:
 *   - Within 1 hour since lastUpdated -> recoverable active/paused session
 *   - Older than 1 hour -> mark as INTERRUPTED (never auto-merge into new trips)
 */
export function classifyStartupSession(
  unfinished: TrackingSession | null,
  nowMs = Date.now(),
  maxDurationMs: number = MAX_TRACKING_DURATION_MS
): {
  recoverable: TrackingSession | null;
  interrupted: TrackingSession | null;
  autoCompletedByCeiling: TrackingSession | null;
} {
  if (!unfinished || unfinished.status === 'COMPLETED' || unfinished.status === 'IDLE') {
    return {recoverable: null, interrupted: null, autoCompletedByCeiling: null};
  }

  // Check if configured max ceiling already expired while browser was closed
  if (maxDurationMs > 0) {
    const elapsedMs = computeElapsedSec(unfinished, nowMs, maxDurationMs) * 1000;
    if (elapsedMs >= maxDurationMs) {
      const ceilingEndTime =
        unfinished.startTime + unfinished.pausedTotalMs + maxDurationMs;
      const completed: TrackingSession = {
        ...unfinished,
        status: 'COMPLETED',
        endTime: ceilingEndTime,
        totalDurationSec: Math.floor(maxDurationMs / 1000),
        maxDurationReached: true,
        lastUpdated: nowMs,
      };
      return {recoverable: null, interrupted: null, autoCompletedByCeiling: completed};
    }
  }

  const ageSinceActivityMs = Math.max(0, nowMs - unfinished.lastUpdated);
  if (unfinished.status === 'INTERRUPTED' || ageSinceActivityMs > SESSION_RECOVERY_MAX_AGE_MS) {
    const marked: TrackingSession = {
      ...unfinished,
      status: 'INTERRUPTED',
      lastUpdated: unfinished.lastUpdated,
    };
    return {recoverable: null, interrupted: marked, autoCompletedByCeiling: null};
  }

  return {recoverable: unfinished, interrupted: null, autoCompletedByCeiling: null};
}

type Listener = (snapshot: LiveTrackingSnapshot) => void;

class TrackingSessionController {
  private listeners = new Set<Listener>();
  private status: TrackingStatus = 'IDLE';
  private session: TrackingSession | null = null;
  private points: GpsPointRecord[] = [];
  private currentSpeedMps = 0;
  private gpsAccuracyM: number | null = null;
  private gpsStatus: LiveTrackingSnapshot['gpsStatus'] = 'waiting';
  private lastFixAtMs: number | null = null;
  private wakeLockActive = false;
  private wakeLockSentinel: {release: () => Promise<void>; addEventListener?: (t: string, cb: () => void) => void} | null = null;
  private watchId: number | null = null;
  private tickIntervalId: number | null = null;
  private recoverableSession: TrackingSession | null = null;
  private interruptedSession: TrackingSession | null = null;
  private maxDurationBanner: string | null = null;
  private maxDurationWarning: string | null = null;
  private backgroundGapWarning: string | null = null;
  private hiddenSinceMs: number | null = null;
  private fixesDuringHidden = 0;
  private errorMessage: string | null = null;
  private initialized = false;
  private allowOnlineGoogleElevation = false;
  private allowOnlineReverseGeocode = true;
  private keepScreenAwake = true;
  private autoPause = false;
  private maxDurationHours: 3 | 6 | 12 | 0 = 3;
  private isAutoPaused = false;
  private lastMovingAtMs: number | null = null;
  private bleHrSession: BleHeartRateSession | null = null;
  private heartRateBpm: number | null = null;
  private hrDeviceName: string | null = null;
  private blePowerSession: BlePowerSession | null = null;
  private powerWatts: number | null = null;
  private powerDeviceName: string | null = null;
  private bleCadenceSession: BleCadenceSession | null = null;
  private cadenceRpm: number | null = null;
  private cadenceDeviceName: string | null = null;
  private nativeGeoStop: (() => Promise<void>) | null = null;
  private gpsProvider: 'native-background' | 'web-geolocation' = 'web-geolocation';
  private lastWatchRestartAtMs = 0;
  private simTimerId: number | null = null;
  private simIndex = 0;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      cb(snap);
    }
  }

  private getMaxDurationMs(): number {
    return hoursToMaxDurationMs(this.maxDurationHours);
  }

  getSnapshot(): LiveTrackingSnapshot {
    const now = Date.now();
    const maxMs = this.getMaxDurationMs();
    const elapsedSec = this.session ? computeElapsedSec(this.session, now, maxMs) : 0;
    const lastPt = this.points.length > 0 ? this.points[this.points.length - 1] : null;
    const lastFixAgeSec =
      this.lastFixAtMs !== null ? Math.max(0, Math.floor((now - this.lastFixAtMs) / 1000)) : null;
    const isStale =
      this.status === 'RECORDING' &&
      this.lastFixAtMs !== null &&
      now - this.lastFixAtMs >= STALE_GPS_THRESHOLD_MS;

    return {
      status: this.status,
      session: this.session,
      pointsCount: this.points.length,
      lastPoint: lastPt,
      currentSpeedMps:
        this.status === 'RECORDING' && !this.isAutoPaused ? this.currentSpeedMps : 0,
      averageSpeedMps: this.session?.averageSpeedMps ?? 0,
      maximumSpeedMps: this.session?.maximumSpeedMps ?? 0,
      totalDistanceM: this.session?.totalDistanceM ?? 0,
      elapsedSec,
      currentElevationM: this.session?.currentElevationM ?? null,
      elevationGainM: this.session?.elevationGainM ?? 0,
      elevationLossM: this.session?.elevationLossM ?? 0,
      elevationSource: this.session?.elevationSource ?? 'unavailable',
      gpsAccuracyM: this.gpsAccuracyM,
      gpsStatus: isStale && this.gpsStatus === 'locked' ? 'stale' : this.gpsStatus,
      lastFixAgeSec,
      isStale,
      isAutoPaused: this.isAutoPaused,
      heartRateBpm: this.heartRateBpm,
      hrDeviceName: this.hrDeviceName,
      powerWatts: this.powerWatts,
      powerDeviceName: this.powerDeviceName,
      cadenceRpm: this.cadenceRpm,
      cadenceDeviceName: this.cadenceDeviceName,
      gpsProvider: this.gpsProvider,
      wakeLockActive: this.wakeLockActive,
      visibilityState:
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
          ? 'hidden'
          : 'visible',
      recoverableSession: this.recoverableSession,
      interruptedSession: this.interruptedSession,
      maxDurationBanner: this.maxDurationBanner,
      maxDurationWarning: this.maxDurationWarning,
      backgroundGapWarning: this.backgroundGapWarning,
      errorMessage: this.errorMessage,
    };
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const prefs = await idbCache.getPreferences();
    this.allowOnlineGoogleElevation = prefs.enableOptionalGoogleElevation;
    this.allowOnlineReverseGeocode = prefs.enableOptionalReverseGeocode;
    this.keepScreenAwake = prefs.keepScreenAwake;
    this.autoPause = prefs.autoPause;
    this.maxDurationHours = prefs.maxDurationHours ?? 3;

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      this.gpsStatus = 'unsupported';
    }

    const sessions = await idbCache.getAllTrackingSessions();
    const unfinished = sessions.find(
      (s) => s.status === 'RECORDING' || s.status === 'PAUSED' || s.status === 'INTERRUPTED'
    ) ?? null;

    const result = classifyStartupSession(unfinished, Date.now(), this.getMaxDurationMs());
    if (result.autoCompletedByCeiling) {
      await idbCache.saveTrackingSession(result.autoCompletedByCeiling);
      this.maxDurationBanner = `Previous trip reached the ${formatMaxDurationLabel(this.maxDurationHours)} maximum duration and was automatically saved as completed (${formatElapsedClock(result.autoCompletedByCeiling.totalDurationSec)}).`;
    } else if (result.interrupted) {
      if (unfinished?.status !== 'INTERRUPTED') {
        await idbCache.saveTrackingSession(result.interrupted);
      }
      this.interruptedSession = result.interrupted;
    } else if (result.recoverable) {
      this.recoverableSession = result.recoverable;
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', this.handlePageResume);
      window.addEventListener('focus', this.handlePageResume);
    }

    this.emit();
  }

  updatePreferences(opts: {
    allowOnlineGoogleElevation: boolean;
    allowOnlineReverseGeocode: boolean;
    keepScreenAwake: boolean;
    autoPause?: boolean;
    maxDurationHours?: 3 | 6 | 12 | 0;
  }) {
    const prevKeepAwake = this.keepScreenAwake;
    this.allowOnlineGoogleElevation = opts.allowOnlineGoogleElevation;
    this.allowOnlineReverseGeocode = opts.allowOnlineReverseGeocode;
    this.keepScreenAwake = opts.keepScreenAwake;
    if (opts.maxDurationHours !== undefined) {
      this.maxDurationHours = opts.maxDurationHours;
      if (opts.maxDurationHours === 0) {
        this.maxDurationWarning = null;
      }
      this.emit();
    }
    if (this.status === 'RECORDING' && prevKeepAwake !== opts.keepScreenAwake) {
      if (opts.keepScreenAwake) {
        void this.acquireWakeLock();
      } else {
        void this.releaseWakeLock();
      }
    }
    if (opts.autoPause !== undefined) {
      this.autoPause = opts.autoPause;
      if (!opts.autoPause && this.isAutoPaused && this.session) {
        const now = Date.now();
        const extra =
          this.session.pauseStartedAt != null
            ? Math.max(0, now - this.session.pauseStartedAt)
            : 0;
        this.session = {
          ...this.session,
          pausedTotalMs: this.session.pausedTotalMs + extra,
          pauseStartedAt: undefined,
        };
        this.isAutoPaused = false;
      }
      this.emit();
    }
  }

  private handlePageResume = () => {
    if (this.status !== 'RECORDING') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.resumeGpsAndWakeLock(false);
  };

  private resumeGpsAndWakeLock(fromHidden: boolean) {
    // Re-check 3h timeout on resume from OS suspension
    void this.enforceCeilingAndSyncClock();
    if (this.keepScreenAwake && !this.wakeLockSentinel) {
      void this.acquireWakeLock();
    }
    // Restart web geolocation watcher if OS dropped/stalled it while suspended
    this.restartWebGpsWatcherIfStale(fromHidden);
    // Request fresh immediate fix after screen wake
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => void this.handlePositionFix(pos),
        () => {},
        {enableHighAccuracy: true, maximumAge: 2000, timeout: 10000}
      );
    }
  }

  private handleVisibilityChange = () => {
    if (this.status !== 'RECORDING') {
      this.hiddenSinceMs = null;
      this.fixesDuringHidden = 0;
      this.emit();
      return;
    }
    const now = Date.now();
    if (document.visibilityState === 'hidden') {
      this.hiddenSinceMs = now;
      this.fixesDuringHidden = 0;
    } else if (document.visibilityState === 'visible') {
      let hiddenMs = 0;
      if (this.hiddenSinceMs !== null) {
        hiddenMs = now - this.hiddenSinceMs;
        if (hiddenMs > 25_000 && this.fixesDuringHidden === 0) {
          const mins = Math.floor(hiddenMs / 60_000);
          const secs = Math.floor((hiddenMs % 60_000) / 1000);
          const durLabel = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
          this.backgroundGapWarning = `No GPS points were recorded during ${durLabel} while the browser was backgrounded/locked. Elapsed clock time continued, so inspect your GPS path for straight-line gaps.`;
        }
        this.hiddenSinceMs = null;
        this.fixesDuringHidden = 0;
      }
      this.resumeGpsAndWakeLock(hiddenMs > 10_000);
    }
    this.emit();
  };

  async startNewSession(
    optionalTitle?: string,
    meta?: {activityType?: ActivityType; gearId?: string}
  ): Promise<void> {
    this.errorMessage = null;
    this.maxDurationBanner = null;
    this.recoverableSession = null;
    this.interruptedSession = null;

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      this.gpsStatus = 'unsupported';
      this.errorMessage = 'Geolocation is not supported in this browser.';
      this.emit();
      return;
    }

    // Request persistent storage silently (non-blocking) so mobile OS doesn't evict trips
    void idbCache.requestPersistentStorage();

    const now = Date.now();
    const cleanTitle = optionalTitle?.trim() || generateDefaultTripTitle(now);
    const id = `trip-${now}-${Math.random().toString(36).slice(2, 7)}`;

    const session: TrackingSession = {
      id,
      title: cleanTitle,
      ...(meta?.activityType ? {activityType: meta.activityType} : {}),
      ...(meta?.gearId ? {gearId: meta.gearId} : {}),
      status: 'RECORDING',
      startTime: now,
      pausedTotalMs: 0,
      lastUpdated: now,
      totalDurationSec: 0,
      totalDistanceM: 0,
      averageSpeedMps: 0,
      maximumSpeedMps: 0,
      elevationGainM: 0,
      elevationLossM: 0,
      currentElevationM: null,
      elevationSource: 'unavailable',
      startCoordinates: null,
      endCoordinates: null,
      schemaVersion: 3,
    };

    this.session = session;
    this.points = [];
    this.currentSpeedMps = 0;
    this.gpsAccuracyM = null;
    this.gpsStatus = 'waiting';
    this.lastFixAtMs = null;
    this.lastMovingAtMs = now;
    this.isAutoPaused = false;
    this.status = 'RECORDING';

    await idbCache.saveTrackingSession(session);
    this.startTicker();
    this.startGpsWatcher();
    if (this.keepScreenAwake) {
      void this.acquireWakeLock();
    }
    this.emit();
  }

  async startSimulatedSession(
    options?: {
      title?: string;
      activityType?: ActivityType;
      gearId?: string;
      coursePoints?: Array<{lat: number; lng: number; elevM?: number | null}>;
    }
  ): Promise<void> {
    this.errorMessage = null;
    this.maxDurationBanner = null;
    this.recoverableSession = null;
    this.interruptedSession = null;
    this.stopGpsWatcher();

    const now = Date.now();
    const id = `trip-${now}-${Math.random().toString(36).slice(2, 7)}`;
    const routePts =
      options?.coursePoints && options.coursePoints.length >= 2
        ? options.coursePoints
        : [
            {lat: 37.827, lng: -122.499, elevM: 48},
            {lat: 37.8285, lng: -122.496, elevM: 64},
            {lat: 37.8305, lng: -122.4925, elevM: 88},
            {lat: 37.832, lng: -122.4885, elevM: 112},
            {lat: 37.8312, lng: -122.484, elevM: 95},
            {lat: 37.8295, lng: -122.48, elevM: 68},
            {lat: 37.8268, lng: -122.478, elevM: 36},
            {lat: 37.8255, lng: -122.482, elevM: 22},
            {lat: 37.8248, lng: -122.488, elevM: 18},
            {lat: 37.8258, lng: -122.494, elevM: 30},
            {lat: 37.827, lng: -122.499, elevM: 48},
          ];

    const session: TrackingSession = {
      id,
      title: options?.title?.trim() || `Simulated ${options?.activityType === 'run' ? 'Run' : 'Ride'}`,
      ...(options?.activityType ? {activityType: options.activityType} : {}),
      ...(options?.gearId ? {gearId: options.gearId} : {}),
      status: 'RECORDING',
      startTime: now,
      pausedTotalMs: 0,
      lastUpdated: now,
      totalDurationSec: 0,
      totalDistanceM: 0,
      averageSpeedMps: 0,
      maximumSpeedMps: 0,
      elevationGainM: 0,
      elevationLossM: 0,
      currentElevationM: routePts[0].elevM ?? null,
      elevationSource: routePts[0].elevM != null ? 'cached-profile' : 'unavailable',
      startCoordinates: null,
      endCoordinates: null,
      schemaVersion: 3,
    };

    this.session = session;
    this.points = [];
    this.currentSpeedMps = 0;
    this.gpsAccuracyM = 5;
    this.gpsStatus = 'locked';
    this.lastFixAtMs = now;
    this.lastMovingAtMs = now;
    this.isAutoPaused = false;
    this.status = 'RECORDING';
    this.simIndex = 0;

    await idbCache.saveTrackingSession(session);
    this.startTicker();
    this.emit();

    const emitStep = () => {
      if (this.status !== 'RECORDING' || !this.session) return;
      const idx = this.simIndex % routePts.length;
      const cur = routePts[idx];
      const next = routePts[(idx + 1) % routePts.length];
      const dLat = next.lat - cur.lat;
      const dLng = next.lng - cur.lng;
      const heading = ((Math.atan2(dLng, dLat) * 180) / Math.PI + 360) % 360;
      const speedMps = options?.activityType === 'run' ? 3.2 : 6.8;
      this.heartRateBpm = 128 + Math.round(Math.sin(this.simIndex * 0.45) * 14);
      this.simIndex += 1;

      const syntheticPos = {
        timestamp: Date.now(),
        coords: {
          latitude: cur.lat,
          longitude: cur.lng,
          altitude: cur.elevM ?? 45 + Math.sin(this.simIndex * 0.5) * 20,
          accuracy: 5,
          altitudeAccuracy: 6,
          speed: speedMps,
          heading,
        },
        toJSON: () => ({}),
      } as GeolocationPosition;

      void this.handlePositionFix(syntheticPos);
    };

    emitStep();
    this.simTimerId = window.setInterval(emitStep, 2000);
  }

  async pauseSession(): Promise<void> {
    if (!this.session || this.status !== 'RECORDING') return;
    const now = Date.now();
    this.stopGpsWatcher();
    void this.releaseWakeLock();

    const updated: TrackingSession = {
      ...this.session,
      status: 'PAUSED',
      pauseStartedAt: this.session.pauseStartedAt ?? now,
      lastUpdated: now,
      totalDurationSec: computeElapsedSec(this.session, now),
    };
    this.session = updated;
    this.status = 'PAUSED';
    this.isAutoPaused = false;
    this.currentSpeedMps = 0;
    await idbCache.saveTrackingSession(updated);
    this.emit();
  }

  async addLapMarker(label?: string): Promise<number> {
    if (!this.session || (this.status !== 'RECORDING' && this.status !== 'PAUSED')) {
      return 0;
    }
    const now = Date.now();
    const prev = this.session.lapMarkers ?? [];
    const next = [
      ...prev,
      {timestamp: now, label: label || `Lap ${prev.length + 1}`},
    ];
    const updated: TrackingSession = {
      ...this.session,
      lapMarkers: next,
      lastUpdated: now,
    };
    this.session = updated;
    await idbCache.saveTrackingSession(updated);
    this.emit();
    return next.length;
  }

  async resumeSession(): Promise<void> {
    if (!this.session || (this.status !== 'PAUSED' && this.status !== 'INTERRUPTED')) {
      return;
    }
    const now = Date.now();
    const addedPauseMs =
      this.session.pauseStartedAt != null
        ? Math.max(0, now - this.session.pauseStartedAt)
        : 0;
    const nextPausedTotal = this.session.pausedTotalMs + addedPauseMs;

    const candidate: TrackingSession = {
      ...this.session,
      status: 'RECORDING',
      pausedTotalMs: nextPausedTotal,
      pauseStartedAt: undefined,
      lastUpdated: now,
    };

    // Enforce configured max duration ceiling before resuming
    const maxMs = this.getMaxDurationMs();
    const elapsedSec = computeElapsedSec(candidate, now, maxMs);
    if (maxMs > 0 && elapsedSec * 1000 >= maxMs) {
      await this.completeCurrentSession(true);
      return;
    }

    this.session = candidate;
    this.status = 'RECORDING';
    this.recoverableSession = null;
    this.interruptedSession = null;
    await idbCache.saveTrackingSession(candidate);
    this.startTicker();
    this.startGpsWatcher();
    if (this.keepScreenAwake) {
      void this.acquireWakeLock();
    }
    this.emit();
  }

  async recoverExistingSession(targetSession: TrackingSession): Promise<void> {
    const pts = await idbCache.getGpsPointsForSession(targetSession.id);
    const now = Date.now();
    // If previous state was RECORDING or INTERRUPTED while app was closed, count gap as paused gap so elapsed stays clean & honest
    const gapMs = Math.max(0, now - targetSession.lastUpdated);
    const pausedTotalMs =
      targetSession.status === 'PAUSED' && targetSession.pauseStartedAt
        ? targetSession.pausedTotalMs + Math.max(0, now - targetSession.pauseStartedAt)
        : targetSession.pausedTotalMs + gapMs;

    const resumed: TrackingSession = {
      ...targetSession,
      status: 'RECORDING',
      pausedTotalMs,
      pauseStartedAt: undefined,
      lastUpdated: now,
    };

    const maxMs = this.getMaxDurationMs();
    const elapsedSec = computeElapsedSec(resumed, now, maxMs);
    if (maxMs > 0 && elapsedSec * 1000 >= maxMs) {
      this.session = resumed;
      this.points = pts;
      await this.completeCurrentSession(true);
      return;
    }

    this.session = resumed;
    this.points = pts;
    this.recoverableSession = null;
    this.interruptedSession = null;
    this.status = 'RECORDING';
    this.lastFixAtMs = pts.length > 0 ? pts[pts.length - 1].timestamp : null;
    this.gpsAccuracyM = pts.length > 0 ? pts[pts.length - 1].accuracy : null;
    this.currentSpeedMps = 0;

    await idbCache.saveTrackingSession(resumed);
    this.startTicker();
    this.startGpsWatcher();
    if (this.keepScreenAwake) {
      void this.acquireWakeLock();
    }
    this.emit();
  }

  async stopRecoverableOrInterruptedSession(
    target: TrackingSession
  ): Promise<TrackingSession> {
    const pts = await idbCache.getGpsPointsForSession(target.id);
    this.session = target;
    this.points = pts;
    this.recoverableSession = null;
    this.interruptedSession = null;
    const completed = await this.completeCurrentSession(false);
    return completed ?? target;
  }

  async renameActiveSession(title: string): Promise<void> {
    if (!this.session) return;
    const clean = title.trim();
    if (!clean) return;
    this.session = {...this.session, title: clean, lastUpdated: Date.now()};
    await idbCache.saveTrackingSession(this.session);
    this.emit();
  }

  async completeCurrentSession(
    reachedMaxDuration = false
  ): Promise<TrackingSession | null> {
    if (!this.session) return null;
    this.stopGpsWatcher();
    this.stopTicker();
    void this.releaseWakeLock();

    const now = Date.now();
    const firstPt = this.points[0] ?? null;
    const lastPt = this.points.length > 0 ? this.points[this.points.length - 1] : null;
    const maxMs = this.getMaxDurationMs();
    const totalDurationSec = computeElapsedSec(this.session, now, maxMs);
    const totalDistanceM = this.session.totalDistanceM;
    const averageSpeedMps =
      totalDurationSec > 0 && totalDistanceM > 0
        ? Number((totalDistanceM / totalDurationSec).toFixed(2))
        : 0;

    const startCoordinates =
      this.session.startCoordinates ??
      (firstPt ? {latitude: firstPt.latitude, longitude: firstPt.longitude} : null);
    const endCoordinates = lastPt
      ? {latitude: lastPt.latitude, longitude: lastPt.longitude}
      : startCoordinates;

    let startAddress = this.session.startAddress;
    let endAddress = this.session.endAddress;
    if (!startAddress && startCoordinates) {
      startAddress = await resolveOptionalAddress(
        startCoordinates.latitude,
        startCoordinates.longitude,
        this.allowOnlineReverseGeocode
      );
    }
    if (!endAddress && endCoordinates) {
      endAddress = await resolveOptionalAddress(
        endCoordinates.latitude,
        endCoordinates.longitude,
        this.allowOnlineReverseGeocode
      );
    }

    const finalEndTime =
      reachedMaxDuration && maxMs > 0
        ? Math.min(now, this.session.startTime + this.session.pausedTotalMs + maxMs)
        : now;

    // Consolidate any active auto-pause before marking COMPLETED
    const finalizedPausedTotal =
      this.session.pauseStartedAt != null
        ? this.session.pausedTotalMs + Math.max(0, finalEndTime - this.session.pauseStartedAt)
        : this.session.pausedTotalMs;

    const hrValues = this.points
      .map((p) => p.heartRateBpm)
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
    const avgHeartRateBpm =
      hrValues.length > 0
        ? Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length)
        : this.session.avgHeartRateBpm ?? null;
    const maxHeartRateBpm =
      hrValues.length > 0 ? Math.max(...hrValues) : this.session.maxHeartRateBpm ?? null;

    const completed: TrackingSession = {
      ...this.session,
      status: 'COMPLETED',
      endTime: finalEndTime,
      pausedTotalMs: finalizedPausedTotal,
      pauseStartedAt: undefined,
      lastUpdated: now,
      totalDurationSec,
      averageSpeedMps,
      startCoordinates,
      endCoordinates,
      ...(avgHeartRateBpm !== null ? {avgHeartRateBpm} : {}),
      ...(maxHeartRateBpm !== null ? {maxHeartRateBpm} : {}),
      ...(startAddress ? {startAddress} : {}),
      ...(endAddress ? {endAddress} : {}),
      ...(reachedMaxDuration ? {maxDurationReached: true} : {}),
    };

    await idbCache.saveTrackingSession(completed);

    this.session = null;
    this.points = [];
    this.status = 'IDLE';
    this.isAutoPaused = false;
    this.lastMovingAtMs = null;
    this.currentSpeedMps = 0;
    this.lastFixAtMs = null;
    this.gpsAccuracyM = null;
    this.recoverableSession = null;
    this.interruptedSession = null;

    this.maxDurationWarning = null;
    if (reachedMaxDuration) {
      this.maxDurationBanner = `Maximum ${formatMaxDurationLabel(this.maxDurationHours)} tracking limit reached. Active GPS collection stopped and your complete trip + media were saved automatically.`;
    }

    this.emit();
    return completed;
  }

  private startTicker() {
    this.stopTicker();
    this.tickIntervalId = window.setInterval(() => {
      void this.enforceCeilingAndSyncClock();
    }, 1000);
  }

  private stopTicker() {
    if (this.tickIntervalId !== null) {
      window.clearInterval(this.tickIntervalId);
      this.tickIntervalId = null;
    }
  }

  private async enforceCeilingAndSyncClock() {
    if (!this.session || this.status !== 'RECORDING') {
      this.emit();
      return;
    }
    const maxMs = this.getMaxDurationMs();
    const elapsedMs = computeElapsedSec(this.session, Date.now(), maxMs) * 1000;
    if (maxMs > 0) {
      if (elapsedMs >= maxMs) {
        await this.completeCurrentSession(true);
        return;
      }
      const remainingMs = maxMs - elapsedMs;
      if (remainingMs <= MAX_DURATION_WARNING_LEAD_MS) {
        const minsLeft = Math.max(1, Math.ceil(remainingMs / 60_000));
        this.maxDurationWarning = `Auto-save limit (${formatMaxDurationLabel(this.maxDurationHours)}) in ${minsLeft} min. Change Max Trip Length in Settings to extend.`;
      } else {
        this.maxDurationWarning = null;
      }
    } else {
      this.maxDurationWarning = null;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.restartWebGpsWatcherIfStale(false);
    }
    this.emit();
  }

  private restartWebGpsWatcherIfStale(forceOnResume: boolean) {
    if (this.status !== 'RECORDING' || this.gpsProvider !== 'web-geolocation') return;
    if (this.nativeGeoStop || this.simTimerId !== null) return;
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;

    const now = Date.now();
    const fixAgeMs = this.lastFixAtMs !== null ? now - this.lastFixAtMs : Infinity;
    const sinceRestartMs = now - this.lastWatchRestartAtMs;
    const watcherMissing = this.watchId === null;
    const shouldRestart =
      watcherMissing ||
      (forceOnResume && fixAgeMs > 12_000 && sinceRestartMs > 5_000) ||
      (!forceOnResume && fixAgeMs > 25_000 && sinceRestartMs > 25_000);

    if (!shouldRestart) return;

    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.startWebGpsWatcher();
  }

  private startGpsWatcher() {
    this.stopGpsWatcher();
    // Prefer native Capacitor BackgroundGeolocation plugin when installed (e.g. compiled iOS app)
    void startNativeBackgroundGeolocation(
      (pos) => {
        void this.handlePositionFix(pos);
      },
      (code, message) => {
        if (code === 'denied') {
          this.gpsStatus = 'denied';
          this.errorMessage =
            message || 'Location permission denied. Enable Always Location access in iOS Settings.';
        } else if (code === 'unavailable' && this.status === 'RECORDING') {
          // Fall back cleanly to standard web geolocation if native watcher cannot run
          if (this.nativeGeoStop) {
            const stopFn = this.nativeGeoStop;
            this.nativeGeoStop = null;
            void stopFn();
          }
          this.startWebGpsWatcher();
        } else {
          this.gpsStatus = 'weak';
        }
        this.emit();
      }
    )
      .then((stopFn) => {
        if (stopFn) {
          if (this.status !== 'RECORDING') {
            void stopFn();
            return;
          }
          this.nativeGeoStop = stopFn;
          this.gpsProvider = 'native-background';
          this.emit();
          return;
        }
        this.startWebGpsWatcher();
      })
      .catch(() => {
        this.startWebGpsWatcher();
      });
  }

  private startWebGpsWatcher() {
    this.gpsProvider = 'web-geolocation';
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      this.gpsStatus = 'unsupported';
      return;
    }
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.lastWatchRestartAtMs = Date.now();
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        void this.handlePositionFix(pos);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          this.gpsStatus = 'denied';
          this.errorMessage =
            'Location permission denied. Enable Location Access in Safari/Chrome settings to record GPS.';
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          this.gpsStatus = 'weak';
        }
        this.emit();
      },
      {enableHighAccuracy: true, maximumAge: 1000, timeout: 15000}
    );
  }

  private stopGpsWatcher() {
    if (this.simTimerId !== null) {
      window.clearInterval(this.simTimerId);
      this.simTimerId = null;
    }
    if (this.nativeGeoStop) {
      const stopFn = this.nativeGeoStop;
      this.nativeGeoStop = null;
      void stopFn();
    }
    if (this.watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }

  private async handlePositionFix(pos: GeolocationPosition): Promise<void> {
    if (!this.session || this.status !== 'RECORDING') return;
    const now = Date.now();
    const maxMs = this.getMaxDurationMs();
    if (maxMs > 0 && computeElapsedSec(this.session, now, maxMs) * 1000 >= maxMs) {
      await this.completeCurrentSession(true);
      return;
    }

    const {latitude, longitude, accuracy, altitude, altitudeAccuracy, speed, heading} =
      pos.coords;

    this.gpsAccuracyM = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
    this.lastFixAtMs = now;
    this.gpsStatus = accuracy > 45 ? 'weak' : 'locked';
    if (this.hiddenSinceMs !== null) {
      this.fixesDuringHidden += 1;
      this.backgroundGapWarning = null;
    }

    const lastAccepted =
      this.points.length > 0 ? this.points[this.points.length - 1] : null;
    const evalResult = evaluateGpsFix({
      latitude,
      longitude,
      accuracy,
      timestamp: pos.timestamp || now,
      reportedSpeedMps: speed,
      lastAcceptedPoint: lastAccepted,
      previousSmoothedSpeedMps: this.currentSpeedMps,
    });

    this.currentSpeedMps = evalResult.smoothedSpeedMps;

    // Auto-Pause logic when enabled: freeze elapsed time after 25s stationary; resume automatically on movement
    const isMovingNow =
      evalResult.deltaDistanceM > 0 || evalResult.smoothedSpeedMps >= 0.7;
    if (isMovingNow) {
      this.lastMovingAtMs = now;
      if (this.isAutoPaused && this.session.pauseStartedAt != null) {
        const added = Math.max(0, now - this.session.pauseStartedAt);
        this.session = {
          ...this.session,
          pausedTotalMs: this.session.pausedTotalMs + added,
          pauseStartedAt: undefined,
        };
        this.isAutoPaused = false;
      }
    } else if (
      this.autoPause &&
      this.points.length >= 2 &&
      !this.isAutoPaused &&
      this.lastMovingAtMs !== null &&
      now - this.lastMovingAtMs >= 25_000
    ) {
      this.isAutoPaused = true;
      this.session = {
        ...this.session,
        pauseStartedAt: now,
        lastUpdated: now,
      };
      await idbCache.saveTrackingSession(this.session);
      this.emit();
      return;
    }

    if (this.isAutoPaused) {
      this.emit();
      return;
    }

    if (!evalResult.accepted) {
      this.emit();
      return;
    }

    const resolvedElev = await resolveElevation({
      latitude,
      longitude,
      gpsAltitudeM: altitude,
      gpsAltitudeAccuracyM: altitudeAccuracy,
      allowOnlineGoogleElevation: this.allowOnlineGoogleElevation,
    });

    const nextPoint: GpsPointRecord = {
      id: `pt-${this.session.id}-${now}-${Math.random().toString(36).slice(2, 6)}`,
      trackingId: this.session.id,
      timestamp: pos.timestamp || now,
      latitude: Number(latitude.toFixed(6)),
      longitude: Number(longitude.toFixed(6)),
      altitude: resolvedElev.elevationM,
      accuracy: Math.round(accuracy),
      altitudeAccuracy:
        altitudeAccuracy !== null && Number.isFinite(altitudeAccuracy)
          ? Math.round(altitudeAccuracy)
          : null,
      speed: evalResult.smoothedSpeedMps,
      heading:
        heading !== null && Number.isFinite(heading) ? Math.round(heading) : null,
      elevationSource: resolvedElev.source,
      ...(this.heartRateBpm !== null ? {heartRateBpm: this.heartRateBpm} : {}),
      ...(this.powerWatts !== null ? {powerWatts: this.powerWatts} : {}),
      ...(this.cadenceRpm !== null ? {cadenceRpm: this.cadenceRpm} : {}),
    };

    this.points.push(nextPoint);
    await idbCache.appendGpsPoint(nextPoint);

    const nextDistanceM = Number(
      (this.session.totalDistanceM + evalResult.deltaDistanceM).toFixed(1)
    );
    const totalDurationSec = Math.max(1, computeElapsedSec(this.session, now));
    const averageSpeedMps =
      nextDistanceM > 0
        ? Number((nextDistanceM / totalDurationSec).toFixed(2))
        : 0;
    const maximumSpeedMps = Number(
      Math.max(
        this.session.maximumSpeedMps,
        evalResult.smoothedSpeedMps
      ).toFixed(2)
    );

    const {gainM, lossM} = computeGainLossMeters(
      this.points.map((p) => p.altitude)
    );

    const startCoordinates = this.session.startCoordinates ?? {
      latitude: nextPoint.latitude,
      longitude: nextPoint.longitude,
    };
    const endCoordinates = {
      latitude: nextPoint.latitude,
      longitude: nextPoint.longitude,
    };

    // Opportunistically fetch start address once without blocking tracking
    if (!this.session.startAddress && this.points.length === 1) {
      void resolveOptionalAddress(
        nextPoint.latitude,
        nextPoint.longitude,
        this.allowOnlineReverseGeocode
      ).then((addr) => {
        if (addr && this.session && this.session.id === nextPoint.trackingId) {
          this.session = {...this.session, startAddress: addr};
          void idbCache.saveTrackingSession(this.session);
          this.emit();
        }
      });
    }

    const elevSrc: ElevationSource =
      resolvedElev.source !== 'unavailable'
        ? resolvedElev.source
        : this.session.elevationSource;

    const updatedSession: TrackingSession = {
      ...this.session,
      lastUpdated: now,
      totalDurationSec,
      totalDistanceM: nextDistanceM,
      averageSpeedMps,
      maximumSpeedMps,
      elevationGainM: gainM,
      elevationLossM: lossM,
      currentElevationM:
        resolvedElev.elevationM ?? this.session.currentElevationM,
      elevationSource: elevSrc,
      startCoordinates,
      endCoordinates,
    };

    this.session = updatedSession;
    await idbCache.saveTrackingSession(updatedSession);
    this.emit();
  }

  private async acquireWakeLock() {
    type NavWake = Navigator & {
      wakeLock?: {
        request: (t: 'screen') => Promise<{
          release: () => Promise<void>;
          addEventListener?: (t: string, cb: () => void) => void;
        }>;
      };
    };
    const nav = typeof navigator !== 'undefined' ? (navigator as NavWake) : null;
    if (!nav?.wakeLock) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (this.status !== 'RECORDING') {
        await sentinel.release();
        return;
      }
      this.wakeLockSentinel = sentinel;
      this.wakeLockActive = true;
      sentinel.addEventListener?.('release', () => {
        if (this.wakeLockSentinel === sentinel) {
          this.wakeLockSentinel = null;
          this.wakeLockActive = false;
          this.emit();
        }
      });
      this.emit();
    } catch {
      this.wakeLockActive = false;
    }
  }

  private async releaseWakeLock() {
    if (this.wakeLockSentinel) {
      try {
        await this.wakeLockSentinel.release();
      } catch {
        // ignore
      }
      this.wakeLockSentinel = null;
    }
    this.wakeLockActive = false;
  }

  getPoints(): GpsPointRecord[] {
    return this.points;
  }

  dismissInterruptedSession(): void {
    this.interruptedSession = null;
    this.emit();
  }

  clearMaxDurationBanner(): void {
    this.maxDurationBanner = null;
    this.emit();
  }

  dismissBackgroundGapWarning(): void {
    this.backgroundGapWarning = null;
    this.emit();
  }

  async connectHeartRateSensor(): Promise<string> {
    this.disconnectHeartRateSensor();
    const hrSession = await connectBleHeartRateMonitor(
      (bpm) => {
        this.heartRateBpm = bpm;
        this.emit();
      },
      () => {
        this.bleHrSession = null;
        this.heartRateBpm = null;
        this.hrDeviceName = null;
        this.emit();
      }
    );
    this.bleHrSession = hrSession;
    this.hrDeviceName = hrSession.deviceName;
    this.emit();
    return hrSession.deviceName;
  }

  disconnectHeartRateSensor(): void {
    if (this.bleHrSession) {
      this.bleHrSession.disconnect();
      this.bleHrSession = null;
    }
    this.heartRateBpm = null;
    this.hrDeviceName = null;
    this.emit();
  }

  async connectPowerSensor(): Promise<string> {
    this.disconnectPowerSensor();
    const pSession = await connectBlePowerMeter(
      (watts) => {
        this.powerWatts = watts;
        this.emit();
      },
      () => {
        this.blePowerSession = null;
        this.powerWatts = null;
        this.powerDeviceName = null;
        this.emit();
      }
    );
    this.blePowerSession = pSession;
    this.powerDeviceName = pSession.deviceName;
    this.emit();
    return pSession.deviceName;
  }

  disconnectPowerSensor(): void {
    if (this.blePowerSession) {
      this.blePowerSession.disconnect();
      this.blePowerSession = null;
    }
    this.powerWatts = null;
    this.powerDeviceName = null;
    this.emit();
  }

  async connectCadenceSensor(): Promise<string> {
    this.disconnectCadenceSensor();
    const cSession = await connectBleCadenceSensor(
      (rpm) => {
        this.cadenceRpm = rpm;
        this.emit();
      },
      () => {
        this.bleCadenceSession = null;
        this.cadenceRpm = null;
        this.cadenceDeviceName = null;
        this.emit();
      }
    );
    this.bleCadenceSession = cSession;
    this.cadenceDeviceName = cSession.deviceName;
    this.emit();
    return cSession.deviceName;
  }

  disconnectCadenceSensor(): void {
    if (this.bleCadenceSession) {
      this.bleCadenceSession.disconnect();
      this.bleCadenceSession = null;
    }
    this.cadenceRpm = null;
    this.cadenceDeviceName = null;
    this.emit();
  }

  getElevationSourceLabel(): string {
    return formatElevationSourceLabel(this.session?.elevationSource ?? 'unavailable');
  }
}

export const trackingSessionController = new TrackingSessionController();
