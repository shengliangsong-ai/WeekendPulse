import {
  AlertTriangle,
  Battery,
  BatteryCharging,
  Bell,
  BellOff,
  Camera,
  CheckCircle2,
  Clock,
  Compass,
  Download,
  Edit3,
  Flag,
  Flashlight,
  FolderPlus,
  Grid3X3,
  HardDrive,
  Lock,
  MapPin,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Moon,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldAlert,
  Square,
  Sun,
  SwitchCamera,
  Trash2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  computeBearingAndDistance,
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {triggerHaptic} from '../services/nativeBridge';
import {
  type CameraZoomCapabilities,
  getMediaFileExtension,
  importExternalMediaFiles,
  InTripCameraController,
} from '../services/mediaCaptureService';
import {
  generateDefaultTripTitle,
  trackingSessionController,
} from '../services/sessionManager';
import {shareMediaRecords} from '../services/shareHelper';
import {
  ACTIVITY_TYPES,
  evaluateGhostPacerProgress,
  formatCompactDuration,
  formatSpeedAsPace,
  getActivityMeta,
  loadActiveCourse,
  loadGearList,
  saveActiveCourse,
} from '../services/stravaAnalytics';
import type {
  ActiveCourse,
  ActivityType,
  LiveTrackingSnapshot,
  MediaRecord,
  SpeedUnit,
} from '../types/tracking';
import {OfflineTrailMap} from './OfflineTrailMap';

interface TrackScreenProps {
  snapshot: LiveTrackingSnapshot;
  speedUnit: SpeedUnit;
  autoPause?: boolean;
  onToggleAutoPause?: (next: boolean) => void | Promise<void>;
  onSessionCompleted: (sessionId: string) => void;
  onOpenMedia?: () => void;
}

const cameraController = new InTripCameraController();

export function TrackScreen({
  snapshot,
  speedUnit,
  autoPause = false,
  onToggleAutoPause,
  onSessionCompleted,
  onOpenMedia,
}: TrackScreenProps) {
  const [optionalTitle, setOptionalTitle] = useState('');
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [selectedSport, setSelectedSport] = useState<ActivityType>(() => {
    try {
      const saved = window.localStorage.getItem('weekend_pulse_default_sport_v1');
      if (saved && ACTIVITY_TYPES.some((t) => t.id === saved)) return saved as ActivityType;
    } catch {
      // ignore
    }
    return 'ride';
  });
  const [selectedGearId, setSelectedGearId] = useState('');
  const gearList = loadGearList();
  const [voiceCuesEnabled, setVoiceCuesEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('weekend_pulse_voice_cues_v1') === '1';
    } catch {
      return false;
    }
  });
  const lastSpokenSplitRef = useRef(0);
  const [activeCourse, setActiveCourse] = useState<ActiveCourse | null>(() => loadActiveCourse());
  const [lapFlash, setLapFlash] = useState<number | null>(null);

  useEffect(() => {
    setActiveCourse(loadActiveCourse());
  }, []);

  // Camera & Video state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraFullscreen, setCameraFullscreen] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [dimMode, setDimMode] = useState(false);
  const [dimUltraDark, setDimUltraDark] = useState(false);
  const [dimWakeLockActive, setDimWakeLockActive] = useState(false);
  const [dimWakeLockSupported, setDimWakeLockSupported] = useState(true);
  const [dimWakeSlider, setDimWakeSlider] = useState(0);
  const [autoDimSec, setAutoDimSec] = useState<0 | 30 | 60>(() => {
    try {
      const saved = window.localStorage.getItem('weekend_pulse_auto_dim_sec_v1');
      if (saved === '30') return 30;
      if (saved === '60') return 60;
    } catch {
      // ignore
    }
    return 0;
  });
  const [dimGpsAlertEnabled, setDimGpsAlertEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('weekend_pulse_dim_gps_alert_v1');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [dimBattery, setDimBattery] = useState<{level: number; charging: boolean} | null>(null);
  const [dimHoldAction, setDimHoldAction] = useState<'lap' | 'togglePause' | 'camera' | null>(null);
  const [dimHoldProgress, setDimHoldProgress] = useState(0);
  const [dimStatusToast, setDimStatusToast] = useState<string | null>(null);
  const [showCameraGrid, setShowCameraGrid] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('weekend_pulse_camera_grid_v1') === '1';
    } catch {
      return false;
    }
  });
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);
  const [storagePromptDismissed, setStoragePromptDismissed] = useState(false);
  const dimWakeLockRef = useRef<{
    release: () => Promise<void>;
    addEventListener?: (t: string, cb: () => void) => void;
  } | null>(null);
  const lastDimTapAtRef = useRef(0);
  const dimHoldTimerRef = useRef<number | null>(null);
  const dimHoldStartRef = useRef(0);
  const lastGpsAlertAtRef = useRef(0);
  const wasGpsStaleRef = useRef(false);
  const dimToastTimerRef = useRef<number | null>(null);
  const [zoomCaps, setZoomCaps] = useState<CameraZoomCapabilities>({
    min: 1,
    max: 4,
    step: 0.1,
    current: 1,
    mode: 'digital',
  });
  const [shutterFlash, setShutterFlash] = useState(false);
  const [isRecordingClip, setIsRecordingClip] = useState(false);
  const [clipElapsedSec, setClipElapsedSec] = useState(0);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [cameraPreviewLost, setCameraPreviewLost] = useState(false);
  const [cameraRecovering, setCameraRecovering] = useState(false);
  const [showZoomSlider, setShowZoomSlider] = useState(false);
  const [sessionMedia, setSessionMedia] = useState<MediaRecord[]>([]);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [previewMediaId, setPreviewMediaId] = useState<string | null>(null);
  const [confirmDeleteMediaId, setConfirmDeleteMediaId] = useState<string | null>(null);
  const [confirmStripDeleteId, setConfirmStripDeleteId] = useState<string | null>(null);
  const [lastSavedMediaId, setLastSavedMediaId] = useState<string | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const fileFallbackRef = useRef<HTMLInputElement | null>(null);
  const mediaUrlCacheRef = useRef<Record<string, string>>({});
  const pinchRef = useRef<{startDist: number; startZoom: number} | null>(null);
  const zoomUpdateQueueRef = useRef<number | null>(null);
  const cameraReopenInFlightRef = useRef(false);
  const cameraRetryCountRef = useRef(0);
  const previewWakeLockRef = useRef<{
    release: () => Promise<void>;
    addEventListener?: (t: string, cb: () => void) => void;
  } | null>(null);

  const activeSession = snapshot.session;
  const isRecording = snapshot.status === 'RECORDING';
  const isPaused = snapshot.status === 'PAUSED';
  const hasActiveOrPaused = isRecording || isPaused;

  // Warn before accidentally refreshing or closing the tab while a trip is active or paused
  useEffect(() => {
    if (!hasActiveOrPaused) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasActiveOrPaused]);

  // Keep session media list synced from IndexedDB when active tracking session changes
  useEffect(() => {
    const sid = activeSession?.id;
    if (!sid) {
      setSessionMedia([]);
      setPreviewMediaId(null);
      return;
    }
    void idbCache.getMediaForSession(sid).then((records) => {
      setSessionMedia(records);
    });
  }, [activeSession?.id, snapshot.pointsCount]);

  // Reset spoken split counter on new/stopped session and announce every completed mile/km
  useEffect(() => {
    if (!isRecording || !activeSession) {
      if (snapshot.status === 'IDLE' || snapshot.status === 'COMPLETED') {
        lastSpokenSplitRef.current = 0;
      }
      return;
    }
    if (!voiceCuesEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const unitMeters = speedUnit === 'mph' ? 1609.344 : 1000;
    const completedSplits = Math.floor(snapshot.totalDistanceM / unitMeters);
    if (completedSplits > lastSpokenSplitRef.current && completedSplits > 0) {
      lastSpokenSplitRef.current = completedSplits;
      const meta = getActivityMeta(activeSession.activityType ?? selectedSport);
      const unitWord = speedUnit === 'mph' ? (completedSplits === 1 ? 'mile' : 'miles') : 'kilometers';
      const paceOrSpeed = meta.isPaceSport
        ? `average pace ${formatSpeedAsPace(snapshot.averageSpeedMps, speedUnit)
            .replace(':', ' minutes ')
            .replace('/mi', 'seconds per mile')
            .replace('/km', 'seconds per kilometer')}`
        : `average speed ${formatSpeed(snapshot.averageSpeedMps, speedUnit)} ${
            speedUnit === 'mph' ? 'miles per hour' : 'kilometers per hour'
          }`;
      const utter = new SpeechSynthesisUtterance(
        `${completedSplits} ${unitWord} completed. Time ${formatElapsedClock(
          snapshot.elapsedSec
        )}. ${paceOrSpeed}.`
      );
      utter.rate = 1.02;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    }
  }, [
    isRecording,
    activeSession,
    voiceCuesEnabled,
    snapshot.status,
    snapshot.totalDistanceM,
    snapshot.elapsedSec,
    snapshot.averageSpeedMps,
    speedUnit,
    selectedSport,
  ]);

  // Incrementally manage Object URLs for sessionMedia without recreating unchanged URLs
  useEffect(() => {
    const cache = mediaUrlCacheRef.current;
    const activeIds = new Set(sessionMedia.map((m) => m.id));
    let changed = false;

    for (const id of Object.keys(cache)) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(cache[id]);
        delete cache[id];
        changed = true;
      }
    }
    for (const item of sessionMedia) {
      if (!cache[item.id]) {
        cache[item.id] = URL.createObjectURL(item.blob);
        changed = true;
      }
    }
    if (changed) {
      setMediaUrls({...cache});
    }
  }, [sessionMedia]);

  // Revoke all remaining Object URLs on unmount
  useEffect(() => {
    return () => {
      for (const url of Object.values(mediaUrlCacheRef.current)) {
        URL.revokeObjectURL(url);
      }
      mediaUrlCacheRef.current = {};
    };
  }, []);

  // Tick live duration while recording a video clip
  useEffect(() => {
    if (!isRecordingClip) {
      setClipElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setClipElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecordingClip]);

  // Keep camera preview alive: bind stream, auto-resume paused <video>, and auto-reopen ended video tracks
  useEffect(() => {
    if (!cameraOpen) {
      setCameraPreviewLost(false);
      setCameraRecovering(false);
      setShowZoomSlider(false);
      cameraRetryCountRef.current = 0;
      return;
    }

    const video = videoPreviewRef.current;
    const ensurePlay = () => {
      const el = videoPreviewRef.current;
      if (!el || !cameraStream) return;
      el.muted = true;
      el.playsInline = true;
      el.setAttribute('playsinline', 'true');
      if (el.srcObject !== cameraStream) {
        el.srcObject = cameraStream;
      }
      if (el.paused || el.ended) {
        void el.play().catch(() => {});
      }
    };

    const reopenStream = async (manual: boolean) => {
      if (cameraReopenInFlightRef.current || cameraController.isRecordingVideo()) return;
      if (!manual && cameraRetryCountRef.current >= 3) {
        setCameraPreviewLost(true);
        return;
      }
      if (manual) {
        cameraRetryCountRef.current = 0;
      } else {
        cameraRetryCountRef.current += 1;
      }
      cameraReopenInFlightRef.current = true;
      setCameraRecovering(true);
      setCameraError(null);
      try {
        const fresh = await cameraController.openCamera(audioEnabled, cameraFacing);
        setCameraStream(fresh);
        setCameraFacing(cameraController.getFacingMode());
        setTorchSupported(cameraController.isTorchSupported());
        setTorchEnabled(cameraController.getTorchEnabled());
        setZoomCaps(cameraController.getZoomCapabilities());
        setCameraPreviewLost(false);
        cameraRetryCountRef.current = 0;
      } catch {
        setCameraPreviewLost(true);
      } finally {
        cameraReopenInFlightRef.current = false;
        setCameraRecovering(false);
      }
    };

    const checkPreviewHealth = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const track = cameraStream?.getVideoTracks()[0];
      if (!track || track.readyState !== 'live') {
        void reopenStream(false);
        return;
      }
      setCameraPreviewLost(false);
      ensurePlay();
    };

    ensurePlay();

    const videoTrack = cameraStream?.getVideoTracks()[0] ?? null;
    const onTrackEnded = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void reopenStream(false);
    };
    const onTrackUnmute = () => {
      setCameraPreviewLost(false);
      ensurePlay();
    };
    const onVideoPause = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      window.setTimeout(checkPreviewHealth, 150);
    };
    const onVideoStalled = () => {
      window.setTimeout(checkPreviewHealth, 400);
    };

    videoTrack?.addEventListener('ended', onTrackEnded);
    videoTrack?.addEventListener('unmute', onTrackUnmute);
    video?.addEventListener('pause', onVideoPause);
    video?.addEventListener('stalled', onVideoStalled);
    video?.addEventListener('emptied', onVideoStalled);

    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkPreviewHealth();
      }
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pageshow', onResume);

    const healthInterval = window.setInterval(checkPreviewHealth, 3000);

    return () => {
      videoTrack?.removeEventListener('ended', onTrackEnded);
      videoTrack?.removeEventListener('unmute', onTrackUnmute);
      video?.removeEventListener('pause', onVideoPause);
      video?.removeEventListener('stalled', onVideoStalled);
      video?.removeEventListener('emptied', onVideoStalled);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('pageshow', onResume);
      window.clearInterval(healthInterval);
    };
  }, [cameraOpen, cameraStream, audioEnabled, cameraFacing]);

  // Keep screen awake while camera preview is open so iOS doesn't dim/lock and kill preview before recording
  useEffect(() => {
    if (!cameraOpen) return;
    let cancelled = false;
    type NavWake = Navigator & {
      wakeLock?: {
        request: (t: 'screen') => Promise<{
          release: () => Promise<void>;
          addEventListener?: (t: string, cb: () => void) => void;
        }>;
      };
    };
    const requestLock = async () => {
      const nav = typeof navigator !== 'undefined' ? (navigator as NavWake) : null;
      if (!nav?.wakeLock || previewWakeLockRef.current) return;
      try {
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release();
          return;
        }
        previewWakeLockRef.current = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (previewWakeLockRef.current === sentinel) {
            previewWakeLockRef.current = null;
          }
        });
      } catch {
        // Ignore wake lock rejection on unsupported browsers
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void requestLock();
      }
    };
    void requestLock();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      const sentinel = previewWakeLockRef.current;
      previewWakeLockRef.current = null;
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [cameraOpen]);

  // Keep screen awake independently while Dim Mode is active (even if global keepScreenAwake is off)
  useEffect(() => {
    if (!dimMode || !hasActiveOrPaused) {
      setDimWakeLockActive(false);
      setDimWakeSlider(0);
      return;
    }

    let cancelled = false;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    type NavWake = Navigator & {
      wakeLock?: {
        request: (t: 'screen') => Promise<{
          release: () => Promise<void>;
          addEventListener?: (t: string, cb: () => void) => void;
        }>;
      };
    };

    const requestDimWakeLock = async () => {
      const nav = typeof navigator !== 'undefined' ? (navigator as NavWake) : null;
      if (!nav?.wakeLock) {
        setDimWakeLockSupported(false);
        setDimWakeLockActive(false);
        return;
      }
      setDimWakeLockSupported(true);
      if (dimWakeLockRef.current) {
        setDimWakeLockActive(true);
        return;
      }
      try {
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release();
          return;
        }
        dimWakeLockRef.current = sentinel;
        setDimWakeLockActive(true);
        sentinel.addEventListener?.('release', () => {
          if (dimWakeLockRef.current === sentinel) {
            dimWakeLockRef.current = null;
            if (!cancelled) setDimWakeLockActive(false);
          }
        });
      } catch {
        if (!cancelled) setDimWakeLockActive(false);
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void requestDimWakeLock();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDimMode(false);
      }
    };

    void requestDimWakeLock();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onVis);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onVis);
      window.removeEventListener('keydown', onKeyDown);
      const sentinel = dimWakeLockRef.current;
      dimWakeLockRef.current = null;
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [dimMode, hasActiveOrPaused]);

  useEffect(() => {
    if (!previewMediaId) {
      setConfirmDeleteMediaId(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewMediaId(null);
        setConfirmDeleteMediaId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewMediaId]);

  // Paint html/body, overscroll area, and browser theme-color pure black during Dim Mode or fullscreen camera
  useEffect(() => {
    const blackActive = (dimMode && hasActiveOrPaused) || (cameraOpen && cameraFullscreen);
    if (!blackActive) return;

    const html = document.documentElement;
    const body = document.body;
    const prevHtmlBg = html.style.backgroundColor;
    const prevBodyBg = body.style.backgroundColor;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevBodyOverscroll = body.style.overscrollBehavior;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    const prevTheme = themeMeta?.getAttribute('content') ?? null;
    const statusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    const prevStatus = statusMeta?.getAttribute('content') ?? null;

    html.style.backgroundColor = '#000000';
    body.style.backgroundColor = '#000000';
    html.style.overscrollBehavior = 'none';
    body.style.overscrollBehavior = 'none';
    themeMeta?.setAttribute('content', '#000000');
    statusMeta?.setAttribute('content', 'black');

    return () => {
      html.style.backgroundColor = prevHtmlBg;
      body.style.backgroundColor = prevBodyBg;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      body.style.overscrollBehavior = prevBodyOverscroll;
      if (themeMeta && prevTheme !== null) {
        themeMeta.setAttribute('content', prevTheme);
      }
      if (statusMeta && prevStatus !== null) {
        statusMeta.setAttribute('content', prevStatus);
      }
    };
  }, [dimMode, hasActiveOrPaused, cameraOpen, cameraFullscreen]);

  // Auto-enter Pocket Dim Mode after inactivity while recording (when camera & preview modals are closed)
  useEffect(() => {
    if (autoDimSec === 0 || !isRecording || dimMode || cameraOpen || previewMediaId) return;
    let timerId: number | null = null;

    const resetIdleTimer = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          setDimWakeSlider(0);
          setDimMode(true);
        }
      }, autoDimSec * 1000);
    };

    const events: Array<keyof WindowEventMap> = ['pointerdown', 'touchstart', 'keydown', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, resetIdleTimer, {passive: true});
    }
    resetIdleTimer();

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      for (const ev of events) {
        window.removeEventListener(ev, resetIdleTimer);
      }
    };
  }, [autoDimSec, isRecording, dimMode, cameraOpen, previewMediaId]);

  // Read device battery status while Pocket Dim Mode is open (where browser supports Battery Status API)
  useEffect(() => {
    if (!dimMode) {
      setDimBattery(null);
      return;
    }
    type BatteryManagerLike = {
      level: number;
      charging: boolean;
      addEventListener: (ev: 'levelchange' | 'chargingchange', cb: () => void) => void;
      removeEventListener: (ev: 'levelchange' | 'chargingchange', cb: () => void) => void;
    };
    type NavBattery = Navigator & {getBattery?: () => Promise<BatteryManagerLike>};
    const nav = typeof navigator !== 'undefined' ? (navigator as NavBattery) : null;
    if (!nav?.getBattery) {
      setDimBattery(null);
      return;
    }

    let cancelled = false;
    let batteryObj: BatteryManagerLike | null = null;
    const syncBattery = () => {
      if (!cancelled && batteryObj) {
        setDimBattery({
          level: Math.round(batteryObj.level * 100),
          charging: batteryObj.charging,
        });
      }
    };

    void nav
      .getBattery()
      .then((bat) => {
        if (cancelled) return;
        batteryObj = bat;
        syncBattery();
        bat.addEventListener('levelchange', syncBattery);
        bat.addEventListener('chargingchange', syncBattery);
      })
      .catch(() => {
        if (!cancelled) setDimBattery(null);
      });

    return () => {
      cancelled = true;
      if (batteryObj) {
        batteryObj.removeEventListener('levelchange', syncBattery);
        batteryObj.removeEventListener('chargingchange', syncBattery);
      }
    };
  }, [dimMode]);

  // Play a soft chime + haptic alert in Pocket Dim Mode if GPS goes stale while recording
  useEffect(() => {
    const isStaleNow = snapshot.gpsStatus === 'stale';
    if (!isStaleNow) {
      wasGpsStaleRef.current = false;
      return;
    }
    if (!dimMode || !isRecording || !dimGpsAlertEnabled) return;

    const now = Date.now();
    const enteringStale = !wasGpsStaleRef.current;
    wasGpsStaleRef.current = true;
    if (!enteringStale && now - lastGpsAlertAtRef.current < 90_000) return;
    lastGpsAlertAtRef.current = now;

    triggerHaptic('medium');
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const t0 = ctx.currentTime;
        const beep = (start: number, freq: number) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + 0.26);
        };
        beep(t0, 660);
        beep(t0 + 0.28, 494);
        window.setTimeout(() => {
          void ctx.close().catch(() => {});
        }, 800);
      }
    } catch {
      // Ignore Web Audio blocks
    }
    if (voiceCuesEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        const u = new SpeechSynthesisUtterance('GPS signal paused.');
        u.rate = 1.02;
        window.speechSynthesis.speak(u);
      } catch {
        // Ignore speech errors
      }
    }
  }, [dimMode, isRecording, dimGpsAlertEnabled, snapshot.gpsStatus, voiceCuesEnabled]);

  // Cleanup any active Dim Mode press-and-hold timer on unmount
  useEffect(() => {
    return () => {
      if (dimHoldTimerRef.current !== null) {
        window.clearInterval(dimHoldTimerRef.current);
        dimHoldTimerRef.current = null;
      }
      if (dimToastTimerRef.current !== null) {
        window.clearTimeout(dimToastTimerRef.current);
        dimToastTimerRef.current = null;
      }
    };
  }, []);

  const showDimToast = (msg: string) => {
    setDimStatusToast(msg);
    if (dimToastTimerRef.current !== null) window.clearTimeout(dimToastTimerRef.current);
    dimToastTimerRef.current = window.setTimeout(() => setDimStatusToast(null), 2200);
  };

  const cancelDimHold = () => {
    if (dimHoldTimerRef.current !== null) {
      window.clearInterval(dimHoldTimerRef.current);
      dimHoldTimerRef.current = null;
    }
    setDimHoldAction(null);
    setDimHoldProgress(0);
  };

  const startDimHold = (action: 'lap' | 'togglePause' | 'camera') => {
    cancelDimHold();
    const HOLD_MS = 600;
    setDimHoldAction(action);
    dimHoldStartRef.current = Date.now();
    dimHoldTimerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - dimHoldStartRef.current;
      const pct = Math.min(100, Math.round((elapsed / HOLD_MS) * 100));
      setDimHoldProgress(pct);
      if (elapsed >= HOLD_MS) {
        cancelDimHold();
        triggerHaptic('medium');
        if (action === 'lap') {
          void trackingSessionController.addLapMarker().then((num) => {
            if (num > 0) {
              setLapFlash(num);
              window.setTimeout(() => setLapFlash(null), 2200);
              showDimToast(`Lap ${num} marked`);
              if (voiceCuesEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                const u = new SpeechSynthesisUtterance(
                  `Lap ${num} marked at ${formatElapsedClock(snapshot.elapsedSec)}.`
                );
                window.speechSynthesis.speak(u);
              }
            }
          });
        } else if (action === 'camera') {
          setDimMode(false);
          setDimWakeSlider(0);
          void handleOpenCamera();
        } else {
          showDimToast(isRecording ? 'Tracking paused' : 'Tracking resumed');
          void handlePrimaryAction();
        }
      }
    }, 35);
  };

  // Check whether browser storage is marked persistent for offline photos/videos
  useEffect(() => {
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
      void navigator.storage
        .persisted()
        .then((ok) => {
          if (active) setStoragePersisted(ok);
        })
        .catch(() => {
          if (active) setStoragePersisted(null);
        });
    }
    return () => {
      active = false;
    };
  }, []);

  // Lock page scrolling while full-screen camera modal is active, support Escape to minimize, and Space/Enter shutter
  useEffect(() => {
    if (!(cameraOpen && cameraFullscreen)) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';
      if (e.key === 'Escape' && !cameraController.isRecordingVideo()) {
        setCameraFullscreen(false);
      } else if (
        (e.key === ' ' || e.key === 'Enter') &&
        !isTyping &&
        target?.tagName !== 'BUTTON' &&
        !cameraPreviewLost &&
        !cameraRecovering
      ) {
        e.preventDefault();
        void handleTakePhoto();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [cameraOpen, cameraFullscreen, cameraPreviewLost, cameraRecovering, activeSession, snapshot.lastPoint, snapshot.gpsAccuracyM]);

  // Clean up camera stream if unmounted or visibility hidden while not recording video
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && cameraController.isRecordingVideo()) {
        setCameraNotice(
          'Tab moved to background; video recording stops if the browser pauses camera capture.'
        );
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (!cameraController.isRecordingVideo()) {
        cameraController.closeCamera();
      }
    };
  }, []);

  const handlePrimaryAction = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      if (snapshot.status === 'IDLE' || snapshot.status === 'COMPLETED' || snapshot.status === 'INTERRUPTED') {
        triggerHaptic('medium');
        await trackingSessionController.startNewSession(optionalTitle.trim() || undefined, {
          activityType: selectedSport,
          gearId: selectedGearId || undefined,
        });
        setOptionalTitle('');
        setShowTitleInput(false);
      } else if (isRecording) {
        triggerHaptic('light');
        await trackingSessionController.pauseSession();
      } else if (isPaused) {
        triggerHaptic('medium');
        await trackingSessionController.resumeSession();
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopAndSave = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      // Stop any active video clip cleanly before ending trip
      if (cameraController.isRecordingVideo() && activeSession) {
        try {
          const clip = await cameraController.stopAndSaveVideo({
            trackingId: activeSession.id,
            latitude: snapshot.lastPoint?.latitude ?? null,
            longitude: snapshot.lastPoint?.longitude ?? null,
            accuracy: snapshot.gpsAccuracyM,
          });
          setSessionMedia((prev) => [...prev, clip]);
          setIsRecordingClip(false);
        } catch {
          // ignore clip stop failure on trip end
        }
      }
      cameraController.closeCamera();
      setCameraStream(null);
      setCameraOpen(false);
      setCameraFullscreen(false);
      setDimMode(false);
      setTorchSupported(false);
      setTorchEnabled(false);
      setZoomCaps({min: 1, max: 4, step: 0.1, current: 1, mode: 'digital'});

      const completed = await trackingSessionController.completeCurrentSession(false);
      if (completed) {
        triggerHaptic('success');
        onSessionCompleted(completed.id);
      }
    } finally {
      setActionBusy(false);
    }
  };

  const markRecentlySaved = (id: string) => {
    setLastSavedMediaId(id);
    window.setTimeout(() => {
      setLastSavedMediaId((cur) => (cur === id ? null : cur));
    }, 3500);
  };

  const handleSetZoom = async (requested: number) => {
    const clamped = Math.max(zoomCaps.min, Math.min(zoomCaps.max, Number(requested.toFixed(2))));
    // Update UI immediately for responsive slider & pinch feedback
    setZoomCaps((prev) => ({...prev, current: clamped}));
    zoomUpdateQueueRef.current = clamped;
    const updated = await cameraController.setZoom(clamped);
    // Avoid overwriting a newer in-flight pinch/slider value
    if (zoomUpdateQueueRef.current === clamped) {
      setZoomCaps(updated);
    }
  };

  const handleViewfinderTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 2) return;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    if (dist > 10) {
      pinchRef.current = {startDist: dist, startZoom: zoomCaps.current};
    }
  };

  const handleViewfinderTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 2 || !pinchRef.current) return;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    if (dist <= 10) return;
    const scale = dist / pinchRef.current.startDist;
    const targetZoom = pinchRef.current.startZoom * scale;
    void handleSetZoom(targetZoom);
  };

  const handleViewfinderTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchRef.current = null;
    }
  };

  const handleOpenCamera = async (): Promise<boolean> => {
    setCameraError(null);
    setCameraNotice(null);
    setCameraPreviewLost(false);
    cameraRetryCountRef.current = 0;
    try {
      const stream = await cameraController.openCamera(audioEnabled);
      setCameraStream(stream);
      setCameraFacing(cameraController.getFacingMode());
      setTorchSupported(cameraController.isTorchSupported());
      setTorchEnabled(cameraController.getTorchEnabled());
      setZoomCaps(cameraController.getZoomCapabilities());
      setCameraOpen(true);
      setCameraFullscreen(true);
      return true;
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : 'Camera unavailable. Use Attach Media below instead.'
      );
      return false;
    }
  };

  const handleCloseCamera = () => {
    if (isRecordingClip) return;
    cameraController.closeCamera();
    setCameraStream(null);
    setCameraOpen(false);
    setCameraFullscreen(false);
    setCameraPreviewLost(false);
    setCameraRecovering(false);
    setShowZoomSlider(false);
    setTorchSupported(false);
    setTorchEnabled(false);
    setZoomCaps({min: 1, max: 4, step: 0.1, current: 1, mode: 'digital'});
  };

  const handleFlipCamera = async () => {
    if (!cameraOpen || isRecordingClip) return;
    setCameraError(null);
    try {
      const stream = await cameraController.flipCamera();
      setCameraStream(stream);
      setCameraFacing(cameraController.getFacingMode());
      setTorchSupported(cameraController.isTorchSupported());
      setTorchEnabled(cameraController.getTorchEnabled());
      setZoomCaps(cameraController.getZoomCapabilities());
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Unable to switch camera.');
    }
  };

  const handleToggleTorch = async () => {
    if (!cameraOpen || !torchSupported) return;
    const next = await cameraController.setTorchEnabled(!torchEnabled);
    setTorchEnabled(next);
  };

  const handleToggleAudio = async () => {
    const next = !audioEnabled;
    setAudioEnabled(next);
    if (cameraOpen && !isRecordingClip) {
      try {
        const stream = await cameraController.setAudioEnabled(next);
        if (stream) {
          setCameraStream(stream);
          setCameraFacing(cameraController.getFacingMode());
          setTorchSupported(cameraController.isTorchSupported());
          setTorchEnabled(cameraController.getTorchEnabled());
          setZoomCaps(cameraController.getZoomCapabilities());
        }
      } catch {
        setCameraError('Could not toggle microphone permission on active stream.');
      }
    }
  };

  const handleTakePhoto = async () => {
    if (!activeSession || !videoPreviewRef.current) return;
    setCameraError(null);
    try {
      setShutterFlash(true);
      window.setTimeout(() => setShutterFlash(false), 140);
      const rec = await cameraController.capturePhoto({
        trackingId: activeSession.id,
        videoElement: videoPreviewRef.current,
        latitude: snapshot.lastPoint?.latitude ?? null,
        longitude: snapshot.lastPoint?.longitude ?? null,
        accuracy: snapshot.gpsAccuracyM,
      });
      setSessionMedia((prev) => [...prev, rec]);
      markRecentlySaved(rec.id);
      setCameraNotice('Photo saved.');
      window.setTimeout(() => setCameraNotice(null), 2200);
    } catch (err) {
      setShutterFlash(false);
      setCameraError(err instanceof Error ? err.message : 'Failed taking photo.');
    }
  };

  const handleToggleVideoRecord = async () => {
    if (!activeSession) return;
    setCameraError(null);
    if (!isRecordingClip) {
      try {
        if (!cameraOpen) {
          const opened = await handleOpenCamera();
          if (!opened) return;
          // Give the newly mounted <video> a brief window to decode metadata so zoom canvas gets dimensions
          for (let i = 0; i < 12; i++) {
            if (videoPreviewRef.current && videoPreviewRef.current.videoWidth > 0) break;
            await new Promise((r) => window.setTimeout(r, 60));
          }
        }
        cameraController.startVideoRecording(audioEnabled, videoPreviewRef.current);
        setClipElapsedSec(0);
        setIsRecordingClip(true);
      } catch (err) {
        setCameraError(err instanceof Error ? err.message : 'Failed starting video.');
      }
    } else {
      try {
        const clip = await cameraController.stopAndSaveVideo({
          trackingId: activeSession.id,
          latitude: snapshot.lastPoint?.latitude ?? null,
          longitude: snapshot.lastPoint?.longitude ?? null,
          accuracy: snapshot.gpsAccuracyM,
        });
        setSessionMedia((prev) => [...prev, clip]);
        setIsRecordingClip(false);
        markRecentlySaved(clip.id);
        setCameraNotice(`Video saved (${clip.durationSec}s).`);
        window.setTimeout(() => setCameraNotice(null), 2800);
      } catch (err) {
        setIsRecordingClip(false);
        setCameraError(err instanceof Error ? err.message : 'Failed saving video clip.');
      }
    }
  };

  const handleAttachFallbackFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeSession) return;
    const saved = await importExternalMediaFiles({
      files: Array.from(files),
      trackingId: activeSession.id,
      fallbackLat: snapshot.lastPoint?.latitude ?? null,
      fallbackLng: snapshot.lastPoint?.longitude ?? null,
    });
    if (saved.length > 0) {
      setSessionMedia((prev) => [...prev, ...saved]);
      markRecentlySaved(saved[saved.length - 1].id);
      setCameraNotice(`Added ${saved.length} file(s) below.`);
      window.setTimeout(() => setCameraNotice(null), 2500);
    }
  };

  const handleDeleteCapturedMedia = async (id: string) => {
    await idbCache.deleteMediaRecord(id);
    setSessionMedia((prev) => prev.filter((item) => item.id !== id));
    if (previewMediaId === id) setPreviewMediaId(null);
  };

  const points = activeSession ? trackingSessionController.getPoints() : [];
  const defaultPreviewTitle = generateDefaultTripTitle(Date.now());

  const gpsStatusLabel =
    snapshot.gpsStatus === 'locked'
      ? `GPS Locked${snapshot.gpsAccuracyM !== null ? ` (±${Math.round(snapshot.gpsAccuracyM)} m)` : ''}`
      : snapshot.gpsStatus === 'weak'
        ? `GPS Weak (±${snapshot.gpsAccuracyM !== null ? Math.round(snapshot.gpsAccuracyM) : '?'} m)`
        : snapshot.gpsStatus === 'stale'
          ? `GPS Stale (${snapshot.lastFixAgeSec ?? '?'}s ago)`
          : snapshot.gpsStatus === 'denied'
            ? 'Location Permission Denied'
            : snapshot.gpsStatus === 'unsupported'
              ? 'GPS Unsupported'
              : 'Waiting for GPS';

  return (
    <div className="space-y-4">
      {/* Unfinished Session Recovery (< 1 hour) */}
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
                    void trackingSessionController.recoverExistingSession(snapshot.recoverableSession)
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

      {/* Interrupted Session (> 1 hour old, never merged automatically) */}
      {snapshot.interruptedSession && !hasActiveOrPaused && (
        <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h2 className="text-sm font-bold text-rose-950">
                Previous Session Was Interrupted (&gt; 1 Hour Ago)
              </h2>
              <p className="text-xs text-rose-900 mt-1">
                "{snapshot.interruptedSession.title}" ({formatDistance(snapshot.interruptedSession.totalDistanceM, speedUnit)}{' '}
                {distanceUnitLabel(speedUnit)}) will not merge into a new trip. Save &amp; complete it cleanly, or resume it separately.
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
                    void trackingSessionController.recoverExistingSession(snapshot.interruptedSession)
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

      {/* Approaching Max Trip Length 10-Minute Warning */}
      {snapshot.maxDurationWarning && (
        <div className="rounded-2xl border border-amber-400 bg-amber-50 px-4 py-3 flex items-start gap-2.5">
          <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <p className="text-xs sm:text-sm font-medium text-amber-950">
            {snapshot.maxDurationWarning}
          </p>
        </div>
      )}

      {/* Subtle Offline Storage Protection Prompt */}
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
                setStoragePersisted(granted);
                if (!granted) setStoragePromptDismissed(true);
              }}
              className="px-2.5 py-1 rounded-lg bg-sky-600 text-white font-semibold hover:bg-sky-700"
            >
              Keep Safe
            </button>
            <button
              type="button"
              onClick={() => setStoragePromptDismissed(true)}
              className="text-sky-700 hover:underline font-medium"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Max Tracking Ceiling Notification */}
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

      {/* Background GPS Gap Warning (honest background vs timer distinction) */}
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

      {/* GPS / Permission Alert */}
      {snapshot.errorMessage && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>{snapshot.errorMessage}</span>
        </div>
      )}

      {/* Primary Hero Control Card — Clean Watch-First Hierarchy */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-7 shadow-sm space-y-6">
        {/* Top Eyebrow, Friendly Heading & Recording Status Indicator */}
        <div className="text-center max-w-lg mx-auto space-y-1.5">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-amber-600">
            YOUR WEEKEND, YOUR JOURNEY
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            {isRecording && !snapshot.isAutoPaused
              ? "You're on the move."
              : snapshot.isAutoPaused
                ? 'Auto-paused while stopped.'
                : isPaused
                  ? 'Tracking paused.'
                  : 'Ready to explore?'}
          </h1>
          <p className="text-sm text-slate-500">
            {isRecording && !snapshot.isAutoPaused
              ? 'Recording GPS route and stats.'
              : snapshot.isAutoPaused
                ? 'Will resume automatically when you move.'
                : isPaused
                  ? 'Trip paused.'
                  : 'One tap to start recording.'}
          </p>
        </div>

        {/* Prominent Contextual Action Area */}
        <div className="max-w-md mx-auto flex flex-col gap-3">
          {!hasActiveOrPaused && (
            <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
              <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
                {ACTIVITY_TYPES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setSelectedSport(t.id);
                      try {
                        window.localStorage.setItem('weekend_pulse_default_sport_v1', t.id);
                      } catch {
                        // ignore
                      }
                    }}
                    className={`min-h-[30px] px-2.5 rounded-lg font-semibold transition-colors ${
                      selectedSport === t.id
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    {t.shortLabel}
                  </button>
                ))}
              </div>
              {gearList.length > 0 && (
                <select
                  aria-label="Select gear"
                  value={selectedGearId}
                  onChange={(e) => setSelectedGearId(e.target.value)}
                  className="min-h-[38px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 font-semibold text-slate-800"
                >
                  <option value="">No Gear</option>
                  {gearList.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handlePrimaryAction()}
            className={`w-full min-h-[68px] rounded-2xl px-6 py-4 text-lg font-bold tracking-wide shadow-sm flex items-center justify-center gap-3 transition-colors ${
              isRecording
                ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {isRecording ? (
              <>
                <Pause className="w-6 h-6" />
                <span>PAUSE TRACKING</span>
              </>
            ) : isPaused ? (
              <>
                <Play className="w-6 h-6" />
                <span>RESUME TRACKING</span>
              </>
            ) : (
              <>
                <Play className="w-6 h-6" />
                <span>START TRACKING</span>
              </>
            )}
          </button>

          {!hasActiveOrPaused && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={async () => {
                setActionBusy(true);
                try {
                  triggerHaptic('light');
                  await trackingSessionController.startSimulatedSession({
                    title: optionalTitle.trim() || undefined,
                    activityType: selectedSport,
                    gearId: selectedGearId || undefined,
                    coursePoints: activeCourse?.points,
                  });
                  setOptionalTitle('');
                  setShowTitleInput(false);
                } finally {
                  setActionBusy(false);
                }
              }}
              className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <Compass className="w-3.5 h-3.5 text-sky-600" />
              <span>
                {activeCourse
                  ? `Simulate Active Course (${activeCourse.name})`
                  : 'Simulate Demo Route (Test GPS, Charts & Video)'}
              </span>
            </button>
          )}

          {hasActiveOrPaused && (
            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                disabled={actionBusy}
                onClick={async () => {
                  const num = await trackingSessionController.addLapMarker();
                  if (num > 0) {
                    triggerHaptic('light');
                    setLapFlash(num);
                    window.setTimeout(() => setLapFlash(null), 2200);
                    if (voiceCuesEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                      const u = new SpeechSynthesisUtterance(
                        `Lap ${num} marked at ${formatElapsedClock(snapshot.elapsedSec)}.`
                      );
                      window.speechSynthesis.speak(u);
                    }
                  }
                }}
                className="col-span-1 min-h-[52px] rounded-2xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 px-3 py-3 text-sm font-bold tracking-wide flex items-center justify-center gap-1.5 transition-colors"
              >
                <Flag className="w-4 h-4 text-amber-600" />
                <span>{lapFlash ? `LAP ${lapFlash}` : `LAP${(activeSession?.lapMarkers?.length ?? 0) > 0 ? ` (${activeSession!.lapMarkers!.length})` : ''}`}</span>
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleStopAndSave()}
                className="col-span-2 min-h-[52px] rounded-2xl bg-slate-900 hover:bg-slate-800 text-white px-6 py-3 text-base font-bold tracking-wide flex items-center justify-center gap-2.5 transition-colors"
              >
                <Square className="w-4 h-4 fill-current" />
                <span>STOP TRACKING</span>
              </button>
              <div className="col-span-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setDimWakeSlider(0);
                    setDimMode(true);
                  }}
                  className="flex-1 min-h-[46px] rounded-2xl border border-slate-800 bg-slate-950 hover:bg-slate-900 text-slate-100 px-3.5 py-2.5 text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Moon className="w-4 h-4 text-amber-300 shrink-0" />
                  <span className="truncate">Pocket Dim Mode</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next: 0 | 30 | 60 =
                      autoDimSec === 0 ? 30 : autoDimSec === 30 ? 60 : 0;
                    setAutoDimSec(next);
                    try {
                      window.localStorage.setItem('weekend_pulse_auto_dim_sec_v1', String(next));
                    } catch {
                      // ignore
                    }
                  }}
                  className={`min-h-[46px] px-3 rounded-2xl border text-xs font-semibold shrink-0 transition-colors ${
                    autoDimSec > 0
                      ? 'border-amber-400 bg-amber-50 text-amber-900'
                      : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                  title="Auto-enter Pocket Dim Mode after inactivity while recording"
                >
                  {autoDimSec === 0 ? 'Auto: Off' : `Auto: ${autoDimSec}s`}
                </button>
              </div>
            </div>
          )}

          {/* Visible Recording Status Indicator + Voice Split Cues Toggle */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1 text-xs font-bold tracking-wider uppercase text-slate-600">
            <span className="inline-flex items-center gap-2">
              {isRecording && (
                <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
              )}
              <span>
                {isRecording
                  ? 'RECORDING IN PROGRESS'
                  : isPaused
                    ? 'RECORDING PAUSED'
                    : 'READY TO RECORD'}
              </span>
            </span>
            {typeof window !== 'undefined' && 'speechSynthesis' in window && (
              <button
                type="button"
                onClick={() => {
                  const next = !voiceCuesEnabled;
                  setVoiceCuesEnabled(next);
                  try {
                    window.localStorage.setItem('weekend_pulse_voice_cues_v1', next ? '1' : '0');
                  } catch {
                    // ignore
                  }
                }}
                className={`min-h-[28px] px-2.5 rounded-lg border text-[11px] font-semibold tracking-normal normal-case inline-flex items-center gap-1 transition-colors ${
                  voiceCuesEnabled
                    ? 'border-amber-400 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                }`}
              >
                {voiceCuesEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 text-amber-600" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" />
                )}
                <span>Voice Splits {voiceCuesEnabled ? 'On' : 'Off'}</span>
              </button>
            )}
            {onToggleAutoPause && (
              <button
                type="button"
                onClick={() => void onToggleAutoPause(!autoPause)}
                className={`min-h-[28px] px-2.5 rounded-lg border text-[11px] font-semibold tracking-normal normal-case inline-flex items-center gap-1 transition-colors ${
                  autoPause
                    ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                }`}
              >
                <Pause className={`w-3 h-3 ${autoPause ? 'text-emerald-600' : ''}`} />
                <span>Auto-Pause {autoPause ? 'On' : 'Off'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Course & Live Ghost Pacer Strip */}
        {activeCourse && (() => {
          const pacer = snapshot.lastPoint
            ? evaluateGhostPacerProgress(
                activeCourse,
                snapshot.lastPoint.latitude,
                snapshot.lastPoint.longitude,
                snapshot.elapsedSec
              )
            : null;
          const offCourseWarning = pacer != null && pacer.offCourseM > 100;
          return (
            <div className={`rounded-xl border p-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
              offCourseWarning
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : 'border-sky-200 bg-sky-50/80 text-sky-950'
            }`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                <span className="inline-flex items-center gap-1.5 font-bold truncate">
                  <Compass className={`w-4 h-4 shrink-0 ${offCourseWarning ? 'text-rose-600' : 'text-sky-600'}`} />
                  <span className="truncate">Course: {activeCourse.name}</span>
                </span>
                <span className="font-mono text-[11px] text-slate-700">
                  {pacer
                    ? `${formatDistance(pacer.remainingM, speedUnit)} ${distanceUnitLabel(speedUnit)} left (${pacer.progressPct}%)`
                    : `${formatDistance(activeCourse.distanceM, speedUnit)} ${distanceUnitLabel(speedUnit)} · Target ${formatCompactDuration(activeCourse.durationSec)}`}
                </span>
                {pacer && (
                  <span className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded ${
                    pacer.offCourseM > 100
                      ? 'bg-rose-200 text-rose-950'
                      : 'bg-emerald-100 text-emerald-900'
                  }`}>
                    {pacer.offCourseM > 100
                      ? `Off course ${formatElevation(pacer.offCourseM, speedUnit)}`
                      : 'On course'}
                  </span>
                )}
                {pacer && isRecording && (
                  <span className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded ${
                    pacer.ghostDeltaSec <= 0
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-amber-200 text-amber-950'
                  }`}>
                    Ghost {pacer.ghostDeltaSec <= 0 ? 'ahead' : 'behind'}{' '}
                    {formatCompactDuration(Math.abs(pacer.ghostDeltaSec))}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  saveActiveCourse(null);
                  setActiveCourse(null);
                }}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 underline shrink-0"
              >
                Clear
              </button>
            </div>
          );
        })()}

        {/* Live Telemetry Dashboard (Clean 2x2 on Mobile, 4-Across on Desktop) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              ELAPSED TIME
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
              {formatElapsedClock(snapshot.elapsedSec)}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              DISTANCE
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
              {hasActiveOrPaused ? formatDistance(snapshot.totalDistanceM, speedUnit) : '--'}{' '}
              <span className="text-xs font-sans font-semibold text-slate-500">
                {distanceUnitLabel(speedUnit)}
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            {(() => {
              const liveMeta = getActivityMeta(activeSession?.activityType ?? selectedSport);
              return (
                <>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    {liveMeta.isPaceSport ? 'PACE' : 'SPEED'}
                  </div>
                  <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
                    {hasActiveOrPaused ? (
                      liveMeta.isPaceSport ? (
                        formatSpeedAsPace(snapshot.currentSpeedMps, speedUnit)
                      ) : (
                        <>
                          {formatSpeed(snapshot.currentSpeedMps, speedUnit)}{' '}
                          <span className="text-xs font-sans font-semibold text-slate-500">
                            {speedUnitLabel(speedUnit)}
                          </span>
                        </>
                      )
                    ) : (
                      '--'
                    )}
                  </div>
                </>
              );
            })()}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              ELEVATION
            </div>
            <div
              className={`mt-1.5 font-bold tabular-nums text-slate-900 ${
                hasActiveOrPaused && snapshot.currentElevationM !== null
                  ? 'text-2xl sm:text-3xl font-mono'
                  : hasActiveOrPaused
                    ? 'text-xs font-sans text-slate-600 pt-2'
                    : 'text-2xl sm:text-3xl font-mono text-slate-900'
              }`}
            >
              {hasActiveOrPaused
                ? formatElevation(snapshot.currentElevationM, speedUnit)
                : '--'}
            </div>
          </div>
        </div>

        {/* Inline Optional Trip Title + Location Readiness Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex items-center justify-between gap-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 shrink-0">
              TRIP
            </span>
            {showTitleInput ? (
              <input
                autoFocus
                type="text"
                value={activeSession ? activeSession.title : optionalTitle}
                onChange={(e) => {
                  const val = e.target.value;
                  if (activeSession) {
                    void trackingSessionController.renameActiveSession(val);
                  } else {
                    setOptionalTitle(val);
                  }
                }}
                onBlur={() => setShowTitleInput(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setShowTitleInput(false);
                }}
                placeholder={defaultPreviewTitle}
                maxLength={80}
                className="flex-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-amber-500 focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => setShowTitleInput(true)}
                className="flex-1 text-right text-sm font-semibold text-slate-900 hover:text-amber-700 inline-flex items-center justify-end gap-1.5 truncate"
              >
                <span className="truncate">
                  {activeSession
                    ? activeSession.title
                    : optionalTitle.trim() || defaultPreviewTitle}
                </span>
                <Edit3 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Compass
                className={`w-4 h-4 shrink-0 ${
                  snapshot.gpsStatus === 'locked'
                    ? 'text-emerald-600'
                    : snapshot.gpsStatus === 'stale' || snapshot.gpsStatus === 'denied'
                      ? 'text-rose-600'
                      : 'text-amber-600'
                }`}
              />
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 truncate">
                  {gpsStatusLabel}
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  Auto-records route &amp; coordinates.
                </div>
              </div>
            </div>
            <span
              className={`text-[11px] font-bold uppercase tracking-wider shrink-0 ${
                snapshot.gpsStatus === 'denied' || snapshot.gpsStatus === 'unsupported'
                  ? 'text-rose-700'
                  : 'text-emerald-700'
              }`}
            >
              {snapshot.gpsStatus === 'locked'
                ? 'LOCKED'
                : snapshot.gpsStatus === 'denied'
                  ? 'DENIED'
                  : 'READY'}
            </span>
          </div>
        </div>

        {/* Compact Secondary Telemetry Strip */}
        {(hasActiveOrPaused || snapshot.heartRateBpm !== null || snapshot.powerWatts != null || snapshot.cadenceRpm != null) && (
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-xs font-mono tabular-nums text-slate-600 border-t border-slate-100 pt-3">
            {hasActiveOrPaused && (
              <>
                <span>
                  AVG {formatSpeed(snapshot.averageSpeedMps, speedUnit)} {speedUnitLabel(speedUnit)}
                </span>
                <span>
                  MAX {formatSpeed(snapshot.maximumSpeedMps, speedUnit)} {speedUnitLabel(speedUnit)}
                </span>
                <span>GAIN +{formatElevation(snapshot.elevationGainM, speedUnit)}</span>
                <span>PTS {snapshot.pointsCount}</span>
              </>
            )}
            {snapshot.heartRateBpm !== null && (
              <span className="text-rose-600 font-semibold">
                HR {snapshot.heartRateBpm} bpm
              </span>
            )}
            {snapshot.powerWatts != null && (
              <span className="text-amber-700 font-semibold">
                PWR {snapshot.powerWatts} W
              </span>
            )}
            {snapshot.cadenceRpm != null && (
              <span className="text-teal-700 font-semibold">
                CAD {snapshot.cadenceRpm} rpm
              </span>
            )}
            {snapshot.gpsProvider === 'native-background' && (
              <span className="text-sky-700 font-semibold">BG GPS</span>
            )}
            {snapshot.wakeLockActive && (
              <span className="text-emerald-700 font-semibold">Screen Awake</span>
            )}
            {hasActiveOrPaused && (() => {
              const startRef =
                activeSession?.startCoordinates ??
                (points.length > 0
                  ? {latitude: points[0].latitude, longitude: points[0].longitude}
                  : null);
              if (!startRef || !snapshot.lastPoint) return null;
              const back = computeBearingAndDistance(
                snapshot.lastPoint.latitude,
                snapshot.lastPoint.longitude,
                startRef.latitude,
                startRef.longitude
              );
              if (back.distanceM < 50) return null;
              return (
                <span className="inline-flex items-center gap-1 text-slate-800 font-semibold">
                  <Navigation
                    className="w-3.5 h-3.5 text-amber-600 shrink-0"
                    style={{transform: `rotate(${Math.round(back.bearingDeg - 45)}deg)`}}
                  />
                  <span>
                    Start {formatDistance(back.distanceM, speedUnit)} {distanceUnitLabel(speedUnit)} {back.compassDir}
                  </span>
                </span>
              );
            })()}
          </div>
        )}
      </section>

      {/* Main Content Grid on Desktop: Route Map + Camera Toolbar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className={hasActiveOrPaused ? 'lg:col-span-7' : 'lg:col-span-12'}>
          <OfflineTrailMap
            points={points}
            mediaList={sessionMedia}
            isRecording={isRecording}
            heightClassName="h-64 sm:h-80"
            referenceCoursePoints={activeCourse?.points}
            speedUnit={speedUnit}
          />
        </div>

        {/* In-Trip Optional Camera & Video Capture Panel */}
        {hasActiveOrPaused && (
          <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Camera className="w-4 h-4 text-amber-600" />
                  In-Trip Camera &amp; Video
                </h2>
                <button
                  type="button"
                  onClick={() => void handleToggleAudio()}
                  className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    audioEnabled
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-slate-300 bg-white text-slate-600'
                  }`}
                >
                  {audioEnabled ? (
                    <>
                      <Mic className="w-3.5 h-3.5" /> Audio On
                    </>
                  ) : (
                    <>
                      <MicOff className="w-3.5 h-3.5" /> Audio Off
                    </>
                  )}
                </button>
              </div>

              {cameraOpen ? (() => {
                const digitalScale = zoomCaps.mode === 'digital' ? zoomCaps.current : 1;
                const zoomPresets = [0.5, 1, 1.5, 2, 3, 4]
                  .filter((z) => z >= zoomCaps.min - 0.01 && z <= zoomCaps.max + 0.01)
                  .slice(0, 5);
                const latestMedia =
                  sessionMedia.length > 0 ? sessionMedia[sessionMedia.length - 1] : null;
                const latestMediaUrl = latestMedia ? mediaUrls[latestMedia.id] : undefined;
                const zoomStep = Math.max(0.25, zoomCaps.step >= 0.25 ? zoomCaps.step : 0.25);

                return (
                  <>
                    {/* Placeholder inside card when camera is expanded into full-screen modal */}
                    {cameraFullscreen && (
                      <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center">
                        <p className="text-xs font-medium text-slate-600">
                          Camera is open in full screen ({zoomCaps.current.toFixed(1)}×).
                        </p>
                        <button
                          type="button"
                          onClick={() => setCameraFullscreen(false)}
                          className="mt-2.5 min-h-[38px] px-4 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1.5"
                        >
                          <Minimize2 className="w-3.5 h-3.5" />
                          Show Inline Preview
                        </button>
                      </div>
                    )}

                    {/* Single mounted <video> container — toggles classes cleanly without unmounting on iOS */}
                    <div
                      className={
                        cameraFullscreen
                          ? 'fixed inset-0 m-0 z-[9999] h-[100dvh] w-screen bg-black overflow-hidden overscroll-none select-none'
                          : 'relative mt-3 overflow-hidden rounded-xl bg-black aspect-video select-none'
                      }
                    >
                      {/* Full-bleed viewfinder stage with pinch-to-zoom */}
                      <div
                        className={
                          cameraFullscreen
                            ? 'absolute inset-0 w-full h-full overflow-hidden bg-black touch-none'
                            : 'relative w-full h-full overflow-hidden bg-black touch-none'
                        }
                        onTouchStart={handleViewfinderTouchStart}
                        onTouchMove={handleViewfinderTouchMove}
                        onTouchEnd={handleViewfinderTouchEnd}
                        onTouchCancel={handleViewfinderTouchEnd}
                      >
                        <video
                          ref={videoPreviewRef}
                          muted
                          playsInline
                          autoPlay
                          onLoadedMetadata={(e) => {
                            void e.currentTarget.play().catch(() => {});
                          }}
                          onCanPlay={(e) => {
                            if (e.currentTarget.paused) {
                              void e.currentTarget.play().catch(() => {});
                            }
                          }}
                          style={
                            digitalScale > 1 || cameraFacing === 'user'
                              ? {
                                  transform: `${cameraFacing === 'user' ? 'scaleX(-1) ' : ''}scale(${digitalScale})`,
                                }
                              : undefined
                          }
                          className="w-full h-full object-cover origin-center transition-transform duration-75"
                        />

                        {/* Recovery overlay if OS paused/ended the camera stream */}
                        {(cameraPreviewLost || cameraRecovering) && (
                          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center text-white">
                            <p className="text-sm font-semibold">
                              {cameraRecovering
                                ? 'Reconnecting camera preview…'
                                : 'Camera preview paused'}
                            </p>
                            {!cameraRecovering && (
                              <button
                                type="button"
                                onClick={() => void handleOpenCamera()}
                                className="min-h-[42px] px-5 rounded-full bg-white text-slate-950 text-sm font-semibold shadow hover:bg-slate-100"
                              >
                                Tap to Resume
                              </button>
                            )}
                          </div>
                        )}

                        {/* Optional 3x3 Rule-of-Thirds Framing Grid */}
                        {showCameraGrid && cameraFullscreen && (
                          <div className="pointer-events-none absolute inset-0 z-[5]">
                            <div className="absolute inset-y-0 left-1/3 w-px bg-white/30" />
                            <div className="absolute inset-y-0 left-2/3 w-px bg-white/30" />
                            <div className="absolute inset-x-0 top-1/3 h-px bg-white/30" />
                            <div className="absolute inset-x-0 top-2/3 h-px bg-white/30" />
                          </div>
                        )}

                        {/* Brief shutter flash overlay */}
                        {shutterFlash && (
                          <div className="pointer-events-none absolute inset-0 bg-white/85" />
                        )}

                        {/* Top controls overlay */}
                        <div
                          className={
                            cameraFullscreen
                              ? 'absolute top-0 inset-x-0 flex items-center justify-between gap-2 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/70 to-transparent'
                              : 'absolute top-0 inset-x-0 flex items-center justify-between gap-2 p-2 bg-gradient-to-b from-black/60 to-transparent'
                          }
                        >
                          <div className="flex items-center gap-2">
                            {isRecordingClip ? (
                              <div className="flex items-center gap-1.5 rounded-full bg-rose-600 px-3 py-1 text-xs font-bold font-mono text-white shadow">
                                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                                REC {formatElapsedClock(clipElapsedSec).slice(3)}
                              </div>
                            ) : (
                              <div className="rounded-full bg-black/60 backdrop-blur-xs px-2.5 py-1 text-xs font-bold font-mono text-white tabular-nums">
                                {zoomCaps.current.toFixed(1)}×
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {cameraFullscreen && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = !showCameraGrid;
                                  setShowCameraGrid(next);
                                  try {
                                    window.localStorage.setItem('weekend_pulse_camera_grid_v1', next ? '1' : '0');
                                  } catch {
                                    // ignore
                                  }
                                }}
                                className={`min-h-[38px] min-w-[38px] rounded-full backdrop-blur-xs inline-flex items-center justify-center ${
                                  showCameraGrid
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-black/60 text-white hover:bg-black/80'
                                }`}
                                aria-label={showCameraGrid ? 'Hide framing grid' : 'Show 3x3 framing grid'}
                              >
                                <Grid3X3 className="w-4 h-4" />
                              </button>
                            )}

                            {torchSupported && (
                              <button
                                type="button"
                                onClick={() => void handleToggleTorch()}
                                className={`min-h-[38px] min-w-[38px] rounded-full backdrop-blur-xs inline-flex items-center justify-center ${
                                  torchEnabled
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-black/60 text-white hover:bg-black/80'
                                }`}
                                aria-label={torchEnabled ? 'Turn off flashlight' : 'Turn on flashlight'}
                              >
                                <Flashlight className="w-4 h-4" />
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={isRecordingClip}
                              onClick={() => void handleFlipCamera()}
                              className="min-h-[38px] min-w-[38px] rounded-full bg-black/60 backdrop-blur-xs text-white hover:bg-black/80 disabled:opacity-40 inline-flex items-center justify-center"
                              aria-label="Switch front or rear camera"
                            >
                              <SwitchCamera className="w-4 h-4" />
                            </button>

                            {cameraFullscreen && (
                              <button
                                type="button"
                                disabled={isRecordingClip}
                                onClick={() => void handleToggleAudio()}
                                className={`min-h-[38px] px-2.5 rounded-full backdrop-blur-xs text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50 ${
                                  audioEnabled
                                    ? 'bg-emerald-600/90 text-white'
                                    : 'bg-black/60 text-white'
                                }`}
                                aria-label={audioEnabled ? 'Mute microphone' : 'Enable microphone'}
                              >
                                {audioEnabled ? (
                                  <Mic className="w-4 h-4" />
                                ) : (
                                  <MicOff className="w-4 h-4" />
                                )}
                                <span className="hidden sm:inline">
                                  {audioEnabled ? 'Audio On' : 'Audio Off'}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setCameraFullscreen((prev) => !prev)}
                              className="min-h-[38px] min-w-[38px] rounded-full bg-black/60 backdrop-blur-xs text-white hover:bg-black/80 inline-flex items-center justify-center"
                              aria-label={
                                cameraFullscreen ? 'Minimize camera' : 'Open full-screen camera'
                              }
                            >
                              {cameraFullscreen ? (
                                <Minimize2 className="w-4 h-4" />
                              ) : (
                                <Maximize2 className="w-4 h-4" />
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isRecordingClip}
                              onClick={handleCloseCamera}
                              className="min-h-[38px] min-w-[38px] rounded-full bg-black/60 backdrop-blur-xs text-white hover:bg-black/80 disabled:opacity-40 inline-flex items-center justify-center"
                              aria-label="Close camera"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {/* Compact live trip stats readout inside full-screen viewfinder */}
                        {cameraFullscreen && hasActiveOrPaused && (
                          <div className="pointer-events-none absolute top-[max(3.6rem,calc(env(safe-area-inset-top)+2.95rem))] inset-x-4 flex justify-center">
                            <div className="inline-flex items-center gap-3 rounded-full bg-black/55 backdrop-blur-xs border border-white/15 px-3.5 py-1 text-[11px] font-mono font-semibold tabular-nums text-white shadow">
                              <span>{formatElapsedClock(snapshot.elapsedSec)}</span>
                              <span className="text-white/40">·</span>
                              <span>
                                {formatDistance(snapshot.totalDistanceM, speedUnit)}{' '}
                                {distanceUnitLabel(speedUnit)}
                              </span>
                              <span className="text-white/40">·</span>
                              <span>
                                {formatSpeed(snapshot.currentSpeedMps, speedUnit)}{' '}
                                {speedUnitLabel(speedUnit)}
                              </span>
                            </div>
                          </div>
                        )}

                        {/* Status / error toast inside full-screen viewfinder */}
                        {cameraFullscreen && (cameraError || cameraNotice) && (
                          <div className="pointer-events-none absolute top-[max(5.75rem,calc(env(safe-area-inset-top)+5.1rem))] inset-x-4 flex justify-center">
                            {cameraError ? (
                              <div className="rounded-xl bg-rose-600/95 px-3.5 py-2 text-xs font-semibold text-white shadow-lg max-w-sm text-center">
                                {cameraError}
                              </div>
                            ) : (
                              <div className="rounded-full bg-emerald-600/95 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg inline-flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {cameraNotice}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Compact inline zoom strip (non-fullscreen mode) */}
                        {!cameraFullscreen && (
                          <div className="absolute bottom-2 inset-x-2 flex items-center justify-center gap-1.5">
                            <div className="inline-flex items-center gap-1 rounded-full bg-black/65 backdrop-blur-xs px-1.5 py-1 text-white">
                              <button
                                type="button"
                                onClick={() => void handleSetZoom(zoomCaps.current - zoomStep)}
                                disabled={zoomCaps.current <= zoomCaps.min + 0.01}
                                className="h-7 w-7 rounded-full inline-flex items-center justify-center hover:bg-white/20 disabled:opacity-40"
                                aria-label="Zoom out"
                              >
                                <ZoomOut className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSetZoom(zoomCaps.current >= 1.9 ? 1 : 2)
                                }
                                className="min-w-[44px] text-center text-xs font-bold font-mono tabular-nums hover:text-amber-300"
                              >
                                {zoomCaps.current.toFixed(1)}×
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSetZoom(zoomCaps.current + zoomStep)}
                                disabled={zoomCaps.current >= zoomCaps.max - 0.01}
                                className="h-7 w-7 rounded-full inline-flex items-center justify-center hover:bg-white/20 disabled:opacity-40"
                                aria-label="Zoom in"
                              >
                                <ZoomIn className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Full-screen floating translucent controls (maximizes viewfinder area) */}
                      {cameraFullscreen && (
                        <div className="absolute bottom-0 inset-x-0 z-10 px-5 pt-10 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/75 via-black/35 to-transparent space-y-2">
                          {/* Compact floating zoom presets + optional expandable slider */}
                          <div className="max-w-sm mx-auto flex flex-col items-center gap-1.5">
                            {showZoomSlider && (
                              <div className="w-full flex items-center gap-2 rounded-full bg-black/55 backdrop-blur-sm border border-white/15 px-3 py-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleSetZoom(zoomCaps.current - zoomStep)}
                                  disabled={zoomCaps.current <= zoomCaps.min + 0.01}
                                  className="h-7 w-7 rounded-full text-white inline-flex items-center justify-center hover:bg-white/20 disabled:opacity-35 shrink-0"
                                  aria-label="Zoom out"
                                >
                                  <ZoomOut className="w-3.5 h-3.5" />
                                </button>
                                <input
                                  type="range"
                                  min={zoomCaps.min}
                                  max={zoomCaps.max}
                                  step={zoomCaps.step}
                                  value={zoomCaps.current}
                                  onChange={(e) => void handleSetZoom(Number(e.target.value))}
                                  aria-label="Camera zoom level"
                                  className="flex-1 accent-amber-400 h-1.5 cursor-pointer"
                                />
                                <button
                                  type="button"
                                  onClick={() => void handleSetZoom(zoomCaps.current + zoomStep)}
                                  disabled={zoomCaps.current >= zoomCaps.max - 0.01}
                                  className="h-7 w-7 rounded-full text-white inline-flex items-center justify-center hover:bg-white/20 disabled:opacity-35 shrink-0"
                                  aria-label="Zoom in"
                                >
                                  <ZoomIn className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}

                            <div className="inline-flex items-center gap-1 rounded-full bg-black/50 backdrop-blur-sm border border-white/15 px-1.5 py-1">
                              {zoomPresets.map((preset) => {
                                const active = Math.abs(zoomCaps.current - preset) < 0.08;
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() => {
                                      if (active) {
                                        setShowZoomSlider((prev) => !prev);
                                      } else {
                                        void handleSetZoom(preset);
                                      }
                                    }}
                                    className={`min-w-[34px] h-6 rounded-full px-2 text-[11px] font-bold font-mono tabular-nums transition-colors ${
                                      active
                                        ? 'bg-amber-400 text-slate-950'
                                        : 'text-white/90 hover:bg-white/20'
                                    }`}
                                  >
                                    {preset}×
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Single sleek bottom row: Latest thumbnail · Photo shutter · Video toggle */}
                          <div className="max-w-sm mx-auto flex items-center justify-between gap-4 px-2">
                            {/* Latest captured media thumbnail */}
                            <div className="w-12 flex justify-start">
                              {latestMedia && latestMediaUrl ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!isRecordingClip) {
                                      setCameraFullscreen(false);
                                      setPreviewMediaId(latestMedia.id);
                                    }
                                  }}
                                  disabled={isRecordingClip}
                                  className="relative h-11 w-11 rounded-lg overflow-hidden border border-white/70 bg-slate-800 disabled:opacity-50"
                                  aria-label="Preview latest captured media"
                                >
                                  {latestMedia.mediaType === 'video' ? (
                                    <video
                                      src={latestMediaUrl}
                                      muted
                                      playsInline
                                      preload="metadata"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <img
                                      src={latestMediaUrl}
                                      alt="Latest capture"
                                      className="w-full h-full object-cover"
                                    />
                                  )}
                                  <span className="absolute -top-0.5 -right-0.5 rounded-full bg-amber-400 px-1 py-0.5 text-[9px] font-bold text-slate-950 leading-none">
                                    {sessionMedia.length}
                                  </span>
                                </button>
                              ) : (
                                <div className="h-11 w-11 rounded-lg border border-white/25 bg-black/35" />
                              )}
                            </div>

                            {/* Compact circular Photo Shutter button */}
                            <button
                              type="button"
                              onClick={() => void handleTakePhoto()}
                              className="h-14 w-14 rounded-full border-[3px] border-white p-1 bg-transparent active:scale-95 transition-transform shadow-lg"
                              aria-label="Take photo"
                            >
                              <span className="block w-full h-full rounded-full bg-white" />
                            </button>

                            {/* Compact Video Record / Stop button */}
                            <div className="w-12 flex flex-col items-center">
                              <button
                                type="button"
                                onClick={() => void handleToggleVideoRecord()}
                                className={`h-11 w-11 rounded-full border-2 border-white flex items-center justify-center active:scale-95 transition-all shadow-lg ${
                                  isRecordingClip ? 'bg-rose-600/35' : 'bg-black/35'
                                }`}
                                aria-label={isRecordingClip ? 'Stop video' : 'Record video'}
                              >
                                {isRecordingClip ? (
                                  <span className="h-4 w-4 rounded-sm bg-rose-500" />
                                ) : (
                                  <span className="h-5 w-5 rounded-full bg-rose-500" />
                                )}
                              </button>
                              {isRecordingClip && (
                                <span className="mt-0.5 text-[10px] font-bold text-rose-300 font-mono leading-none tabular-nums">
                                  {formatElapsedClock(clipElapsedSec).slice(3)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                );
              })() : (
                <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center">
                  <p className="text-xs text-slate-600">
                    Capture photos or video clips directly into this trip.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleOpenCamera()}
                    className="mt-3 min-h-[44px] w-full rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-2"
                  >
                    <Maximize2 className="w-4 h-4" />
                    Open Camera
                  </button>
                </div>
              )}

              {cameraError && (
                <p className="mt-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">
                  {cameraError}
                </p>
              )}
              {cameraNotice && (
                <p className="mt-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                  <span>{cameraNotice}</span>
                </p>
              )}
            </div>

            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!cameraOpen}
                  onClick={() => void handleTakePhoto()}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-45 inline-flex items-center justify-center gap-1.5"
                >
                  <Camera className="w-4 h-4 text-sky-600" />
                  Take Photo
                </button>

                <button
                  type="button"
                  onClick={() => void handleToggleVideoRecord()}
                  className={`min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                    isRecordingClip
                      ? 'bg-rose-600 text-white hover:bg-rose-700'
                      : 'bg-slate-900 text-white hover:bg-slate-800'
                  }`}
                >
                  {isRecordingClip ? (
                    <>
                      <VideoOff className="w-4 h-4" />
                      Stop ({formatElapsedClock(clipElapsedSec).slice(3)})
                    </>
                  ) : (
                    <>
                      <Video className="w-4 h-4 text-amber-400" />
                      Start Video
                    </>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => fileFallbackRef.current?.click()}
                className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center gap-1.5"
              >
                <FolderPlus className="w-3.5 h-3.5 text-slate-500" />
                Attach Media ({sessionMedia.length} saved)
              </button>
              <input
                ref={fileFallbackRef}
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  void handleAttachFallbackFiles(e.target.files);
                  e.currentTarget.value = '';
                }}
              />
            </div>
          </section>
        )}
      </div>

      {/* Live Captured Media Files Strip — Immediate confirmation after every photo or video */}
      {hasActiveOrPaused && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Camera className="w-4 h-4 text-emerald-600" />
              Captured This Trip ({sessionMedia.length})
            </h2>
            <div className="flex items-center gap-3 text-xs">
              {sessionMedia.length > 0 && (
                <span className="text-slate-500 hidden sm:inline">Tap to preview</span>
              )}
              {sessionMedia.length > 0 && onOpenMedia && (
                <button
                  type="button"
                  onClick={onOpenMedia}
                  className="font-semibold text-amber-700 hover:underline"
                >
                  Open Media Tab
                </button>
              )}
            </div>
          </div>

          {sessionMedia.length === 0 ? (
            <p className="text-xs text-slate-500">
              Photos and videos captured during tracking appear right here immediately.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
              {[...sessionMedia].reverse().map((item) => {
                const url = mediaUrls[item.id];
                const isJustSaved = item.id === lastSavedMediaId;
                const sizeText =
                  item.blob.size >= 1024 * 1024
                    ? `${(item.blob.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.round(item.blob.size / 1024))} KB`;
                return (
                  <div
                    key={item.id}
                    className={`group rounded-xl border overflow-hidden bg-slate-50 transition-shadow ${
                      isJustSaved
                        ? 'border-emerald-500 ring-2 ring-emerald-200 shadow-sm'
                        : 'border-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewMediaId(item.id)}
                      className="relative w-full aspect-video bg-slate-200 block text-left overflow-hidden"
                    >
                      {url &&
                        (item.mediaType === 'video' ? (
                          <video
                            src={url}
                            muted
                            playsInline
                            preload="metadata"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <img
                            src={url}
                            alt={item.caption || 'Captured photo'}
                            className="w-full h-full object-cover"
                          />
                        ))}
                      <span className="absolute bottom-1.5 left-1.5 rounded bg-white/95 px-1.5 py-0.5 text-[10px] font-bold text-slate-800 shadow-sm inline-flex items-center gap-1">
                        {item.mediaType === 'video' ? (
                          <>
                            <Video className="w-2.5 h-2.5 text-amber-600" />
                            {item.durationSec ? `${item.durationSec}s` : 'Video'}
                          </>
                        ) : (
                          <>
                            <Camera className="w-2.5 h-2.5 text-sky-600" />
                            Photo
                          </>
                        )}
                      </span>
                      {isJustSaved && (
                        <span className="absolute top-1.5 right-1.5 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow-sm">
                          Saved
                        </span>
                      )}
                    </button>

                    <div className="px-2 py-1.5 flex items-center justify-between gap-1 text-[11px] text-slate-600">
                      <span className="truncate font-mono">
                        {new Date(item.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}{' '}
                        · {sizeText}
                      </span>
                      {confirmStripDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmStripDeleteId(null);
                              void handleDeleteCapturedMedia(item.id);
                            }}
                            className="px-1.5 py-0.5 rounded bg-rose-600 text-[10px] font-semibold text-white hover:bg-rose-700"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmStripDeleteId(null)}
                            className="px-1 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:bg-slate-200"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmStripDeleteId(item.id)}
                          className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 shrink-0"
                          aria-label="Delete captured media"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Daylight Preview Modal for Instant Verification While Tracking */}
      {(() => {
        const previewItem = previewMediaId
          ? sessionMedia.find((m) => m.id === previewMediaId) ?? null
          : null;
        const previewUrl = previewItem ? mediaUrls[previewItem.id] : undefined;
        if (!previewItem || !previewUrl) return null;
        const ext = getMediaFileExtension(previewItem.mimeType, previewItem.mediaType);
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setPreviewMediaId(null);
                setConfirmDeleteMediaId(null);
              }
            }}
          >
            <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xl">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {previewItem.caption ||
                    (previewItem.mediaType === 'video' ? 'Captured Video' : 'Captured Photo')}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void shareMediaRecords([previewItem], 'Weekend Pulse Media')}
                    className="min-h-[32px] px-2.5 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 inline-flex items-center gap-1"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    Share
                  </button>
                  <a
                    href={previewUrl}
                    download={`weekend-pulse-${previewItem.id}.${ext}`}
                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Save File
                  </a>
                  {confirmDeleteMediaId === previewItem.id ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteMediaId(null);
                          void handleDeleteCapturedMedia(previewItem.id);
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-700"
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMediaId(null)}
                        className="min-h-[32px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteMediaId(previewItem.id)}
                      className="min-h-[32px] px-2.5 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewMediaId(null);
                      setConfirmDeleteMediaId(null);
                    }}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                    aria-label="Close media preview"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
              <div className="p-4 flex items-center justify-center bg-slate-100">
                {previewItem.mediaType === 'video' ? (
                  <video
                    src={previewUrl}
                    controls
                    autoPlay
                    playsInline
                    className="max-h-[65vh] w-full rounded-lg bg-slate-950"
                  />
                ) : (
                  <img
                    src={previewUrl}
                    alt={previewItem.caption || 'Preview'}
                    className="max-h-[65vh] w-auto rounded-lg object-contain"
                  />
                )}
              </div>
              <div className="px-4 py-2.5 border-t border-slate-200 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {new Date(previewItem.timestamp).toLocaleString()}
                  {previewItem.durationSec ? ` · ${previewItem.durationSec}s` : ''}
                </span>
                {previewItem.latitude !== null && previewItem.longitude !== null && (
                  <span className="inline-flex items-center gap-1 font-mono text-slate-700">
                    <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                    {previewItem.latitude.toFixed(5)}, {previewItem.longitude.toFixed(5)}
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Pocket / Bike-Mount Low-Power Dim Mode Overlay */}
      {dimMode && hasActiveOrPaused && (() => {
        // Gentle OLED pixel shift every 60s to prevent burn-in on long trips
        const driftBucket = Math.floor(snapshot.elapsedSec / 60) % 4;
        const driftClass =
          driftBucket === 1
            ? 'translate-x-2 -translate-y-2'
            : driftBucket === 2
              ? '-translate-x-2 translate-y-2'
              : driftBucket === 3
                ? 'translate-x-1 translate-y-3'
                : 'translate-x-0 translate-y-0';
        const dimMeta = getActivityMeta(activeSession?.activityType ?? selectedSport);
        const gpsColor =
          snapshot.gpsStatus === 'locked'
            ? 'text-emerald-400'
            : snapshot.gpsStatus === 'stale' || snapshot.gpsStatus === 'denied'
              ? 'text-rose-400'
              : 'text-amber-400';
        const gpsText =
          snapshot.gpsStatus === 'locked'
            ? `GPS ±${snapshot.gpsAccuracyM ?? '?'}m${snapshot.lastFixAgeSec !== null ? ` · ${snapshot.lastFixAgeSec}s` : ''}`
            : snapshot.gpsStatus === 'stale'
              ? `GPS stale${snapshot.lastFixAgeSec !== null ? ` (${snapshot.lastFixAgeSec}s)` : ''}`
              : snapshot.gpsStatus === 'denied'
                ? 'GPS denied'
                : snapshot.gpsStatus === 'weak'
                  ? `Weak GPS${snapshot.gpsAccuracyM ? ` ±${snapshot.gpsAccuracyM}m` : ''}`
                  : 'Waiting for GPS…';

        return createPortal(
          <div
            className="fixed inset-0 m-0 z-[9999] bg-black text-slate-300 flex flex-col items-center justify-between px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] overflow-hidden overscroll-none select-none touch-none"
            role="dialog"
            aria-label="Pocket Dim Mode low-power tracking screen"
            onClick={() => {
              const now = Date.now();
              if (now - lastDimTapAtRef.current < 320) {
                setDimUltraDark((prev) => !prev);
                lastDimTapAtRef.current = 0;
              } else {
                lastDimTapAtRef.current = now;
              }
            }}
          >
            {/* Top Status, Battery, GPS Alert & Brightness Toggle */}
            <div className="w-full max-w-sm flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 text-[11px] font-mono uppercase tracking-wider text-slate-500 min-w-0">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isRecording ? 'bg-rose-500 animate-pulse' : 'bg-amber-500'
                    }`}
                  />
                  {isRecording ? 'REC' : 'PAUSED'}
                </span>
                {dimBattery && (
                  <span
                    className={`inline-flex items-center gap-1 ${
                      dimBattery.charging
                        ? 'text-emerald-400'
                        : dimBattery.level <= 10
                          ? 'text-rose-400'
                          : dimBattery.level <= 20
                            ? 'text-amber-400'
                            : 'text-slate-400'
                    }`}
                  >
                    {dimBattery.charging ? (
                      <BatteryCharging className="w-3.5 h-3.5" />
                    ) : (
                      <Battery className="w-3.5 h-3.5" />
                    )}
                    {dimBattery.level}%
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = !dimGpsAlertEnabled;
                    setDimGpsAlertEnabled(next);
                    try {
                      window.localStorage.setItem('weekend_pulse_dim_gps_alert_v1', next ? '1' : '0');
                    } catch {
                      // ignore
                    }
                    showDimToast(next ? 'GPS loss alert on' : 'GPS loss alert muted');
                  }}
                  aria-label={dimGpsAlertEnabled ? 'Mute GPS loss alert' : 'Enable GPS loss alert'}
                  className={`min-h-[34px] min-w-[34px] px-2 rounded-full border text-[11px] font-semibold inline-flex items-center justify-center ${
                    dimGpsAlertEnabled
                      ? 'border-amber-500/50 bg-amber-950/50 text-amber-300'
                      : 'border-slate-800 bg-slate-950/90 text-slate-500'
                  }`}
                >
                  {dimGpsAlertEnabled ? (
                    <Bell className="w-3.5 h-3.5" />
                  ) : (
                    <BellOff className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDimUltraDark((prev) => !prev);
                  }}
                  className="min-h-[34px] px-3 rounded-full border border-slate-800 bg-slate-950/90 text-[11px] font-semibold text-slate-400 hover:text-slate-200 inline-flex items-center gap-1.5"
                >
                  {dimUltraDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  {dimUltraDark ? 'Normal' : 'Ultra'}
                </button>
              </div>
            </div>

            {/* Burn-in safe shifting telemetry readout */}
            <div
              className={`text-center space-y-5 transition-all duration-700 ${driftClass} ${
                dimUltraDark ? 'opacity-30' : 'opacity-90'
              }`}
            >
              <div className="text-6xl sm:text-7xl font-mono font-light tabular-nums text-slate-200 tracking-tight">
                {formatElapsedClock(snapshot.elapsedSec)}
              </div>
              <div className="flex items-center justify-center gap-7 sm:gap-9 text-center font-mono tabular-nums">
                <div>
                  <div className="text-2xl sm:text-3xl text-slate-200">
                    {formatDistance(snapshot.totalDistanceM, speedUnit)}
                  </div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    {distanceUnitLabel(speedUnit)}
                  </div>
                </div>
                <div>
                  <div className="text-2xl sm:text-3xl text-slate-200">
                    {dimMeta.isPaceSport
                      ? formatSpeedAsPace(snapshot.currentSpeedMps, speedUnit)
                      : formatSpeed(snapshot.currentSpeedMps, speedUnit)}
                  </div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    {dimMeta.isPaceSport ? 'pace' : speedUnitLabel(speedUnit)}
                  </div>
                </div>
                <div>
                  <div className="text-2xl sm:text-3xl text-slate-200">
                    {snapshot.pointsCount}
                  </div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    GPS pts
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-mono">
                <span className={gpsColor}>{gpsText}</span>
                <span className="text-slate-700">·</span>
                <span
                  className={
                    dimWakeLockActive || snapshot.wakeLockActive
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                  }
                >
                  {snapshot.gpsProvider === 'native-background'
                    ? 'Native BG GPS'
                    : dimWakeLockActive || snapshot.wakeLockActive
                      ? 'Wake Lock On'
                      : dimWakeLockSupported
                        ? 'Wake Lock Off'
                        : 'Set Auto-Lock: Never'}
                </span>
              </div>
              {(() => {
                const startRef =
                  activeSession?.startCoordinates ??
                  (points.length > 0
                    ? {latitude: points[0].latitude, longitude: points[0].longitude}
                    : null);
                if (!startRef || !snapshot.lastPoint) return null;
                const back = computeBearingAndDistance(
                  snapshot.lastPoint.latitude,
                  snapshot.lastPoint.longitude,
                  startRef.latitude,
                  startRef.longitude
                );
                if (back.distanceM < 50) return null;
                return (
                  <div className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-400">
                    <Navigation
                      className="w-3.5 h-3.5 text-amber-400 shrink-0"
                      style={{transform: `rotate(${Math.round(back.bearingDeg - 45)}deg)`}}
                    />
                    <span>
                      Back to Start: {formatDistance(back.distanceM, speedUnit)} {distanceUnitLabel(speedUnit)} {back.compassDir}
                    </span>
                  </div>
                );
              })()}
              {dimStatusToast && (
                <div className="inline-block rounded-full border border-slate-700 bg-slate-900/90 px-3 py-1 text-[11px] font-semibold text-slate-200">
                  {dimStatusToast}
                </div>
              )}
            </div>

            {/* Pocket-safe hold actions + Slide to Wake control */}
            <div
              className="w-full max-w-xs space-y-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Hold-to-trigger Lap, Pause/Resume, and Camera (600ms guard against pocket brushes) */}
              <div className={`grid grid-cols-3 gap-2 ${dimUltraDark ? 'opacity-45' : 'opacity-90'}`}>
                <button
                  type="button"
                  onPointerDown={() => startDimHold('lap')}
                  onPointerUp={cancelDimHold}
                  onPointerLeave={cancelDimHold}
                  onPointerCancel={cancelDimHold}
                  onContextMenu={(e) => e.preventDefault()}
                  className="relative overflow-hidden min-h-[44px] rounded-full border border-slate-800 bg-slate-950 text-[11px] font-semibold text-slate-300 inline-flex items-center justify-center gap-1 active:scale-[0.98]"
                >
                  {dimHoldAction === 'lap' && (
                    <span
                      className="absolute inset-y-0 left-0 bg-amber-500/35 transition-[width] duration-75"
                      style={{width: `${dimHoldProgress}%`}}
                    />
                  )}
                  <Flag className="relative z-10 w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="relative z-10">Lap</span>
                </button>

                <button
                  type="button"
                  onPointerDown={() => startDimHold('togglePause')}
                  onPointerUp={cancelDimHold}
                  onPointerLeave={cancelDimHold}
                  onPointerCancel={cancelDimHold}
                  onContextMenu={(e) => e.preventDefault()}
                  className="relative overflow-hidden min-h-[44px] rounded-full border border-slate-800 bg-slate-950 text-[11px] font-semibold text-slate-300 inline-flex items-center justify-center gap-1 active:scale-[0.98]"
                >
                  {dimHoldAction === 'togglePause' && (
                    <span
                      className="absolute inset-y-0 left-0 bg-emerald-500/35 transition-[width] duration-75"
                      style={{width: `${dimHoldProgress}%`}}
                    />
                  )}
                  {isRecording ? (
                    <Pause className="relative z-10 w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : (
                    <Play className="relative z-10 w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  )}
                  <span className="relative z-10">
                    {isRecording ? 'Pause' : 'Resume'}
                  </span>
                </button>

                <button
                  type="button"
                  onPointerDown={() => startDimHold('camera')}
                  onPointerUp={cancelDimHold}
                  onPointerLeave={cancelDimHold}
                  onPointerCancel={cancelDimHold}
                  onContextMenu={(e) => e.preventDefault()}
                  className="relative overflow-hidden min-h-[44px] rounded-full border border-slate-800 bg-slate-950 text-[11px] font-semibold text-slate-300 inline-flex items-center justify-center gap-1 active:scale-[0.98]"
                >
                  {dimHoldAction === 'camera' && (
                    <span
                      className="absolute inset-y-0 left-0 bg-sky-500/35 transition-[width] duration-75"
                      style={{width: `${dimHoldProgress}%`}}
                    />
                  )}
                  <Camera className="relative z-10 w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="relative z-10">Camera</span>
                </button>
              </div>
              <p className="text-center text-[10px] text-slate-600 leading-none">
                Press &amp; hold Lap, {isRecording ? 'Pause' : 'Resume'}, or Camera
              </p>

              <div className="relative rounded-full border border-slate-800 bg-slate-950 p-1.5 flex items-center">
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-400 tracking-wide">
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  <span>Slide to wake screen</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={dimWakeSlider}
                  aria-label="Slide to wake screen"
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setDimWakeSlider(val);
                    if (val >= 85) {
                      triggerHaptic('light');
                      setDimMode(false);
                      setDimWakeSlider(0);
                    }
                  }}
                  onPointerUp={() => {
                    if (dimWakeSlider < 85) setDimWakeSlider(0);
                  }}
                  onTouchEnd={() => {
                    if (dimWakeSlider < 85) setDimWakeSlider(0);
                  }}
                  className="relative z-10 w-full h-11 appearance-none bg-transparent cursor-pointer accent-slate-200 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-10 [&::-webkit-slider-thumb]:w-10 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-slate-200 [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:h-10 [&::-moz-range-thumb]:w-10 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-slate-200 [&::-moz-range-thumb]:border-0"
                />
              </div>
              <p className="text-center text-[11px] text-slate-600 leading-snug">
                Do not press the hardware Lock button—browsers pause GPS when locked. Double-tap anywhere to toggle Ultra Dim.
              </p>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* Concise Screen-Awake Note */}
      <footer className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-500 flex items-center gap-2">
        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>
          Mobile browsers pause GPS when locked or backgrounded—use Pocket Dim Mode above to save battery in the web app, or the native iPhone build (IOS_BUILD.md) for locked-screen background GPS.
        </span>
      </footer>
    </div>
  );
}
