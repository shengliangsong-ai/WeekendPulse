import {
  Activity,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  Edit3,
  FileJson,
  FileSpreadsheet,
  FileText,
  Film,
  Flame,
  FolderPlus,
  Globe,
  LayoutTemplate,
  ListOrdered,
  MapPin,
  Mountain,
  Music,
  PackageCheck,
  Scissors,
  Send,
  Share2,
  Timer,
  Trash2,
  Trophy,
  Upload,
  Youtube,
  Zap,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {backfillPointsElevation} from '../services/elevationService';
import {
  downloadFitForSession,
  encodeSessionToFitBytes,
} from '../services/fitEncoder';
import {resolveOptionalAddress} from '../services/geocodingService';
import {
  computeGainLossMeters,
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  haversineMeters,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {importExternalMediaFiles} from '../services/mediaCaptureService';
import {shareFileBlob, triggerBlobDownload} from '../services/shareHelper';
import {
  buildTrackingGpxXml,
  downloadGpxForSession,
  exportSessionsToZipArchive,
  sendSessionsToTransferRelay,
} from '../services/syncArchiveService';
import {
  ACTIVITY_TYPES,
  buildCourseFromSession,
  buildCourseGpxXml,
  buildSplitsCsv,
  buildTcxXml,
  buildTurnCueCourseGpxXml,
  computeAutoLaps,
  computeBestEfforts,
  computeGradeAdjustedSpeedMps,
  computeHeartRateZones,
  computeManualLaps,
  computeMovingDurationSec,
  computePowerCurve,
  computePowerZones,
  computeRealPowerCurve,
  computeRealPowerMetrics,
  computeRelativeEffort,
  computeSessionMilestones,
  computeSpeedZones,
  computeSplits,
  createLocalSegmentFromPoints,
  detectClimbs,
  downloadTextFile,
  estimateCalories,
  estimateCyclingPowerWatts,
  filterPointsByPrivacyZones,
  findMatchedTrips,
  formatCompactDuration,
  formatPace,
  formatSpeedAsPace,
  getActivityMeta,
  inferActivityType,
  loadGearList,
  loadLocalSegments,
  loadPrivacyZones,
  loadTrainingGoals,
  saveActiveCourse,
  saveLocalSegments,
} from '../services/stravaAnalytics';
import {
  downloadTripStoryCardPng,
  exportTripStoryCardPng,
} from '../services/storyCardExport';
import {downloadStandaloneShowcaseHtml} from '../services/tripHtmlExport';
import {downloadTripSummaryPdf} from '../services/tripPdfService';
import {
  buildYouTubeChapters,
  computeTargetVideoBitrate,
  computeVideoDurationSec,
  generateSessionMemoryVideo,
  type GeneratedVideoResult,
} from '../services/videoGenerator';
import {
  compressYouTubeThumbnail,
  getYouTubeAccessToken,
  getYouTubeUserInfo,
  isYouTubeAuthConfigured,
  MAX_YOUTUBE_THUMBNAIL_BYTES,
  signInForYouTube,
  signOutYouTube,
  uploadVideoToYouTube,
  YouTubeAuthExpiredError,
} from '../services/youtubeAuth';
import type {ElevationSample} from '../types/cycling';
import type {
  ActiveCourse,
  ActivityType,
  GearItem,
  GpsPointRecord,
  LocalSegment,
  MediaRecord,
  SpeedUnit,
  TrackingSession,
  VideoExportConfig,
} from '../types/tracking';
import {ElevationProfileChart} from './ElevationProfileChart';
import {OfflineTrailMap} from './OfflineTrailMap';
import {SpeedProfileChart, type SpeedSample} from './SpeedProfileChart';
import {
  TelemetryProfileChart,
  type TelemetryMetric,
  type TelemetrySample,
} from './TelemetryProfileChart';
import {extractYouTubeEmbedId, TripShowcaseView} from './TripShowcaseView';

interface TripSummaryViewProps {
  sessionId: string;
  speedUnit: SpeedUnit;
  initialFocus?: 'video' | 'showcase' | null;
  allSessions?: TrackingSession[];
  onSelectSession?: (id: string) => void;
  onFollowCourse?: (course: ActiveCourse) => void;
  onBack: () => void;
  onSessionUpdated: (updated: TrackingSession) => void;
}

export function TripSummaryView({
  sessionId,
  speedUnit,
  initialFocus = null,
  allSessions = [],
  onSelectSession,
  onFollowCourse,
  onBack,
  onSessionUpdated,
}: TripSummaryViewProps) {
  const [session, setSession] = useState<TrackingSession | null>(null);
  const [points, setPoints] = useState<GpsPointRecord[]>([]);
  const [mediaList, setMediaList] = useState<MediaRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSavedNotice, setNotesSavedNotice] = useState(false);
  const [highlightCoord, setHighlightCoord] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [showGpsTable, setShowGpsTable] = useState(false);
  const [chartTab, setChartTab] = useState<'elevation' | 'speed' | 'hr' | 'power' | 'cadence'>('elevation');
  const [analyticsTab, setAnalyticsTab] = useState<
    'splits' | 'laps' | 'efforts' | 'zones' | 'climbs' | 'power' | 'segments'
  >('splits');
  const [lapSourceMode, setLapSourceMode] = useState<'manual' | '1k' | '1mi' | '5k' | '5mi'>('manual');
  const [zoneViewMode, setZoneViewMode] = useState<'auto' | 'hr' | 'power' | 'speed'>('auto');
  const [compareTripId, setCompareTripId] = useState<string | null>(null);
  const [showCrop, setShowCrop] = useState(false);
  const [cropStartPct, setCropStartPct] = useState(0);
  const [cropEndPct, setCropEndPct] = useState(100);
  const [cropBusy, setCropBusy] = useState(false);
  const [gearList] = useState<GearItem[]>(() => loadGearList());
  const [goals] = useState(() => loadTrainingGoals());
  const [savedSegments, setSavedSegments] = useState<LocalSegment[]>(() => loadLocalSegments());
  const [segName, setSegName] = useState('');
  const [segStartPct, setSegStartPct] = useState(0);
  const [segEndPct, setSegEndPct] = useState(100);
  const [viewMode, setViewMode] = useState<'studio' | 'showcase'>(
    initialFocus === 'showcase' ? 'showcase' : 'studio'
  );
  const [addressBusy, setAddressBusy] = useState(false);
  const [elevBusy, setElevBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [storyCardBusy, setStoryCardBusy] = useState(false);
  const [confirmDeleteMediaId, setConfirmDeleteMediaId] = useState<string | null>(null);
  const [confirmDeleteVideo, setConfirmDeleteVideo] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, [exportMenuOpen]);

  // Media object URLs keyed by media ID
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const addMediaInputRef = useRef<HTMLInputElement | null>(null);

  // Control which photos/clips go into the generated video (never blind-include unwanted files)
  const [videoMediaMode, setVideoMediaMode] = useState<'all' | 'photos' | 'selected' | 'none'>('all');
  const [selectedVideoMediaIds, setSelectedVideoMediaIds] = useState<Set<string>>(new Set());

  // Customizable Video Studio State (default: 100x fast-forward + daylight theme)
  const [videoConfig, setVideoConfig] = useState<VideoExportConfig>({
    pacingMode: 'time-scale',
    timeScale: 100,
    durationSec: 20,
    aspectRatio: '16:9',
    mapStyle: 'light-trail',
    showStatsOverlay: true,
    showDateTitleOverlay: true,
    photoHoldSec: 3,
    includeSoundtrack: true,
    includeClipAudio: true,
    audioFile: null,
    preferMp4: true,
    maxFileSizeMb: null,
    routeColorMode: 'accent',
  });
  const [speedPresetMode, setSpeedPresetMode] = useState<
    '10' | '25' | '50' | '100' | '200' | '400' | 'custom' | 'fixed'
  >('100');
  const [generatingVideo, setGeneratingVideo] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [generatedVideo, setGeneratedVideo] =
    useState<GeneratedVideoResult | null>(null);
  const [generatedVideoUrl, setGeneratedVideoUrl] = useState<string | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [confirmClearVideos, setConfirmClearVideos] = useState(false);
  const [videoSavedLocally, setVideoSavedLocally] = useState(false);
  const videoAbortRef = useRef<AbortController | null>(null);

  // YouTube Publishing State
  const [ytUser, setYtUser] = useState(getYouTubeUserInfo());
  const [ytToken, setYtToken] = useState(getYouTubeAccessToken());
  const [ytTitle, setYtTitle] = useState('');
  const [ytDesc, setYtDesc] = useState('');
  const [ytDescEdited, setYtDescEdited] = useState(false);
  const [ytTagsText, setYtTagsText] = useState('Weekend Pulse, GPS Activity, Outdoor');
  const [ytPrivacy, setYtPrivacy] = useState<'unlisted' | 'public' | 'private'>('unlisted');
  const [ytThumbFile, setYtThumbFile] = useState<Blob | null>(null);
  const [ytThumbNote, setYtThumbNote] = useState<string | null>(null);
  const [ytThumbWarning, setYtThumbWarning] = useState<string | null>(null);
  const [ytUploading, setYtUploading] = useState(false);
  const [ytConfirmOpen, setYtConfirmOpen] = useState(false);
  const [ytProgress, setYtProgress] = useState(0);
  const [ytError, setYtError] = useState<string | null>(null);
  const [ytTokenExpired, setYtTokenExpired] = useState(false);
  const [manualYtUrl, setManualYtUrl] = useState('');
  const [sendCodeResult, setSendCodeResult] = useState<string | null>(null);
  const [sendingRelay, setSendingRelay] = useState(false);
  const videoStudioSectionRef = useRef<HTMLElement | null>(null);
  const ytUploadAbortRef = useRef<AbortController | null>(null);

  // Warn before accidentally closing or refreshing during a video render or YouTube upload
  useEffect(() => {
    if (!generatingVideo && !ytUploading) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [generatingVideo, ytUploading]);

  const loadSessionBundle = useCallback(async () => {
    setLoading(true);
    try {
      const [s, pts, media, savedVideo] = await Promise.all([
        idbCache.getTrackingSession(sessionId),
        idbCache.getGpsPointsForSession(sessionId),
        idbCache.getMediaForSession(sessionId),
        idbCache.getVideo(sessionId).catch(() => null),
      ]);
      setSession(s);
      setPoints(pts);
      setMediaList(media);
      setSelectedVideoMediaIds(new Set(media.map((m) => m.id)));
      setYtDescEdited(false);
      if (savedVideo?.blob) {
        const restored: GeneratedVideoResult = {
          blob: savedVideo.blob,
          mimeType: savedVideo.mimeType || savedVideo.blob.type || 'video/webm',
          durationSec: savedVideo.durationSec,
          isMp4: savedVideo.isMp4 ?? (savedVideo.mimeType || savedVideo.blob.type).includes('mp4'),
        };
        setGeneratedVideo(restored);
        setGeneratedVideoUrl(URL.createObjectURL(savedVideo.blob));
        setVideoSavedLocally(true);
      } else {
        setGeneratedVideo(null);
        setGeneratedVideoUrl(null);
        setVideoSavedLocally(false);
      }
      if (s) {
        setDraftTitle(s.title);
        setNotesDraft(s.notes ?? '');
        setYtTitle(s.title);
        setManualYtUrl(s.youtubeUrl ?? '');
        const chapters = buildYouTubeChapters(s, pts, media, videoConfig);
        const notesBlock = s.notes?.trim() ? `\n\n${s.notes.trim().slice(0, 600)}` : '';
        setYtDesc(
          `Tracked with Weekend Pulse · ${formatDistance(s.totalDistanceM, speedUnit)} ${distanceUnitLabel(
            speedUnit
          )} in ${formatElapsedClock(s.totalDurationSec)} (Avg ${formatSpeed(
            s.averageSpeedMps,
            speedUnit
          )} ${speedUnitLabel(speedUnit)})${notesBlock}\n\nChapters:\n${chapters}`
        );
      }
    } finally {
      setLoading(false);
    }
  }, [sessionId, speedUnit]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadSessionBundle();
  }, [loadSessionBundle]);

  useEffect(() => {
    if (initialFocus === 'showcase') {
      setViewMode('showcase');
    } else if (!loading && initialFocus === 'video' && videoStudioSectionRef.current) {
      setViewMode('studio');
      window.setTimeout(() => {
        videoStudioSectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
      }, 60);
    }
  }, [loading, initialFocus]);

  // Create and cleanly revoke ObjectURLs for session media items
  useEffect(() => {
    const nextUrls: Record<string, string> = {};
    for (const item of mediaList) {
      nextUrls[item.id] = URL.createObjectURL(item.blob);
    }
    setMediaUrls(nextUrls);
    return () => {
      Object.values(nextUrls).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [mediaList]);

  useEffect(() => {
    return () => {
      if (generatedVideoUrl) {
        URL.revokeObjectURL(generatedVideoUrl);
      }
    };
  }, [generatedVideoUrl]);

  const elevationSamples: ElevationSample[] = useMemo(() => {
    if (points.length < 2) return [];
    const totalM = Math.max(1, session?.totalDistanceM ?? 1);
    const raw: Array<{
      pt: GpsPointRecord;
      distM: number;
      altM: number;
    }> = [];
    let accDistM = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (i > 0) {
        const prev = points[i - 1];
        accDistM += haversineMeters(
          prev.latitude,
          prev.longitude,
          pt.latitude,
          pt.longitude
        );
      }
      if (pt.altitude !== null && Number.isFinite(pt.altitude)) {
        raw.push({pt, distM: accDistM, altM: pt.altitude});
      }
    }
    return raw.map((item, idx) => {
      const {pt, distM, altM} = item;
      const prevIdx = Math.max(0, idx - 2);
      const nextIdx = Math.min(raw.length - 1, idx + 2);
      let gradePct = 0;
      if (nextIdx > prevIdx) {
        const runM = raw[nextIdx].distM - raw[prevIdx].distM;
        const riseM = raw[nextIdx].altM - raw[prevIdx].altM;
        if (runM >= 10) {
          gradePct = Math.max(-35, Math.min(35, Number(((riseM / runM) * 100).toFixed(1))));
        }
      }
      const distMi =
        speedUnit === 'mph'
          ? Number(((distM / 1609.344) || (idx / Math.max(1, raw.length - 1)) * (totalM / 1609.344)).toFixed(2))
          : Number(((distM / 1000) || (idx / Math.max(1, raw.length - 1)) * (totalM / 1000)).toFixed(2));
      const elevDisplay =
        speedUnit === 'mph' ? Math.round(altM * 3.28084) : Math.round(altM);
      return {
        distanceMi: distMi,
        elevationFt: elevDisplay,
        lat: pt.latitude,
        lng: pt.longitude,
        gradePct,
        ...(pt.heartRateBpm != null ? {heartRateBpm: pt.heartRateBpm} : {}),
      };
    });
  }, [points, session?.totalDistanceM, speedUnit]);

  const speedSamples: SpeedSample[] = useMemo(() => {
    if (points.length < 2) return [];
    const out: SpeedSample[] = [];
    let accDistM = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (i > 0) {
        const prev = points[i - 1];
        accDistM += haversineMeters(
          prev.latitude,
          prev.longitude,
          pt.latitude,
          pt.longitude
        );
      }
      out.push({
        distanceM: accDistM,
        speedMps: pt.speed ?? 0,
        timestamp: pt.timestamp,
        lat: pt.latitude,
        lng: pt.longitude,
        ...(pt.heartRateBpm != null ? {heartRateBpm: pt.heartRateBpm} : {}),
      });
    }
    return out;
  }, [points]);

  const telemetrySeries = useMemo(() => {
    const hr: TelemetrySample[] = [];
    const power: TelemetrySample[] = [];
    const cadence: TelemetrySample[] = [];
    let accDistM = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (i > 0) {
        const prev = points[i - 1];
        accDistM += haversineMeters(
          prev.latitude,
          prev.longitude,
          pt.latitude,
          pt.longitude
        );
      }
      if (pt.heartRateBpm != null && pt.heartRateBpm > 0) {
        hr.push({
          distanceM: accDistM,
          value: pt.heartRateBpm,
          timestamp: pt.timestamp,
          lat: pt.latitude,
          lng: pt.longitude,
        });
      }
      if (pt.powerWatts != null && pt.powerWatts >= 0) {
        power.push({
          distanceM: accDistM,
          value: pt.powerWatts,
          timestamp: pt.timestamp,
          lat: pt.latitude,
          lng: pt.longitude,
        });
      }
      if (pt.cadenceRpm != null && pt.cadenceRpm >= 0) {
        cadence.push({
          distanceM: accDistM,
          value: pt.cadenceRpm,
          timestamp: pt.timestamp,
          lat: pt.latitude,
          lng: pt.longitude,
        });
      }
    }
    return {hr, power, cadence};
  }, [points]);

  const videoMediaList = useMemo(() => {
    if (videoMediaMode === 'none') return [];
    if (videoMediaMode === 'photos') return mediaList.filter((m) => m.mediaType === 'photo');
    if (videoMediaMode === 'selected') {
      return mediaList.filter((m) => selectedVideoMediaIds.has(m.id));
    }
    return mediaList;
  }, [mediaList, videoMediaMode, selectedVideoMediaIds]);

  const activeActivityType: ActivityType = useMemo(
    () => (session ? inferActivityType(session) : 'ride'),
    [session]
  );
  const activityMeta = useMemo(
    () => getActivityMeta(activeActivityType),
    [activeActivityType]
  );
  const movingSec = useMemo(
    () =>
      session
        ? session.movingDurationSec && session.movingDurationSec > 0
          ? session.movingDurationSec
          : computeMovingDurationSec(points, session.totalDurationSec)
        : 0,
    [points, session]
  );
  const caloriesEst = useMemo(
    () => (session ? estimateCalories(session, movingSec, goals.riderWeightKg ?? 72) : 0),
    [session, movingSec, goals.riderWeightKg]
  );
  const splits = useMemo(() => computeSplits(points, speedUnit), [points, speedUnit]);
  const bestEfforts = useMemo(() => computeBestEfforts(points, speedUnit), [points, speedUnit]);
  const hrZones = useMemo(
    () => computeHeartRateZones(points, goals.maxHeartRateBpm),
    [points, goals.maxHeartRateBpm]
  );
  const speedZones = useMemo(
    () => computeSpeedZones(points, session?.maximumSpeedMps ?? 0),
    [points, session?.maximumSpeedMps]
  );
  const totalMassKg = (goals.riderWeightKg ?? 72) + (goals.bikeWeightKg ?? 10);
  const gapSpeedMps = useMemo(
    () =>
      session && activityMeta.isPaceSport
        ? computeGradeAdjustedSpeedMps(points, session.averageSpeedMps)
        : null,
    [points, session, activityMeta.isPaceSport]
  );
  const relativeEffort = useMemo(
    () => (session ? computeRelativeEffort(session, points, goals.maxHeartRateBpm) : null),
    [session, points, goals.maxHeartRateBpm]
  );
  const cyclingPower = useMemo(
    () => (session ? estimateCyclingPowerWatts(points, session, totalMassKg) : null),
    [points, session, totalMassKg]
  );
  const realPowerCurve = useMemo(() => computeRealPowerCurve(points), [points]);
  const estPowerCurve = useMemo(
    () => (session ? computePowerCurve(points, session, totalMassKg) : null),
    [points, session, totalMassKg]
  );
  const powerCurve = realPowerCurve ?? estPowerCurve;
  const isRealPowerCurve = Boolean(realPowerCurve);
  const realPowerMetrics = useMemo(
    () =>
      session
        ? computeRealPowerMetrics(points, session, powerCurve?.estFtpWatts ?? null)
        : null,
    [points, session, powerCurve?.estFtpWatts]
  );
  const powerZones = useMemo(
    () =>
      session
        ? computePowerZones(points, session, powerCurve?.estFtpWatts ?? null, totalMassKg)
        : null,
    [points, session, powerCurve?.estFtpWatts, totalMassKg]
  );
  const resolvedZoneMode: 'hr' | 'power' | 'speed' =
    zoneViewMode === 'power' && powerZones
      ? 'power'
      : zoneViewMode === 'hr' && hrZones
        ? 'hr'
        : zoneViewMode === 'speed' && speedZones
          ? 'speed'
          : hrZones
            ? 'hr'
            : powerZones?.isMeasured
              ? 'power'
              : speedZones
                ? 'speed'
                : 'power';
  const activeZones =
    resolvedZoneMode === 'power'
      ? powerZones?.zones ?? null
      : resolvedZoneMode === 'hr'
        ? hrZones
        : speedZones;
  const manualLaps = useMemo(
    () => computeManualLaps(points, session?.lapMarkers, speedUnit),
    [points, session?.lapMarkers, speedUnit]
  );
  const autoLapIntervalM =
    lapSourceMode === '1k'
      ? 1000
      : lapSourceMode === '1mi'
        ? 1609.344
        : lapSourceMode === '5k'
          ? 5000
          : lapSourceMode === '5mi'
            ? 8046.72
            : 0;
  const activeLapRows = useMemo(() => {
    if (lapSourceMode === 'manual') {
      return manualLaps.length > 0 ? manualLaps : computeAutoLaps(points, speedUnit === 'mph' ? 1609.344 : 1000, speedUnit);
    }
    return computeAutoLaps(points, autoLapIntervalM, speedUnit);
  }, [lapSourceMode, manualLaps, points, autoLapIntervalM, speedUnit]);
  const matchedTrips = useMemo(
    () => (session && allSessions.length > 1 ? findMatchedTrips(session, allSessions) : []),
    [session, allSessions]
  );
  const milestones = useMemo(
    () => (session && allSessions.length > 1 ? computeSessionMilestones(session, allSessions, speedUnit) : []),
    [session, allSessions, speedUnit]
  );
  const detectedClimbs = useMemo(() => detectClimbs(points), [points]);

  const cropPreview = useMemo(() => {
    if (points.length < 4) return null;
    const startIdx = Math.floor((Math.min(cropStartPct, cropEndPct - 2) / 100) * (points.length - 1));
    const endIdx = Math.ceil((Math.max(cropEndPct, cropStartPct + 2) / 100) * (points.length - 1));
    const kept = points.slice(startIdx, endIdx + 1);
    if (kept.length < 2) return null;
    let distM = 0;
    let maxSpd = 0;
    for (let i = 1; i < kept.length; i++) {
      distM += haversineMeters(
        kept[i - 1].latitude,
        kept[i - 1].longitude,
        kept[i].latitude,
        kept[i].longitude
      );
      if (kept[i].speed != null && (kept[i].speed ?? 0) > maxSpd) maxSpd = kept[i].speed!;
    }
    const durationSec = Math.max(1, Math.round((kept[kept.length - 1].timestamp - kept[0].timestamp) / 1000));
    const {gainM, lossM} = computeGainLossMeters(kept.map((p) => p.altitude));
    return {startIdx, endIdx, kept, distM, durationSec, gainM, lossM, maxSpd};
  }, [points, cropStartPct, cropEndPct]);

  const handleApplyCrop = async () => {
    if (!session || !cropPreview || cropBusy) return;
    if (cropPreview.startIdx === 0 && cropPreview.endIdx === points.length - 1) return;
    setCropBusy(true);
    try {
      const kept = cropPreview.kept;
      const updated: TrackingSession = {
        ...session,
        startTime: kept[0].timestamp,
        endTime: kept[kept.length - 1].timestamp,
        totalDurationSec: cropPreview.durationSec,
        movingDurationSec: computeMovingDurationSec(kept, cropPreview.durationSec),
        totalDistanceM: Number(cropPreview.distM.toFixed(1)),
        averageSpeedMps: Number((cropPreview.distM / Math.max(1, cropPreview.durationSec)).toFixed(2)),
        maximumSpeedMps: Number(cropPreview.maxSpd.toFixed(2)),
        elevationGainM: Number(cropPreview.gainM.toFixed(1)),
        elevationLossM: Number(cropPreview.lossM.toFixed(1)),
        currentElevationM: kept[kept.length - 1].altitude,
        startCoordinates: {latitude: kept[0].latitude, longitude: kept[0].longitude},
        endCoordinates: {
          latitude: kept[kept.length - 1].latitude,
          longitude: kept[kept.length - 1].longitude,
        },
        lastUpdated: Date.now(),
      };
      await idbCache.replaceSessionGpsPoints({session: updated, points: kept});
      setSession(updated);
      setPoints(kept);
      setShowCrop(false);
      setCropStartPct(0);
      setCropEndPct(100);
      onSessionUpdated(updated);
      setStatusNotice(`Cropped activity to ${kept.length} GPS points (${formatDistance(updated.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}).`);
      window.setTimeout(() => setStatusNotice(null), 4000);
    } finally {
      setCropBusy(false);
    }
  };

  const handleFollowCourse = (reversed = false) => {
    if (!session || points.length < 2) return;
    const course = buildCourseFromSession(session, points, reversed);
    if (!course) return;
    saveActiveCourse(course);
    if (onFollowCourse) {
      onFollowCourse(course);
    } else {
      setStatusNotice(`Saved "${course.name}" as active course. Open the Track tab to start following with Ghost Pacer.`);
      window.setTimeout(() => setStatusNotice(null), 4500);
    }
  };

  const handleDownloadReverseGpx = () => {
    if (!session || points.length < 2) return;
    const xml = buildCourseGpxXml(session, points, true);
    const safeName = (session.title || 'course').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    downloadTextFile(`${safeName}_reverse.gpx`, xml, 'application/gpx+xml');
  };

  const handleDownloadTurnCueGpx = () => {
    if (!session || points.length < 2) return;
    const {xml, cueCount} = buildTurnCueCourseGpxXml(session, points, false);
    const safeName = (session.title || 'course').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    downloadTextFile(`${safeName}_course_turns.gpx`, xml, 'application/gpx+xml');
    setStatusNotice(`Exported course GPX with ${cueCount} auto-detected turn cue${cueCount === 1 ? '' : 's'} (Garmin/Wahoo compatible).`);
    window.setTimeout(() => setStatusNotice(null), 4000);
  };

  const handleSaveSegment = (overrideName?: string, startIdxOverride?: number, endIdxOverride?: number) => {
    if (!session || points.length < 2) return;
    const startIdx =
      startIdxOverride ?? Math.floor((Math.min(segStartPct, segEndPct - 5) / 100) * (points.length - 1));
    const endIdx =
      endIdxOverride ?? Math.ceil((Math.max(segEndPct, segStartPct + 5) / 100) * (points.length - 1));
    const created = createLocalSegmentFromPoints({
      name: overrideName || segName || `${session.title} Segment`,
      session,
      points,
      startIdx,
      endIdx,
    });
    if (!created) {
      setStatusNotice('Select a segment at least 100 m long.');
      window.setTimeout(() => setStatusNotice(null), 3500);
      return;
    }
    const next = [created, ...savedSegments];
    setSavedSegments(next);
    saveLocalSegments(next);
    setSegName('');
    setStatusNotice(`Saved personal segment "${created.name}". View cross-trip rankings in Trips → Training Log → Segments.`);
    window.setTimeout(() => setStatusNotice(null), 4500);
  };

  const buildDefaultDescriptionWithChapters = useCallback(
    (s: TrackingSession, pts: GpsPointRecord[], includedMedia: MediaRecord[], cfg: VideoExportConfig) => {
      const chapters = buildYouTubeChapters(s, pts, includedMedia, cfg);
      const notesBlock = s.notes?.trim() ? `\n\n${s.notes.trim().slice(0, 600)}` : '';
      return `Tracked with Weekend Pulse · ${formatDistance(s.totalDistanceM, speedUnit)} ${distanceUnitLabel(
        speedUnit
      )} in ${formatElapsedClock(s.totalDurationSec)} (Avg ${formatSpeed(
        s.averageSpeedMps,
        speedUnit
      )} ${speedUnitLabel(speedUnit)})${notesBlock}\n\nChapters:\n${chapters}`;
    },
    [speedUnit]
  );

  const toggleMediaForVideo = (mediaId: string) => {
    setSelectedVideoMediaIds((prev) => {
      const next = new Set(prev);
      if (next.has(mediaId)) next.delete(mediaId);
      else next.add(mediaId);
      return next;
    });
    if (videoMediaMode !== 'selected') {
      setVideoMediaMode('selected');
    }
  };

  const handleSaveTitle = async () => {
    if (!session) return;
    const trimmed = draftTitle.trim();
    if (!trimmed) return;
    const updated: TrackingSession = {
      ...session,
      title: trimmed,
      lastUpdated: Date.now(),
    };
    await idbCache.saveTrackingSession(updated);
    setSession(updated);
    setYtTitle(trimmed);
    setEditingTitle(false);
    onSessionUpdated(updated);
  };

  const handleSaveNotes = async () => {
    if (!session) return;
    setNotesSaving(true);
    try {
      const trimmed = notesDraft.trim();
      const updated: TrackingSession = {
        ...session,
        notes: trimmed || undefined,
        lastUpdated: Date.now(),
      };
      await idbCache.saveTrackingSession(updated);
      setSession(updated);
      setNotesDraft(updated.notes ?? '');
      if (!ytDescEdited) {
        setYtDesc(buildDefaultDescriptionWithChapters(updated, points, videoMediaList, videoConfig));
      }
      onSessionUpdated(updated);
      setNotesSavedNotice(true);
      window.setTimeout(() => setNotesSavedNotice(false), 2500);
    } finally {
      setNotesSaving(false);
    }
  };

  const handleUpdateActivityMeta = async (
    patch: Partial<
      Pick<
        TrackingSession,
        'activityType' | 'gearId' | 'effortLevel' | 'wellness' | 'systolicMmHg' | 'diastolicMmHg'
      >
    >
  ) => {
    if (!session) return;
    const updated: TrackingSession = {
      ...session,
      ...patch,
      lastUpdated: Date.now(),
    };
    await idbCache.saveTrackingSession(updated);
    setSession(updated);
    onSessionUpdated(updated);
  };

  const handleLookupAddresses = async () => {
    if (!session) return;
    setAddressBusy(true);
    try {
      const [startAddr, endAddr] = await Promise.all([
        session.startCoordinates
          ? resolveOptionalAddress(
              session.startCoordinates.latitude,
              session.startCoordinates.longitude,
              true
            )
          : Promise.resolve(undefined),
        session.endCoordinates
          ? resolveOptionalAddress(
              session.endCoordinates.latitude,
              session.endCoordinates.longitude,
              true
            )
          : Promise.resolve(undefined),
      ]);
      const updated: TrackingSession = {
        ...session,
        startAddress: startAddr ?? session.startAddress,
        endAddress: endAddr ?? session.endAddress,
        lastUpdated: Date.now(),
      };
      await idbCache.saveTrackingSession(updated);
      setSession(updated);
      onSessionUpdated(updated);
      setStatusNotice(
        startAddr || endAddr
          ? 'Addresses resolved and saved locally.'
          : 'Reverse geocoding unavailable right now; GPS coordinates remain saved.'
      );
      window.setTimeout(() => setStatusNotice(null), 3500);
    } finally {
      setAddressBusy(false);
    }
  };

  const handleBackfillElevation = async () => {
    if (!session || points.length === 0 || elevBusy) return;
    setElevBusy(true);
    try {
      const res = await backfillPointsElevation(points, true);
      if (res.updatedCount > 0) {
        await idbCache.saveGpsPoints(res.points);
        const {gainM, lossM} = computeGainLossMeters(
          res.points.map((p) => p.altitude)
        );
        const lastAlt =
          [...res.points].reverse().find((p) => p.altitude !== null)?.altitude ??
          session.currentElevationM;
        const updated: TrackingSession = {
          ...session,
          elevationGainM: gainM,
          elevationLossM: lossM,
          currentElevationM: lastAlt,
          elevationSource: res.source !== 'unavailable' ? res.source : session.elevationSource,
          lastUpdated: Date.now(),
        };
        await idbCache.saveTrackingSession(updated);
        setPoints(res.points);
        setSession(updated);
        onSessionUpdated(updated);
      }
      setStatusNotice(res.notice);
      window.setTimeout(() => setStatusNotice(null), 4000);
    } finally {
      setElevBusy(false);
    }
  };

  const bumpSessionLastUpdated = async () => {
    if (!session) return;
    const updated: TrackingSession = {...session, lastUpdated: Date.now()};
    await idbCache.saveTrackingSession(updated).catch(() => {});
    setSession(updated);
    onSessionUpdated(updated);
  };

  const handleAddExternalMedia = async (files: FileList | null) => {
    if (!files || files.length === 0 || !session) return;
    const saved = await importExternalMediaFiles({
      files: Array.from(files),
      trackingId: session.id,
      fallbackLat: session.startCoordinates?.latitude ?? null,
      fallbackLng: session.startCoordinates?.longitude ?? null,
    });
    if (saved.length > 0) {
      setMediaList((prev) => [...prev, ...saved]);
      setSelectedVideoMediaIds((prev) => {
        const next = new Set(prev);
        for (const item of saved) next.add(item.id);
        return next;
      });
      await bumpSessionLastUpdated();
      setStatusNotice(`Added ${saved.length} photo/video file(s) to this trip.`);
      window.setTimeout(() => setStatusNotice(null), 3000);
    }
  };

  const handleDeleteMedia = async (mediaId: string) => {
    await idbCache.deleteMediaRecord(mediaId);
    setMediaList((prev) => prev.filter((m) => m.id !== mediaId));
    setSelectedVideoMediaIds((prev) => {
      const next = new Set(prev);
      next.delete(mediaId);
      return next;
    });
    await bumpSessionLastUpdated();
  };

  const handleClearTripVideos = async () => {
    const videos = mediaList.filter((m) => m.mediaType === 'video');
    if (videos.length === 0) return;
    const removedIds = new Set(videos.map((v) => v.id));
    for (const v of videos) {
      await idbCache.deleteMediaRecord(v.id);
    }
    setMediaList((prev) => prev.filter((m) => m.mediaType !== 'video'));
    setSelectedVideoMediaIds((prev) => {
      const next = new Set(prev);
      removedIds.forEach((id) => next.delete(id));
      return next;
    });
    await bumpSessionLastUpdated();
    setConfirmClearVideos(false);
    setStatusNotice(`Cleared ${videos.length} video clip(s) to free storage.`);
    window.setTimeout(() => setStatusNotice(null), 3500);
  };

  const handleExportZip = async (preferShare = false) => {
    if (!session) return;
    const res = await exportSessionsToZipArchive([session.id]);
    if (preferShare) {
      const outcome = await shareFileBlob(res.blob, res.fileName, session.title);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared'
          ? `Shared portable ZIP (${res.totalFiles} files).`
          : `Downloaded portable ZIP (${res.totalFiles} files with SHA-256 manifest).`
      );
      window.setTimeout(() => setStatusNotice(null), 3500);
      return;
    }
    triggerBlobDownload(res.blob, res.fileName);
    setStatusNotice(`Exported portable ZIP (${res.totalFiles} files with SHA-256 manifest).`);
    window.setTimeout(() => setStatusNotice(null), 3500);
  };

  const handleSendThisTrip = async () => {
    if (!session || sendingRelay) return;
    setSendingRelay(true);
    try {
      const res = await sendSessionsToTransferRelay([session.id]);
      setSendCodeResult(res.code);
      setStatusNotice(`Transfer code ready: ${res.code} (valid 30 min on your computer).`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Transfer upload failed.');
    } finally {
      setSendingRelay(false);
    }
  };

  const handleExportJson = async (preferShare = false) => {
    if (!session) return;
    const payload = JSON.stringify({session, points}, null, 2);
    const blob = new Blob([payload], {type: 'application/json'});
    if (preferShare) {
      const outcome = await shareFileBlob(blob, `${session.id}.json`, session.title);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared' ? 'Shared JSON raw data.' : 'Downloaded JSON raw data.'
      );
      window.setTimeout(() => setStatusNotice(null), 3500);
      return;
    }
    triggerBlobDownload(blob, `${session.id}.json`);
  };

  const handleExportGpxWithPrivacy = async (preferShare = false) => {
    if (!session) return;
    const zones = loadPrivacyZones();
    const {points: filteredPts, trimmedCount} = filterPointsByPrivacyZones(points, zones);
    if (points.length > 0 && filteredPts.length === 0) {
      setStatusNotice('All GPS points fall inside your enabled Privacy Zones. Adjust radii in Settings to export.');
      window.setTimeout(() => setStatusNotice(null), 5000);
      return;
    }
    if (preferShare) {
      const xml = buildTrackingGpxXml(session, filteredPts);
      const blob = new Blob([xml], {type: 'application/gpx+xml'});
      const outcome = await shareFileBlob(blob, `${session.id}.gpx`, session.title);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared'
          ? `Shared GPX${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
          : `Downloaded GPX${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
      );
      window.setTimeout(() => setStatusNotice(null), 4000);
      return;
    }
    downloadGpxForSession(session, filteredPts);
    if (trimmedCount > 0) {
      setStatusNotice(`Exported GPX with ${trimmedCount} start/end point(s) trimmed by Privacy Zones.`);
      window.setTimeout(() => setStatusNotice(null), 4000);
    }
  };

  const handleExportTcx = async (preferShare = false) => {
    if (!session) return;
    const zones = loadPrivacyZones();
    const {xml, trimmedCount} = buildTcxXml(session, points, zones);
    if (points.length > 0 && trimmedCount >= points.length) {
      setStatusNotice('All GPS points fall inside your enabled Privacy Zones. Adjust radii in Settings to export.');
      window.setTimeout(() => setStatusNotice(null), 5000);
      return;
    }
    if (preferShare) {
      const blob = new Blob([xml], {type: 'application/vnd.garmin.tcx+xml'});
      const outcome = await shareFileBlob(blob, `${session.id}.tcx`, session.title);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared'
          ? `Shared Strava-ready TCX${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
          : `Downloaded Strava-ready TCX${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
      );
      window.setTimeout(() => setStatusNotice(null), 4000);
      return;
    }
    downloadTextFile(`${session.id}.tcx`, xml, 'application/vnd.garmin.tcx+xml');
    setStatusNotice(
      trimmedCount > 0
        ? `Exported Strava-ready TCX (${trimmedCount} start/end point(s) trimmed by Privacy Zones).`
        : 'Exported Strava-ready TCX file.'
    );
    window.setTimeout(() => setStatusNotice(null), 4000);
  };

  const handleExportFit = async (preferShare = false) => {
    if (!session) return;
    const zones = loadPrivacyZones();
    const {points: filteredPts, trimmedCount} = filterPointsByPrivacyZones(points, zones);
    if (points.length > 0 && filteredPts.length === 0) {
      setStatusNotice('All GPS points fall inside your enabled Privacy Zones. Adjust radii in Settings to export.');
      window.setTimeout(() => setStatusNotice(null), 5000);
      return;
    }
    if (preferShare) {
      const bytes = encodeSessionToFitBytes(session, filteredPts);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], {type: 'application/octet-stream'});
      const outcome = await shareFileBlob(blob, `${session.id}.fit`, session.title);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared'
          ? `Shared binary .FIT file${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
          : `Downloaded binary .FIT file${trimmedCount > 0 ? ` (${trimmedCount} point(s) trimmed)` : ''}.`
      );
      window.setTimeout(() => setStatusNotice(null), 4000);
      return;
    }
    downloadFitForSession(session, filteredPts);
    setStatusNotice(
      trimmedCount > 0
        ? `Exported binary .FIT file (${trimmedCount} start/end point(s) trimmed by Privacy Zones).`
        : 'Exported Garmin/Wahoo/Strava-ready binary .FIT file.'
    );
    window.setTimeout(() => setStatusNotice(null), 4000);
  };

  const handleExportStoryCard = async (preferShare = false) => {
    if (!session || storyCardBusy) return;
    setStoryCardBusy(true);
    try {
      const extraMetrics = {
        avgPowerWatts: realPowerMetrics?.avgWatts ?? session.avgPowerWatts ?? null,
        avgCadenceRpm: realPowerMetrics?.avgCadenceRpm ?? session.avgCadenceRpm ?? null,
      };
      if (preferShare) {
        const blob = await exportTripStoryCardPng(session, points, speedUnit, extraMetrics);
        const safeName = (session.title || 'weekend_pulse')
          .replace(/[^a-z0-9_-]+/gi, '_')
          .toLowerCase();
        const outcome = await shareFileBlob(blob, `${safeName}_card.png`, session.title);
        if (outcome === 'cancelled') return;
        setStatusNotice(
          outcome === 'shared'
            ? 'Trip Story Card shared!'
            : 'Saved 1080×1350 Trip Story Card PNG to your device.'
        );
        window.setTimeout(() => setStatusNotice(null), 4000);
        return;
      }
      const outcome = await downloadTripStoryCardPng(session, points, speedUnit, extraMetrics);
      setStatusNotice(
        outcome === 'shared'
          ? 'Trip Story Card shared!'
          : 'Saved 1080×1350 Trip Story Card PNG to your device.'
      );
      window.setTimeout(() => setStatusNotice(null), 4000);
    } catch (err) {
      setStatusNotice(
        err instanceof Error ? err.message : 'Unable to generate Trip Story Card PNG.'
      );
    } finally {
      setStoryCardBusy(false);
    }
  };

  const handleExportSplitsCsv = async (preferShare = false) => {
    if (!session || splits.length === 0) return;
    const csv = buildSplitsCsv(session, splits, speedUnit);
    if (preferShare) {
      const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
      const outcome = await shareFileBlob(blob, `${session.id}-splits.csv`, `${session.title} Splits`);
      if (outcome === 'cancelled') return;
      setStatusNotice(
        outcome === 'shared'
          ? `Shared ${splits.length} split(s) CSV.`
          : `Downloaded ${splits.length} split(s) CSV.`
      );
      window.setTimeout(() => setStatusNotice(null), 3500);
      return;
    }
    downloadTextFile(`${session.id}-splits.csv`, csv, 'text/csv;charset=utf-8');
    setStatusNotice(`Exported ${splits.length} split(s) to CSV.`);
    window.setTimeout(() => setStatusNotice(null), 3500);
  };

  const handleGenerateVideo = async () => {
    if (!session || generatingVideo) return;
    const controller = new AbortController();
    videoAbortRef.current = controller;
    setGeneratingVideo(true);
    setVideoProgress(0);
    setVideoError(null);
    try {
      const result = await generateSessionMemoryVideo(
        session,
        points,
        videoMediaList,
        videoConfig,
        speedUnit,
        setVideoProgress,
        controller.signal
      );
      if (generatedVideoUrl) {
        URL.revokeObjectURL(generatedVideoUrl);
      }
      const nextUrl = URL.createObjectURL(result.blob);
      setGeneratedVideo(result);
      setGeneratedVideoUrl(nextUrl);
      try {
        await idbCache.saveVideo({
          eventId: session.id,
          blob: result.blob,
          mimeType: result.mimeType,
          createdAt: new Date().toISOString(),
          durationSec: result.durationSec,
          isMp4: result.isMp4,
        });
        setVideoSavedLocally(true);
        await bumpSessionLastUpdated();
      } catch {
        setVideoSavedLocally(false);
      }
      if (!ytDescEdited) {
        setYtDesc(buildDefaultDescriptionWithChapters(session, points, videoMediaList, videoConfig));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setVideoError('Video generation canceled.');
      } else {
        setVideoError(
          err instanceof Error ? err.message : 'Failed generating trip memory video.'
        );
      }
    } finally {
      videoAbortRef.current = null;
      setGeneratingVideo(false);
    }
  };

  const handleCancelVideo = () => {
    videoAbortRef.current?.abort();
  };

  const handleDeleteSavedVideo = async () => {
    if (!session) return;
    await idbCache.deleteVideo(session.id).catch(() => {});
    if (generatedVideoUrl) {
      URL.revokeObjectURL(generatedVideoUrl);
    }
    setGeneratedVideo(null);
    setGeneratedVideoUrl(null);
    setVideoSavedLocally(false);
    await bumpSessionLastUpdated();
  };

  const handleDownloadGeneratedVideo = () => {
    if (!generatedVideo || !generatedVideoUrl || !session) return;
    const ext = generatedVideo.isMp4 ? 'mp4' : 'webm';
    const a = document.createElement('a');
    a.href = generatedVideoUrl;
    a.download = `${session.id}-memory.${ext}`;
    a.click();
  };

  const handleShareGeneratedVideo = async () => {
    if (!generatedVideo || !session) return;
    const ext = generatedVideo.isMp4 ? 'mp4' : 'webm';
    const outcome = await shareFileBlob(
      generatedVideo.blob,
      `${session.id}-memory.${ext}`,
      session.title,
      `Trip recap video from Weekend Pulse`
    );
    if (outcome === 'downloaded') {
      setStatusNotice('Downloaded video (native share sheet unavailable in this browser).');
      window.setTimeout(() => setStatusNotice(null), 3500);
    }
  };

  const handleYouTubeSignIn = async () => {
    setYtError(null);
    setYtTokenExpired(false);
    try {
      const res = await signInForYouTube();
      setYtToken(res.accessToken);
      setYtUser({
        email: res.user.email,
        displayName: res.user.displayName,
      });
    } catch (err) {
      setYtError(err instanceof Error ? err.message : 'YouTube sign-in failed.');
    }
  };

  const handleCancelYouTubeUpload = () => {
    ytUploadAbortRef.current?.abort();
  };

  const handleYouTubeUpload = async () => {
    if (!session || !generatedVideo || !ytToken) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setYtError('You are offline. Reconnect to upload or download the video locally below.');
      return;
    }
    const controller = new AbortController();
    ytUploadAbortRef.current = controller;
    setYtUploading(true);
    setYtProgress(0);
    setYtError(null);
    setYtTokenExpired(false);
    setYtThumbWarning(null);
    try {
      const tags = ytTagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const uploaded = await uploadVideoToYouTube({
        accessToken: ytToken,
        videoBlob: generatedVideo.blob,
        title: ytTitle || session.title,
        description: ytDesc || session.title,
        privacyStatus: ytPrivacy,
        tags,
        thumbnailBlob: ytThumbFile,
        onProgress: setYtProgress,
        signal: controller.signal,
      });
      const updated: TrackingSession = {
        ...session,
        youtubeUrl: uploaded.youtubeUrl,
        youtubeVideoId: uploaded.videoId,
        youtubeTitle: uploaded.title,
        lastUpdated: Date.now(),
      };
      await idbCache.saveTrackingSession(updated);
      setSession(updated);
      setYtConfirmOpen(false);
      if (uploaded.thumbnailWarning) {
        setYtThumbWarning(uploaded.thumbnailWarning);
      }
      onSessionUpdated(updated);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setYtError('YouTube upload canceled.');
      } else if (err instanceof YouTubeAuthExpiredError) {
        setYtToken(null);
        setYtTokenExpired(true);
        setYtError(err.message);
      } else {
        setYtError(err instanceof Error ? err.message : 'YouTube upload failed.');
      }
    } finally {
      ytUploadAbortRef.current = null;
      setYtUploading(false);
    }
  };

  const handleSaveManualYouTubeUrl = async () => {
    if (!session) return;
    const trimmed = manualYtUrl.trim();
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      const valid =
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        (host === 'youtube.com' ||
          host === 'www.youtube.com' ||
          host === 'm.youtube.com' ||
          host === 'youtu.be');
      if (!valid) {
        setYtError('Enter a valid youtube.com or youtu.be link.');
        return;
      }
      const videoId =
        host === 'youtu.be'
          ? parsed.pathname.slice(1).split('/')[0] || undefined
          : parsed.searchParams.get('v') || undefined;
      const updated: TrackingSession = {
        ...session,
        youtubeUrl: trimmed,
        youtubeVideoId: videoId,
        youtubeTitle: ytTitle.trim() || session.title,
        lastUpdated: Date.now(),
      };
      await idbCache.saveTrackingSession(updated);
      setSession(updated);
      onSessionUpdated(updated);
      setYtError(null);
      setStatusNotice('YouTube link saved to this trip.');
      window.setTimeout(() => setStatusNotice(null), 3000);
    } catch {
      setYtError('Enter a valid youtube.com or youtu.be URL.');
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading trip...
      </div>
    );
  }

  if (!session) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-3">
        <p className="text-sm text-slate-600">Trip session could not be found.</p>
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold"
        >
          Back to Trips
        </button>
      </div>
    );
  }

  const hasElevSamples = elevationSamples.length >= 2;

  if (viewMode === 'showcase') {
    return (
      <TripShowcaseView
        session={session}
        points={points}
        mediaList={mediaList}
        mediaUrls={mediaUrls}
        speedUnit={speedUnit}
        generatedVideo={generatedVideo}
        generatedVideoUrl={generatedVideoUrl}
        onBackToStudio={(focus) => {
          setViewMode('studio');
          if (focus === 'video') {
            window.setTimeout(() => {
              videoStudioSectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
            }, 60);
          }
        }}
        onPrintPdf={() => void downloadTripSummaryPdf({session, points, mediaList, speedUnit})}
        onExportHtml={() =>
          downloadStandaloneShowcaseHtml({
            session,
            points,
            mediaList,
            speedUnit,
            youtubeEmbedId: extractYouTubeEmbedId(session),
          })
        }
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2"
        >
          <ArrowLeft className="w-4 h-4" />
          All Trips
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setViewMode('showcase')}
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <LayoutTemplate className="w-3.5 h-3.5 text-amber-600" />
            Showcase
          </button>
          <button
            type="button"
            onClick={() =>
              videoStudioSectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'})
            }
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-950 text-xs font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5"
          >
            <Film className="w-3.5 h-3.5 text-amber-600" />
            Video &amp; YouTube
          </button>
          {points.length >= 2 && (
            <button
              type="button"
              onClick={() => handleFollowCourse(false)}
              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-sky-300 bg-sky-50 text-sky-900 text-xs font-semibold hover:bg-sky-100 inline-flex items-center gap-1.5"
            >
              <Compass className="w-3.5 h-3.5 text-sky-600" />
              Follow Course
            </button>
          )}
          <button
            type="button"
            disabled={sendingRelay}
            onClick={() => void handleSendThisTrip()}
            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingRelay ? 'Sending...' : 'Send to Computer'}
          </button>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              Export
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>

            {exportMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-60 rounded-xl border border-slate-200 bg-white shadow-xl py-1.5 z-30 text-xs">
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportZip(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 flex items-center gap-2.5"
                  >
                    <PackageCheck className="w-4 h-4 text-amber-600 shrink-0" />
                    Export ZIP Archive
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportZip(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50"
                    aria-label="Share ZIP Archive"
                    title="Share ZIP Archive"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    disabled={storyCardBusy}
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportStoryCard(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 disabled:opacity-50 flex items-center gap-2.5"
                  >
                    <LayoutTemplate className="w-4 h-4 text-amber-500 shrink-0" />
                    {storyCardBusy ? 'Rendering Story Card...' : 'Story Card (PNG Poster)'}
                  </button>
                  <button
                    type="button"
                    disabled={storyCardBusy}
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportStoryCard(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50 disabled:opacity-50"
                    aria-label="Share Story Card"
                    title="Share Story Card"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void downloadTripSummaryPdf({session, points, mediaList, speedUnit});
                  }}
                  className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5"
                >
                  <FileText className="w-4 h-4 text-amber-600 shrink-0" />
                  PDF Summary Report
                </button>
                <div className="my-1 border-t border-slate-100" />
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportGpxWithPrivacy(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 flex items-center gap-2.5"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                    GPX (Privacy-Trimmed)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportGpxWithPrivacy(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50"
                    aria-label="Share GPX"
                    title="Share GPX"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportTcx(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 flex items-center gap-2.5"
                  >
                    <Activity className="w-4 h-4 text-orange-600 shrink-0" />
                    TCX (Strava / Garmin)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportTcx(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50"
                    aria-label="Share TCX"
                    title="Share TCX"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportFit(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 flex items-center gap-2.5"
                  >
                    <Download className="w-4 h-4 text-indigo-600 shrink-0" />
                    FIT (Binary Garmin / Wahoo)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportFit(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50"
                    aria-label="Share FIT"
                    title="Share FIT"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-center hover:bg-slate-50 pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportJson(false);
                    }}
                    className="flex-1 px-3.5 py-2.5 text-left font-semibold text-slate-800 flex items-center gap-2.5"
                  >
                    <FileJson className="w-4 h-4 text-sky-600 shrink-0" />
                    JSON Raw Data
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void handleExportJson(true);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50"
                    aria-label="Share JSON"
                    title="Share JSON"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                {points.length >= 2 && (
                  <>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        setCropStartPct(0);
                        setCropEndPct(100);
                        setShowCrop((v) => !v);
                      }}
                      className="w-full px-3.5 py-2.5 text-left font-semibold text-rose-700 hover:bg-rose-50 flex items-center gap-2.5"
                    >
                      <Scissors className="w-4 h-4 text-rose-600 shrink-0" />
                      {showCrop ? 'Close Route Cropper' : 'Crop Route Start / End'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {sendCodeResult && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
          <span>
            Enter code <strong className="font-mono text-base tracking-widest mx-1">{sendCodeResult}</strong> in{' '}
            <strong>Trips → Receive from Phone</strong> on your computer (valid 30 min).
          </span>
          <button
            type="button"
            onClick={() => setSendCodeResult(null)}
            className="font-semibold text-emerald-800 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900"
        >
          {statusNotice}
        </div>
      )}

      {milestones.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 flex flex-wrap items-center gap-2.5 text-xs">
          <span className="font-bold text-amber-950 inline-flex items-center gap-1.5 shrink-0">
            <Trophy className="w-4 h-4 text-amber-600" />
            New Personal Milestones:
          </span>
          {milestones.map((m) => (
            <span
              key={m.id}
              className={`px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1.5 ${
                m.tone === 'emerald'
                  ? 'bg-emerald-100/80 border-emerald-300 text-emerald-950'
                  : m.tone === 'sky'
                    ? 'bg-sky-100/80 border-sky-300 text-sky-950'
                    : 'bg-white border-amber-300 text-amber-950'
              }`}
            >
              <span>{m.label}</span>
              <span className="font-mono text-[11px] opacity-80">{m.detail}</span>
            </span>
          ))}
        </div>
      )}

      {showCrop && points.length >= 4 && cropPreview && (
        <section className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4 shadow-sm space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Scissors className="w-4 h-4 text-rose-600" />
                Crop Activity Route
              </h2>
              <p className="text-[11px] text-slate-600">
                Trim accidental car rides, warm-up, or cool-down points from the start or end. Permanently updates this trip&apos;s saved GPS track and totals.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleFollowCourse(true)}
                className="min-h-[34px] px-3 rounded-lg border border-sky-300 bg-white text-sky-900 font-semibold hover:bg-sky-50"
              >
                Follow in Reverse
              </button>
              <button
                type="button"
                onClick={handleDownloadReverseGpx}
                className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                Reverse GPX
              </button>
              <button
                type="button"
                onClick={handleDownloadTurnCueGpx}
                className="min-h-[34px] px-3 rounded-lg border border-emerald-300 bg-white text-emerald-900 font-semibold hover:bg-emerald-50 inline-flex items-center gap-1"
              >
                <Compass className="w-3.5 h-3.5" />
                Course w/ Turns GPX
              </button>
              <button
                type="button"
                onClick={() => setShowCrop(false)}
                className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div className="md:col-span-5 rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
              {(() => {
                let minLat = Infinity;
                let maxLat = -Infinity;
                let minLng = Infinity;
                let maxLng = -Infinity;
                for (const p of points) {
                  if (p.latitude < minLat) minLat = p.latitude;
                  if (p.latitude > maxLat) maxLat = p.latitude;
                  if (p.longitude < minLng) minLng = p.longitude;
                  if (p.longitude > maxLng) maxLng = p.longitude;
                }
                const latSpan = Math.max(0.001, maxLat - minLat);
                const lngSpan = Math.max(0.001, maxLng - minLng);
                const W = 320;
                const H = 120;
                const pad = 12;
                const toX = (lng: number) => pad + ((lng - minLng) / lngSpan) * (W - pad * 2);
                const toY = (lat: number) => H - pad - ((lat - minLat) / latSpan) * (H - pad * 2);
                const toPts = (arr: GpsPointRecord[]) =>
                  arr.map((p) => `${toX(p.longitude).toFixed(1)},${toY(p.latitude).toFixed(1)}`).join(' ');
                return (
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-28 block" role="img" aria-label="Crop route preview">
                    <polyline fill="none" stroke="#64748b" strokeWidth="2.5" strokeDasharray="4 4" points={toPts(points)} />
                    <polyline fill="none" stroke="#fb923c" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" points={toPts(cropPreview.kept)} />
                  </svg>
                );
              })()}
            </div>
            <div className="md:col-span-7 space-y-2.5">
              <label className="block space-y-1">
                <div className="flex justify-between font-semibold text-slate-700">
                  <span>Trim Start ({cropStartPct}%)</span>
                  <span className="font-mono">{new Date(cropPreview.kept[0].timestamp).toLocaleTimeString()}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={90}
                  value={cropStartPct}
                  onChange={(e) => setCropStartPct(Math.min(cropEndPct - 2, Number(e.target.value)))}
                  className="w-full accent-rose-600"
                />
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between font-semibold text-slate-700">
                  <span>Trim End ({cropEndPct}%)</span>
                  <span className="font-mono">{new Date(cropPreview.kept[cropPreview.kept.length - 1].timestamp).toLocaleTimeString()}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={cropEndPct}
                  onChange={(e) => setCropEndPct(Math.max(cropStartPct + 2, Number(e.target.value)))}
                  className="w-full accent-rose-600"
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="font-mono text-slate-800">
                  Kept: <strong>{formatDistance(cropPreview.distM, speedUnit)} {distanceUnitLabel(speedUnit)}</strong> ·{' '}
                  {formatElapsedClock(cropPreview.durationSec)} · +{formatElevation(cropPreview.gainM, speedUnit)} ·{' '}
                  {cropPreview.kept.length}/{points.length} pts
                </div>
                <button
                  type="button"
                  disabled={cropBusy || (cropStartPct === 0 && cropEndPct === 100)}
                  onClick={() => void handleApplyCrop()}
                  className="min-h-[36px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-45"
                >
                  {cropBusy ? 'Cropping…' : 'Apply Crop'}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Header & Rename Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex-1 min-w-[220px]">
            <p className="text-xs font-mono text-slate-500">
              {new Date(session.startTime).toLocaleString()} · {session.status}
              {session.maxDurationReached ? ' · 3h Ceiling Reached' : ''}
            </p>
            {editingTitle ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  maxLength={80}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 px-3 text-base font-bold text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveTitle()}
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" /> Save
                </button>
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-2.5">
                <h1 className="text-2xl font-bold text-slate-900">{session.title}</h1>
                <button
                  type="button"
                  onClick={() => setEditingTitle(true)}
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Rename trip"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Activity Type, Gear & Effort (Strava-style) */}
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs border-t border-slate-100 pt-3">
          <label className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-slate-500">Sport</span>
            <select
              value={activeActivityType}
              onChange={(e) =>
                void handleUpdateActivityMeta({activityType: e.target.value as ActivityType})
              }
              className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-semibold text-slate-800"
            >
              {ACTIVITY_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>

          {gearList.length > 0 && (
            <label className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-slate-500">Gear</span>
              <select
                value={session.gearId ?? ''}
                onChange={(e) =>
                  void handleUpdateActivityMeta({gearId: e.target.value || undefined})
                }
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-semibold text-slate-800"
              >
                <option value="">None</option>
                {gearList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="inline-flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-slate-500">Effort (RPE)</span>
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => {
                const selected = session.effortLevel === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() =>
                      void handleUpdateActivityMeta({
                        effortLevel: selected ? undefined : lvl,
                      })
                    }
                    className={`w-6 h-6 rounded text-[11px] font-bold transition-colors ${
                      selected
                        ? lvl >= 8
                          ? 'bg-rose-600 text-white'
                          : lvl >= 5
                            ? 'bg-amber-500 text-white'
                            : 'bg-emerald-600 text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    {lvl}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Wellness Check-In & Optional Blood Pressure (Work-Life Balance) */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11px]">
          <span className="font-bold uppercase tracking-wider text-slate-500">Wellness</span>
          {(
            [
              {key: 'stressReset', label: 'Stress Reset'},
              {key: 'joyScore', label: 'Joy'},
              {key: 'mondayReadiness', label: 'Mon Ready'},
            ] as const
          ).map(({key, label}) => {
            const current = session.wellness?.[key] ?? 0;
            return (
              <div key={key} className="inline-flex items-center gap-1">
                <span className="font-semibold text-slate-600">{label}</span>
                <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 gap-0.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        const base = session.wellness ?? {
                          stressReset: 3,
                          joyScore: 3,
                          mondayReadiness: 3,
                        };
                        void handleUpdateActivityMeta({
                          wellness: {...base, [key]: n},
                        });
                      }}
                      className={`w-5 h-5 rounded text-[10px] font-bold transition-colors ${
                        current === n
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">BP</span>
            <input
              type="number"
              min={60}
              max={250}
              placeholder="SYS"
              aria-label="Systolic blood pressure"
              defaultValue={session.systolicMmHg ?? ''}
              onBlur={(e) => {
                const v = Number(e.target.value);
                void handleUpdateActivityMeta({
                  systolicMmHg: Number.isFinite(v) && v >= 60 && v <= 250 ? Math.round(v) : undefined,
                });
              }}
              className="w-12 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-slate-900"
            />
            <span className="text-slate-400">/</span>
            <input
              type="number"
              min={30}
              max={160}
              placeholder="DIA"
              aria-label="Diastolic blood pressure"
              defaultValue={session.diastolicMmHg ?? ''}
              onBlur={(e) => {
                const v = Number(e.target.value);
                void handleUpdateActivityMeta({
                  diastolicMmHg: Number.isFinite(v) && v >= 30 && v <= 160 ? Math.round(v) : undefined,
                });
              }}
              className="w-12 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-slate-900"
            />
            <span className="text-slate-400">mmHg</span>
          </div>
        </div>

        {/* Summary Stats Grid */}
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">Distance</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatDistance(session.totalDistanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">Moving Time</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatElapsedClock(movingSec)}
            </div>
            {movingSec < session.totalDurationSec - 5 && (
              <div className="text-[10px] font-mono text-slate-500">
                Elapsed {formatElapsedClock(session.totalDurationSec)}
              </div>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">
              {activityMeta.isPaceSport ? 'Avg Pace' : 'Avg Speed'}
            </div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {activityMeta.isPaceSport
                ? formatSpeedAsPace(session.averageSpeedMps, speedUnit)
                : `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
            </div>
            <div className="text-[10px] font-mono text-slate-500">
              {activityMeta.isPaceSport
                ? `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`
                : formatSpeedAsPace(session.averageSpeedMps, speedUnit)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">Max Speed</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatSpeed(session.maximumSpeedMps, speedUnit)} {speedUnitLabel(speedUnit)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">Elev Gain</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {session.elevationSource === 'unavailable' && session.elevationGainM === 0
                ? 'Unavailable'
                : `+${formatElevation(session.elevationGainM, speedUnit)}`}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500">Elev Loss</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {session.elevationSource === 'unavailable' && session.elevationLossM === 0
                ? 'Unavailable'
                : `-${formatElevation(session.elevationLossM, speedUnit)}`}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500 flex items-center gap-1">
              <Flame className="w-3 h-3 text-orange-500" />
              Est. Cal
            </div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {caloriesEst > 0 ? `${caloriesEst}` : '—'}
            </div>
            <div className="text-[10px] text-slate-500">kcal est.</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] font-semibold uppercase text-slate-500 flex items-center gap-1">
              <Zap className="w-3 h-3 text-amber-500" />
              {cyclingPower ? 'Est. Power' : gapSpeedMps ? 'GAP Pace' : 'Effort'}
            </div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
              {cyclingPower
                ? `${cyclingPower.avgWatts} W`
                : gapSpeedMps
                  ? formatSpeedAsPace(gapSpeedMps, speedUnit).replace(/ \/(mi|km)$/, '')
                  : relativeEffort
                    ? `${relativeEffort.score}`
                    : '—'}
            </div>
            <div className="text-[10px] text-slate-500">
              {cyclingPower
                ? `Effort ${relativeEffort?.score ?? '—'} (${relativeEffort?.source.toUpperCase() ?? ''})`
                : gapSpeedMps
                  ? `Grade-adj · Eff ${relativeEffort?.score ?? '—'}`
                  : relativeEffort
                    ? `Rel. Effort (${relativeEffort.source.toUpperCase()})`
                    : 'Relative load'}
            </div>
          </div>
        </div>

        {(session.avgHeartRateBpm != null || realPowerMetrics != null) && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs font-mono">
            {session.avgHeartRateBpm != null && (
              <span className="text-rose-700">
                Heart Rate: {session.avgHeartRateBpm} bpm avg
                {session.maxHeartRateBpm != null ? ` · ${session.maxHeartRateBpm} bpm max` : ''}
              </span>
            )}
            {realPowerMetrics != null && (
              <span className="text-amber-800 font-semibold">
                Power Meter: {realPowerMetrics.avgWatts} W avg · {realPowerMetrics.normalizedPowerWatts} W NP ·{' '}
                {realPowerMetrics.maxWatts} W max
                {realPowerMetrics.intensityFactor != null ? ` · IF ${realPowerMetrics.intensityFactor}` : ''}
                {realPowerMetrics.tss != null ? ` · TSS ${realPowerMetrics.tss}` : ''}
                {realPowerMetrics.avgCadenceRpm != null ? ` · ${realPowerMetrics.avgCadenceRpm} rpm` : ''}
              </span>
            )}
          </div>
        )}

        {/* Authoritative Coordinates + Optional Reverse Geocoded Addresses */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs border-t border-slate-100 pt-3">
          <div className="flex items-start gap-2">
            <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-slate-800">Start:</span>{' '}
              <span className="font-mono text-slate-600">
                {session.startCoordinates
                  ? `${session.startCoordinates.latitude.toFixed(5)}, ${session.startCoordinates.longitude.toFixed(5)}`
                  : 'No start GPS fix'}
              </span>
              {session.startAddress && (
                <div className="text-slate-600 mt-0.5">{session.startAddress}</div>
              )}
            </div>
          </div>
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <MapPin className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold text-slate-800">End:</span>{' '}
                <span className="font-mono text-slate-600">
                  {session.endCoordinates
                    ? `${session.endCoordinates.latitude.toFixed(5)}, ${session.endCoordinates.longitude.toFixed(5)}`
                    : 'No end GPS fix'}
                </span>
                {session.endAddress && (
                  <div className="text-slate-600 mt-0.5">{session.endAddress}</div>
                )}
              </div>
            </div>
            {(session.startCoordinates || session.endCoordinates) && (
              <button
                type="button"
                disabled={addressBusy}
                onClick={() => void handleLookupAddresses()}
                className="shrink-0 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <Globe className="w-3 h-3" />
                {addressBusy ? 'Looking up...' : 'Lookup Addresses'}
              </button>
            )}
          </div>
        </div>

        {/* Trip Notes Editor */}
        <div className="mt-4 border-t border-slate-100 pt-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={`trip-notes-${session.id}`}
              className="text-xs font-semibold text-slate-800"
            >
              Trip Notes
            </label>
            <div className="flex items-center gap-2">
              {notesSavedNotice && (
                <span className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-1">
                  <Check className="w-3 h-3" /> Saved
                </span>
              )}
              <button
                type="button"
                disabled={notesSaving || notesDraft.trim() === (session.notes ?? '').trim()}
                onClick={() => void handleSaveNotes()}
                className="min-h-[32px] px-3 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 disabled:opacity-40 transition-colors"
              >
                {notesSaving ? 'Saving...' : 'Save Notes'}
              </button>
            </div>
          </div>
          <textarea
            id={`trip-notes-${session.id}`}
            rows={2}
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            maxLength={2000}
            placeholder="Trail conditions, highlights, weather, or gear notes (shown in Showcase & HTML/PDF exports)..."
            className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>
      </section>

      {/* Map + Elevation / Speed Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7">
          <OfflineTrailMap
            points={points}
            mediaList={mediaList}
            highlightCoord={highlightCoord}
            heightClassName="h-72 sm:h-80"
            speedUnit={speedUnit}
          />
        </div>
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {chartTab === 'elevation'
                  ? 'Elevation Profile'
                  : chartTab === 'speed'
                    ? 'Speed Profile'
                    : chartTab === 'hr'
                      ? 'Heart Rate Profile'
                      : chartTab === 'power'
                        ? 'Power Profile'
                        : 'Cadence Profile'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {chartTab === 'elevation'
                  ? `Source: ${session.elevationSource}`
                  : chartTab === 'speed'
                    ? `Avg ${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`
                    : chartTab === 'hr'
                      ? `${telemetrySeries.hr.length} samples · bpm`
                      : chartTab === 'power'
                        ? `${telemetrySeries.power.length} samples · Watts`
                        : `${telemetrySeries.cadence.length} samples · rpm`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setChartTab('elevation')}
                className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                  chartTab === 'elevation'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Elev
              </button>
              <button
                type="button"
                onClick={() => setChartTab('speed')}
                className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                  chartTab === 'speed'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Speed
              </button>
              {telemetrySeries.hr.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setChartTab('hr')}
                  className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                    chartTab === 'hr'
                      ? 'bg-white text-rose-700 shadow-sm'
                      : 'text-slate-600 hover:text-rose-700'
                  }`}
                >
                  HR
                </button>
              )}
              {telemetrySeries.power.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setChartTab('power')}
                  className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                    chartTab === 'power'
                      ? 'bg-white text-amber-700 shadow-sm'
                      : 'text-slate-600 hover:text-amber-700'
                  }`}
                >
                  Power
                </button>
              )}
              {telemetrySeries.cadence.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setChartTab('cadence')}
                  className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                    chartTab === 'cadence'
                      ? 'bg-white text-teal-700 shadow-sm'
                      : 'text-slate-600 hover:text-teal-700'
                  }`}
                >
                  Cad
                </button>
              )}
            </div>
          </div>

          {chartTab === 'elevation' ? (
            hasElevSamples ? (
              <div className="mt-3">
                <ElevationProfileChart
                  samples={elevationSamples}
                  speedUnit={speedUnit}
                  height={220}
                  onHoverSample={(sample) =>
                    setHighlightCoord(
                      sample?.lat !== undefined && sample?.lng !== undefined
                        ? {lat: sample.lat, lng: sample.lng}
                        : null
                    )
                  }
                />
              </div>
            ) : (
              <div className="my-auto py-8 text-center space-y-3">
                <p className="text-sm text-slate-500">
                  Elevation unavailable for this session
                </p>
                {points.length > 0 && (
                  <button
                    type="button"
                    disabled={elevBusy}
                    onClick={() => void handleBackfillElevation()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Mountain className="w-3.5 h-3.5 text-emerald-600" />
                    {elevBusy ? 'Fetching Elevation...' : 'Backfill Elevation'}
                  </button>
                )}
              </div>
            )
          ) : chartTab === 'speed' ? (
            <div className="mt-3">
              <SpeedProfileChart
                samples={speedSamples}
                speedUnit={speedUnit}
                height={220}
                onHoverSample={(sample) =>
                  setHighlightCoord(
                    sample ? {lat: sample.lat, lng: sample.lng} : null
                  )
                }
              />
            </div>
          ) : (
            <div className="mt-3">
              <TelemetryProfileChart
                samples={telemetrySeries[chartTab as TelemetryMetric]}
                metric={chartTab as TelemetryMetric}
                speedUnit={speedUnit}
                height={220}
                onHoverSample={(sample) =>
                  setHighlightCoord(
                    sample ? {lat: sample.lat, lng: sample.lng} : null
                  )
                }
              />
            </div>
          )}
        </div>
      </div>

      {/* Splits, Best Efforts & Training Zones (Strava-style Analytics) */}
      {(splits.length > 0 || bestEfforts.length > 0 || activeZones) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Zap className="w-4 h-4 text-orange-500" />
                Performance Analysis
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Per-{speedUnit === 'mph' ? 'mile' : 'km'} splits, best efforts, and effort zones calculated locally from GPS{hrZones ? ' & heart rate' : ''}.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {analyticsTab === 'splits' && splits.length > 0 && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleExportSplitsCsv(false)}
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    Splits CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportSplitsCsv(true)}
                    className="min-h-[34px] px-2 rounded-lg border border-sky-200 bg-sky-50 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 inline-flex items-center gap-1"
                    aria-label="Share splits CSV"
                    title="Share splits CSV"
                  >
                    <Share2 className="w-3 h-3" />
                  </button>
                </div>
              )}
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setAnalyticsTab('splits')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    analyticsTab === 'splits'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Splits ({splits.length})
                </button>
                {activeLapRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAnalyticsTab('laps')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                      analyticsTab === 'laps'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Laps ({activeLapRows.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAnalyticsTab('efforts')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    analyticsTab === 'efforts'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Best Efforts ({bestEfforts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAnalyticsTab('zones')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    analyticsTab === 'zones'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {resolvedZoneMode === 'hr'
                    ? 'HR Zones'
                    : resolvedZoneMode === 'power'
                      ? 'Power Zones'
                      : 'Speed Zones'}
                </button>
                <button
                  type="button"
                  onClick={() => setAnalyticsTab('climbs')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    analyticsTab === 'climbs'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Climbs ({detectedClimbs.length})
                </button>
                {powerCurve && (
                  <button
                    type="button"
                    onClick={() => setAnalyticsTab('power')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                      analyticsTab === 'power'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Power Curve
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAnalyticsTab('segments')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    analyticsTab === 'segments'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Segments
                </button>
              </div>
            </div>
          </div>

          {analyticsTab === 'splits' && (
            splits.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">Not enough GPS distance yet to calculate splits.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">{speedUnit === 'mph' ? 'Mi' : 'Km'}</th>
                      <th className="py-2 pr-3">{activityMeta.isPaceSport ? 'Pace' : 'Speed'}</th>
                      <th className="py-2 pr-3 w-1/3">Relative</th>
                      <th className="py-2 pr-3">Elev</th>
                      {splits.some((r) => r.avgHrBpm != null) && (
                        <th className="py-2 pr-3">HR</th>
                      )}
                      <th className="py-2 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-slate-800">
                    {(() => {
                      const maxSpd = Math.max(...splits.map((s) => s.speedMps), 0.1);
                      return splits.map((row) => {
                        const pct = Math.max(8, Math.min(100, Math.round((row.speedMps / maxSpd) * 100)));
                        return (
                          <tr
                            key={row.index}
                            className={row.isFastest ? 'bg-amber-50/70' : ''}
                          >
                            <td className="py-2 pr-3 font-semibold text-slate-900 whitespace-nowrap">
                              {row.isPartial ? `${row.index}*` : row.index}
                              {row.isFastest && (
                                <span
                                  title="Fastest split"
                                  className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-200/80 text-amber-950 font-sans text-[10px] font-bold"
                                >
                                  <Trophy className="w-2.5 h-2.5" />
                                  Fast
                                </span>
                              )}
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap">
                              {activityMeta.isPaceSport
                                ? formatPace(row.secPerUnit, speedUnit)
                                : `${formatSpeed(row.speedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                            </td>
                            <td className="py-2 pr-3">
                              <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    row.isFastest ? 'bg-orange-500' : 'bg-sky-500'
                                  }`}
                                  style={{width: `${pct}%`}}
                                />
                              </div>
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap text-slate-600">
                              {row.elevDeltaM >= 0 ? '+' : ''}
                              {formatElevation(Math.abs(row.elevDeltaM), speedUnit).replace(/^/, row.elevDeltaM < 0 ? '-' : '')}
                            </td>
                            {splits.some((r) => r.avgHrBpm != null) && (
                              <td className="py-2 pr-3 whitespace-nowrap text-rose-700">
                                {row.avgHrBpm != null ? `${row.avgHrBpm}` : '—'}
                              </td>
                            )}
                            <td className="py-2 text-right whitespace-nowrap text-slate-600">
                              {formatCompactDuration(row.durationSec)}
                            </td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
                {splits.some((r) => r.isPartial) && (
                  <p className="mt-1.5 text-[10px] text-slate-400">
                    * Trailing partial {speedUnit === 'mph' ? 'mile' : 'kilometer'} split (excluded from fastest-split highlight when full splits exist).
                  </p>
                )}
              </div>
            )
          )}

          {analyticsTab === 'laps' && activeLapRows.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500">
                  {lapSourceMode === 'manual' && manualLaps.length > 0
                    ? 'Manual lap markers tapped during recording.'
                    : 'Auto-calculated equal distance laps (works on any saved or imported trip).'}
                </span>
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {([
                    {id: 'manual', label: manualLaps.length > 0 ? 'Manual' : 'Default'},
                    {id: '1k', label: '1 km'},
                    {id: '1mi', label: '1 mi'},
                    {id: '5k', label: '5 km'},
                    {id: '5mi', label: '5 mi'},
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLapSourceMode(opt.id)}
                      className={`px-2 py-0.5 rounded-md font-semibold ${
                        lapSourceMode === opt.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Lap</th>
                      <th className="py-2 pr-3">Dist</th>
                      <th className="py-2 pr-3">{activityMeta.isPaceSport ? 'Pace' : 'Speed'}</th>
                      <th className="py-2 pr-3">Elev</th>
                      {activeLapRows.some((l) => l.avgHrBpm != null) && <th className="py-2 pr-3">HR</th>}
                      {activeLapRows.some((l) => l.avgPowerWatts != null) && <th className="py-2 pr-3">Power</th>}
                      <th className="py-2 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-slate-800">
                    {activeLapRows.map((lap) => (
                      <tr key={`${lapSourceMode}-${lap.index}`}>
                        <td className="py-2 pr-3 font-semibold text-slate-900">{lap.label}</td>
                        <td className="py-2 pr-3">
                          {formatDistance(lap.distanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
                        </td>
                        <td className="py-2 pr-3">
                          {activityMeta.isPaceSport
                            ? formatPace(lap.secPerUnit, speedUnit)
                            : `${formatSpeed(lap.speedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                        </td>
                        <td className="py-2 pr-3 text-slate-600">
                          {lap.elevDeltaM >= 0 ? '+' : '-'}
                          {formatElevation(Math.abs(lap.elevDeltaM), speedUnit)}
                        </td>
                        {activeLapRows.some((l) => l.avgHrBpm != null) && (
                          <td className="py-2 pr-3 text-rose-700">{lap.avgHrBpm ?? '—'}</td>
                        )}
                        {activeLapRows.some((l) => l.avgPowerWatts != null) && (
                          <td className="py-2 pr-3 text-amber-800">{lap.avgPowerWatts ? `${lap.avgPowerWatts} W` : '—'}</td>
                        )}
                        <td className="py-2 text-right text-slate-600">{formatCompactDuration(lap.durationSec)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {analyticsTab === 'efforts' && (
            bestEfforts.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                Complete at least 1 km in a single trip to unlock best-effort estimates.
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {bestEfforts.map((eff) => (
                  <div
                    key={eff.label}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1"
                  >
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                      <Timer className="w-3 h-3 text-orange-500" />
                      Best {eff.label}
                    </div>
                    <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                      {formatCompactDuration(eff.durationSec)}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600">
                      {activityMeta.isPaceSport
                        ? formatPace(eff.secPerUnit, speedUnit)
                        : `${formatSpeed(eff.speedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {analyticsTab === 'zones' && (
            !activeZones ? (
              <p className="text-xs text-slate-500 py-3">
                Record heart rate, power (Bluetooth sensor or .FIT), or moving GPS speed samples to see time-in-zone.
              </p>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-500">
                    {resolvedZoneMode === 'hr'
                      ? `Heart rate zones based on Max HR ${goals.maxHeartRateBpm} bpm (editable in Trips → Training Insights).`
                      : resolvedZoneMode === 'power'
                        ? `Coggan Power Zones (Z1–Z7) based on ${powerZones?.ftpUsed ?? 200} W ${powerZones?.isMeasured ? 'measured (BLE/.FIT)' : 'estimated FTP'}.`
                        : 'Estimated effort zones derived from moving GPS speed relative to peak trip speed.'}
                  </p>
                  {([hrZones, powerZones, speedZones].filter(Boolean).length >= 2) && (
                    <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                      {hrZones && (
                        <button
                          type="button"
                          onClick={() => setZoneViewMode('hr')}
                          className={`px-2 py-0.5 rounded-md font-semibold ${
                            resolvedZoneMode === 'hr'
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-500 hover:text-slate-900'
                          }`}
                        >
                          HR
                        </button>
                      )}
                      {powerZones && (
                        <button
                          type="button"
                          onClick={() => setZoneViewMode('power')}
                          className={`px-2 py-0.5 rounded-md font-semibold ${
                            resolvedZoneMode === 'power'
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-500 hover:text-slate-900'
                          }`}
                        >
                          Power
                        </button>
                      )}
                      {speedZones && (
                        <button
                          type="button"
                          onClick={() => setZoneViewMode('speed')}
                          className={`px-2 py-0.5 rounded-md font-semibold ${
                            resolvedZoneMode === 'speed'
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-500 hover:text-slate-900'
                          }`}
                        >
                          Speed
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {activeZones.map((z) => (
                  <div key={z.zone} className="grid grid-cols-12 items-center gap-2 text-xs">
                    <div className="col-span-3 sm:col-span-2 font-semibold text-slate-800">
                      <span className="font-mono">{z.zone}</span>{' '}
                      <span className="text-slate-500 font-normal hidden sm:inline">{z.label}</span>
                    </div>
                    <div className="col-span-6 sm:col-span-7 h-3 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${z.colorClass}`}
                        style={{width: `${z.percent}%`}}
                      />
                    </div>
                    <div className="col-span-3 text-right font-mono tabular-nums text-slate-700">
                      {z.percent}% · {formatCompactDuration(z.seconds)}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
          {analyticsTab === 'climbs' && (
            detectedClimbs.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                No sustained climbs detected on this trip (minimum 250 m length, 18 m gain, and 2.8% average grade).
              </p>
            ) : (
              <div className="space-y-2">
                {detectedClimbs.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded font-bold text-[10px] uppercase ${
                          c.category === 'HC' || c.category === 'Cat 1'
                            ? 'bg-rose-600 text-white'
                            : c.category === 'Cat 2' || c.category === 'Cat 3'
                              ? 'bg-orange-500 text-white'
                              : c.category === 'Cat 4'
                                ? 'bg-amber-400 text-amber-950'
                                : 'bg-slate-200 text-slate-800'
                        }`}
                      >
                        {c.category}
                      </span>
                      <span className="font-mono font-bold text-slate-900">
                        +{formatElevation(c.elevGainM, speedUnit)} in {formatDistance(c.distanceM, speedUnit)}{' '}
                        {distanceUnitLabel(speedUnit)}
                      </span>
                      <span className="font-mono text-slate-600">
                        Avg {c.avgGradePct}% · Max {c.maxGradePct}% · VAM {c.vamMph} m/h · {formatCompactDuration(c.durationSec)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleSaveSegment(
                          `${session.title} Climb (${c.category})`,
                          c.startIdx,
                          c.endIdx
                        )
                      }
                      className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      Save as Segment
                    </button>
                  </div>
                ))}
              </div>
            )
          )}

          {analyticsTab === 'power' && powerCurve && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span>
                  {isRealPowerCurve
                    ? 'Peak power measured directly from your power meter (.FIT).'
                    : `Physics-estimated peak power (${totalMassKg} kg rider + bike; edit in Trips → Training Log → Edit goals & max HR).`}
                </span>
                {powerCurve.estFtpWatts && (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-950 font-mono font-bold">
                    {isRealPowerCurve ? 'FTP' : 'Est. FTP'} ~{powerCurve.estFtpWatts} W
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {(() => {
                  const maxW = Math.max(...powerCurve.curve.map((p) => p.watts), 1);
                  return powerCurve.curve.map((pt) => (
                    <div
                      key={pt.label}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5"
                    >
                      <div className="text-[11px] font-bold uppercase text-slate-500">
                        Peak {pt.label}
                      </div>
                      <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                        {pt.watts} <span className="text-xs font-sans text-slate-500">W</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-amber-500"
                          style={{width: `${Math.max(12, Math.round((pt.watts / maxW) * 100))}%`}}
                        />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </div>
          )}

          {analyticsTab === 'segments' && (
            <div className="space-y-3 text-xs">
              <p className="text-slate-600">
                Create a private <strong>Personal Segment</strong> from any part of this route. Weekend Pulse automatically matches every saved trip that crosses the start→finish corridor and ranks your PRs locally.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <input
                  type="text"
                  maxLength={60}
                  value={segName}
                  onChange={(e) => setSegName(e.target.value)}
                  placeholder="Segment name (e.g., Park Hill Sprint)"
                  className="sm:col-span-5 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
                />
                <label className="sm:col-span-2 flex flex-col justify-center text-[10px] text-slate-600 font-semibold">
                  <span>Start {segStartPct}%</span>
                  <input
                    type="range"
                    min={0}
                    max={90}
                    value={segStartPct}
                    onChange={(e) => setSegStartPct(Math.min(segEndPct - 5, Number(e.target.value)))}
                  />
                </label>
                <label className="sm:col-span-2 flex flex-col justify-center text-[10px] text-slate-600 font-semibold">
                  <span>End {segEndPct}%</span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={segEndPct}
                    onChange={(e) => setSegEndPct(Math.max(segStartPct + 5, Number(e.target.value)))}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => handleSaveSegment()}
                  className="sm:col-span-3 min-h-[36px] px-3 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800"
                >
                  Save Segment
                </button>
              </div>
              {savedSegments.length > 0 && (
                <div className="text-[11px] text-slate-500">
                  {savedSegments.length} personal segment{savedSegments.length === 1 ? '' : 's'} saved. Open <strong>Trips → Training Log → Segments</strong> to compare all efforts and PR deltas.
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Matched Trips (Strava-style repeat route comparison) */}
      {matchedTrips.length >= 2 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Trophy className="w-4 h-4 text-amber-500" />
              Matched Activities ({matchedTrips.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Same sport, similar start location and distance across your saved trips.
            </p>
          </div>
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden text-xs">
            {matchedTrips.slice(0, 8).map((m) => {
              const isCurrent = m.session.id === session.id;
              const isComparing = compareTripId === m.session.id;
              return (
                <div
                  key={m.session.id}
                  className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                    isCurrent ? 'bg-amber-50/70' : isComparing ? 'bg-sky-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!onSelectSession || isCurrent}
                    onClick={() => onSelectSession?.(m.session.id)}
                    className="flex items-center gap-2 min-w-0 text-left flex-1"
                  >
                    <span
                      className={`font-mono font-bold w-6 shrink-0 ${
                        m.isPr ? 'text-amber-600' : 'text-slate-500'
                      }`}
                    >
                      {m.isPr ? 'PR' : `#${m.rank}`}
                    </span>
                    <span className="font-semibold text-slate-900 truncate">
                      {m.session.title}
                      {isCurrent ? ' (this trip)' : ''}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 shrink-0">
                      {new Date(m.session.startTime).toLocaleDateString()}
                    </span>
                  </button>
                  <div className="flex items-center gap-2.5 font-mono tabular-nums shrink-0">
                    <span className="text-slate-500">
                      {formatDistance(m.session.totalDistanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
                    </span>
                    <span className="font-bold text-slate-900">
                      {formatCompactDuration(m.session.totalDurationSec)}
                    </span>
                    {!m.isPr && (
                      <span className="text-[10px] text-rose-600">
                        +{formatCompactDuration(m.deltaFromPrSec)}
                      </span>
                    )}
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => setCompareTripId(isComparing ? null : m.session.id)}
                        className={`font-sans text-[11px] font-semibold px-2 py-0.5 rounded border ${
                          isComparing
                            ? 'bg-sky-600 text-white border-sky-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {isComparing ? 'Hide' : 'Compare'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {(() => {
            const other = compareTripId
              ? matchedTrips.find((m) => m.session.id === compareTripId)?.session
              : null;
            if (!other) return null;
            const curMoving = session.movingDurationSec ?? session.totalDurationSec;
            const othMoving = other.movingDurationSec ?? other.totalDurationSec;
            const curEffort = relativeEffort?.score ?? null;
            const othEffort = computeRelativeEffort(other, [], goals.maxHeartRateBpm)?.score ?? null;
            const rows: Array<{label: string; cur: string; oth: string; delta: string; better?: boolean}> = [
              {
                label: 'Distance',
                cur: `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
                oth: `${formatDistance(other.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
                delta: `${session.totalDistanceM >= other.totalDistanceM ? '+' : '-'}${formatDistance(Math.abs(session.totalDistanceM - other.totalDistanceM), speedUnit)} ${distanceUnitLabel(speedUnit)}`,
              },
              {
                label: 'Moving Time',
                cur: formatCompactDuration(curMoving),
                oth: formatCompactDuration(othMoving),
                delta: `${curMoving <= othMoving ? '-' : '+'}${formatCompactDuration(Math.abs(curMoving - othMoving))}`,
                better: curMoving < othMoving,
              },
              {
                label: activityMeta.isPaceSport ? 'Avg Pace' : 'Avg Speed',
                cur: activityMeta.isPaceSport
                  ? formatSpeedAsPace(session.averageSpeedMps, speedUnit)
                  : `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
                oth: activityMeta.isPaceSport
                  ? formatSpeedAsPace(other.averageSpeedMps, speedUnit)
                  : `${formatSpeed(other.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
                delta: `${session.averageSpeedMps >= other.averageSpeedMps ? '+' : '-'}${formatSpeed(Math.abs(session.averageSpeedMps - other.averageSpeedMps), speedUnit)} ${speedUnitLabel(speedUnit)}`,
                better: session.averageSpeedMps > other.averageSpeedMps,
              },
              {
                label: 'Elev Gain',
                cur: `+${formatElevation(session.elevationGainM, speedUnit)}`,
                oth: `+${formatElevation(other.elevationGainM, speedUnit)}`,
                delta: `${session.elevationGainM >= other.elevationGainM ? '+' : '-'}${formatElevation(Math.abs(session.elevationGainM - other.elevationGainM), speedUnit)}`,
              },
              ...(session.avgHeartRateBpm || other.avgHeartRateBpm
                ? [{
                    label: 'Avg HR',
                    cur: session.avgHeartRateBpm ? `${session.avgHeartRateBpm} bpm` : '—',
                    oth: other.avgHeartRateBpm ? `${other.avgHeartRateBpm} bpm` : '—',
                    delta: session.avgHeartRateBpm && other.avgHeartRateBpm
                      ? `${session.avgHeartRateBpm - other.avgHeartRateBpm >= 0 ? '+' : ''}${session.avgHeartRateBpm - other.avgHeartRateBpm} bpm`
                      : '—',
                  }]
                : []),
              ...(session.avgPowerWatts || other.avgPowerWatts
                ? [{
                    label: 'Avg Power',
                    cur: session.avgPowerWatts ? `${session.avgPowerWatts} W` : '—',
                    oth: other.avgPowerWatts ? `${other.avgPowerWatts} W` : '—',
                    delta: session.avgPowerWatts && other.avgPowerWatts
                      ? `${session.avgPowerWatts - other.avgPowerWatts >= 0 ? '+' : ''}${session.avgPowerWatts - other.avgPowerWatts} W`
                      : '—',
                  }]
                : []),
              ...(curEffort != null || othEffort != null
                ? [{
                    label: 'Rel. Effort',
                    cur: curEffort != null ? String(curEffort) : '—',
                    oth: othEffort != null ? String(othEffort) : '—',
                    delta: curEffort != null && othEffort != null
                      ? `${curEffort - othEffort >= 0 ? '+' : ''}${curEffort - othEffort}`
                      : '—',
                  }]
                : []),
            ];
            return (
              <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    Side-by-Side: This Trip vs. {other.title} ({new Date(other.startTime).toLocaleDateString()})
                  </span>
                  <button
                    type="button"
                    onClick={() => setCompareTripId(null)}
                    className="text-[11px] font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Close
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono tabular-nums">
                    <thead>
                      <tr className="text-[10px] uppercase text-slate-500 border-b border-sky-200/70">
                        <th className="py-1 font-sans">Metric</th>
                        <th className="py-1 text-right">This Trip</th>
                        <th className="py-1 text-right">Matched</th>
                        <th className="py-1 text-right">Delta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-sky-100">
                      {rows.map((r) => (
                        <tr key={r.label}>
                          <td className="py-1 font-sans font-semibold text-slate-700">{r.label}</td>
                          <td className="py-1 text-right text-slate-900 font-bold">{r.cur}</td>
                          <td className="py-1 text-right text-slate-600">{r.oth}</td>
                          <td className={`py-1 text-right font-semibold ${r.better === true ? 'text-emerald-700' : r.better === false ? 'text-rose-600' : 'text-slate-600'}`}>
                            {r.delta}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Session Photos & Videos */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-base font-bold text-slate-900">
            Trip Media ({mediaList.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {mediaList.some((m) => m.mediaType === 'video') && (
              confirmClearVideos ? (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => void handleClearTripVideos()}
                    className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white font-semibold"
                  >
                    Confirm Clear Videos
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearVideos(false)}
                    className="min-h-[36px] px-2.5 rounded-lg text-slate-600 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearVideos(true)}
                  className="min-h-[40px] px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100 inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Videos
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => addMediaInputRef.current?.click()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <FolderPlus className="w-4 h-4 text-amber-600" />
              Add Photos / Videos
            </button>
          </div>
          <input
            ref={addMediaInputRef}
            type="file"
            accept="image/*,video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleAddExternalMedia(e.target.files);
              e.currentTarget.value = '';
            }}
          />
        </div>

        {mediaList.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            No photos or videos attached yet. Capture live during tracking or add external media above.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {mediaList.map((m) => {
              const url = mediaUrls[m.id];
              return (
                <div
                  key={m.id}
                  className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50"
                >
                  {url &&
                    (m.mediaType === 'video' ? (
                      <video
                        src={url}
                        controls
                        playsInline
                        className="w-full h-44 object-cover bg-black"
                      />
                    ) : (
                      <img
                        src={url}
                        alt={m.caption || 'Trip photo'}
                        className="w-full h-44 object-cover bg-slate-200"
                      />
                    ))}
                  <div className="p-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 space-y-1">
                      <div className="font-semibold text-slate-900 truncate">
                        {m.mediaType === 'video' ? 'Video Clip' : 'Photo'}{' '}
                        {m.durationSec ? `(${m.durationSec}s)` : ''}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 truncate">
                        {new Date(m.timestamp).toLocaleTimeString()}
                        {m.latitude !== null && m.longitude !== null
                          ? ` · ${m.latitude.toFixed(4)}, ${m.longitude.toFixed(4)}`
                          : ''}
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={
                            videoMediaMode === 'all' ||
                            (videoMediaMode === 'photos' && m.mediaType === 'photo') ||
                            (videoMediaMode === 'selected' && selectedVideoMediaIds.has(m.id))
                          }
                          onChange={() => toggleMediaForVideo(m.id)}
                        />
                        <span>Include in video</span>
                      </label>
                    </div>
                    {confirmDeleteMediaId === m.id ? (
                      <div className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteMediaId(null);
                            void handleDeleteMedia(m.id);
                          }}
                          className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMediaId(null)}
                          className="px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMediaId(m.id)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                        aria-label="Remove media"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Customizable Video Memory Studio */}
      <section
        ref={videoStudioSectionRef}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4 scroll-mt-20"
      >
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Film className="w-5 h-5 text-amber-600" />
            Trip Video Studio
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Create an animated route and media recap video.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Aspect Ratio</span>
            <select
              value={videoConfig.aspectRatio}
              onChange={(e) =>
                setVideoConfig((c) => ({
                  ...c,
                  aspectRatio: e.target.value as VideoExportConfig['aspectRatio'],
                }))
              }
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="16:9">16:9 Landscape (YouTube / Desktop)</option>
              <option value="9:16">9:16 Portrait (Reels / Shorts)</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Speed Scale</span>
            <select
              value={speedPresetMode}
              onChange={(e) => {
                const mode = e.target.value as
                  | '10'
                  | '25'
                  | '50'
                  | '100'
                  | '200'
                  | '400'
                  | 'custom'
                  | 'fixed';
                setSpeedPresetMode(mode);
                if (mode === 'fixed') {
                  setVideoConfig((c) => ({...c, pacingMode: 'fixed'}));
                } else if (mode === 'custom') {
                  setVideoConfig((c) => ({...c, pacingMode: 'time-scale'}));
                } else {
                  setVideoConfig((c) => ({
                    ...c,
                    pacingMode: 'time-scale',
                    timeScale: Number(mode),
                  }));
                }
              }}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="10">10× Fast-Forward</option>
              <option value="25">25× Fast-Forward</option>
              <option value="50">50× Fast-Forward</option>
              <option value="100">100× Fast-Forward (Default)</option>
              <option value="200">200× Hyperlapse</option>
              <option value="400">400× Express</option>
              <option value="custom">Custom Scale (×)</option>
              <option value="fixed">Fixed Length</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Map Theme</span>
            <select
              value={videoConfig.mapStyle}
              onChange={(e) =>
                setVideoConfig((c) => ({
                  ...c,
                  mapStyle: e.target.value as VideoExportConfig['mapStyle'],
                }))
              }
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="dark-topo">Dark Topo Amber</option>
              <option value="midnight-slate">Midnight Slate Cyan</option>
              <option value="light-trail">Daylight Clean</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Route Line Color</span>
            <select
              value={videoConfig.routeColorMode ?? 'accent'}
              onChange={(e) =>
                setVideoConfig((c) => ({
                  ...c,
                  routeColorMode: e.target.value as NonNullable<VideoExportConfig['routeColorMode']>,
                }))
              }
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="accent">Theme Accent</option>
              <option value="speed">By Speed (Slow → Fast)</option>
              <option value="elevation">By Elevation (Low → Peak)</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Media Included</span>
            <select
              value={videoMediaMode}
              onChange={(e) =>
                setVideoMediaMode(e.target.value as 'all' | 'photos' | 'selected' | 'none')
              }
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="all">All Captured ({mediaList.length})</option>
              <option value="photos">
                Photos Only ({mediaList.filter((m) => m.mediaType === 'photo').length})
              </option>
              <option value="selected">
                Selected Checkboxes ({selectedVideoMediaIds.size})
              </option>
              <option value="none">Map &amp; Stats Only (0)</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Max File Size</span>
            <select
              value={videoConfig.maxFileSizeMb ?? 'auto'}
              onChange={(e) => {
                const raw = e.target.value;
                setVideoConfig((c) => ({
                  ...c,
                  maxFileSizeMb: raw === 'auto' ? null : Number(raw),
                }));
              }}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
            >
              <option value="auto">Auto (Best Quality)</option>
              <option value="10">10 MB (Compact)</option>
              <option value="25">25 MB (Balanced)</option>
              <option value="50">50 MB (High Quality)</option>
              <option value="100">100 MB (Max Detail)</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoConfig.showStatsOverlay}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, showStatsOverlay: e.target.checked}))
              }
            />
            Show Stats Overlay
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoConfig.showDateTitleOverlay}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, showDateTitleOverlay: e.target.checked}))
              }
            />
            Show Date &amp; Title
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoConfig.includeSoundtrack}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, includeSoundtrack: e.target.checked}))
              }
            />
            Include Audio Track
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoConfig.includeClipAudio ?? true}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, includeClipAudio: e.target.checked}))
              }
            />
            Blend Clip Audio
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <Music className="w-3.5 h-3.5 text-slate-500" />
            <span>Custom MP3:</span>
            <input
              type="file"
              accept="audio/mpeg,audio/mp3,audio/*"
              onChange={(e) =>
                setVideoConfig((c) => ({
                  ...c,
                  audioFile: e.target.files?.[0] ?? null,
                  includeSoundtrack: true,
                }))
              }
              className="text-[11px]"
            />
          </label>
          <label className="inline-flex items-center gap-1.5">
            <span>Outro hold:</span>
            <select
              value={videoConfig.photoHoldSec}
              onChange={(e) =>
                setVideoConfig((c) => ({
                  ...c,
                  photoHoldSec: Number(e.target.value) as VideoExportConfig['photoHoldSec'],
                }))
              }
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
            >
              <option value={2}>2s</option>
              <option value={3}>3s</option>
              <option value={4}>4s</option>
            </select>
          </label>
        </div>

        {(speedPresetMode === 'custom' || speedPresetMode === 'fixed') && (
          <div className="flex flex-wrap items-center gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
            {speedPresetMode === 'custom' ? (
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                <span>Custom Fast-Forward Scale:</span>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={videoConfig.timeScale}
                  onChange={(e) =>
                    setVideoConfig((c) => ({
                      ...c,
                      pacingMode: 'time-scale',
                      timeScale: Math.max(1, Math.min(2000, Number(e.target.value) || 1)),
                    }))
                  }
                  className="w-24 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
                />
                <span className="font-mono text-slate-500">× real time</span>
              </label>
            ) : (
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
                <span>Fixed Video Length:</span>
                <select
                  value={videoConfig.durationSec}
                  onChange={(e) =>
                    setVideoConfig((c) => ({
                      ...c,
                      pacingMode: 'fixed',
                      durationSec: Number(e.target.value) as VideoExportConfig['durationSec'],
                    }))
                  }
                  className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
                >
                  <option value={12}>12 seconds</option>
                  <option value={20}>20 seconds</option>
                  <option value={30}>30 seconds</option>
                  <option value={45}>45 seconds</option>
                </select>
              </label>
            )}
          </div>
        )}

        {(() => {
          const timing = computeVideoDurationSec(
            session.totalDurationSec,
            videoConfig,
            videoMediaList.length > 0
          );
          const videoClipCount = videoMediaList.filter((m) => m.mediaType === 'video').length;
          const hasAnyAudio =
            videoConfig.includeSoundtrack ||
            Boolean(videoConfig.audioFile) ||
            Boolean(videoConfig.includeClipAudio && videoClipCount > 0);
          const bitrate = computeTargetVideoBitrate(
            timing.totalDurationSec,
            videoConfig.maxFileSizeMb,
            hasAnyAudio
          );
          const mins = Math.floor(timing.totalDurationSec / 60);
          const secs = timing.totalDurationSec % 60;
          const outLenLabel = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
          return (
            <>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Trip <strong>{formatElapsedClock(session.totalDurationSec)}</strong> → Video{' '}
                  <strong>{outLenLabel}</strong> ({timing.routeDurationSec}s route at{' '}
                  <strong>{timing.effectiveScale}×</strong> + {timing.finaleSec}s outro) ·{' '}
                  <strong>
                    {videoMediaList.length} of {mediaList.length}
                  </strong>{' '}
                  media · Est. <strong>~{bitrate.estimatedMb} MB</strong> (
                  {(bitrate.videoBitsPerSecond / 1_000_000).toFixed(1)} Mbps)
                </span>
                {bitrate.constrainedByFloor && (
                  <span className="text-amber-700 font-medium">
                    Raise speed scale for a smaller file at good quality
                  </span>
                )}
                {!bitrate.constrainedByFloor && timing.clampedReason === 'min' && (
                  <span className="text-slate-500">Minimum 6s route floor applied</span>
                )}
                {!bitrate.constrainedByFloor && timing.clampedReason === 'max' && (
                  <span className="text-amber-700 font-medium">
                    Capped at 3m route length for browser encoding
                  </span>
                )}
              </div>

              {videoClipCount > 12 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
                  {videoClipCount} video clips selected. Rendering preloads them into browser memory, so consider switching to &ldquo;Photos Only&rdquo; or selecting highlights for faster mobile exports.
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={generatingVideo}
                  onClick={() => void handleGenerateVideo()}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center gap-2"
                >
                  <Film className="w-4 h-4" />
                  {generatingVideo
                    ? `Rendering Video (${videoProgress}% · ${outLenLabel})...`
                    : `GENERATE ${outLenLabel.toUpperCase()} VIDEO`}
                </button>

                {generatingVideo && (
                  <button
                    type="button"
                    onClick={handleCancelVideo}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl border border-rose-300 bg-rose-50 text-rose-800 text-sm font-semibold hover:bg-rose-100"
                  >
                    Cancel Render
                  </button>
                )}

                {generatedVideo && generatedVideoUrl && !generatingVideo && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleShareGeneratedVideo()}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl border border-sky-200 bg-sky-50 text-sky-900 text-sm font-semibold hover:bg-sky-100 inline-flex items-center gap-2"
                    >
                      <Share2 className="w-4 h-4 text-sky-600" />
                      Share
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadGeneratedVideo}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-semibold hover:bg-slate-50 inline-flex items-center gap-2"
                    >
                      <Download className="w-4 h-4 text-emerald-600" />
                      Download ({generatedVideo.isMp4 ? 'MP4' : 'WebM'})
                    </button>
                  </>
                )}
              </div>
            </>
          );
        })()}

        {videoError && (
          <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
            {videoError}
          </p>
        )}

        {generatedVideoUrl && generatedVideo && (
          <div className="space-y-2 pt-2">
            <video
              src={generatedVideoUrl}
              controls
              playsInline
              className="w-full max-h-[420px] rounded-xl bg-black"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500">
                Encoded format: {generatedVideo.mimeType} ·{' '}
                {(generatedVideo.blob.size / (1024 * 1024)).toFixed(2)} MB
                {videoSavedLocally ? ' · Saved offline in this browser' : ''}
                {!generatedVideo.isMp4
                  ? ' (MP4 MediaRecorder unavailable in this browser; WebM fallback produced automatically.)'
                  : ''}
              </p>
              {videoSavedLocally &&
                (confirmDeleteVideo ? (
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteVideo(false);
                        void handleDeleteSavedVideo();
                      }}
                      className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                    >
                      Confirm Remove Video
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteVideo(false)}
                      className="text-[11px] font-semibold text-slate-600 hover:underline"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteVideo(true)}
                    className="text-[11px] font-semibold text-rose-700 hover:underline inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Remove saved video
                  </button>
                ))}
            </div>
          </div>
        )}
      </section>

      {/* Optional YouTube Publishing Panel */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Youtube className="w-5 h-5 text-rose-600" />
              Publish to YouTube
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Generate a video above, then review before uploading.
            </p>
          </div>

          {isYouTubeAuthConfigured() && (
            <div>
              {ytToken && ytUser ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-700 font-medium">
                    Signed in: {ytUser.email || ytUser.displayName}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void signOutYouTube();
                      setYtToken(null);
                      setYtUser(null);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
                  >
                    Sign Out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleYouTubeSignIn()}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
                >
                  Connect Google / YouTube
                </button>
              )}
            </div>
          )}
        </div>

        {session.youtubeUrl && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <span>Published to YouTube:</span>
            <a
              href={session.youtubeUrl}
              target="_blank"
              rel="noreferrer"
              className="font-mono font-semibold text-emerald-800 underline"
            >
              {session.youtubeUrl}
            </a>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">YouTube Title</span>
            <input
              type="text"
              value={ytTitle}
              onChange={(e) => setYtTitle(e.target.value)}
              maxLength={100}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-slate-900"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Visibility</span>
            <select
              value={ytPrivacy}
              onChange={(e) =>
                setYtPrivacy(e.target.value as 'unlisted' | 'public' | 'private')
              }
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 bg-white text-slate-900"
            >
              <option value="unlisted">Unlisted (link only)</option>
              <option value="private">Private</option>
              <option value="public">Public</option>
            </select>
          </label>
          <div className="space-y-1 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-700">Description &amp; Chapters</span>
              <button
                type="button"
                onClick={() => {
                  setYtDesc(buildDefaultDescriptionWithChapters(session, points, videoMediaList, videoConfig));
                  setYtDescEdited(false);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 hover:underline"
              >
                <ListOrdered className="w-3.5 h-3.5" />
                Refresh Chapters
              </button>
            </div>
            <textarea
              rows={5}
              value={ytDesc}
              onChange={(e) => {
                setYtDesc(e.target.value);
                setYtDescEdited(true);
              }}
              className="w-full rounded-lg border border-slate-300 p-2.5 text-slate-900 font-mono text-[11px]"
            />
          </div>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Tags (comma-separated)</span>
            <input
              type="text"
              value={ytTagsText}
              onChange={(e) => setYtTagsText(e.target.value)}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-slate-900"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">
              Optional Thumbnail Image (auto-resized to max 2 MB)
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setYtThumbWarning(null);
                setYtThumbNote(null);
                if (!file) {
                  setYtThumbFile(null);
                  return;
                }
                if (file.size <= MAX_YOUTUBE_THUMBNAIL_BYTES && (file.type === 'image/jpeg' || file.type === 'image/png')) {
                  setYtThumbFile(file);
                  return;
                }
                void compressYouTubeThumbnail(file)
                  .then((prepared) => {
                    setYtThumbFile(prepared.blob);
                    const beforeMb = (prepared.originalBytes / (1024 * 1024)).toFixed(1);
                    const afterMb = (prepared.blob.size / (1024 * 1024)).toFixed(2);
                    if (prepared.blob.size <= MAX_YOUTUBE_THUMBNAIL_BYTES) {
                      setYtThumbNote(
                        `Auto-resized thumbnail (${beforeMb} MB → ${afterMb} MB JPEG) to fit YouTube's 2 MB limit.`
                      );
                    } else {
                      setYtThumbWarning(
                        `Selected thumbnail (${beforeMb} MB) could not be compressed under 2 MB and will be skipped.`
                      );
                    }
                  })
                  .catch(() => {
                    setYtThumbFile(file);
                    setYtThumbWarning(
                      `Could not auto-resize thumbnail (${(file.size / (1024 * 1024)).toFixed(1)} MB); it may be skipped if over 2 MB.`
                    );
                  });
              }}
              className="w-full text-[11px] pt-1.5"
            />
          </label>
        </div>

        {ytThumbNote && (
          <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
            {ytThumbNote}
          </p>
        )}

        {ytThumbWarning && (
          <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            {ytThumbWarning}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {isYouTubeAuthConfigured() ? (
            ytConfirmOpen ? (
              <div className="w-full rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs space-y-2.5">
                <div className="font-bold text-slate-900">
                  Confirm YouTube Upload
                </div>
                <p className="text-slate-700">
                  Title: <strong>{ytTitle || session.title}</strong> · Visibility:{' '}
                  <strong>{ytPrivacy}</strong> · Size:{' '}
                  <strong>
                    {generatedVideo
                      ? `${(generatedVideo.blob.size / (1024 * 1024)).toFixed(2)} MB`
                      : '—'}
                  </strong>
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={ytUploading}
                    onClick={() => void handleYouTubeUpload()}
                    className="min-h-[40px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {ytUploading
                      ? `Uploading (${ytProgress}%)...`
                      : 'Confirm & Publish Now'}
                  </button>
                  {ytUploading ? (
                    <button
                      type="button"
                      onClick={handleCancelYouTubeUpload}
                      className="min-h-[40px] px-3 py-2 rounded-lg border border-rose-300 bg-white text-rose-800 font-semibold hover:bg-rose-50"
                    >
                      Cancel Upload
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setYtConfirmOpen(false)}
                      className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!generatedVideo || !ytToken || ytUploading}
                onClick={() => setYtConfirmOpen(true)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2"
              >
                <Upload className="w-4 h-4" />
                {generatedVideo
                  ? 'Review & Publish to YouTube'
                  : 'Generate Video Above First'}
              </button>
            )
          ) : (
            <div className="w-full space-y-2.5">
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                Direct YouTube sign-in isn&apos;t configured on this host. Generate &amp; download the video above, upload to YouTube Studio, then save its link below:
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  value={manualYtUrl}
                  onChange={(e) => setManualYtUrl(e.target.value)}
                  placeholder="https://youtu.be/..."
                  className="flex-1 min-w-[200px] min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveManualYouTubeUrl()}
                  className="min-h-[40px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
                >
                  Save YouTube Link
                </button>
              </div>
            </div>
          )}
        </div>

        {ytError && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2">
            <span>{ytError}</span>
            {ytTokenExpired && isYouTubeAuthConfigured() && (
              <button
                type="button"
                onClick={() => void handleYouTubeSignIn()}
                className="px-3 py-1 rounded-md bg-slate-900 text-white font-semibold hover:bg-slate-800 whitespace-nowrap"
              >
                Reconnect Google
              </button>
            )}
          </div>
        )}
      </section>

      {/* Expandable GPS Points Inspector */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <button
          type="button"
          onClick={() => setShowGpsTable((v) => !v)}
          className="w-full flex items-center justify-between text-sm font-bold text-slate-900"
        >
          <span>GPS Points Data ({points.length} stored fixes)</span>
          {showGpsTable ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </button>

        {showGpsTable && (
          <div className="mt-3 overflow-x-auto max-h-72 border-t border-slate-100 pt-2">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-1.5 pr-3">#</th>
                  <th className="py-1.5 pr-3">Time</th>
                  <th className="py-1.5 pr-3">Coordinates</th>
                  <th className="py-1.5 pr-3">Acc</th>
                  <th className="py-1.5 pr-3">Elev</th>
                  <th className="py-1.5">Speed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-800">
                {points.slice(0, 250).map((pt, idx) => (
                  <tr key={pt.id}>
                    <td className="py-1 pr-3 text-slate-400">{idx + 1}</td>
                    <td className="py-1 pr-3">
                      {new Date(pt.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="py-1 pr-3">
                      {pt.latitude.toFixed(5)}, {pt.longitude.toFixed(5)}
                    </td>
                    <td className="py-1 pr-3">±{Math.round(pt.accuracy)}m</td>
                    <td className="py-1 pr-3">
                      {pt.altitude !== null ? formatElevation(pt.altitude, speedUnit) : '—'}
                    </td>
                    <td className="py-1">
                      {pt.speed !== null
                        ? `${formatSpeed(pt.speed, speedUnit)} ${speedUnitLabel(speedUnit)}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
