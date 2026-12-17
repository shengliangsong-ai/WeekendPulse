import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Compass,
  Edit3,
  FolderPlus,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Video,
  VideoOff,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {
  importExternalMediaFiles,
  InTripCameraController,
} from '../services/mediaCaptureService';
import {
  generateDefaultTripTitle,
  trackingSessionController,
} from '../services/sessionManager';
import type {
  LiveTrackingSnapshot,
  MediaRecord,
  SpeedUnit,
} from '../types/tracking';
import {OfflineTrailMap} from './OfflineTrailMap';

interface TrackScreenProps {
  snapshot: LiveTrackingSnapshot;
  speedUnit: SpeedUnit;
  onSessionCompleted: (sessionId: string) => void;
}

const cameraController = new InTripCameraController();

export function TrackScreen({
  snapshot,
  speedUnit,
  onSessionCompleted,
}: TrackScreenProps) {
  const [optionalTitle, setOptionalTitle] = useState('');
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // Camera & Video state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [isRecordingClip, setIsRecordingClip] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [sessionMedia, setSessionMedia] = useState<MediaRecord[]>([]);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const fileFallbackRef = useRef<HTMLInputElement | null>(null);

  const activeSession = snapshot.session;
  const isRecording = snapshot.status === 'RECORDING';
  const isPaused = snapshot.status === 'PAUSED';
  const hasActiveOrPaused = isRecording || isPaused;

  // Keep session media list synced from IndexedDB when active tracking session changes
  useEffect(() => {
    const sid = activeSession?.id;
    if (!sid) {
      setSessionMedia([]);
      return;
    }
    void idbCache.getMediaForSession(sid).then(setSessionMedia);
  }, [activeSession?.id, snapshot.pointsCount]);

  // Clean up camera stream if unmounted or visibility hidden while not recording video
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && cameraController.isRecordingVideo()) {
        setCameraNotice(
          'Browser suspended background tab; in-progress camera clip will stop if OS suspends media capture.'
        );
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (!trackingSessionController.getSnapshot().session) {
        cameraController.closeCamera();
      }
    };
  }, []);

  const handlePrimaryAction = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      if (snapshot.status === 'IDLE' || snapshot.status === 'COMPLETED' || snapshot.status === 'INTERRUPTED') {
        await trackingSessionController.startNewSession(optionalTitle.trim() || undefined);
        setOptionalTitle('');
        setShowTitleInput(false);
      } else if (isRecording) {
        await trackingSessionController.pauseSession();
      } else if (isPaused) {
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
      setCameraOpen(false);

      const completed = await trackingSessionController.completeCurrentSession(false);
      if (completed) {
        onSessionCompleted(completed.id);
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenCamera = async () => {
    setCameraError(null);
    setCameraNotice(null);
    try {
      const stream = await cameraController.openCamera(audioEnabled);
      setCameraOpen(true);
      window.requestAnimationFrame(() => {
        if (videoPreviewRef.current) {
          videoPreviewRef.current.srcObject = stream;
          void videoPreviewRef.current.play().catch(() => {});
        }
      });
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : 'Camera permission unavailable. Use Attach File below instead.'
      );
    }
  };

  const handleCloseCamera = () => {
    if (isRecordingClip) return;
    cameraController.closeCamera();
    setCameraOpen(false);
  };

  const handleToggleAudio = async () => {
    const next = !audioEnabled;
    setAudioEnabled(next);
    if (cameraOpen && !isRecordingClip) {
      try {
        const stream = await cameraController.setAudioEnabled(next);
        if (stream && videoPreviewRef.current) {
          videoPreviewRef.current.srcObject = stream;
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
      const rec = await cameraController.capturePhoto({
        trackingId: activeSession.id,
        videoElement: videoPreviewRef.current,
        latitude: snapshot.lastPoint?.latitude ?? null,
        longitude: snapshot.lastPoint?.longitude ?? null,
        accuracy: snapshot.gpsAccuracyM,
      });
      setSessionMedia((prev) => [...prev, rec]);
      setCameraNotice('Photo saved locally to this trip.');
      window.setTimeout(() => setCameraNotice(null), 2500);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Failed taking photo.');
    }
  };

  const handleToggleVideoRecord = async () => {
    if (!activeSession) return;
    setCameraError(null);
    if (!isRecordingClip) {
      try {
        if (!cameraOpen) {
          await handleOpenCamera();
        }
        cameraController.startVideoRecording(audioEnabled);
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
        setCameraNotice(`Video clip saved (${clip.durationSec}s).`);
        window.setTimeout(() => setCameraNotice(null), 3000);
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
      setCameraNotice(`Attached ${saved.length} file(s) to this trip.`);
      window.setTimeout(() => setCameraNotice(null), 2500);
    }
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

      {/* 3-Hour Max Tracking Ceiling Notification */}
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

          {hasActiveOrPaused && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleStopAndSave()}
              className="w-full min-h-[52px] rounded-2xl bg-slate-900 hover:bg-slate-800 text-white px-6 py-3 text-base font-bold tracking-wide flex items-center justify-center gap-2.5 transition-colors"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>STOP TRACKING</span>
            </button>
          )}

          {/* Visible Recording Status Indicator */}
          <div className="flex items-center justify-center gap-2 pt-1 text-xs font-bold tracking-wider uppercase text-slate-600">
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
          </div>
        </div>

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
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              SPEED
            </div>
            <div className="mt-1.5 text-2xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900">
              {hasActiveOrPaused ? formatSpeed(snapshot.currentSpeedMps, speedUnit) : '--'}{' '}
              <span className="text-xs font-sans font-semibold text-slate-500">
                {speedUnitLabel(speedUnit)}
              </span>
            </div>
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
        {(hasActiveOrPaused || snapshot.heartRateBpm !== null) && (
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
            {snapshot.wakeLockActive && (
              <span className="text-emerald-700 font-semibold">Screen Awake</span>
            )}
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

              {cameraOpen ? (
                <div className="relative mt-3 overflow-hidden rounded-xl bg-black aspect-video">
                  <video
                    ref={videoPreviewRef}
                    muted
                    playsInline
                    autoPlay
                    className="w-full h-full object-cover"
                  />
                  {isRecordingClip && (
                    <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-bold text-white shadow">
                      <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                      REC VIDEO
                    </div>
                  )}
                  {!isRecordingClip && (
                    <button
                      type="button"
                      onClick={handleCloseCamera}
                      className="absolute top-2 right-2 rounded-lg bg-slate-900/75 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-900"
                    >
                      Close Preview
                    </button>
                  )}
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center">
                  <p className="text-xs text-slate-600">
                    Capture photos or video clips directly into this trip.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleOpenCamera()}
                    className="mt-3 min-h-[44px] w-full rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 transition-colors"
                  >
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
                <p className="mt-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2">
                  {cameraNotice}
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
                      Stop Video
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

      {/* Concise Screen-Awake Note */}
      <footer className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-500 flex items-center gap-2">
        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>
          Keep the app open while recording—iOS pauses browser GPS when the screen locks.
        </span>
      </footer>
    </div>
  );
}
