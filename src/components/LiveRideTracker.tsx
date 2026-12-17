import {
  Activity,
  Bluetooth,
  Camera,
  Check,
  Clock,
  Compass,
  Download,
  FileJson,
  Flag,
  Heart,
  Lock,
  MapPin,
  Pause,
  Pencil,
  Radio,
  Route as RouteIcon,
  Share2,
  Square,
  Navigation,
  Plus,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import type {
  ActivityType,
  BayAreaRegion,
  BiometricSample,
  CyclingRoute,
  ElevationSample,
  EventPhoto,
  LatLngPoint,
  MeetPoint,
  MeetupRsvp,
  OwnerProfile,
  RideEvent,
  RiderMember,
} from '../types/cycling';
import {
  extractExifFromPhotoFile,
  matchPhotoTimestampToTrack,
} from '../services/exifGps';
import {
  buildElevationSamplesFromPoints,
  computeElevationGainFt,
  computeRouteProgressAndGrade,
  computeTrackDistanceMi,
  downloadRouteGpx,
  formatDuration,
  interpolateElevationFromProfile,
  metersToFeet,
  parseGpxText,
  parseHealthCsvText,
} from '../services/geoUtils';
import {idbCache} from '../services/indexedDb';
import {getMeetPointWindowState, resolveMeetPoints} from '../services/meetupTime';
import {isLikelyOfflineError} from '../services/offlineSync';
import {OwnerAuthRequiredError, ownerFetch} from '../services/ownerSession';
import {
  buildStructuredTripRecording,
  downloadStructuredTripRecording,
  parseUploadedStructuredTrip,
} from '../services/tripRecording';
import {
  type BleHeartRateSession,
  connectBleHeartRateMonitor,
  isWebBluetoothSupported,
} from '../services/wearableBluetooth';
import {BayAreaMap, useGoogleRouteBuilder} from './BayAreaMap';
import {ElevationProfileChart} from './ElevationProfileChart';

const ACTIVITY_TYPES: ActivityType[] = [
  'Cycling',
  'Hiking',
  'Golf',
  'Driving',
  'Boating',
  'Skiing',
  'Running',
  'Other Sport',
];

function getGoogleTravelMode(
  activity: ActivityType
): 'BICYCLING' | 'WALKING' | 'DRIVING' | null {
  switch (activity) {
    case 'Cycling':
      return 'BICYCLING';
    case 'Hiking':
    case 'Golf':
    case 'Running':
      return 'WALKING';
    case 'Driving':
      return 'DRIVING';
    default:
      return null;
  }
}

async function resizeTripPhotoToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a JPEG, PNG, or WebP photo.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode the selected image.'));
      el.src = objectUrl;
    });
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize image canvas.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    let dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    if (dataUrl.length > 460_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.6);
    }
    if (dataUrl.length > 495_000) {
      throw new Error('Photo is still too large after compression. Try a smaller photo.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface LiveRideTrackerProps {
  routes: CyclingRoute[];
  events?: RideEvent[];
  riders: RiderMember[];
  ownerProfile?: OwnerProfile | null;
  rsvps?: MeetupRsvp[];
  initialRouteId?: string | null;
  initialActivity?: ActivityType | null;
  isOwner?: boolean;
  onRouteCreated: (route: CyclingRoute) => void;
  onRouteUpdated?: (route: CyclingRoute) => void;
  onRouteDeleted?: (routeId: string) => void;
  onEventSaved: (event: RideEvent) => void;
  onEventUpdated?: (event: RideEvent) => void;
  onOwnerProfileUpdated?: (updated: OwnerProfile) => void;
  onShareRoute: (route: CyclingRoute) => void;
  onRequireOwnerAuth: () => void;
  onOutboxChanged?: () => void;
}

export function LiveRideTracker({
  routes,
  events = [],
  riders,
  ownerProfile = null,
  rsvps = [],
  initialRouteId,
  initialActivity = null,
  isOwner = false,
  onRouteCreated,
  onRouteUpdated,
  onRouteDeleted,
  onEventSaved,
  onEventUpdated,
  onOwnerProfileUpdated,
  onShareRoute,
  onRequireOwnerAuth,
  onOutboxChanged,
}: LiveRideTrackerProps) {
  const [mode, setMode] = useState<'track' | 'create-route'>('track');
  const [selectedRouteId, setSelectedRouteId] = useState<string>(
    initialRouteId || routes[0]?.id || ''
  );

  // Sync if user clicked "Track on Map" for a specific route
  useEffect(() => {
    if (initialRouteId && routes.some((r) => r.id === initialRouteId)) {
      setSelectedRouteId(initialRouteId);
      setMode('track');
    }
  }, [initialRouteId, routes]);

  const [regionFilter, setRegionFilter] = useState<'all' | BayAreaRegion>('all');

  const filteredRoutes = useMemo(() => {
    if (regionFilter === 'all') return routes;
    return routes.filter((r) => r.region === regionFilter);
  }, [routes, regionFilter]);

  const activeRoute = useMemo(
    () =>
      filteredRoutes.find((r) => r.id === selectedRouteId) ??
      routes.find((r) => r.id === selectedRouteId) ??
      filteredRoutes[0] ??
      routes[0],
    [filteredRoutes, routes, selectedRouteId]
  );

  // Live GPS & Multi-Sport tracking state
  const [activityType, setActivityType] = useState<ActivityType>(
    initialActivity ?? activeRoute?.activityType ?? 'Cycling'
  );
  const [trackingState, setTrackingState] = useState<'idle' | 'active' | 'paused'>('idle');
  const [sourceType, setSourceType] = useState<'gps' | 'sim'>('gps');
  const [locationConsent, setLocationConsent] = useState(false);
  const [gpsPoints, setGpsPoints] = useState<LatLngPoint[]>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [currentSpeedMph, setCurrentSpeedMph] = useState(0);
  const [currentElevFt, setCurrentElevFt] = useState<number | null>(null);
  const [elevSourceNote, setElevSourceNote] = useState<string>('Waiting for GPS');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [followRider, setFollowRider] = useState(true);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [autoPauseEnabled, setAutoPauseEnabled] = useState(true);
  const [autoPaused, setAutoPaused] = useState(false);
  const [voiceCuesEnabled, setVoiceCuesEnabled] = useState(false);
  const [movingModeEnabled, setMovingModeEnabled] = useState(true);
  const [backgroundSyncCount, setBackgroundSyncCount] = useState(0);

  // Wearable Biometrics (Live BLE Heart Rate + Timestamped HR & Blood Pressure Check-Ins)
  const [liveHeartRateBpm, setLiveHeartRateBpm] = useState<number | null>(null);
  const [bleDeviceName, setBleDeviceName] = useState<string | null>(null);
  const [bleConnecting, setBleConnecting] = useState(false);
  const [bleError, setBleError] = useState<string | null>(null);
  const [biometricSamples, setBiometricSamples] = useState<BiometricSample[]>([]);
  const [hrInput, setHrInput] = useState('');
  const [sysInput, setSysInput] = useState('');
  const [diaInput, setDiaInput] = useState('');
  const [bioNoteInput, setBioNoteInput] = useState('');
  const [bioStatusMsg, setBioStatusMsg] = useState<string | null>(null);

  // Meet Points live countdown & Trip GPS / Group Photos state
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [tripPhotos, setTripPhotos] = useState<EventPhoto[]>([]);
  const [photoCaption, setPhotoCaption] = useState('');
  const [sharePhotoToEvent, setSharePhotoToEvent] = useState(true);
  const [photoStatusMsg, setPhotoStatusMsg] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [updatingMeetPointId, setUpdatingMeetPointId] = useState<string | null>(null);
  const [capturingPhoto, setCapturingPhoto] = useState(false);

  // Route Edit / Delete state
  const [editingRoute, setEditingRoute] = useState(false);
  const [confirmDeleteRoute, setConfirmDeleteRoute] = useState(false);
  const [editRouteName, setEditRouteName] = useState('');
  const [editRouteActivity, setEditRouteActivity] = useState<ActivityType>('Cycling');
  const [editRouteRegion, setEditRouteRegion] = useState<BayAreaRegion>('Marin');
  const [editRouteMeetup, setEditRouteMeetup] = useState('');
  const [editRouteDesc, setEditRouteDesc] = useState('');
  const [savingRouteEdit, setSavingRouteEdit] = useState(false);

  // Finish & Save Trip modal state
  const [showFinishDialog, setShowFinishDialog] = useState(false);
  const [tripTitle, setTripTitle] = useState('');
  const [tripRiderName, setTripRiderName] = useState(riders[0]?.name ?? 'Marcus Chen');
  const [tripRiderCount, setTripRiderCount] = useState(42);
  const [tripNotes, setTripNotes] = useState('');
  const [selectedAttendeeIds, setSelectedAttendeeIds] = useState<string[]>([]);
  const [attendeeSearch, setAttendeeSearch] = useState('');
  const [stressReset, setStressReset] = useState<number>(5);
  const [joyScore, setJoyScore] = useState<number>(5);
  const [mondayReadiness, setMondayReadiness] = useState<number>(5);
  const [wellnessNote, setWellnessNote] = useState('');
  const [savingTrip, setSavingTrip] = useState(false);

  // Route Builder state (Google Routes API + Elevation API)
  const [newRouteName, setNewRouteName] = useState('');
  const [newRouteActivity, setNewRouteActivity] = useState<ActivityType>(
    initialActivity ?? 'Cycling'
  );
  const [newRouteRegion, setNewRouteRegion] = useState<BayAreaRegion>('Marin');
  const [originText, setOriginText] = useState('Sausalito Ferry Landing, CA');
  const [waypointText, setWaypointText] = useState('Hawk Hill, Mill Valley, CA');
  const [destText, setDestText] = useState('Mill Valley Depot Cafe, CA');
  const [builtPreview, setBuiltPreview] = useState<{
    path: Array<{lat: number; lng: number}>;
    distanceMi: number;
    estimatedDurationMin: number;
    elevationGainFt: number;
    elevationProfile: ElevationSample[];
  } | null>(null);
  const [savingRoute, setSavingRoute] = useState(false);
  const [importingRouteGpx, setImportingRouteGpx] = useState(false);
  const [routeBuilderError, setRouteBuilderError] = useState<string | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const simTimerRef = useRef<number | null>(null);
  const simIndexRef = useRef(0);
  const lastElevLookupRef = useRef<number>(0);
  const wakeLockRef = useRef<{release: () => Promise<void>} | null>(null);
  const gpxInputRef = useRef<HTMLInputElement | null>(null);
  const routeGpxInputRef = useRef<HTMLInputElement | null>(null);
  const csvBioInputRef = useRef<HTMLInputElement | null>(null);
  const tripPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPhotoTagRef = useRef<{
    photoType: 'meetpoint' | 'enroute';
    meetPointId?: string;
    meetPointName?: string;
    lat?: number;
    lng?: number;
  }>({photoType: 'enroute'});
  const lowSpeedSinceRef = useRef<number | null>(null);
  const lastAnnouncedMileRef = useRef<number>(0);
  const lastClimbAlertDistRef = useRef<number>(-1);
  const bleSessionRef = useRef<BleHeartRateSession | null>(null);
  const liveHeartRateRef = useRef<number | null>(null);
  const rideStartedAtMsRef = useRef<number | null>(null);
  const pausedTotalMsRef = useRef<number>(0);
  const pauseStartedAtMsRef = useRef<number | null>(null);
  const gpsPointsRef = useRef<LatLngPoint[]>([]);
  const currentElevFtRef = useRef<number | null>(null);

  const {
    computeCyclingRoute,
    lookupPointElevationFt,
    isComputing: isComputingRoute,
    isReady: isMapsReady,
    error: mapsRouteError,
  } = useGoogleRouteBuilder();

  // Sync explicit sport launch from Dashboard sport flashcards
  useEffect(() => {
    if (initialActivity) {
      setActivityType(initialActivity);
      setNewRouteActivity(initialActivity);
      setMode('track');
    }
  }, [initialActivity]);

  // Live 1-second clock for Meet Point timeout window countdowns
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Keep selected activity aligned when switching route while idle with no points
  useEffect(() => {
    if (
      !initialActivity &&
      trackingState === 'idle' &&
      gpsPoints.length === 0 &&
      activeRoute?.activityType
    ) {
      setActivityType(activeRoute.activityType);
    }
  }, [initialActivity, activeRoute?.id, activeRoute?.activityType, trackingState, gpsPoints.length]);

  // Keep refs mirrored for background visibility & BLE callbacks
  useEffect(() => {
    gpsPointsRef.current = gpsPoints;
  }, [gpsPoints]);

  useEffect(() => {
    currentElevFtRef.current = currentElevFt;
  }, [currentElevFt]);

  // Restore any interrupted live track from IndexedDB
  useEffect(() => {
    void idbCache.getDraftTrack().then((draft) => {
      if (
        draft &&
        (draft.points.length > 0 ||
          (draft.biometricSamples?.length ?? 0) > 0 ||
          (draft.photos?.length ?? 0) > 0)
      ) {
        if (draft.points.length > 0) {
          setGpsPoints(draft.points);
          const last = draft.points[draft.points.length - 1];
          if (last.elevationM != null) {
            setCurrentElevFt(Math.round(metersToFeet(last.elevationM)));
          }
        }
        setSelectedRouteId(draft.routeId);
        if (draft.activityType) setActivityType(draft.activityType);
        if (draft.biometricSamples?.length) setBiometricSamples(draft.biometricSamples);
        if (draft.photos?.length) setTripPhotos(draft.photos);
        if (draft.movingMode !== undefined) setMovingModeEnabled(draft.movingMode);
        rideStartedAtMsRef.current = draft.startedAt;
        pausedTotalMsRef.current = draft.pausedTotalMs ?? 0;
        pauseStartedAtMsRef.current = draft.pauseStartedAtMs ?? null;
        if (draft.elapsedSec !== undefined) {
          setElapsedSec(draft.elapsedSec);
        } else if (draft.points.length >= 2) {
          const first = draft.points[0].timestamp;
          const last = draft.points[draft.points.length - 1].timestamp;
          if (first && last && last > first) {
            setElapsedSec(Math.round((last - first) / 1000));
          }
        }
        setElevSourceNote('Restored draft Moving Mode track from IndexedDB');
      }
    });
  }, []);

  // Wall-clock elapsed timer (stays exact across screen locks & backgrounding)
  useEffect(() => {
    if (trackingState !== 'active' || autoPaused) return;
    if (rideStartedAtMsRef.current === null) {
      rideStartedAtMsRef.current = Date.now() - elapsedSec * 1000 - pausedTotalMsRef.current;
    }
    const syncClock = () => {
      if (rideStartedAtMsRef.current === null) return;
      const wallSec = Math.max(
        0,
        Math.floor(
          (Date.now() - rideStartedAtMsRef.current - pausedTotalMsRef.current) / 1000
        )
      );
      setElapsedSec(wallSec);
    };
    syncClock();
    const id = window.setInterval(syncClock, 1000);
    return () => window.clearInterval(id);
  }, [trackingState, autoPaused, elapsedSec]);

  // Auto-sample BLE Heartbeat every 12s during Moving Mode so wearable HR is saved even at stops
  useEffect(() => {
    if (trackingState !== 'active' || liveHeartRateBpm === null) return;
    const captureHrSample = () => {
      const hr = liveHeartRateRef.current;
      if (hr === null) return;
      const pts = gpsPointsRef.current;
      const latestPt = pts[pts.length - 1] ?? activeRoute?.path[0];
      if (!latestPt) return;
      const elevFt =
        currentElevFtRef.current ??
        (latestPt && 'elevationM' in latestPt && latestPt.elevationM != null
          ? Math.round(metersToFeet(latestPt.elevationM))
          : 0);
      const dist = computeTrackDistanceMi(pts);
      setBiometricSamples((prev) => [
        ...prev.slice(-240),
        {
          timestamp: new Date().toISOString(),
          lat: latestPt.lat,
          lng: latestPt.lng,
          elevationFt: Math.round(elevFt),
          distanceMi: Number(dist.toFixed(2)),
          heartRateBpm: hr,
          source: bleDeviceName ? `BLE Auto (${bleDeviceName})` : 'Wearable BLE Stream',
        },
      ]);
    };
    const id = window.setInterval(captureHrSample, 12_000);
    return () => window.clearInterval(id);
  }, [trackingState, liveHeartRateBpm, bleDeviceName, activeRoute?.path]);

  // Background visibility GPS recovery + MediaSession lock-screen ticker for Moving Mode
  useEffect(() => {
    if (trackingState !== 'active' || !movingModeEnabled) return;

    const handleVisibilityRecovery = () => {
      if (document.visibilityState !== 'visible') return;
      if (rideStartedAtMsRef.current !== null && !autoPaused) {
        const wallSec = Math.max(
          0,
          Math.floor(
            (Date.now() - rideStartedAtMsRef.current - pausedTotalMsRef.current) / 1000
          )
        );
        setElapsedSec(wallSec);
      }
      if (sourceType === 'gps' && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const {latitude, longitude, altitude, speed, accuracy} = pos.coords;
            const hr = liveHeartRateRef.current;
            setGpsPoints((prev) => {
              const last = prev[prev.length - 1];
              if (last) {
                const dLat = Math.abs(last.lat - latitude);
                const dLng = Math.abs(last.lng - longitude);
                if (dLat < 0.00003 && dLng < 0.00003) return prev;
              }
              return [
                ...prev,
                {
                  lat: latitude,
                  lng: longitude,
                  elevationM: altitude ?? undefined,
                  timestamp: pos.timestamp,
                  speedMps: speed ?? undefined,
                  accuracyM: accuracy,
                  ...(hr !== null ? {heartRateBpm: hr} : {}),
                },
              ];
            });
            setBackgroundSyncCount((c) => c + 1);
          },
          () => {
            // Best-effort foreground wake sync
          },
          {enableHighAccuracy: true, maximumAge: 5000, timeout: 8000}
        );
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityRecovery);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityRecovery);
    };
  }, [trackingState, movingModeEnabled, sourceType, autoPaused]);

  // Persist draft points, wearable biometric samples, timer anchors, and photos to IndexedDB
  useEffect(() => {
    if (
      (gpsPoints.length === 0 && biometricSamples.length === 0 && tripPhotos.length === 0) ||
      !activeRoute
    ) {
      return;
    }
    void idbCache.saveDraftTrack({
      id: 'active',
      routeId: activeRoute.id,
      routeName: activeRoute.name,
      activityType,
      startedAt: rideStartedAtMsRef.current ?? gpsPoints[0]?.timestamp ?? Date.now(),
      elapsedSec,
      paused: trackingState === 'paused',
      pausedTotalMs: pausedTotalMsRef.current,
      pauseStartedAtMs: pauseStartedAtMsRef.current ?? undefined,
      movingMode: movingModeEnabled,
      points: gpsPoints,
      biometricSamples,
      photos: tripPhotos,
    });
  }, [
    gpsPoints,
    biometricSamples,
    tripPhotos,
    activeRoute,
    activityType,
    elapsedSec,
    trackingState,
    movingModeEnabled,
  ]);

  const releaseWakeLock = async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore already-released wake lock errors
      }
      wakeLockRef.current = null;
    }
    setWakeLockActive(false);
  };

  // Keep iPhone / mobile screen awake during live GPS rides
  useEffect(() => {
    const shouldHoldWakeLock = trackingState === 'active' && sourceType === 'gps';
    if (!shouldHoldWakeLock) {
      void releaseWakeLock();
      return;
    }

    type WakeLockSentinelLike = {
      release: () => Promise<void>;
      addEventListener?: (type: string, listener: () => void) => void;
    };
    type NavigatorWithWakeLock = Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<WakeLockSentinelLike>;
      };
    };

    const nav = navigator as NavigatorWithWakeLock;
    if (!nav.wakeLock) return;

    let cancelled = false;
    const requestLock = async () => {
      try {
        const sentinel = await nav.wakeLock!.request('screen');
        if (cancelled) {
          await sentinel.release();
          return;
        }
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.addEventListener?.('release', () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
            setWakeLockActive(false);
          }
        });
      } catch {
        setWakeLockActive(false);
      }
    };

    void requestLock();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !wakeLockRef.current) {
        void requestLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void releaseWakeLock();
    };
  }, [trackingState, sourceType]);

  const stopAllWatchers = () => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (simTimerRef.current !== null) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopAllWatchers();
      void releaseWakeLock();
      bleSessionRef.current?.disconnect();
      bleSessionRef.current = null;
    };
  }, []);

  const handleToggleBleHr = async () => {
    setBleError(null);
    if (bleSessionRef.current) {
      bleSessionRef.current.disconnect();
      bleSessionRef.current = null;
      setBleDeviceName(null);
      setLiveHeartRateBpm(null);
      liveHeartRateRef.current = null;
      return;
    }

    setBleConnecting(true);
    try {
      const session = await connectBleHeartRateMonitor(
        (bpm) => {
          liveHeartRateRef.current = bpm;
          setLiveHeartRateBpm(bpm);
        },
        () => {
          bleSessionRef.current = null;
          setBleDeviceName(null);
          setLiveHeartRateBpm(null);
          liveHeartRateRef.current = null;
        }
      );
      bleSessionRef.current = session;
      setBleDeviceName(session.deviceName);
    } catch (err) {
      setBleError(
        err instanceof Error ? err.message : 'Unable to connect Bluetooth heart rate monitor.'
      );
    } finally {
      setBleConnecting(false);
    }
  };

  const handleStartGps = async () => {
    setGpsError(null);
    if (!locationConsent) {
      setGpsError('Please confirm location tracking consent before starting Moving Mode GPS.');
      return;
    }
    if (!('geolocation' in navigator)) {
      setGpsError('Geolocation is not supported in this browser. Try Simulate Ride or Upload Recording.');
      return;
    }

    stopAllWatchers();
    setMovingModeEnabled(true);
    if (rideStartedAtMsRef.current === null) {
      rideStartedAtMsRef.current = Date.now();
      pausedTotalMsRef.current = 0;
    } else if (pauseStartedAtMsRef.current !== null) {
      pausedTotalMsRef.current += Date.now() - pauseStartedAtMsRef.current;
      pauseStartedAtMsRef.current = null;
    }
    setSourceType('gps');
    setTrackingState('active');
    setElevSourceNote('Moving Mode: Recording Time, GPS, Elevation & Heartbeat...');

    watchIdRef.current = navigator.geolocation.watchPosition(
      async (pos) => {
        const {latitude, longitude, altitude, speed, accuracy} = pos.coords;
        let elevM = altitude ?? undefined;
        if (elevM === undefined) {
          // 1. Try offline cached route elevation profile first (works in airplane mode)
          const offlineElevFt = interpolateElevationFromProfile(
            latitude,
            longitude,
            activeRoute?.elevationProfile ?? []
          );
          if (offlineElevFt !== null && !navigator.onLine) {
            elevM = offlineElevFt / 3.28084;
            setCurrentElevFt(offlineElevFt);
            setElevSourceNote('Offline Cached Route Elevation');
          } else {
            // 2. When owner is online, enrich via Google Maps Elevation API (throttled every 12s)
            const now = Date.now();
            if (isOwner && navigator.onLine && now - lastElevLookupRef.current > 12000) {
              lastElevLookupRef.current = now;
              const ft = await lookupPointElevationFt(latitude, longitude);
              if (ft !== null) {
                elevM = ft / 3.28084;
                setCurrentElevFt(ft);
                setElevSourceNote('Google Maps Elevation API');
              } else if (offlineElevFt !== null) {
                elevM = offlineElevFt / 3.28084;
                setCurrentElevFt(offlineElevFt);
                setElevSourceNote('Cached Route Elevation Fallback');
              }
            } else if (offlineElevFt !== null) {
              elevM = offlineElevFt / 3.28084;
              setCurrentElevFt(offlineElevFt);
              setElevSourceNote('Cached Route Elevation');
            }
          }
        } else {
          setCurrentElevFt(Math.round(metersToFeet(elevM)));
          setElevSourceNote('iPhone Native GPS Altitude');
        }

        const speedMph =
          speed != null && speed >= 0 ? Number((speed * 2.23694).toFixed(1)) : 0;
        setCurrentSpeedMph(speedMph);

        if (autoPauseEnabled && speed != null) {
          if (speedMph < 1.5) {
            if (lowSpeedSinceRef.current === null) {
              lowSpeedSinceRef.current = Date.now();
            } else if (Date.now() - lowSpeedSinceRef.current >= 8000) {
              setAutoPaused(true);
            }
          } else if (speedMph >= 2.5) {
            lowSpeedSinceRef.current = null;
            setAutoPaused(false);
          }
        }

        const nextPt: LatLngPoint = {
          lat: latitude,
          lng: longitude,
          elevationM: elevM,
          timestamp: pos.timestamp,
          speedMps: speed ?? undefined,
          accuracyM: accuracy,
          ...(liveHeartRateRef.current !== null
            ? {heartRateBpm: liveHeartRateRef.current}
            : {}),
        };

        setGpsPoints((prev) => {
          const last = prev[prev.length - 1];
          if (last) {
            const dLat = Math.abs(last.lat - nextPt.lat);
            const dLng = Math.abs(last.lng - nextPt.lng);
            if (dLat < 0.00003 && dLng < 0.00003) return prev;
          }
          return [...prev, nextPt];
        });
      },
      (err) => {
        setGpsError(
          `GPS error (${err.message}). On iPhone, enable Location Services for Safari, or use Simulate Ride.`
        );
        setTrackingState('paused');
      },
      {enableHighAccuracy: true, maximumAge: 3000, timeout: 12000}
    );
  };

  const handleStartSimulation = () => {
    if (!activeRoute || activeRoute.path.length < 2) return;
    stopAllWatchers();
    setGpsError(null);
    if (rideStartedAtMsRef.current === null) {
      rideStartedAtMsRef.current = Date.now();
      pausedTotalMsRef.current = 0;
    } else if (pauseStartedAtMsRef.current !== null) {
      pausedTotalMsRef.current += Date.now() - pauseStartedAtMsRef.current;
      pauseStartedAtMsRef.current = null;
    }
    setSourceType('sim');
    setTrackingState('active');
    setElevSourceNote('Simulated Moving Mode GPS + Google Elevation Profile');

    if (gpsPoints.length === 0) {
      simIndexRef.current = 0;
    }

    simTimerRef.current = window.setInterval(() => {
      const path = activeRoute.path;
      const prof = activeRoute.elevationProfile;
      const idx = simIndexRef.current;

      if (idx >= path.length) {
        stopAllWatchers();
        setTrackingState('paused');
        return;
      }

      const pt = path[idx];
      const profSample =
        prof[Math.min(prof.length - 1, Math.round((idx / Math.max(1, path.length - 1)) * (prof.length - 1)))];
      const elevFt = profSample?.elevationFt ?? 120;
      const elevM = elevFt / 3.28084;

      setCurrentElevFt(elevFt);
      setCurrentSpeedMph(Number((15.8 + Math.sin(idx * 0.4) * 2.1).toFixed(1)));
      setGpsPoints((prev) => [
        ...prev,
        {
          lat: pt.lat,
          lng: pt.lng,
          elevationM: elevM,
          timestamp: Date.now(),
          speedMps: 7.1,
          accuracyM: 4.5,
        },
      ]);
      simIndexRef.current = idx + 1;
    }, 650);
  };

  const handlePause = () => {
    stopAllWatchers();
    if (trackingState === 'active' && pauseStartedAtMsRef.current === null) {
      pauseStartedAtMsRef.current = Date.now();
    }
    setTrackingState('paused');
    setAutoPaused(false);
    lowSpeedSinceRef.current = null;
  };

  const handleResetTrack = () => {
    stopAllWatchers();
    setTrackingState('idle');
    setAutoPaused(false);
    lowSpeedSinceRef.current = null;
    lastAnnouncedMileRef.current = 0;
    lastClimbAlertDistRef.current = -1;
    rideStartedAtMsRef.current = null;
    pausedTotalMsRef.current = 0;
    pauseStartedAtMsRef.current = null;
    setBackgroundSyncCount(0);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setGpsPoints([]);
    setBiometricSamples([]);
    setBioStatusMsg(null);
    setTripPhotos([]);
    setPhotoStatusMsg(null);
    setPhotoError(null);
    setElapsedSec(0);
    setCurrentSpeedMph(0);
    setCurrentElevFt(null);
    simIndexRef.current = 0;
    void idbCache.clearDraftTrack();
  };

  const pinnedNext = ownerProfile?.nextRide;
  const isPinnedRouteMatch = Boolean(
    pinnedNext && activeRoute && pinnedNext.routeId === activeRoute.id
  );
  const activeMeetupDate =
    (isPinnedRouteMatch ? pinnedNext?.date : undefined) ??
    new Date().toISOString().slice(0, 10);

  const activeMeetPoints = useMemo(
    () =>
      resolveMeetPoints(
        isPinnedRouteMatch ? pinnedNext : undefined,
        activeRoute,
        (isPinnedRouteMatch ? pinnedNext?.startTime : undefined) ?? '07:30 AM',
        (isPinnedRouteMatch ? pinnedNext?.meetupSpot : undefined) ??
          activeRoute?.meetupSpot ??
          'Bay Area Trailhead'
      ),
    [isPinnedRouteMatch, pinnedNext, activeRoute]
  );

  const activeMeetupKey = useMemo(() => {
    if (isPinnedRouteMatch && pinnedNext) {
      return `${pinnedNext.date}-${pinnedNext.routeId}`
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 96);
    }
    return '';
  }, [isPinnedRouteMatch, pinnedNext]);

  const activeMeetupRsvps = useMemo(() => {
    if (activeMeetupKey) {
      return rsvps.filter((r) => r.meetupKey === activeMeetupKey);
    }
    if (!activeRoute) return [];
    return rsvps.filter((r) => r.meetupKey.includes(activeRoute.id));
  }, [rsvps, activeMeetupKey, activeRoute]);

  const rsvpsByMeetPoint = useMemo(() => {
    const map = new Map<string, MeetupRsvp[]>();
    for (const mp of activeMeetPoints) {
      map.set(mp.id, []);
    }
    const fallbackId = activeMeetPoints[0]?.id;
    for (const rsvp of activeMeetupRsvps) {
      const targetId =
        rsvp.meetPointId && map.has(rsvp.meetPointId)
          ? rsvp.meetPointId
          : fallbackId;
      if (targetId) {
        map.get(targetId)!.push(rsvp);
      }
    }
    return map;
  }, [activeMeetPoints, activeMeetupRsvps]);

  const meetPointPhotoCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const photo of tripPhotos) {
      if (photo.meetPointId) {
        counts.set(photo.meetPointId, (counts.get(photo.meetPointId) ?? 0) + 1);
      }
    }
    return counts;
  }, [tripPhotos]);

  const mapWaypoints = useMemo(() => {
    const mpPins = activeMeetPoints
      .filter((mp) => mp.lat !== undefined && mp.lng !== undefined)
      .map((mp, idx) => {
        const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
        const joining = rsvpsByMeetPoint.get(mp.id)?.length ?? 0;
        return {
          label: `MP${idx + 1}: ${mp.name} (${win.startClock}${joining > 0 ? ` · ${joining} in` : ''})`,
          lat: mp.lat!,
          lng: mp.lng!,
        };
      });
    return mpPins.length > 0 ? mpPins : activeRoute?.waypoints ?? [];
  }, [activeMeetPoints, activeMeetupDate, nowMs, rsvpsByMeetPoint, activeRoute?.waypoints]);

  const handleAdjustMeetPointWindow = async (
    mp: MeetPoint,
    opts: {deltaMin?: number; markArrived?: boolean}
  ) => {
    if (!isPinnedRouteMatch || !pinnedNext) return;
    setUpdatingMeetPointId(mp.id);
    setPhotoError(null);
    try {
      const nextDelay =
        opts.deltaMin !== undefined
          ? Math.max(-60, Math.min(180, (mp.delayOffsetMin ?? 0) + opts.deltaMin))
          : mp.delayOffsetMin;
      const res = await ownerFetch(
        `/api/owner/next-ride/meet-points/${encodeURIComponent(mp.id)}`,
        {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            ...(nextDelay !== undefined ? {delayOffsetMin: nextDelay} : {}),
            ...(opts.markArrived ? {checkedInAt: new Date().toISOString()} : {}),
            meetPointsSeed: activeMeetPoints,
          }),
        }
      );
      const body = (await res.json()) as OwnerProfile & {error?: string};
      if (!res.ok) {
        throw new Error(body.error ?? 'Failed to update meet-point time window.');
      }
      onOwnerProfileUpdated?.(body);
      setPhotoStatusMsg(
        opts.markArrived
          ? `Checked in live at ${mp.name}!`
          : `Updated live timeout window for ${mp.name} (${nextDelay && nextDelay > 0 ? `+${nextDelay}` : nextDelay}m).`
      );
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setPhotoError(
          err instanceof Error ? err.message : 'Unable to update meet-point window.'
        );
      }
    } finally {
      setUpdatingMeetPointId(null);
    }
  };

  const triggerMeetPointGroupPhoto = (mp: MeetPoint) => {
    setPhotoError(null);
    pendingPhotoTagRef.current = {
      photoType: 'meetpoint',
      meetPointId: mp.id,
      meetPointName: mp.name,
      lat: mp.lat,
      lng: mp.lng,
    };
    tripPhotoInputRef.current?.click();
  };

  const triggerEnrouteGpsPhoto = () => {
    setPhotoError(null);
    const latest =
      gpsPoints.length > 0 ? gpsPoints[gpsPoints.length - 1] : undefined;
    pendingPhotoTagRef.current = {
      photoType: 'enroute',
      lat: latest?.lat,
      lng: latest?.lng,
    };
    tripPhotoInputRef.current?.click();
  };

  const handleTripPhotoSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    const remainingSlots = Math.max(0, 16 - tripPhotos.length);
    if (remainingSlots === 0) {
      setPhotoError('Maximum 16 photos per trip.');
      return;
    }

    const files = fileList.slice(0, remainingSlots);
    setCapturingPhoto(true);
    setPhotoError(null);
    setPhotoStatusMsg(null);

    try {
      const tag = pendingPhotoTagRef.current;
      const addedPhotos: EventPhoto[] = [];
      let exifGpsCount = 0;
      let timelineMatchCount = 0;

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const [dataUrl, exifMeta] = await Promise.all([
          resizeTripPhotoToDataUrl(file),
          extractExifFromPhotoFile(file),
        ]);

        let lat: number | undefined;
        let lng: number | undefined;
        let gpsSource: EventPhoto['gpsSource'] = undefined;

        // Priority 1: Embedded EXIF GPS coordinates from phone / camera
        if (exifMeta.lat !== undefined && exifMeta.lng !== undefined) {
          lat = exifMeta.lat;
          lng = exifMeta.lng;
          gpsSource = 'exif-gps';
          exifGpsCount += 1;
        } else {
          // Priority 2: Timestamp interpolation against recorded structured {time, GPS} track
          const timelineMatch = matchPhotoTimestampToTrack(
            exifMeta.takenAtIso,
            gpsPoints
          );
          if (timelineMatch) {
            lat = timelineMatch.lat;
            lng = timelineMatch.lng;
            gpsSource = 'timeline';
            timelineMatchCount += 1;
          }
        }

        // Priority 3: Active live GPS or Meet Point or route midpoint
        if (lat === undefined || lng === undefined) {
          const latestGps =
            gpsPoints.length > 0 ? gpsPoints[gpsPoints.length - 1] : undefined;
          if (tag.photoType === 'meetpoint' && tag.lat !== undefined && tag.lng !== undefined) {
            lat = tag.lat;
            lng = tag.lng;
            gpsSource = 'meetpoint';
          } else if (latestGps) {
            lat = latestGps.lat;
            lng = latestGps.lng;
            gpsSource = 'live-gps';
          } else if (tag.lat !== undefined && tag.lng !== undefined) {
            lat = tag.lat;
            lng = tag.lng;
            gpsSource = tag.photoType === 'meetpoint' ? 'meetpoint' : 'live-gps';
          } else if (
            files.length === 1 &&
            typeof navigator !== 'undefined' &&
            'geolocation' in navigator
          ) {
            const pos = await new Promise<{lat: number; lng: number} | null>((resolve) => {
              navigator.geolocation.getCurrentPosition(
                (p) => resolve({lat: p.coords.latitude, lng: p.coords.longitude}),
                () => resolve(null),
                {enableHighAccuracy: true, timeout: 2500, maximumAge: 60_000}
              );
            });
            if (pos) {
              lat = pos.lat;
              lng = pos.lng;
              gpsSource = 'live-gps';
            }
          }
        }

        if ((lat === undefined || lng === undefined) && activeRoute?.path.length) {
          const mid =
            activeRoute.path[Math.floor(activeRoute.path.length * 0.5)] ??
            activeRoute.path[0];
          lat = mid.lat;
          lng = mid.lng;
          gpsSource = tag.photoType === 'meetpoint' ? 'meetpoint' : 'live-gps';
        }

        const nextPhoto: EventPhoto = {
          id: `photo-${Date.now()}-${i}`,
          dataUrl,
          caption:
            photoCaption.trim() ||
            (tag.meetPointName
              ? `${tag.meetPointName} group photo`
              : gpsSource === 'exif-gps'
                ? `Photo GPS mark${exifMeta.elevationFt ? ` (${exifMeta.elevationFt} ft)` : ''}`
                : gpsSource === 'timeline'
                  ? 'Timeline-matched route photo'
                  : `En-route GPS snap (${liveDistanceMi.toFixed(1)} mi)`),
          takenAt: exifMeta.takenAtIso ?? new Date().toISOString(),
          photoType: tag.photoType,
          ...(tag.meetPointId ? {meetPointId: tag.meetPointId} : {}),
          ...(tag.meetPointName ? {meetPointName: tag.meetPointName} : {}),
          ...(lat !== undefined && lng !== undefined
            ? {lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6))}
            : {}),
          ...(gpsSource ? {gpsSource} : {}),
        };
        addedPhotos.push(nextPhoto);
      }

      setTripPhotos((prev) => [...prev, ...addedPhotos].slice(0, 16));
      setPhotoCaption('');

      const matchingUpcomingEvent =
        events.find((ev) => ev.routeId === activeRoute?.id && ev.status === 'upcoming') ??
        (ownerProfile?.nextRide?.routeId === activeRoute?.id
          ? events.find((ev) => ev.routeId === activeRoute?.id)
          : undefined);

      let postedCount = 0;
      if (
        sharePhotoToEvent &&
        matchingUpcomingEvent &&
        (matchingUpcomingEvent.photos?.length ?? 0) < 16 &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        try {
          if (isOwner) {
            const combined = [...(matchingUpcomingEvent.photos ?? []), ...addedPhotos].slice(
              0,
              16
            );
            const res = await ownerFetch(
              `/api/events/${encodeURIComponent(matchingUpcomingEvent.id)}`,
              {
                method: 'PATCH',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({photos: combined}),
              }
            );
            if (res.ok) {
              const updatedEv = (await res.json()) as RideEvent;
              await idbCache.saveEvent(updatedEv);
              onEventUpdated?.(updatedEv);
              postedCount = addedPhotos.length;
            }
          } else {
            let latestEv = matchingUpcomingEvent;
            for (const photo of addedPhotos) {
              const res = await fetch(
                `/api/events/${encodeURIComponent(matchingUpcomingEvent.id)}/photos`,
                {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: JSON.stringify(photo),
                }
              );
              if (res.ok) {
                latestEv = (await res.json()) as RideEvent;
                postedCount += 1;
              }
            }
            if (postedCount > 0) {
              await idbCache.saveEvent(latestEv);
              onEventUpdated?.(latestEv);
            }
          }
        } catch {
          // Keep locally cached trip photos even if network upload fails
        }
      }

      const methodSummary: string[] = [];
      if (exifGpsCount > 0) methodSummary.push(`${exifGpsCount} from EXIF GPS`);
      if (timelineMatchCount > 0) methodSummary.push(`${timelineMatchCount} matched by timestamp`);
      setPhotoStatusMsg(
        `Pinned ${addedPhotos.length} photo marker${addedPhotos.length === 1 ? '' : 's'} onto Google Map${
          methodSummary.length > 0 ? ` (${methodSummary.join(', ')})` : ''
        }${postedCount > 0 ? ` · synced ${postedCount} to Weekend Event.` : '.'}`
      );
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Unable to process selected photo.'
      );
    } finally {
      setCapturingPhoto(false);
    }
  };

  const handleRemoveTripPhoto = (photoId: string) => {
    setTripPhotos((prev) => prev.filter((p) => p.id !== photoId));
  };

  const handleLogBiometricCheckIn = (e: React.FormEvent) => {
    e.preventDefault();
    setBioStatusMsg(null);
    const hrVal = hrInput.trim() ? Number(hrInput.trim()) : liveHeartRateBpm ?? undefined;
    const sysVal = sysInput.trim() ? Number(sysInput.trim()) : undefined;
    const diaVal = diaInput.trim() ? Number(diaInput.trim()) : undefined;

    const cleanHr =
      hrVal !== undefined && Number.isFinite(hrVal) && hrVal >= 30 && hrVal <= 240
        ? Math.round(hrVal)
        : undefined;
    const cleanSys =
      sysVal !== undefined && Number.isFinite(sysVal) && sysVal >= 60 && sysVal <= 260
        ? Math.round(sysVal)
        : undefined;
    const cleanDia =
      diaVal !== undefined && Number.isFinite(diaVal) && diaVal >= 35 && diaVal <= 160
        ? Math.round(diaVal)
        : undefined;

    if (cleanHr === undefined && cleanSys === undefined && cleanDia === undefined) {
      setBioStatusMsg('Enter a valid Heart Rate (30–240 bpm) or Blood Pressure (e.g., 122 / 78 mmHg).');
      return;
    }

    const fallbackCoord = activeRoute?.path[0] ?? {lat: 37.8045, lng: -122.4648};
    const latestPt =
      gpsPoints.length > 0 ? gpsPoints[gpsPoints.length - 1] : fallbackCoord;
    const elevFt =
      currentElevFt ??
      interpolateElevationFromProfile(
        latestPt.lat,
        latestPt.lng,
        activeRoute?.elevationProfile ?? []
      ) ??
      activeRoute?.elevationProfile?.[0]?.elevationFt ??
      0;

    const nextSample: BiometricSample = {
      timestamp: new Date().toISOString(),
      lat: latestPt.lat,
      lng: latestPt.lng,
      elevationFt: Math.round(elevFt),
      distanceMi: Number(liveDistanceMi.toFixed(2)),
      ...(cleanHr !== undefined ? {heartRateBpm: cleanHr} : {}),
      ...(cleanSys !== undefined ? {systolicMmHg: cleanSys} : {}),
      ...(cleanDia !== undefined ? {diastolicMmHg: cleanDia} : {}),
      source: bleDeviceName ? `BLE (${bleDeviceName})` : 'Wearable / Cuff Check-In',
      ...(bioNoteInput.trim() ? {note: bioNoteInput.trim().slice(0, 120)} : {}),
    };

    setBiometricSamples((prev) => [...prev, nextSample]);
    setHrInput('');
    setSysInput('');
    setDiaInput('');
    setBioNoteInput('');
    setBioStatusMsg(
      `Recorded at ${Math.round(elevFt).toLocaleString()} ft (${latestPt.lat.toFixed(4)}, ${latestPt.lng.toFixed(4)}).`
    );
  };

  const handleImportBiometricsCsv = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBioStatusMsg(null);
    setBleError(null);
    try {
      const text = await file.text();
      const targetPath =
        gpsPoints.length >= 2
          ? gpsPoints.map((p) => ({lat: p.lat, lng: p.lng}))
          : activeRoute?.path ?? [];
      const targetProfile =
        gpsPoints.length >= 2
          ? liveElevationSamples
          : activeRoute?.elevationProfile ?? [];
      const parsed = parseHealthCsvText(text, targetPath, targetProfile);
      setBiometricSamples((prev) => [...prev, ...parsed.samples].slice(0, 250));
      const parts: string[] = [`Imported ${parsed.importedCount} CSV readings`];
      if (parsed.avgHeartRateBpm !== undefined) {
        parts.push(`Avg ${parsed.avgHeartRateBpm} bpm`);
      }
      if (parsed.avgSystolicMmHg !== undefined && parsed.avgDiastolicMmHg !== undefined) {
        parts.push(`BP ${parsed.avgSystolicMmHg}/${parsed.avgDiastolicMmHg} mmHg`);
      }
      setBioStatusMsg(parts.join(' · '));
    } catch (err) {
      setBleError(
        err instanceof Error ? err.message : 'Unable to import wearable CSV.'
      );
    } finally {
      if (csvBioInputRef.current) csvBioInputRef.current.value = '';
    }
  };

  const liveDistanceMi = useMemo(
    () => computeTrackDistanceMi(gpsPoints),
    [gpsPoints]
  );

  const liveElevationSamples = useMemo(
    () => buildElevationSamplesFromPoints(gpsPoints),
    [gpsPoints]
  );

  const liveElevationGainFt = useMemo(
    () => computeElevationGainFt(liveElevationSamples),
    [liveElevationSamples]
  );

  // Announce mile splits hands-free via Web SpeechSynthesis
  useEffect(() => {
    if (trackingState !== 'active' || !voiceCuesEnabled || autoPaused) return;
    const wholeMiles = Math.floor(liveDistanceMi);
    if (wholeMiles >= 1 && wholeMiles > lastAnnouncedMileRef.current) {
      lastAnnouncedMileRef.current = wholeMiles;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const mins = Math.floor(elapsedSec / 60);
        const msg = new SpeechSynthesisUtterance(
          `Mile ${wholeMiles} complete. Climbing gain ${liveElevationGainFt} feet. Elapsed time ${mins} minutes.`
        );
        msg.rate = 1.0;
        window.speechSynthesis.speak(msg);
      }
    }
  }, [
    trackingState,
    voiceCuesEnabled,
    autoPaused,
    liveDistanceMi,
    liveElevationGainFt,
    elapsedSec,
  ]);

  const toggleVoiceCues = () => {
    setVoiceCuesEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        if (next) {
          window.speechSynthesis.speak(
            new SpeechSynthesisUtterance('Voice splits enabled')
          );
        }
      }
      return next;
    });
  };

  const openRouteEditor = () => {
    if (!activeRoute) return;
    setEditRouteName(activeRoute.name);
    setEditRouteActivity(activeRoute.activityType ?? 'Cycling');
    setEditRouteRegion(activeRoute.region);
    setEditRouteMeetup(activeRoute.meetupSpot);
    setEditRouteDesc(activeRoute.description);
    setConfirmDeleteRoute(false);
    setEditingRoute(true);
  };

  const handleSaveRouteEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRoute || !editRouteName.trim()) return;
    setSavingRouteEdit(true);
    setGpsError(null);
    try {
      const res = await ownerFetch(`/api/routes/${encodeURIComponent(activeRoute.id)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: editRouteName.trim(),
          activityType: editRouteActivity,
          region: editRouteRegion,
          meetupSpot: editRouteMeetup.trim(),
          description: editRouteDesc.trim(),
        }),
      });
      const data = (await res.json()) as CyclingRoute & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to update route.');
      }
      await idbCache.saveRoute(data);
      onRouteUpdated?.(data);
      setEditingRoute(false);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setGpsError(err instanceof Error ? err.message : 'Unable to update route.');
      }
    } finally {
      setSavingRouteEdit(false);
    }
  };

  const handleDeleteActiveRoute = async () => {
    if (!activeRoute) return;
    setSavingRouteEdit(true);
    setGpsError(null);
    try {
      const res = await ownerFetch(`/api/routes/${encodeURIComponent(activeRoute.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to delete route.');
      }
      const deletedId = activeRoute.id;
      await idbCache.deleteRoute(deletedId);
      setConfirmDeleteRoute(false);
      setEditingRoute(false);
      const fallback = routes.find((r) => r.id !== deletedId);
      setSelectedRouteId(fallback?.id ?? '');
      onRouteDeleted?.(deletedId);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setGpsError(err instanceof Error ? err.message : 'Unable to delete route.');
      }
    } finally {
      setSavingRouteEdit(false);
    }
  };

  // Update Mobile Lock-Screen MediaSession ticker during Moving Mode
  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof MediaMetadata === 'undefined'
    ) {
      return;
    }
    if (trackingState !== 'active' && trackingState !== 'paused') {
      navigator.mediaSession.playbackState = 'none';
      return;
    }
    const hrLabel = liveHeartRateBpm ? `${liveHeartRateBpm} bpm` : `${currentSpeedMph.toFixed(1)} mph`;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `Moving Mode · ${activeRoute?.name ?? 'Bay Area Ride'}`,
      artist: `${liveDistanceMi.toFixed(2)} mi · +${liveElevationGainFt.toLocaleString()} ft · ${hrLabel}`,
      album: 'Weekend Pulse Riding Mode',
    });
    navigator.mediaSession.playbackState =
      trackingState === 'active' && !autoPaused ? 'playing' : 'paused';
  }, [
    trackingState,
    autoPaused,
    activeRoute?.name,
    liveDistanceMi,
    liveElevationGainFt,
    liveHeartRateBpm,
    currentSpeedMph,
  ]);

  const handleDownloadStructuredRecording = () => {
    if (gpsPoints.length === 0 && biometricSamples.length === 0) return;
    const recording = buildStructuredTripRecording({
      activityType,
      routeId: activeRoute?.id,
      routeName: activeRoute?.name,
      points: gpsPoints,
      biometricSamples,
      elapsedSec,
    });
    downloadStructuredTripRecording(
      recording,
      `${activeRoute?.id ?? 'moving-mode'}-${new Date().toISOString().slice(0, 10)}`
    );
    setBioStatusMsg(
      `Downloaded structured recording JSON (${recording.points.length} GPS+HR samples).`
    );
  };

  const handleImportStructuredTrip = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setGpsError(null);
    try {
      const parsed = parseUploadedStructuredTrip(await file.text(), file.name);
      stopAllWatchers();
      setSourceType('gps');
      setTrackingState('paused');
      setGpsPoints(parsed.points);
      setElapsedSec(parsed.durationMin * 60);
      rideStartedAtMsRef.current = null;
      pausedTotalMsRef.current = 0;
      pauseStartedAtMsRef.current = null;
      setCurrentSpeedMph(parsed.avgSpeedMph);
      if (parsed.activityType) {
        setActivityType(parsed.activityType);
      }
      const lastWithElev = [...parsed.points]
        .reverse()
        .find((pt) => pt.elevationM != null);
      if (lastWithElev?.elevationM != null) {
        setCurrentElevFt(Math.round(metersToFeet(lastWithElev.elevationM)));
      }
      if (parsed.biometricSamples.length > 0) {
        setBiometricSamples(parsed.biometricSamples);
      }
      setElevSourceNote(
        `Overlaid ${parsed.sourceFormat.toUpperCase()} on Google Map: ${parsed.name}${
          parsed.avgHeartRateBpm ? ` · Avg ${parsed.avgHeartRateBpm} bpm` : ''
        }`
      );
      setTripTitle(parsed.name);
    } catch (err) {
      setGpsError(
        err instanceof Error
          ? err.message
          : 'Unable to parse uploaded recording (.json, .gpx, or .csv).'
      );
    } finally {
      if (gpxInputRef.current) gpxInputRef.current.value = '';
    }
  };

  const openFinishModal = () => {
    handlePause();
    setTripTitle(
      tripTitle.trim() &&
        gpsPoints.length > 0 &&
        (elevSourceNote.startsWith('Imported GPX:') ||
          elevSourceNote.startsWith('Overlaid '))
        ? tripTitle
        : `${activeRoute?.name ?? 'Bay Area Route'} — ${activityType}`
    );
    setTripNotes(
      `${activityType}: Tracked ${liveDistanceMi || activeRoute?.distanceMi || 25} mi with +${(
        liveElevationGainFt || activeRoute?.elevationGainFt || 1800
      ).toLocaleString()} ft elevation gain across ${activeRoute?.region ?? 'Bay Area'}.`
    );
    const leader = riders.find((r) => r.name === tripRiderName);
    setSelectedAttendeeIds(leader ? [leader.id] : []);
    if (activeMeetupRsvps.length > 0) {
      setTripRiderCount(activeMeetupRsvps.length);
    }
    setAttendeeSearch('');
    setStressReset(5);
    setJoyScore(5);
    setMondayReadiness(5);
    setWellnessNote('');
    setShowFinishDialog(true);
  };

  const toggleAttendee = (riderId: string) => {
    setSelectedAttendeeIds((prev) => {
      const next = prev.includes(riderId)
        ? prev.filter((id) => id !== riderId)
        : [...prev, riderId];
      if (next.length > tripRiderCount) {
        setTripRiderCount(next.length);
      }
      return next;
    });
  };

  const filteredModalRiders = useMemo(() => {
    const q = attendeeSearch.trim().toLowerCase();
    if (!q) return riders;
    return riders.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.city.toLowerCase().includes(q) ||
        r.paceGroup.toLowerCase().includes(q)
    );
  }, [riders, attendeeSearch]);

  const handleSaveTrip = async () => {
    if (!tripTitle.trim()) return;
    setSavingTrip(true);
    try {
      const useRecorded = gpsPoints.length >= 3;
      const finalPath = useRecorded
        ? gpsPoints.map((p) => ({lat: p.lat, lng: p.lng}))
        : activeRoute?.path ?? [];
      const finalProfile = useRecorded
        ? liveElevationSamples
        : activeRoute?.elevationProfile ?? [];
      const finalDist = useRecorded
        ? Math.max(0.2, liveDistanceMi)
        : activeRoute?.distanceMi ?? 26.0;
      const finalGain = useRecorded
        ? liveElevationGainFt
        : activeRoute?.elevationGainFt ?? 1800;
      const finalDurationMin = Math.max(
        1,
        Math.round(elapsedSec / 60) || activeRoute?.estimatedDurationMin || 155
      );

      const pointHrValues = gpsPoints
        .map((p) => p.heartRateBpm)
        .filter((v): v is number => v !== undefined);
      const checkInHrValues = biometricSamples
        .map((s) => s.heartRateBpm)
        .filter((v): v is number => v !== undefined);
      const allHrValues = [...pointHrValues, ...checkInHrValues];
      const avgHeartRateBpm =
        allHrValues.length > 0
          ? Math.round(allHrValues.reduce((a, b) => a + b, 0) / allHrValues.length)
          : undefined;
      const maxHeartRateBpm =
        allHrValues.length > 0 ? Math.max(...allHrValues) : undefined;

      const sysValues = biometricSamples
        .map((s) => s.systolicMmHg)
        .filter((v): v is number => v !== undefined);
      const diaValues = biometricSamples
        .map((s) => s.diastolicMmHg)
        .filter((v): v is number => v !== undefined);
      const avgSystolicMmHg =
        sysValues.length > 0
          ? Math.round(sysValues.reduce((a, b) => a + b, 0) / sysValues.length)
          : undefined;
      const avgDiastolicMmHg =
        diaValues.length > 0
          ? Math.round(diaValues.reduce((a, b) => a + b, 0) / diaValues.length)
          : undefined;

      const payload = {
        title: tripTitle.trim(),
        activityType,
        date: new Date().toISOString().slice(0, 10),
        startTime: '07:30 AM',
        region: activeRoute?.region ?? 'Marin',
        routeId: activeRoute?.id ?? 'custom-gps-track',
        routeName: activeRoute?.name ?? tripTitle.trim(),
        distanceMi: finalDist,
        elevationGainFt: finalGain,
        durationMin: finalDurationMin,
        riderCount: tripRiderCount,
        notes: tripNotes.trim(),
        path: finalPath,
        elevationProfile: finalProfile,
        ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
        ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
        ...(avgSystolicMmHg !== undefined ? {avgSystolicMmHg} : {}),
        ...(avgDiastolicMmHg !== undefined ? {avgDiastolicMmHg} : {}),
        ...(biometricSamples.length > 0 ? {biometricSamples} : {}),
        ...(activeMeetPoints.length > 0 ? {meetPoints: activeMeetPoints} : {}),
        ...(tripPhotos.length > 0 ? {photos: tripPhotos} : {}),
        wellnessCheckIn: {
          stressReset,
          joyScore,
          mondayReadiness,
          ...(wellnessNote.trim() ? {note: wellnessNote.trim()} : {}),
        },
        coverImage: activeRoute?.coverImage,
        status: 'completed' as const,
        recordedBy: tripRiderName,
        attendeeIds: selectedAttendeeIds,
      };

      const saveOfflineFallback = async () => {
        const tempId = `offline-${Date.now()}`;
        const avgSpeedMph = Number((finalDist / (finalDurationMin / 60)).toFixed(1));
        const localEvent: RideEvent = {
          id: tempId,
          ...payload,
          avgSpeedMph,
          attendeeIds: selectedAttendeeIds,
          topClimbers: [],
        };
        await idbCache.saveEvent(localEvent);
        await idbCache.enqueueOutbox({
          id: `outbox-ev-${Date.now()}`,
          kind: 'create-event',
          localTempId: tempId,
          label: localEvent.title,
          payload,
          createdAt: new Date().toISOString(),
        });
        await idbCache.clearDraftTrack();
        handleResetTrack();
        setShowFinishDialog(false);
        onOutboxChanged?.();
        onEventSaved(localEvent);
      };

      if (!navigator.onLine) {
        await saveOfflineFallback();
        return;
      }

      try {
        const res = await ownerFetch('/api/events', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const body = (await res.json()) as {error?: string};
          throw new Error(body.error ?? 'Failed to save ride event JSON.');
        }

        const saved = (await res.json()) as RideEvent;
        await idbCache.saveEvent(saved);
        await idbCache.clearDraftTrack();
        handleResetTrack();
        setShowFinishDialog(false);
        onEventSaved(saved);
      } catch (innerErr) {
        if (isLikelyOfflineError(innerErr)) {
          await saveOfflineFallback();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setGpsError(err instanceof Error ? err.message : 'Unable to save ride.');
      }
    } finally {
      setSavingTrip(false);
    }
  };

  const handleComputeNewRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setRouteBuilderError(null);
    if (!originText.trim() || !destText.trim()) return;
    const travelMode = getGoogleTravelMode(newRouteActivity);
    if (!travelMode) {
      setRouteBuilderError(
        `Google Maps route computation covers Cycling, Hiking/Running, and Driving. For ${newRouteActivity}, import a .gpx file below or record directly with Live GPS.`
      );
      return;
    }
    const intermediates = waypointText.trim() ? [waypointText.trim()] : [];
    const result = await computeCyclingRoute(
      originText.trim(),
      destText.trim(),
      intermediates,
      travelMode
    );
    if (result) {
      setBuiltPreview(result);
    }
  };

  const handleSaveNewRoute = async () => {
    if (!builtPreview || !newRouteName.trim()) return;
    setSavingRoute(true);
    const routePayload = {
      name: newRouteName.trim(),
      activityType: newRouteActivity,
      region: newRouteRegion,
      meetupSpot: originText.trim(),
      distanceMi: builtPreview.distanceMi,
      elevationGainFt: builtPreview.elevationGainFt,
      estimatedDurationMin: builtPreview.estimatedDurationMin,
      difficulty:
        builtPreview.elevationGainFt > 2200
          ? ('Climbing Loop' as const)
          : ('Steady Tempo' as const),
      description: `Bay Area ${newRouteActivity.toLowerCase()} route from ${originText.trim()} to ${destText.trim()}.`,
      waypoints: [
        {
          label: originText.trim(),
          lat: builtPreview.path[0].lat,
          lng: builtPreview.path[0].lng,
        },
        {
          label: destText.trim(),
          lat: builtPreview.path[builtPreview.path.length - 1].lat,
          lng: builtPreview.path[builtPreview.path.length - 1].lng,
        },
      ],
      path: builtPreview.path,
      elevationProfile: builtPreview.elevationProfile,
      createdBy: tripRiderName,
    };

    const saveRouteOffline = async () => {
      const tempId = `offline-route-${Date.now()}`;
      const localRoute: CyclingRoute = {
        id: tempId,
        ...routePayload,
        coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
        createdAt: new Date().toISOString(),
      };
      await idbCache.saveRoute(localRoute);
      await idbCache.enqueueOutbox({
        id: `outbox-route-${Date.now()}`,
        kind: 'create-route',
        localTempId: tempId,
        label: localRoute.name,
        payload: routePayload,
        createdAt: new Date().toISOString(),
      });
      onOutboxChanged?.();
      onRouteCreated(localRoute);
      setSelectedRouteId(localRoute.id);
      setBuiltPreview(null);
      setNewRouteName('');
      setMode('track');
    };

    try {
      if (!navigator.onLine) {
        await saveRouteOffline();
        return;
      }
      try {
        const res = await ownerFetch('/api/routes', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(routePayload),
        });
        if (!res.ok) {
          const body = (await res.json()) as {error?: string};
          throw new Error(body.error ?? 'Failed to save route');
        }
        const created = (await res.json()) as CyclingRoute;
        await idbCache.saveRoute(created);
        onRouteCreated(created);
        setSelectedRouteId(created.id);
        setBuiltPreview(null);
        setNewRouteName('');
        setMode('track');
      } catch (innerErr) {
        if (isLikelyOfflineError(innerErr)) {
          await saveRouteOffline();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setGpsError(err instanceof Error ? err.message : 'Could not save route.');
      }
    } finally {
      setSavingRoute(false);
    }
  };

  const handleImportGpxAsRoute = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRouteBuilderError(null);
    setImportingRouteGpx(true);

    try {
      const parsed = parseGpxText(await file.text());
      const path = parsed.points.map((p) => ({lat: p.lat, lng: p.lng}));
      const firstPt = path[0];
      const lastPt = path[path.length - 1];
      const routeTitle = newRouteName.trim() || parsed.name;
      const meetupLabel = originText.trim() || 'Imported GPX Start';

      const routePayload = {
        name: routeTitle,
        activityType: newRouteActivity,
        region: newRouteRegion,
        meetupSpot: meetupLabel,
        distanceMi: Math.max(0.2, parsed.distanceMi),
        elevationGainFt: parsed.elevationGainFt,
        estimatedDurationMin: parsed.durationMin,
        difficulty:
          parsed.elevationGainFt > 2200
            ? ('Climbing Loop' as const)
            : ('Steady Tempo' as const),
        description: `Imported GPX ${newRouteActivity.toLowerCase()} route (${parsed.distanceMi} mi · +${parsed.elevationGainFt.toLocaleString()} ft) in ${newRouteRegion}.`,
        waypoints: [
          {label: meetupLabel, lat: firstPt.lat, lng: firstPt.lng},
          {label: 'Finish', lat: lastPt.lat, lng: lastPt.lng},
        ],
        path,
        elevationProfile: parsed.elevationProfile,
        createdBy: tripRiderName,
      };

      const saveGpxRouteOffline = async () => {
        const tempId = `offline-route-${Date.now()}`;
        const localRoute: CyclingRoute = {
          id: tempId,
          ...routePayload,
          coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
          createdAt: new Date().toISOString(),
        };
        await idbCache.saveRoute(localRoute);
        await idbCache.enqueueOutbox({
          id: `outbox-route-${Date.now()}`,
          kind: 'create-route',
          localTempId: tempId,
          label: localRoute.name,
          payload: routePayload,
          createdAt: new Date().toISOString(),
        });
        onOutboxChanged?.();
        onRouteCreated(localRoute);
        setSelectedRouteId(localRoute.id);
        setBuiltPreview(null);
        setNewRouteName('');
        setMode('track');
      };

      if (!navigator.onLine) {
        await saveGpxRouteOffline();
        return;
      }

      try {
        const res = await ownerFetch('/api/routes', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(routePayload),
        });
        if (!res.ok) {
          const body = (await res.json()) as {error?: string};
          throw new Error(body.error ?? 'Failed to save imported GPX route.');
        }
        const created = (await res.json()) as CyclingRoute;
        await idbCache.saveRoute(created);
        onRouteCreated(created);
        setSelectedRouteId(created.id);
        setBuiltPreview(null);
        setNewRouteName('');
        setMode('track');
      } catch (innerErr) {
        if (isLikelyOfflineError(innerErr)) {
          await saveGpxRouteOffline();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setRouteBuilderError(
          err instanceof Error ? err.message : 'Unable to import GPX as route.'
        );
      }
    } finally {
      setImportingRouteGpx(false);
      if (routeGpxInputRef.current) routeGpxInputRef.current.value = '';
    }
  };

  const displayElevationProfile =
    mode === 'create-route' && builtPreview
      ? builtPreview.elevationProfile
      : gpsPoints.length >= 2 && liveElevationGainFt > 0
        ? liveElevationSamples
        : activeRoute?.elevationProfile ?? [];

  const displayPath =
    mode === 'create-route' && builtPreview
      ? builtPreview.path
      : activeRoute?.path ?? [];

  const liveProgress =
    sourceType === 'sim' && activeRoute && activeRoute.path.length > 1
      ? Math.min(1, gpsPoints.length / activeRoute.path.length)
      : undefined;

  const currentPos = useMemo(
    () =>
      gpsPoints.length > 0
        ? {
            lat: gpsPoints[gpsPoints.length - 1].lat,
            lng: gpsPoints[gpsPoints.length - 1].lng,
          }
        : null,
    [gpsPoints]
  );

  const routeProgress = useMemo(() => {
    if (!activeRoute || !currentPos) return null;
    return computeRouteProgressAndGrade(currentPos, activeRoute);
  }, [activeRoute, currentPos]);

  // Announce steep climbs ahead (>= 5% grade) hands-free via Web SpeechSynthesis
  useEffect(() => {
    if (
      trackingState !== 'active' ||
      !voiceCuesEnabled ||
      autoPaused ||
      !routeProgress?.onRoute ||
      routeProgress.upcomingGradePct === null
    ) {
      return;
    }
    if (
      routeProgress.upcomingGradePct >= 5.0 &&
      Math.abs(liveDistanceMi - lastClimbAlertDistRef.current) >= 0.6
    ) {
      lastClimbAlertDistRef.current = liveDistanceMi;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const msg = new SpeechSynthesisUtterance(
          `Steep climb ahead, ${routeProgress.upcomingGradePct.toFixed(1)} percent grade.`
        );
        msg.rate = 1.0;
        window.speechSynthesis.speak(msg);
      }
    }
  }, [trackingState, voiceCuesEnabled, autoPaused, routeProgress, liveDistanceMi]);

  return (
    <div className="space-y-6">
      {/* Mode Switch Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Live GPS, Elevation &amp; Biometrics
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Track cycling, hiking, driving, boating, or skiing with elevation and Apple Watch / wearable HR &amp; BP telemetry
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setMode('track')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              mode === 'track'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Live Tracker
          </button>
          <button
            type="button"
            onClick={() => setMode('create-route')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              mode === 'create-route'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Build Route
          </button>
        </div>
      </div>

      {mode === 'track' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Interactive Map & Elevation Profile */}
          <div className="lg:col-span-8 space-y-4">
            <BayAreaMap
              routePath={displayPath}
              liveTrackPath={gpsPoints.map((p) => ({lat: p.lat, lng: p.lng}))}
              waypoints={mapWaypoints}
              photos={tripPhotos}
              currentPosition={currentPos}
              followCurrentPosition={trackingState === 'active' && followRider}
              heightClassName="h-[340px] sm:h-[420px]"
            />

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Elevation Profile
                  </h2>
                  <p className="text-xs text-slate-500">
                    {elevSourceNote}
                  </p>
                </div>
                <div className="text-xs font-mono font-semibold text-slate-700 tabular-nums">
                  Planned: {activeRoute?.distanceMi ?? 0} mi · +
                  {activeRoute?.elevationGainFt.toLocaleString() ?? 0} ft
                </div>
              </div>
              <ElevationProfileChart
                samples={displayElevationProfile}
                highlightProgress={liveProgress}
              />
            </div>
          </div>

          {/* Right: iPhone Cockpit & Controls */}
          <div className="lg:col-span-4 space-y-4">
            {/* Route Selector + Region Filter + Share */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="route-select"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Saturday Route ({filteredRoutes.length})
                </label>
              </div>

              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {(
                  [
                    {id: 'all', label: 'All'},
                    {id: 'Marin', label: 'Marin'},
                    {id: 'Peninsula', label: 'Peninsula'},
                    {id: 'East Bay', label: 'East Bay'},
                    {id: 'San Francisco', label: 'SF'},
                    {id: 'South Bay', label: 'South Bay'},
                  ] as const
                ).map((reg) => {
                  const disabled = trackingState === 'active';
                  return (
                    <button
                      key={reg.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        setRegionFilter(reg.id);
                        const matching =
                          reg.id === 'all'
                            ? routes
                            : routes.filter((r) => r.region === reg.id);
                        if (
                          matching.length > 0 &&
                          !matching.some((r) => r.id === selectedRouteId)
                        ) {
                          setSelectedRouteId(matching[0].id);
                        }
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[30px] disabled:opacity-50 ${
                        regionFilter === reg.id
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {reg.label}
                    </button>
                  );
                })}
              </div>

              <select
                id="route-select"
                value={activeRoute?.id ?? selectedRouteId}
                onChange={(e) => setSelectedRouteId(e.target.value)}
                disabled={trackingState === 'active'}
                className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                {(filteredRoutes.length > 0 ? filteredRoutes : routes).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.distanceMi} mi)
                  </option>
                ))}
              </select>

              {activeRoute && (
                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-500 truncate min-w-0 flex-1">
                      Meetup: {activeRoute.meetupSpot}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => downloadRouteGpx(activeRoute)}
                        title="Download GPX file for bike computer or watch"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 min-h-[36px]"
                      >
                        <Download className="w-3.5 h-3.5" />
                        GPX
                      </button>
                      <button
                        type="button"
                        onClick={() => onShareRoute(activeRoute)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 min-h-[36px]"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        Share
                      </button>
                      {isOwner && trackingState !== 'active' && (
                        <>
                          <button
                            type="button"
                            onClick={openRouteEditor}
                            title="Edit route details"
                            className="inline-flex items-center justify-center rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 min-h-[36px]"
                            aria-label="Edit route"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRoute(false);
                              setConfirmDeleteRoute((v) => !v);
                            }}
                            title="Delete route"
                            className="inline-flex items-center justify-center rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-red-700 hover:border-red-200 min-h-[36px]"
                            aria-label="Delete route"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {confirmDeleteRoute && isOwner && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 flex items-center justify-between gap-2 text-xs text-red-900">
                      <span className="truncate font-medium">
                        Delete &ldquo;{activeRoute.name}&rdquo;?
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteRoute(false)}
                          className="rounded-md border border-red-200 bg-white px-2.5 py-1 font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={savingRouteEdit}
                          onClick={() => void handleDeleteActiveRoute()}
                          className="rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          {savingRouteEdit ? 'Deleting...' : 'Delete'}
                        </button>
                      </div>
                    </div>
                  )}

                  {editingRoute && isOwner && (
                    <form
                      onSubmit={(e) => void handleSaveRouteEdit(e)}
                      className="pt-3 border-t border-slate-200 space-y-2.5"
                    >
                      <input
                        type="text"
                        required
                        value={editRouteName}
                        onChange={(e) => setEditRouteName(e.target.value)}
                        placeholder="Route name"
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={editRouteActivity}
                          onChange={(e) => setEditRouteActivity(e.target.value as ActivityType)}
                          className="min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                        >
                          {ACTIVITY_TYPES.map((act) => (
                            <option key={act} value={act}>
                              {act}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editRouteRegion}
                          onChange={(e) => setEditRouteRegion(e.target.value as BayAreaRegion)}
                          className="min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                        >
                          <option value="Marin">Marin</option>
                          <option value="Peninsula">Peninsula</option>
                          <option value="East Bay">East Bay</option>
                          <option value="San Francisco">San Francisco</option>
                          <option value="South Bay">South Bay</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        value={editRouteMeetup}
                        onChange={(e) => setEditRouteMeetup(e.target.value)}
                        placeholder="Meetup / trailhead / boat ramp"
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs"
                      />
                      <textarea
                        rows={2}
                        value={editRouteDesc}
                        onChange={(e) => setEditRouteDesc(e.target.value)}
                        placeholder="Route description"
                        className="w-full rounded-lg border border-slate-300 p-2 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingRoute(false)}
                          className="min-h-[34px] rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingRouteEdit}
                          className="min-h-[34px] rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {savingRouteEdit ? 'Saving...' : 'Save Route'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {/* Activity Sport Picker */}
              <div className="pt-2 border-t border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 inline-flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-amber-600" />
                    Activity Type
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">{activityType}</span>
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {ACTIVITY_TYPES.map((act) => (
                    <button
                      key={act}
                      type="button"
                      onClick={() => setActivityType(act)}
                      className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[32px] ${
                        activityType === act
                          ? 'bg-amber-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {act}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Moving Mode (Riding Mode) Real-time Telemetry Cockpit */}
            <div className="rounded-xl border border-slate-200 bg-slate-900 text-white p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                  <Radio
                    className={`w-3.5 h-3.5 ${
                      trackingState === 'active' && !autoPaused ? 'animate-pulse text-emerald-400' : ''
                    }`}
                  />
                  {trackingState === 'active'
                    ? autoPaused
                      ? 'MOVING MODE · AUTO-PAUSED'
                      : sourceType === 'gps'
                        ? 'MOVING MODE · BACKGROUND GPS'
                        : 'SIMULATED MOVING MODE'
                    : trackingState === 'paused'
                      ? 'MOVING MODE · PAUSED'
                      : 'MOVING MODE READY'}
                </span>
                <button
                  type="button"
                  onClick={() => setFollowRider((v) => !v)}
                  className="text-xs text-slate-300 hover:text-white underline"
                >
                  {followRider ? 'Camera: Following' : 'Camera: Free'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-[11px] text-slate-400">Distance</p>
                  <p className="text-2xl font-bold font-mono tabular-nums">
                    {liveDistanceMi.toFixed(2)} <span className="text-xs font-normal text-slate-400">mi</span>
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">Elevation Gain</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-amber-400">
                    +{liveElevationGainFt.toLocaleString()}{' '}
                    <span className="text-xs font-normal text-slate-400">ft</span>
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">Current Altitude</p>
                  <p className="text-xl font-semibold font-mono tabular-nums">
                    {currentElevFt !== null ? `${currentElevFt.toLocaleString()} ft` : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">
                    {liveHeartRateBpm !== null ? 'Heart Rate · Speed' : 'Speed · Time'}
                  </p>
                  <p className="text-xl font-semibold font-mono tabular-nums">
                    {liveHeartRateBpm !== null ? (
                      <>
                        <span className="text-rose-400">{liveHeartRateBpm} bpm</span>
                        <span className="text-xs font-normal text-slate-400">
                          {' '}
                          · {currentSpeedMph.toFixed(1)} mph
                        </span>
                      </>
                    ) : (
                      `${currentSpeedMph.toFixed(1)} mph`
                    )}
                  </p>
                </div>
              </div>

              {activeRoute && (
                <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                  {routeProgress ? (
                    routeProgress.onRoute ? (
                      <>
                        <span className="text-slate-200">
                          Remaining:{' '}
                          <strong className="text-white">
                            {routeProgress.remainingMi.toFixed(1)} mi
                          </strong>
                        </span>
                        {routeProgress.upcomingGradePct !== null && (
                          <span
                            className={
                              routeProgress.upcomingGradePct >= 3
                                ? 'text-amber-400 font-semibold'
                                : routeProgress.upcomingGradePct <= -2.5
                                  ? 'text-emerald-400 font-semibold'
                                  : 'text-slate-300'
                            }
                          >
                            Ahead:{' '}
                            {routeProgress.upcomingGradePct > 0 ? '+' : ''}
                            {routeProgress.upcomingGradePct.toFixed(1)}%{' '}
                            {routeProgress.upcomingGradePct >= 2
                              ? 'climb'
                              : routeProgress.upcomingGradePct <= -2
                                ? 'descent'
                                : 'grade'}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-400">
                        Off planned route · Total {activeRoute.distanceMi} mi
                      </span>
                    )
                  ) : (
                    <span className="text-slate-400">
                      Route target: {activeRoute.distanceMi} mi · +
                      {activeRoute.elevationGainFt.toLocaleString()} ft
                    </span>
                  )}
                </div>
              )}

              <div className="pt-2 border-t border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-300 tabular-nums">
                  <span>
                    Elapsed: {Math.floor(elapsedSec / 60)}:
                    {String(elapsedSec % 60).padStart(2, '0')}
                  </span>
                  <span className="flex items-center gap-2">
                    {wakeLockActive && (
                      <span className="text-emerald-400">Screen Awake ·</span>
                    )}
                    {backgroundSyncCount > 0 && (
                      <span className="text-sky-400">Bg Sync {backgroundSyncCount}x ·</span>
                    )}
                    <span>{gpsPoints.length} GPS pts</span>
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setMovingModeEnabled((v) => !v)}
                    className={`min-h-[34px] rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                      movingModeEnabled
                        ? 'bg-slate-800 text-sky-300 border border-sky-500/40'
                        : 'bg-slate-800/50 text-slate-400 border border-slate-700'
                    }`}
                  >
                    Bg Sync: {movingModeEnabled ? 'On' : 'Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAutoPauseEnabled((v) => {
                        if (v) {
                          setAutoPaused(false);
                          lowSpeedSinceRef.current = null;
                        }
                        return !v;
                      });
                    }}
                    className={`min-h-[34px] rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                      autoPauseEnabled
                        ? 'bg-slate-800 text-emerald-300 border border-emerald-500/40'
                        : 'bg-slate-800/50 text-slate-400 border border-slate-700'
                    }`}
                  >
                    Auto-Pause: {autoPauseEnabled ? 'On' : 'Off'}
                  </button>
                  <button
                    type="button"
                    onClick={toggleVoiceCues}
                    className={`min-h-[34px] rounded-lg px-2 py-1 text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors ${
                      voiceCuesEnabled
                        ? 'bg-slate-800 text-amber-300 border border-amber-500/40'
                        : 'bg-slate-800/50 text-slate-400 border border-slate-700'
                    }`}
                  >
                    {voiceCuesEnabled ? (
                      <Volume2 className="w-3.5 h-3.5" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5" />
                    )}
                    Voice: {voiceCuesEnabled ? 'On' : 'Off'}
                  </button>
                </div>
              </div>
            </div>

            {/* Wearable Biometrics: Live BLE HR + GPS/Elevation Blood Pressure Log */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5">
                  <Heart className="w-3.5 h-3.5 text-rose-600" />
                  Wearable Biometrics (HR &amp; BP)
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={csvBioInputRef}
                    type="file"
                    accept=".csv,.txt,text/csv"
                    onChange={(e) => void handleImportBiometricsCsv(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => csvBioInputRef.current?.click()}
                    title="Import Apple Health, Omron BP, or Garmin CSV readings"
                    className="min-h-[32px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Upload className="w-3 h-3 text-amber-600" />
                    Import CSV
                  </button>
                  {isWebBluetoothSupported() && (
                    <button
                      type="button"
                      disabled={bleConnecting}
                      onClick={() => void handleToggleBleHr()}
                      className={`min-h-[32px] rounded-lg px-2.5 py-1 text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
                        bleDeviceName
                          ? 'bg-rose-600 text-white hover:bg-rose-700'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Bluetooth className="w-3.5 h-3.5" />
                      {bleConnecting
                        ? 'Pairing...'
                        : bleDeviceName
                          ? `BLE: ${bleDeviceName}`
                          : 'Pair BLE HR'}
                    </button>
                  )}
                </div>
              </div>

              {bleError && (
                <p className="text-[11px] text-red-700 leading-snug">{bleError}</p>
              )}

              <form onSubmit={handleLogBiometricCheckIn} className="space-y-2">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      Heart Rate
                    </label>
                    <input
                      type="number"
                      min={30}
                      max={240}
                      value={hrInput}
                      onChange={(e) => setHrInput(e.target.value)}
                      placeholder={liveHeartRateBpm ? String(liveHeartRateBpm) : 'bpm'}
                      className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      BP Systolic
                    </label>
                    <input
                      type="number"
                      min={60}
                      max={260}
                      value={sysInput}
                      onChange={(e) => setSysInput(e.target.value)}
                      placeholder="120"
                      className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      BP Diastolic
                    </label>
                    <input
                      type="number"
                      min={35}
                      max={160}
                      value={diaInput}
                      onChange={(e) => setDiaInput(e.target.value)}
                      placeholder="78"
                      className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={bioNoteInput}
                    onChange={(e) => setBioNoteInput(e.target.value)}
                    placeholder="Summit check-in, Apple Watch, wrist cuff..."
                    className="flex-1 min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs"
                  />
                  <button
                    type="submit"
                    className="min-h-[36px] rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Stamp GPS
                  </button>
                </div>
              </form>

              {bioStatusMsg && (
                <p className="text-[11px] font-mono text-emerald-700">{bioStatusMsg}</p>
              )}

              {biometricSamples.length > 0 && (
                <div className="pt-2 border-t border-slate-100 max-h-28 overflow-y-auto divide-y divide-slate-100 text-[11px] font-mono tabular-nums text-slate-700">
                  {[...biometricSamples].reverse().slice(0, 5).map((s, idx) => (
                    <div key={`${s.timestamp}-${idx}`} className="py-1 flex items-center justify-between gap-2">
                      <span>
                        {s.heartRateBpm ? `${s.heartRateBpm} bpm` : ''}
                        {s.heartRateBpm && s.systolicMmHg ? ' · ' : ''}
                        {s.systolicMmHg && s.diastolicMmHg
                          ? `${s.systolicMmHg}/${s.diastolicMmHg} mmHg`
                          : ''}
                      </span>
                      <span className="text-slate-500">
                        {s.elevationFt.toLocaleString()} ft · {(s.distanceMi ?? 0).toFixed(1)} mi
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Meet Points, Live Windows, Headcounts & Group/GPS Photos */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-amber-600" />
                    Meet Points &amp; Trip Photos
                  </span>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {activeMeetPoints.filter((mp) => (meetPointPhotoCounts.get(mp.id) ?? 0) > 0).length}/
                    {activeMeetPoints.length} meet point group photos · {tripPhotos.length}/16 total
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-mono font-semibold text-emerald-800">
                  <Users className="w-3 h-3" />
                  {activeMeetupRsvps.length} live joining
                </span>
              </div>

              <input
                ref={tripPhotoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={(e) => void handleTripPhotoSelected(e)}
                className="hidden"
              />

              <div className="space-y-2">
                {activeMeetPoints.map((mp, idx) => {
                  const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                  const joiningHere = rsvpsByMeetPoint.get(mp.id) ?? [];
                  const mpPhotoCount = meetPointPhotoCounts.get(mp.id) ?? 0;
                  const isBusyMp = updatingMeetPointId === mp.id;

                  return (
                    <div
                      key={mp.id}
                      className={`rounded-lg border p-2.5 space-y-2 ${
                        win.status === 'open'
                          ? 'border-emerald-300 bg-emerald-50/50'
                          : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {idx + 1}. {mp.name}
                            </span>
                            <span
                              className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded ${
                                mpPhotoCount > 0
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {mpPhotoCount > 0
                                ? `✓ Group Photo (${mpPhotoCount})`
                                : 'Group Photo Needed'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-600 mt-0.5">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3 text-slate-400" />
                              {win.windowLabel}
                            </span>
                            {win.delayOffsetMin !== 0 && (
                              <span className="text-amber-700 font-semibold">
                                ({win.delayOffsetMin > 0 ? `+${win.delayOffsetMin}` : win.delayOffsetMin}m live)
                              </span>
                            )}
                          </div>
                          <p
                            className={`text-[10px] font-mono font-semibold mt-0.5 ${
                              win.status === 'open'
                                ? 'text-emerald-700'
                                : win.status === 'closed'
                                  ? 'text-slate-500'
                                  : 'text-amber-700'
                            }`}
                          >
                            {win.countdownText}
                            {mp.checkedInAt ? ' · Group arrived' : ''}
                          </p>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="inline-block rounded-md bg-white border border-slate-200 px-2 py-0.5 text-[11px] font-mono font-semibold text-slate-800">
                            {joiningHere.length} here
                          </span>
                        </div>
                      </div>

                      {joiningHere.length > 0 && (
                        <p className="text-[11px] text-slate-600 truncate">
                          Crew: {joiningHere.map((r) => r.name).join(', ')}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={capturingPhoto}
                          onClick={() => triggerMeetPointGroupPhoto(mp)}
                          className="min-h-[32px] rounded-md bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1"
                        >
                          <Camera className="w-3 h-3" />
                          Group Photo
                        </button>

                        {isOwner && isPinnedRouteMatch && (
                          <>
                            <button
                              type="button"
                              disabled={isBusyMp}
                              onClick={() =>
                                void handleAdjustMeetPointWindow(mp, {deltaMin: 5})
                              }
                              className="min-h-[32px] rounded-md border border-slate-300 bg-white px-2 text-[11px] font-mono font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              +5m ETA
                            </button>
                            <button
                              type="button"
                              disabled={isBusyMp}
                              onClick={() =>
                                void handleAdjustMeetPointWindow(mp, {markArrived: true})
                              }
                              className="min-h-[32px] rounded-md border border-emerald-300 bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              Arrived
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={120}
                    value={photoCaption}
                    onChange={(e) => setPhotoCaption(e.target.value)}
                    placeholder="Photo caption (optional)"
                    className="flex-1 min-h-[34px] rounded-lg border border-slate-300 px-2.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={capturingPhoto || tripPhotos.length >= 16}
                    onClick={triggerEnrouteGpsPhoto}
                    className="min-h-[34px] rounded-lg border border-amber-300 bg-amber-50 px-3 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Camera className="w-3.5 h-3.5 text-amber-600" />
                    {capturingPhoto ? 'Reading EXIF GPS...' : 'Pin Photos (EXIF GPS)'}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Pick one or multiple ride photos — embedded EXIF GPS or capture timestamps automatically pin photo marks onto Google Map.
                </p>
                {events.some(
                  (ev) =>
                    ev.routeId === activeRoute?.id &&
                    (ev.status === 'upcoming' || ownerProfile?.nextRide?.routeId === activeRoute?.id)
                ) && (
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sharePhotoToEvent}
                      onChange={(e) => setSharePhotoToEvent(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Share captured photos straight to the active Weekend Event Gallery
                  </label>
                )}

                {photoStatusMsg && (
                  <p className="text-[11px] font-mono text-emerald-700">{photoStatusMsg}</p>
                )}
                {photoError && (
                  <p className="text-[11px] font-medium text-red-700">{photoError}</p>
                )}

                {tripPhotos.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {tripPhotos.map((photo, pIdx) => (
                      <div
                        key={photo.id}
                        className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                      >
                        <img
                          src={photo.dataUrl}
                          alt={photo.caption || 'Trip photo'}
                          className="aspect-video w-full object-cover"
                        />
                        <span className="absolute top-1.5 left-1.5 rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white">
                          P{pIdx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveTripPhoto(photo.id)}
                          aria-label="Remove captured photo"
                          className="absolute top-1.5 right-1.5 min-h-[24px] min-w-[24px] rounded-md bg-slate-900/75 text-white hover:bg-red-600 inline-flex items-center justify-center"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                        <div className="p-1.5 space-y-0.5">
                          <div className="flex items-center justify-between gap-1">
                            <p className="text-[10px] font-mono font-semibold text-slate-800 truncate">
                              {photo.meetPointName ?? 'En-Route Mark'}
                            </p>
                            {photo.gpsSource && (
                              <span
                                className={`text-[9px] font-mono font-semibold px-1 rounded ${
                                  photo.gpsSource === 'exif-gps'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : photo.gpsSource === 'timeline'
                                      ? 'bg-sky-100 text-sky-800'
                                      : 'bg-slate-200 text-slate-700'
                                }`}
                              >
                                {photo.gpsSource === 'exif-gps'
                                  ? 'EXIF'
                                  : photo.gpsSource === 'timeline'
                                    ? 'TIME'
                                    : photo.gpsSource === 'meetpoint'
                                      ? 'STOP'
                                      : 'GPS'}
                              </span>
                            )}
                          </div>
                          {photo.lat !== undefined && photo.lng !== undefined && (
                            <p className="text-[9px] font-mono text-slate-500">
                              {photo.lat.toFixed(4)}, {photo.lng.toFixed(4)}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Explicit Location Consent (Google Maps Compliance) */}
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={locationConsent}
                onChange={(e) => setLocationConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span>
                Allow live GPS location &amp; elevation tracking on this device for this Saturday ride (saved locally in IndexedDB until you publish).
              </span>
            </label>

            {gpsError && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {gpsError}
              </div>
            )}

            {/* Primary Moving Mode & End-of-Trip Upload Controls */}
            <div className="space-y-2.5">
              {trackingState !== 'active' ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleStartGps()}
                    className="min-h-[46px] rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors inline-flex items-center justify-center gap-1.5"
                  >
                    <Navigation className="w-4 h-4" />
                    Start Moving Mode
                  </button>
                  <button
                    type="button"
                    onClick={handleStartSimulation}
                    className="min-h-[46px] rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5"
                  >
                    <Compass className="w-4 h-4" />
                    Simulate Ride
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handlePause}
                  className="w-full min-h-[46px] rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 transition-colors inline-flex items-center justify-center gap-2"
                >
                  <Pause className="w-4 h-4" />
                  Pause Moving Mode
                </button>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={openFinishModal}
                  className="min-h-[44px] rounded-xl border border-slate-900 bg-white px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  <Flag className="w-4 h-4 text-amber-600" />
                  Finish &amp; Save Trip
                </button>
                <button
                  type="button"
                  onClick={handleResetTrack}
                  disabled={gpsPoints.length === 0 && elapsedSec === 0 && tripPhotos.length === 0}
                  className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5" />
                  Reset
                </button>
              </div>

              {(gpsPoints.length >= 2 || biometricSamples.length > 0) && (
                <button
                  type="button"
                  onClick={handleDownloadStructuredRecording}
                  className="w-full min-h-[40px] rounded-xl border border-emerald-300 bg-emerald-50/70 px-4 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 transition-colors inline-flex items-center justify-center gap-2"
                >
                  <FileJson className="w-3.5 h-3.5 text-emerald-700" />
                  Download Structured Data (.json)
                </button>
              )}

              {trackingState !== 'active' && (
                <div>
                  <input
                    ref={gpxInputRef}
                    type="file"
                    accept=".json,.gpx,.csv,application/json,application/gpx+xml,text/csv"
                    onChange={(e) => void handleImportStructuredTrip(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => gpxInputRef.current?.click()}
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-2"
                  >
                    <Upload className="w-3.5 h-3.5 text-amber-600" />
                    Upload Recording to Google Map (.json / .gpx / .csv)
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : !isOwner ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-3 max-w-lg mx-auto">
          <Lock className="w-6 h-6 text-slate-500 mx-auto" />
          <h2 className="text-lg font-semibold text-slate-900">
            Owner Mode Required to Build Routes
          </h2>
          <p className="text-sm text-slate-600">
            Read-only visitors can view, ride, and share all saved Saturday routes. Unlock Owner mode to calculate and save new Google Maps routes.
          </p>
          <button
            type="button"
            onClick={onRequireOwnerAuth}
            className="min-h-[42px] rounded-xl bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors"
          >
            Unlock Owner Mode
          </button>
        </div>
      ) : (
        /* Route Builder Mode (Google Maps Routes API + Elevation API) */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={(e) => void handleComputeNewRoute(e)}
            className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Build Multi-Sport Route
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Computes Google Maps routes &amp; elevation for Cycling, Hiking, Golf, Running, or Driving, or imports GPX for Boating, Skiing, and any sport.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Route Title
              </label>
              <input
                type="text"
                value={newRouteName}
                onChange={(e) => setNewRouteName(e.target.value)}
                placeholder="e.g., Dipsea Summit Trail or Coastal Drive"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Activity Sport
                </label>
                <select
                  value={newRouteActivity}
                  onChange={(e) => {
                    setNewRouteActivity(e.target.value as ActivityType);
                    setRouteBuilderError(null);
                  }}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                >
                  {ACTIVITY_TYPES.map((act) => (
                    <option key={act} value={act}>
                      {act}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Bay Area Region
                </label>
                <select
                  value={newRouteRegion}
                  onChange={(e) => setNewRouteRegion(e.target.value as BayAreaRegion)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                >
                  <option value="Marin">Marin</option>
                  <option value="Peninsula">Peninsula</option>
                  <option value="East Bay">East Bay</option>
                  <option value="San Francisco">San Francisco</option>
                  <option value="South Bay">South Bay</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Start / Trailhead / Launch Spot
              </label>
              <input
                type="text"
                value={originText}
                onChange={(e) => setOriginText(e.target.value)}
                placeholder="Sausalito Ferry Landing, CA"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Scenic / Summit Waypoint (Optional)
              </label>
              <input
                type="text"
                value={waypointText}
                onChange={(e) => setWaypointText(e.target.value)}
                placeholder="Hawk Hill, Mill Valley, CA"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Destination / Finish
              </label>
              <input
                type="text"
                value={destText}
                onChange={(e) => setDestText(e.target.value)}
                placeholder="Mill Valley Depot Cafe, CA"
                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                required
              />
            </div>

            {mapsRouteError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {mapsRouteError}
              </div>
            )}

            {routeBuilderError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                {routeBuilderError}
              </div>
            )}

            <button
              type="submit"
              disabled={!isMapsReady || isComputingRoute || !getGoogleTravelMode(newRouteActivity)}
              className="w-full min-h-[44px] rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
            >
              <RouteIcon className="w-4 h-4" />
              {isComputingRoute
                ? 'Computing Route & Elevation...'
                : getGoogleTravelMode(newRouteActivity)
                  ? `Calculate Google Maps ${newRouteActivity} Route`
                  : `Use GPX Import or Live GPS for ${newRouteActivity}`}
            </button>

            <div className="pt-3 border-t border-slate-200 space-y-2">
              <p className="text-[11px] font-medium text-slate-500">
                Or import a .gpx route from Strava, RideWithGPS, or Garmin ($0 Google Maps API cost):
              </p>
              <input
                ref={routeGpxInputRef}
                type="file"
                accept=".gpx,application/gpx+xml"
                onChange={(e) => void handleImportGpxAsRoute(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={importingRouteGpx}
                onClick={() => routeGpxInputRef.current?.click()}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4 text-amber-600" />
                {importingRouteGpx ? 'Importing GPX Route...' : 'Import GPX as Saturday Route'}
              </button>
            </div>

            {builtPreview && (
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="grid grid-cols-3 divide-x divide-slate-200 text-center font-mono tabular-nums py-1">
                  <div>
                    <p className="text-[11px] text-slate-500">Distance</p>
                    <p className="text-sm font-bold text-slate-900">
                      {builtPreview.distanceMi} mi
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Elev Gain</p>
                    <p className="text-sm font-bold text-amber-700">
                      +{builtPreview.elevationGainFt.toLocaleString()} ft
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Est Time</p>
                    <p className="text-sm font-bold text-slate-900">
                      {formatDuration(builtPreview.estimatedDurationMin)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveNewRoute()}
                  disabled={savingRoute || !newRouteName.trim()}
                  className="w-full min-h-[44px] rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  {savingRoute ? 'Saving Route JSON...' : 'Save & Share Club Route'}
                </button>
              </div>
            )}
          </form>

          <div className="lg:col-span-7 space-y-4">
            <BayAreaMap
              routePath={displayPath}
              waypoints={
                builtPreview && builtPreview.path.length >= 2
                  ? [
                      {
                        label: originText,
                        lat: builtPreview.path[0].lat,
                        lng: builtPreview.path[0].lng,
                      },
                      {
                        label: destText,
                        lat: builtPreview.path[builtPreview.path.length - 1].lat,
                        lng: builtPreview.path[builtPreview.path.length - 1].lng,
                      },
                    ]
                  : []
              }
              heightClassName="h-[340px] sm:h-[400px]"
            />
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-2">
                Computed Elevation Profile (96 Samples)
              </h3>
              <ElevationProfileChart samples={displayElevationProfile} />
            </div>
          </div>
        </div>
      )}

      {/* Finish & Save Trip JSON Modal */}
      {showFinishDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-lg font-bold text-slate-900">
              Save Multi-Sport Trip JSON
            </h3>
            <p className="text-xs text-slate-500">
              Saves GPS track, elevation samples, and {biometricSamples.length > 0 ? `${biometricSamples.length} HR/BP check-ins` : 'wearable telemetry'} into structured JSON.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Trip / Event Title
                </label>
                <input
                  type="text"
                  value={tripTitle}
                  onChange={(e) => setTripTitle(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Sport
                </label>
                <select
                  value={activityType}
                  onChange={(e) => setActivityType(e.target.value as ActivityType)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2.5 text-sm bg-white"
                >
                  {ACTIVITY_TYPES.map((act) => (
                    <option key={act} value={act}>
                      {act}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ride Leader
                </label>
                <select
                  value={tripRiderName}
                  onChange={(e) => setTripRiderName(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-2.5 text-sm bg-white"
                >
                  {riders.slice(0, 25).map((r) => (
                    <option key={r.id} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Group Turnout
                </label>
                <input
                  type="number"
                  min={1}
                  max={150}
                  value={tripRiderCount}
                  onChange={(e) => setTripRiderCount(Number(e.target.value))}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm font-mono"
                />
              </div>
            </div>

            {/* Saturday Attendance Check-In */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-slate-700">
                  Leaderboard Check-In ({selectedAttendeeIds.length} riders selected)
                </label>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      const topIds = riders.slice(0, 10).map((r) => r.id);
                      setSelectedAttendeeIds(topIds);
                      if (topIds.length > tripRiderCount) {
                        setTripRiderCount(topIds.length);
                      }
                    }}
                    className="font-semibold text-amber-700 hover:underline"
                  >
                    Top 10
                  </button>
                  {selectedAttendeeIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedAttendeeIds([])}
                      className="font-semibold text-slate-500 hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <input
                type="search"
                value={attendeeSearch}
                onChange={(e) => setAttendeeSearch(e.target.value)}
                placeholder="Search 100 riders by name or city..."
                className="w-full min-h-[36px] rounded-lg border border-slate-300 px-3 text-xs"
              />
              <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                {filteredModalRiders.map((r) => {
                  const checked = selectedAttendeeIds.includes(r.id);
                  return (
                    <label
                      key={r.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAttendee(r.id)}
                          className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                        />
                        <span className="font-medium text-slate-800 truncate">
                          {r.name}
                        </span>
                      </span>
                      <span className="text-[11px] font-mono text-slate-500 shrink-0">
                        {r.city} · {r.paceGroup.split(' ')[0]}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Weekend Session Notes
              </label>
              <textarea
                rows={2}
                value={tripNotes}
                onChange={(e) => setTripNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-3 text-sm"
              />
            </div>

            {/* Work-Life Recharge Check-In */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Work-Life Recharge Check-In (1–5)
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  Reset {stressReset}/5 · Joy {joyScore}/5 · Ready {mondayReadiness}/5
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      label: 'Stress Reset',
                      val: stressReset,
                      setter: setStressReset,
                    },
                    {
                      label: 'Joy & Social',
                      val: joyScore,
                      setter: setJoyScore,
                    },
                    {
                      label: 'Monday Ready',
                      val: mondayReadiness,
                      setter: setMondayReadiness,
                    },
                  ] as const
                ).map((item) => (
                  <div key={item.label} className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-600">
                      {item.label}
                    </span>
                    <div className="grid grid-cols-5 gap-1">
                      {[1, 2, 3, 4, 5].map((score) => (
                        <button
                          key={score}
                          type="button"
                          onClick={() => item.setter(score)}
                          className={`min-h-[30px] rounded-md text-xs font-mono font-semibold tabular-nums transition-colors ${
                            item.val === score
                              ? 'bg-amber-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {score}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <input
                type="text"
                maxLength={240}
                value={wellnessNote}
                onChange={(e) => setWellnessNote(e.target.value)}
                placeholder="Quick recharge note (e.g., Head cleared, ready for Monday)"
                className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowFinishDialog(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingTrip}
                onClick={() => void handleSaveTrip()}
                className="min-h-[42px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {savingTrip ? 'Saving...' : 'Save Trip & Generate Video'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
