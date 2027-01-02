import {
  AlertTriangle,
  ArrowLeftRight,
  CheckSquare,
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileUp,
  Film,
  GitMerge,
  LayoutTemplate,
  MapPin,
  Package,
  Plus,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Trophy,
  Undo2,
  X,
  Youtube,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {shareFileBlob} from '../services/shareHelper';
import {
  exportSessionsToZipArchive,
  importFitFileToTrackingSession,
  importGpxFileToTrackingSession,
  importSessionsFromZipArchive,
  importTcxFileToTrackingSession,
  type SyncConflictRecord,
} from '../services/syncArchiveService';
import type {ParsedSyncLink} from '../services/syncCrypto';
import {
  computeMediaFingerprints,
  computePointsHash,
  computeRecapFingerprint,
  computeTripConflictDiffs,
  computeTripMetaHash,
  isTripSynced,
  loadSyncedTripTimestamps,
  recordDeletedTripTombstones,
  recordSyncHistoryEntry,
  removeSyncedTripIds,
  saveTripSyncSnapshots,
  type DeletedTripTombstone,
} from '../services/syncSettingsBundle';
import {generateTripUuid} from '../services/tripId';
import {
  getBackupReminderState,
  loadLastBackupInfo,
  type LastBackupInfo,
} from '../services/backupStatus';
import {
  ACTIVITY_TYPES,
  buildMergedSessionAndPoints,
  buildTripsCsv,
  computeAllTimeRecords,
  downloadTextFile,
  formatSpeedAsPace,
  getActivityMeta,
  inferActivityType,
  loadGearList,
} from '../services/stravaAnalytics';
import type {ActivityType, SpeedUnit, SyncJobRecord, TrackingSession} from '../types/tracking';
import {SyncDevicesModal, type SyncModalTab} from './SyncDevicesModal';
import {TrainingInsightsPanel} from './TrainingInsightsPanel';
import {TripSummaryView} from './TripSummaryView';

interface TripsScreenProps {
  speedUnit: SpeedUnit;
  selectedSessionId: string | null;
  onSelectSession: (id: string | null) => void;
  onStartNewTrip: () => void;
  onFollowCourse?: () => void;
  initialSyncLink?: ParsedSyncLink | null;
  onConsumeSyncLink?: () => void;
  initialTripFocus?: 'video' | 'showcase' | null;
  onConsumeTripFocus?: () => void;
  initialYouTubeClipId?: string | null;
  onConsumeYouTubeClip?: () => void;
}

export function TripsScreen({
  speedUnit,
  selectedSessionId,
  onSelectSession,
  onStartNewTrip,
  onFollowCourse,
  initialSyncLink = null,
  onConsumeSyncLink,
  initialTripFocus = null,
  onConsumeTripFocus,
  initialYouTubeClipId = null,
  onConsumeYouTubeClip,
}: TripsScreenProps) {
  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [syncJobs, setSyncJobs] = useState<SyncJobRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activityFilter, setActivityFilter] = useState<'all' | ActivityType>('all');
  const [dateFilter, setDateFilter] = useState<'all' | '7d' | '30d' | 'year'>('all');
  const [youtubeFilter, setYoutubeFilter] = useState<'all' | 'published' | 'unpublished'>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'distance' | 'duration' | 'elevation'>('newest');
  const [savedVideoIds, setSavedVideoIds] = useState<Set<string>>(new Set());
  const [publishedClipCounts, setPublishedClipCounts] = useState<Record<string, number>>({});
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [pendingDeleteBanner, setPendingDeleteBanner] = useState<{count: number; label: string} | null>(null);
  const pendingDeleteTripRef = useRef<TrackingSession[] | null>(null);
  const pendingDeleteTimerRef = useRef<number | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [zipConflicts, setZipConflicts] = useState<SyncConflictRecord[]>([]);
  const [zipPendingDeletions, setZipPendingDeletions] = useState<DeletedTripTombstone[]>([]);
  const [zipMissingBaseCount, setZipMissingBaseCount] = useState(0);
  const [zipConflictOverrides, setZipConflictOverrides] = useState<Record<string, 'local' | 'incoming'>>({});
  const [busyZip, setBusyZip] = useState(false);
  const [includeVideosInTransfer, setIncludeVideosInTransfer] = useState(true);
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualSport, setManualSport] = useState<ActivityType>('run');
  const [manualDate, setManualDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [manualDistance, setManualDistance] = useState('');
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualElev, setManualElev] = useState('');
  const [manualGearId, setManualGearId] = useState('');
  const [manualRpe, setManualRpe] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const gearList = useMemo(() => loadGearList(), [showManualForm]); // eslint-disable-line react-hooks/exhaustive-deps
  const [initialSectionFocus, setInitialSectionFocus] = useState<'video' | 'showcase' | null>(
    initialTripFocus
  );

  useEffect(() => {
    if (initialTripFocus) {
      setInitialSectionFocus(initialTripFocus);
      onConsumeTripFocus?.();
    }
  }, [initialTripFocus, onConsumeTripFocus]);

  // Unified End-to-End Encrypted Device Sync Modal State
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [syncModalTab, setSyncModalTab] = useState<SyncModalTab>('receive');
  const [ioMenuOpen, setIoMenuOpen] = useState(false);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [merging, setMerging] = useState(false);
  const [lastBackup, setLastBackup] = useState<LastBackupInfo | null>(() => loadLastBackupInfo());
  const [syncedTripMap, setSyncedTripMap] = useState<Record<string, number>>(() =>
    loadSyncedTripTimestamps()
  );
  const [storageWarningPct, setStorageWarningPct] = useState<number | null>(null);
  const ioMenuRef = useRef<HTMLDivElement | null>(null);

  const importZipRef = useRef<HTMLInputElement | null>(null);
  const importGpxRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onUpdated = () => setLastBackup(loadLastBackupInfo());
    const onSyncedUpdated = () => setSyncedTripMap(loadSyncedTripTimestamps());
    window.addEventListener('wp-backup-updated', onUpdated);
    window.addEventListener('wp-synced-trips-updated', onSyncedUpdated);
    return () => {
      window.removeEventListener('wp-backup-updated', onUpdated);
      window.removeEventListener('wp-synced-trips-updated', onSyncedUpdated);
    };
  }, []);

  useEffect(() => {
    if (!ioMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (ioMenuRef.current && !ioMenuRef.current.contains(e.target as Node)) {
        setIoMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIoMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, [ioMenuOpen]);

  useEffect(() => {
    if (checkedIds.size !== 2 && confirmMerge) setConfirmMerge(false);
  }, [checkedIds.size, confirmMerge]);

  const commitPendingDeleteTrip = useCallback(async () => {
    if (pendingDeleteTimerRef.current !== null) {
      window.clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const trips = pendingDeleteTripRef.current;
    pendingDeleteTripRef.current = null;
    setPendingDeleteBanner(null);
    if (!trips || trips.length === 0) return;
    await Promise.all(
      trips.map((t) => idbCache.deleteTrackingSessionCascade(t.id).catch(() => {}))
    );
    recordDeletedTripTombstones(trips.map((t) => ({id: t.id, title: t.title})));
    removeSyncedTripIds(trips.map((t) => t.id));
  }, []);

  useEffect(() => {
    void idbCache
      .getStorageQuota()
      .then((q) => {
        setStorageWarningPct(q.quotaBytes > 0 && q.percentUsed >= 80 ? Math.round(q.percentUsed) : null);
      })
      .catch(() => {});
  }, [sessions.length]);

  useEffect(() => {
    return () => {
      if (pendingDeleteTimerRef.current !== null) {
        window.clearTimeout(pendingDeleteTimerRef.current);
        pendingDeleteTimerRef.current = null;
      }
      const trips = pendingDeleteTripRef.current;
      pendingDeleteTripRef.current = null;
      if (trips && trips.length > 0) {
        for (const t of trips) {
          void idbCache.deleteTrackingSessionCascade(t.id).catch(() => {});
        }
        recordDeletedTripTombstones(trips.map((t) => ({id: t.id, title: t.title})));
        removeSyncedTripIds(trips.map((t) => t.id));
      }
    };
  }, []);

  const loadTrips = useCallback(async () => {
    setLoading(true);
    try {
      const [all, jobs, videoKeys, allMedia] = await Promise.all([
        idbCache.getAllTrackingSessions(),
        idbCache.getAllSyncJobs(),
        idbCache.getVideoKeys().catch(() => [] as string[]),
        idbCache.getAllMedia().catch(() => []),
      ]);
      const pendingIds = new Set((pendingDeleteTripRef.current ?? []).map((t) => t.id));
      setSessions(pendingIds.size > 0 ? all.filter((s) => !pendingIds.has(s.id)) : all);
      setSyncJobs(jobs);
      setSavedVideoIds(new Set(videoKeys));
      const clipCounts: Record<string, number> = {};
      for (const m of allMedia) {
        if (m.mediaType === 'video' && m.youtubeUrl) {
          clipCounts[m.trackingId] = (clipCounts[m.trackingId] ?? 0) + 1;
        }
      }
      setPublishedClipCounts(clipCounts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTrips();
  }, [loadTrips, selectedSessionId]);

  useEffect(() => {
    if (selectedSessionId || !searchQuery) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && searchQuery) {
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedSessionId, searchQuery]);

  useEffect(() => {
    if (!initialSyncLink) return;
    setSyncModalTab(initialSyncLink.kind === 'pair' ? 'send' : 'receive');
    setSyncModalOpen(true);
  }, [initialSyncLink]);

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExportZip = async (preferShare = false) => {
    const targetIds =
      checkedIds.size > 0
        ? Array.from(checkedIds)
        : sessions.map((s) => s.id);
    if (targetIds.length === 0) return;

    setBusyZip(true);
    setSyncError(null);
    try {
      const res = await exportSessionsToZipArchive(targetIds, {
        excludeVideos: !includeVideosInTransfer,
      });
      recordSyncHistoryEntry({
        direction: 'sent',
        tripCount: res.exportedIds.length,
        bytes: res.blob.size,
        settingsIncluded: true,
        status: 'verified',
      });
      if (preferShare) {
        const outcome = await shareFileBlob(
          res.blob,
          res.fileName,
          'Weekend Pulse Trip Backup',
          `${targetIds.length} trip(s), ${res.totalFiles} files`
        );
        if (outcome === 'cancelled') return;
        setSyncNotice(
          outcome === 'shared'
            ? `Shared ${res.fileName} (${targetIds.length} trip(s), SHA-256 verified).`
            : `Downloaded ${res.fileName} (${res.totalFiles} files, SHA-256 verified).`
        );
        window.setTimeout(() => setSyncNotice(null), 5000);
        return;
      }
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSyncNotice(
        `Exported ${targetIds.length} trip(s) into ${res.fileName} (${res.totalFiles} files, SHA-256 verified${
          includeVideosInTransfer ? '' : ', videos skipped'
        }).`
      );
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'ZIP export failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleImportZip = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusyZip(true);
    setSyncError(null);
    setZipConflicts([]);
    setZipPendingDeletions([]);
    setZipMissingBaseCount(0);
    setZipConflictOverrides({});
    try {
      const res = await importSessionsFromZipArchive(file);
      recordSyncHistoryEntry({
        direction: 'received',
        tripCount: res.importedSessions.length,
        deltaCount: res.deltaUpdatedCount,
        skippedCount: res.skippedCount,
        bytes: file.size,
        settingsIncluded: res.restoredSettings.length > 0,
        status: 'verified',
      });
      await loadTrips();
      if (res.conflicts.length > 0) setZipConflicts(res.conflicts);
      if (res.pendingDeletions.length > 0) setZipPendingDeletions(res.pendingDeletions);
      if (res.missingBaseTripIds.length > 0) setZipMissingBaseCount(res.missingBaseTripIds.length);
      const dupeLabel =
        res.updatedCount > 0 ? ` (${res.newCount} new, ${res.updatedCount} updated)` : '';
      const settingsLabel =
        res.restoredSettings.length > 0
          ? ` + settings (${res.restoredSettings.join(', ')})`
          : '';
      setSyncNotice(
        `Imported ${res.importedSessions.length} trip(s)${dupeLabel}, ${res.totalPoints} GPS points, and ${res.totalMedia} media file(s)${settingsLabel}.`
      );
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'ZIP import failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleResolveZipConflict = async (
    conflict: SyncConflictRecord,
    choice: 'local' | 'incoming'
  ) => {
    const chosen = choice === 'local' ? conflict.localSession : conflict.incomingSession;
    await idbCache.saveTrackingSession(chosen);
    const [points, mediaList, savedVideo] = await Promise.all([
      idbCache.getGpsPointsForSession(chosen.id).catch(() => []),
      idbCache.getMediaForSession(chosen.id).catch(() => []),
      idbCache.getVideo(chosen.id).catch(() => null),
    ]);
    const [metaHash, pointsHash] = await Promise.all([
      computeTripMetaHash(chosen),
      computePointsHash(points),
    ]);
    saveTripSyncSnapshots({
      [chosen.id]: {
        metaHash,
        pointsCount: points.length,
        pointsHash,
        mediaFingerprints: computeMediaFingerprints(mediaList),
        recapFingerprint: computeRecapFingerprint(savedVideo),
        syncedAt: Date.now(),
      },
    });
    setZipConflictOverrides((prev) => ({...prev, [conflict.sessionId]: choice}));
    await loadTrips();
    setSyncNotice(
      choice === 'local'
        ? `Kept this device’s version of "${conflict.title}".`
        : `Applied incoming version of "${conflict.title}".`
    );
  };

  const handleZipRemoteDeletion = async (
    tombstone: DeletedTripTombstone,
    action: 'delete' | 'keep'
  ) => {
    if (action === 'delete') {
      await idbCache.deleteTrackingSessionCascade(tombstone.id);
      removeSyncedTripIds([tombstone.id]);
      await loadTrips();
      setSyncNotice(`Deleted "${tombstone.title || tombstone.id}" from this device.`);
    } else {
      setSyncNotice(`Kept "${tombstone.title || tombstone.id}" on this device.`);
    }
    setZipPendingDeletions((prev) => prev.filter((t) => t.id !== tombstone.id));
  };

  const handleImportGpx = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusyZip(true);
    setSyncError(null);
    try {
      const lowerName = file.name.toLowerCase();
      const isFit = lowerName.endsWith('.fit');
      const isTcx = lowerName.endsWith('.tcx');
      const res = isFit
        ? await importFitFileToTrackingSession(file)
        : isTcx
          ? await importTcxFileToTrackingSession(file)
          : await importGpxFileToTrackingSession(file);
      await loadTrips();
      onSelectSession(res.session.id);
      setSyncNotice(
        `Imported "${res.session.title}" (${res.pointsCount} GPS points${isFit ? ' · FIT' : isTcx ? ' · TCX' : ''}).`
      );
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Track import failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleMergeSelected = async () => {
    const ids = Array.from(checkedIds);
    if (ids.length !== 2) return;
    setMerging(true);
    setSyncError(null);
    try {
      const [sA, sB, pA, pB, mA, mB] = await Promise.all([
        idbCache.getTrackingSession(ids[0]),
        idbCache.getTrackingSession(ids[1]),
        idbCache.getGpsPointsForSession(ids[0]),
        idbCache.getGpsPointsForSession(ids[1]),
        idbCache.getMediaForSession(ids[0]),
        idbCache.getMediaForSession(ids[1]),
      ]);
      if (!sA || !sB) throw new Error('Could not load both selected trips.');
      const {primarySession, secondarySessionId, mergedPoints} =
        buildMergedSessionAndPoints(sA, pA, sB, pB);
      const reassignedMedia = [...mA, ...mB].map((m) => ({
        ...m,
        trackingId: primarySession.id,
      }));
      await idbCache.mergeSessionsAtomic({
        primarySession,
        secondarySessionId,
        mergedPoints,
        reassignedMedia,
      });
      setCheckedIds(new Set());
      setConfirmMerge(false);
      await loadTrips();
      setSyncNotice(
        `Merged 2 trips into "${primarySession.title}" (${mergedPoints.length} GPS points, ${reassignedMedia.length} media file(s)).`
      );
      window.setTimeout(() => setSyncNotice(null), 6000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Failed to merge trips.');
    } finally {
      setMerging(false);
    }
  };



  const scheduleSoftDeleteTrips = (targets: TrackingSession[]) => {
    if (targets.length === 0) return;
    if (pendingDeleteTripRef.current && pendingDeleteTripRef.current.length > 0) {
      void commitPendingDeleteTrip();
    }
    const idSet = new Set(targets.map((t) => t.id));
    setSessions((prev) => prev.filter((s) => !idSet.has(s.id)));
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const id of idSet) next.delete(id);
      return next;
    });
    pendingDeleteTripRef.current = targets;
    const label =
      targets.length === 1
        ? `Deleted \u201c${targets[0].title}\u201d`
        : `Deleted ${targets.length} trips`;
    setPendingDeleteBanner({count: targets.length, label});
    pendingDeleteTimerRef.current = window.setTimeout(() => {
      void commitPendingDeleteTrip();
    }, 6000);
  };

  const handleDeleteTrip = (trip: TrackingSession) => {
    scheduleSoftDeleteTrips([trip]);
  };

  const handleBatchDeleteTrips = () => {
    const targets = sessions.filter((s) => checkedIds.has(s.id));
    if (targets.length === 0) return;
    scheduleSoftDeleteTrips(targets);
  };

  const handleUndoDeleteTrip = () => {
    if (pendingDeleteTimerRef.current !== null) {
      window.clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const trips = pendingDeleteTripRef.current;
    pendingDeleteTripRef.current = null;
    setPendingDeleteBanner(null);
    if (!trips || trips.length === 0) return;
    setSessions((prev) => {
      const existing = new Set(prev.map((s) => s.id));
      const restored = trips.filter((t) => !existing.has(t.id));
      return [...restored, ...prev];
    });
  };

  const allTimeRecords = useMemo(() => computeAllTimeRecords(sessions), [sessions]);

  const handleSaveManualActivity = async () => {
    const mins = Math.max(1, Number(manualMinutes) || 0);
    const distVal = Math.max(0, Number(manualDistance) || 0);
    const elevVal = Math.max(0, Number(manualElev) || 0);
    const distM = speedUnit === 'mph' ? distVal * 1609.344 : distVal * 1000;
    const elevM = speedUnit === 'mph' ? elevVal / 3.28084 : elevVal;
    const durationSec = Math.round(mins * 60);
    const parsedDate = Date.parse(`${manualDate}T09:00:00`);
    const startTime = Number.isFinite(parsedDate) ? parsedDate : Date.now();
    const id = generateTripUuid();
    const meta = getActivityMeta(manualSport);
    const rpe = Number(manualRpe);

    const session: TrackingSession = {
      id,
      title: manualTitle.trim() || `${meta.label} — ${new Date(startTime).toLocaleDateString()}`,
      activityType: manualSport,
      status: 'COMPLETED',
      startTime,
      endTime: startTime + durationSec * 1000,
      pausedTotalMs: 0,
      lastUpdated: Date.now(),
      totalDurationSec: durationSec,
      movingDurationSec: durationSec,
      totalDistanceM: Number(distM.toFixed(1)),
      averageSpeedMps: distM > 0 ? Number((distM / durationSec).toFixed(2)) : 0,
      maximumSpeedMps: distM > 0 ? Number(((distM / durationSec) * 1.15).toFixed(2)) : 0,
      elevationGainM: Number(elevM.toFixed(1)),
      elevationLossM: 0,
      currentElevationM: null,
      elevationSource: 'unavailable',
      startCoordinates: null,
      endCoordinates: null,
      ...(manualGearId ? {gearId: manualGearId} : {}),
      ...(Number.isFinite(rpe) && rpe >= 1 && rpe <= 10 ? {effortLevel: Math.round(rpe)} : {}),
      ...(manualNotes.trim() ? {notes: manualNotes.trim()} : {}),
      schemaVersion: 3,
    };

    await idbCache.saveTrackingSession(session);
    await loadTrips();
    setShowManualForm(false);
    setManualTitle('');
    setManualDistance('');
    setManualElev('');
    setManualNotes('');
    setManualRpe('');
    setSyncNotice(`Logged "${session.title}" (included in Goals, Training Load & CSV exports).`);
    window.setTimeout(() => setSyncNotice(null), 4000);
  };

  if (syncModalOpen) {
    return (
      <SyncDevicesModal
        open={syncModalOpen}
        initialTab={syncModalTab}
        incomingLink={initialSyncLink}
        onConsumeIncomingLink={onConsumeSyncLink}
        sessions={sessions}
        checkedIds={checkedIds}
        savedVideoIds={savedVideoIds}
        includeVideos={includeVideosInTransfer}
        onToggleIncludeVideos={setIncludeVideosInTransfer}
        onClose={() => setSyncModalOpen(false)}
        onImportSuccess={async () => {
          await loadTrips();
        }}
        onOpenSession={(tripId) => onSelectSession(tripId)}
        onNotice={(text) => {
          setSyncNotice(text);
          window.setTimeout(() => setSyncNotice(null), 8000);
        }}
        onVideosCleared={async (removedClips, removedRecaps) => {
          const remainingKeys = await idbCache.getVideoKeys().catch(() => [] as string[]);
          setSavedVideoIds(new Set(remainingKeys));
          const totalRemoved = removedClips + removedRecaps;
          setSyncNotice(
            totalRemoved > 0
              ? `Removed ${removedClips} clip(s) and ${removedRecaps} recap video(s) from this device.`
              : 'No video clips or recap videos found to clear for those trips.'
          );
          window.setTimeout(() => setSyncNotice(null), 4000);
        }}
      />
    );
  }

  if (selectedSessionId) {
    return (
      <TripSummaryView
        sessionId={selectedSessionId}
        speedUnit={speedUnit}
        initialFocus={initialSectionFocus}
        initialYouTubeClipId={initialYouTubeClipId}
        onConsumeYouTubeClip={onConsumeYouTubeClip}
        allSessions={sessions}
        onSelectSession={(id) => {
          setInitialSectionFocus(null);
          onSelectSession(id);
        }}
        onFollowCourse={() => {
          setInitialSectionFocus(null);
          if (onFollowCourse) onFollowCourse();
          else onStartNewTrip();
        }}
        onBack={() => {
          setInitialSectionFocus(null);
          onSelectSession(null);
        }}
        onSessionUpdated={(updated) => {
          setSessions((prev) =>
            prev.map((s) => (s.id === updated.id ? updated : s))
          );
        }}
      />
    );
  }

  const q = searchQuery.trim().toLowerCase();
  const dateCutoffMs = (() => {
    if (dateFilter === 'all') return null;
    const now = Date.now();
    if (dateFilter === '7d') return now - 7 * 24 * 60 * 60 * 1000;
    if (dateFilter === '30d') return now - 30 * 24 * 60 * 60 * 1000;
    return new Date(new Date().getFullYear(), 0, 1).getTime();
  })();
  const filtered = sessions
    .filter((s) => {
      if (dateCutoffMs !== null && s.startTime < dateCutoffMs) {
        return false;
      }
      if (activityFilter !== 'all' && inferActivityType(s) !== activityFilter) {
        return false;
      }
      const isPublishedYt = Boolean(s.youtubeUrl) || (publishedClipCounts[s.id] ?? 0) > 0;
      if (youtubeFilter === 'published' && !isPublishedYt) return false;
      if (youtubeFilter === 'unpublished' && isPublishedYt) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.notes ?? '').toLowerCase().includes(q) ||
        (s.startAddress ?? '').toLowerCase().includes(q) ||
        (s.endAddress ?? '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'distance') return b.totalDistanceM - a.totalDistanceM;
      if (sortBy === 'duration') return b.totalDurationSec - a.totalDurationSec;
      if (sortBy === 'elevation') return b.elevationGainM - a.elevationGainM;
      return b.startTime - a.startTime;
    });

  const handleExportTripsCsv = async (preferShare = false) => {
    if (filtered.length === 0) return;
    const csv = buildTripsCsv(filtered, speedUnit);
    if (preferShare) {
      const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
      const outcome = await shareFileBlob(
        blob,
        'weekend-pulse-trips.csv',
        'Weekend Pulse Trips CSV'
      );
      if (outcome === 'cancelled') return;
      setSyncNotice(
        outcome === 'shared'
          ? `Shared ${filtered.length} trip(s) CSV.`
          : `Exported ${filtered.length} trip(s) to CSV.`
      );
      window.setTimeout(() => setSyncNotice(null), 3500);
      return;
    }
    downloadTextFile('weekend-pulse-trips.csv', csv, 'text/csv;charset=utf-8');
    setSyncNotice(`Exported ${filtered.length} trip(s) to CSV.`);
    window.setTimeout(() => setSyncNotice(null), 3500);
  };

  const hasActiveFilter =
    dateFilter !== 'all' || activityFilter !== 'all' || youtubeFilter !== 'all' || Boolean(q);
  const totalsSource = hasActiveFilter ? filtered : sessions;
  const totals = totalsSource.reduce(
    (acc, s) => {
      acc.distanceM += s.totalDistanceM;
      acc.durationSec += s.totalDurationSec;
      acc.elevationM += s.elevationGainM;
      return acc;
    },
    {distanceM: 0, durationSec: 0, elevationM: 0}
  );

  return (
    <div className="space-y-4">
      {/* Top Phone -> Laptop Sync & Trips Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Trips &amp; Sync</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Sync phone to computer, review tracks, create video &amp; upload to YouTube.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {checkedIds.size === 2 &&
              (confirmMerge ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-2.5 py-1.5">
                  <button
                    type="button"
                    disabled={merging}
                    onClick={() => void handleMergeSelected()}
                    className="min-h-[30px] px-2.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {merging ? 'Merging...' : 'Confirm Merge'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmMerge(false)}
                    className="min-h-[30px] px-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-indigo-100"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmMerge(true)}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl border border-indigo-300 bg-indigo-50 text-indigo-900 text-xs font-semibold hover:bg-indigo-100 inline-flex items-center gap-1.5"
                >
                  <GitMerge className="w-3.5 h-3.5 text-indigo-600" />
                  Merge 2 Trips
                </button>
              ))}

            {checkedIds.size > 0 && (
              <button
                type="button"
                onClick={handleBatchDeleteTrips}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs font-semibold hover:bg-rose-100 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                Delete {checkedIds.size}
              </button>
            )}

            {checkedIds.size === 0 &&
              (() => {
                const unsyncedIds = sessions
                  .filter((t) => !isTripSynced(t, syncedTripMap))
                  .map((t) => t.id);
                if (unsyncedIds.length === 0 || unsyncedIds.length === sessions.length) {
                  return null;
                }
                return (
                  <button
                    type="button"
                    onClick={() => setCheckedIds(new Set(unsyncedIds))}
                    className="min-h-[42px] px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-xs font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5"
                  >
                    Select Unsynced ({unsyncedIds.length})
                  </button>
                );
              })()}

            <button
              type="button"
              disabled={busyZip}
              onClick={() => {
                setSyncModalTab(checkedIds.size > 0 ? 'send' : 'receive');
                setSyncModalOpen(true);
              }}
              className="min-h-[42px] px-3.5 py-2 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-45 inline-flex items-center gap-1.5"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              {checkedIds.size > 0
                ? `Sync ${checkedIds.size} Selected`
                : (() => {
                    const unsyncedCount = sessions.filter(
                      (t) => !isTripSynced(t, syncedTripMap)
                    ).length;
                    return unsyncedCount > 0 && sessions.length > 0
                      ? `Sync Devices (${unsyncedCount})`
                      : 'Sync Devices';
                  })()}
            </button>

            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-900 text-xs font-semibold hover:bg-emerald-100 inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-700" />
              Log Activity
            </button>

            <div ref={ioMenuRef} className="relative">
              <button
                type="button"
                disabled={busyZip}
                onClick={() => setIoMenuOpen((v) => !v)}
                className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-45 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                Files &amp; Backup
                <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              </button>

              {ioMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-60 rounded-xl border border-slate-200 bg-white shadow-xl py-1.5 z-30 text-xs">
                  <button
                    type="button"
                    disabled={sessions.length === 0}
                    onClick={() => {
                      setIoMenuOpen(false);
                      void handleExportZip(false);
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-2.5"
                  >
                    <Download className="w-4 h-4 text-slate-700 shrink-0" />
                    {checkedIds.size > 0 ? `Export ${checkedIds.size} as ZIP` : 'Export All as ZIP'}
                  </button>
                  <button
                    type="button"
                    disabled={sessions.length === 0}
                    onClick={() => {
                      setIoMenuOpen(false);
                      void handleExportZip(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-2.5"
                  >
                    <Share2 className="w-4 h-4 text-sky-600 shrink-0" />
                    {checkedIds.size > 0 ? `Share ${checkedIds.size} as ZIP` : 'Share Backup ZIP'}
                  </button>
                  <button
                    type="button"
                    disabled={filtered.length === 0}
                    onClick={() => {
                      setIoMenuOpen(false);
                      void handleExportTripsCsv(false);
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-2.5"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-orange-600 shrink-0" />
                    Export Trips CSV
                  </button>
                  <button
                    type="button"
                    disabled={filtered.length === 0}
                    onClick={() => {
                      setIoMenuOpen(false);
                      void handleExportTripsCsv(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-2.5"
                  >
                    <Share2 className="w-4 h-4 text-sky-600 shrink-0" />
                    Share Trips CSV
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    onClick={() => {
                      setIoMenuOpen(false);
                      importZipRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5"
                  >
                    <FileUp className="w-4 h-4 text-emerald-600 shrink-0" />
                    Import Backup ZIP
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIoMenuOpen(false);
                      importGpxRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2.5 text-left font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2.5"
                  >
                    <FileUp className="w-4 h-4 text-sky-600 shrink-0" />
                    Import GPX / TCX / FIT
                  </button>
                </div>
              )}
            </div>

            <input
              ref={importZipRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                void handleImportZip(e.target.files);
                e.currentTarget.value = '';
              }}
            />
            <input
              ref={importGpxRef}
              type="file"
              accept=".gpx,.tcx,.fit,application/gpx+xml,application/vnd.garmin.tcx+xml,application/octet-stream,application/xml,text/xml"
              className="hidden"
              onChange={(e) => {
                void handleImportGpx(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>

        {/* Backup Status / Reminder Strip */}
        {sessions.length > 0 && (() => {
          const backup = getBackupReminderState(lastBackup, sessions.length);
          return (
            <div
              className={`mt-3 rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
                backup.overdue
                  ? 'border-amber-200 bg-amber-50/80 text-amber-950'
                  : 'border-slate-200/80 bg-slate-50 text-slate-600'
              }`}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                {backup.overdue ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                )}
                {backup.label}
              </span>
              <button
                type="button"
                disabled={busyZip}
                onClick={() => void handleExportZip()}
                className={`min-h-[28px] px-2.5 rounded-lg font-semibold transition-colors disabled:opacity-50 ${
                  backup.overdue
                    ? 'bg-amber-600 text-white hover:bg-amber-700'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {backup.overdue ? 'Backup ZIP' : 'Export ZIP'}
              </button>
            </div>
          );
        })()}

        {storageWarningPct !== null && (
          <div
            role="alert"
            className="mt-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900"
          >
            <span className="font-medium">
              Browser storage is {storageWarningPct}% full — sync your trips and clear old videos to keep saving reliably.
            </span>
            <button
              type="button"
              onClick={() => {
                setSyncModalTab('send');
                setSyncModalOpen(true);
              }}
              className="min-h-[28px] px-2.5 rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-800 shrink-0"
            >
              Sync &amp; Free Space
            </button>
          </div>
        )}

        {/* Manual Activity Entry (Indoor / No-GPS Workouts) */}
        {showManualForm && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-slate-900">
                Log Manual Activity (Treadmill, Trainer, Gym, or Forgotten Trip)
              </div>
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="text-slate-500 hover:text-slate-900 font-semibold"
              >
                Close
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <input
                type="text"
                maxLength={80}
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Title (e.g., Treadmill Tempo)"
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
              />
              <select
                aria-label="Activity sport"
                value={manualSport}
                onChange={(e) => setManualSport(e.target.value as ActivityType)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
              >
                {ACTIVITY_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label="Activity date"
                value={manualDate}
                onChange={(e) => setManualDate(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
              />
              <input
                type="number"
                min={1}
                value={manualMinutes}
                onChange={(e) => setManualMinutes(e.target.value)}
                placeholder="Duration (min)"
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
              />
              <input
                type="number"
                min={0}
                step="0.01"
                value={manualDistance}
                onChange={(e) => setManualDistance(e.target.value)}
                placeholder={`Distance (${distanceUnitLabel(speedUnit)}, opt.)`}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
              />
              <input
                type="number"
                min={0}
                value={manualElev}
                onChange={(e) => setManualElev(e.target.value)}
                placeholder={`Elev gain (${speedUnit === 'mph' ? 'ft' : 'm'}, opt.)`}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
              />
              <input
                type="number"
                min={1}
                max={10}
                value={manualRpe}
                onChange={(e) => setManualRpe(e.target.value)}
                placeholder="Effort RPE 1–10 (opt.)"
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
              />
              {gearList.length > 0 && (
                <select
                  aria-label="Gear used"
                  value={manualGearId}
                  onChange={(e) => setManualGearId(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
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
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={240}
                value={manualNotes}
                onChange={(e) => setManualNotes(e.target.value)}
                placeholder="Optional workout notes..."
                className="flex-1 min-w-[200px] min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900"
              />
              <button
                type="button"
                onClick={() => void handleSaveManualActivity()}
                className="min-h-[38px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                Save Activity
              </button>
            </div>
          </div>
        )}



        {sessions.length > 0 && (
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-xl border border-slate-100 bg-slate-50 p-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {hasActiveFilter ? 'Shown Trips' : 'Trips'}
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                {totalsSource.length}
                {hasActiveFilter && (
                  <span className="text-xs font-normal text-slate-400"> / {sessions.length}</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Total Distance
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                {formatDistance(totals.distanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Total Time
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                {formatElapsedClock(totals.durationSec)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Total Elevation
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                +{formatElevation(totals.elevationM, speedUnit)}
              </div>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search title, notes, or address..."
              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-9 text-sm text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 absolute right-2.5 top-1/2 -translate-y-1/2"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {sessions.length > 0 && (
            <select
              aria-label="Sort trips"
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as 'newest' | 'distance' | 'duration' | 'elevation')
              }
              className="min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700"
            >
              <option value="newest">Sort: Newest</option>
              <option value="distance">Sort: Longest Distance</option>
              <option value="duration">Sort: Longest Duration</option>
              <option value="elevation">Sort: Most Elevation</option>
            </select>
          )}

          {sessions.length > 0 && (
            <label className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeVideosInTransfer}
                onChange={(e) => setIncludeVideosInTransfer(e.target.checked)}
              />
              Include videos in sync/ZIP
            </label>
          )}

          {filtered.length > 0 && (() => {
            const allFilteredChecked = filtered.every((s) => checkedIds.has(s.id));
            return (
              <button
                type="button"
                onClick={() => {
                  if (allFilteredChecked) {
                    setCheckedIds((prev) => {
                      const next = new Set(prev);
                      for (const s of filtered) next.delete(s.id);
                      return next;
                    });
                  } else {
                    setCheckedIds((prev) => {
                      const next = new Set(prev);
                      for (const s of filtered) next.add(s.id);
                      return next;
                    });
                  }
                }}
                className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                {allFilteredChecked ? 'Clear Selection' : `Select All${hasActiveFilter ? ` (${filtered.length})` : ''}`}
              </button>
            );
          })()}
        </div>

        {sessions.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActivityFilter('all')}
              className={`min-h-[30px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                activityFilter === 'all'
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              All ({sessions.length})
            </button>
            {ACTIVITY_TYPES.map((t) => {
              const count = sessions.filter((s) => inferActivityType(s) === t.id).length;
              if (count === 0 && activityFilter !== t.id) return null;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActivityFilter(t.id)}
                  className={`min-h-[30px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                    activityFilter === t.id
                      ? 'border-orange-500 bg-orange-500 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {t.shortLabel} ({count})
                </button>
              );
            })}
            <span className="mx-1 h-4 w-px bg-slate-200 hidden sm:inline-block" />
            {(
              [
                ['all', 'Any Time'],
                ['7d', '7 Days'],
                ['30d', '30 Days'],
                ['year', 'This Year'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDateFilter(key)}
                className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                  dateFilter === key
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-slate-200 hidden sm:inline-block" />
            {(
              [
                ['published', 'On YouTube'],
                ['unpublished', 'Not on YouTube'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setYoutubeFilter((prev) => (prev === key ? 'all' : key))}
                className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-semibold transition-colors inline-flex items-center gap-1 ${
                  youtubeFilter === key
                    ? 'border-rose-600 bg-rose-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Youtube className="w-3 h-3" />
                {label}
              </button>
            ))}
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActivityFilter('all');
                  setDateFilter('all');
                  setYoutubeFilter('all');
                }}
                className="min-h-[30px] px-2.5 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1"
              >
                <X className="w-3 h-3" />
                Clear filters
              </button>
            )}
          </div>
        )}
      </section>

      {sessions.length > 0 && (
        <TrainingInsightsPanel
          sessions={sessions}
          speedUnit={speedUnit}
          onSelectSession={(id) => {
            setInitialSectionFocus(null);
            onSelectSession(id);
          }}
          onFollowCourse={onFollowCourse}
        />
      )}

      {syncNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-950"
        >
          {syncNotice}
        </div>
      )}
      {syncError && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900"
        >
          {syncError}
        </div>
      )}
      {zipMissingBaseCount > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex items-start justify-between gap-2">
          <span className="inline-flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>{zipMissingBaseCount} delta update(s) needed a full copy:</strong> Export a
              full ZIP backup from the other device and import it to restore the complete trip(s).
            </span>
          </span>
          <button
            type="button"
            onClick={() => setZipMissingBaseCount(0)}
            className="text-amber-900 hover:bg-amber-100 rounded p-1 shrink-0"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {zipConflicts.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-amber-950 inline-flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ZIP import: {zipConflicts.length} trip(s) edited on both devices
            </span>
            <button
              type="button"
              onClick={() => setZipConflicts([])}
              className="text-[11px] font-semibold text-amber-900 hover:underline"
            >
              Done
            </button>
          </div>
          {zipConflicts.map((conflict) => {
            const activeChoice = zipConflictOverrides[conflict.sessionId] ?? conflict.kept;
            const diffs = computeTripConflictDiffs(conflict.localSession, conflict.incomingSession);
            return (
              <div
                key={conflict.sessionId}
                className="rounded-xl border border-amber-200 bg-white px-3 py-2.5 space-y-2"
              >
                <div className="font-semibold text-slate-900 truncate">{conflict.title}</div>
                {diffs.length > 0 && (
                  <div className="rounded-lg border border-slate-200 overflow-hidden">
                    <div className="grid grid-cols-[72px_1fr_1fr] gap-1.5 px-2 py-1 bg-slate-100 text-[10px] font-bold uppercase tracking-wide text-slate-600">
                      <span>Field</span>
                      <span>This Device</span>
                      <span>Incoming</span>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {diffs.map((d) => (
                        <div
                          key={d.label}
                          className="grid grid-cols-[72px_1fr_1fr] gap-1.5 px-2 py-1.5 text-[11px]"
                        >
                          <span className="font-semibold text-slate-500">{d.label}</span>
                          <span className={activeChoice === 'local' ? 'font-semibold text-emerald-800' : 'text-slate-700'}>
                            {d.localValue}
                          </span>
                          <span className={activeChoice === 'incoming' ? 'font-semibold text-emerald-800' : 'text-slate-700'}>
                            {d.incomingValue}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleResolveZipConflict(conflict, 'local')}
                    className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold border ${
                      activeChoice === 'local'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Keep This Device
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResolveZipConflict(conflict, 'incoming')}
                    className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold border ${
                      activeChoice === 'incoming'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Use Incoming
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {zipPendingDeletions.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-800 inline-flex items-center gap-1.5">
            <Trash2 className="w-4 h-4 text-rose-600" />
            Deleted in backup source ({zipPendingDeletions.length})
          </div>
          {zipPendingDeletions.map((tomb) => (
            <div
              key={tomb.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"
            >
              <span className="font-semibold text-slate-900 truncate">
                {tomb.title || tomb.id}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleZipRemoteDeletion(tomb, 'delete')}
                  className="min-h-[28px] px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                >
                  Delete Here
                </button>
                <button
                  type="button"
                  onClick={() => void handleZipRemoteDeletion(tomb, 'keep')}
                  className="min-h-[28px] px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold"
                >
                  Keep
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading saved trips...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-3">
          <Package className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-medium text-slate-700">
            {sessions.length === 0
              ? 'No tracked trips yet.'
              : 'No trips match your current search or filters.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {sessions.length > 0 && hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActivityFilter('all');
                  setDateFilter('all');
                }}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-sm font-semibold hover:bg-slate-50"
              >
                Clear filters
              </button>
            )}
            <button
              type="button"
              onClick={onStartNewTrip}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
            >
              Go to Start Tracking
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((s) => {
            const isChecked = checkedIds.has(s.id);
            return (
              <div
                key={s.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-slate-300 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => toggleChecked(s.id)}
                    className="mt-1 text-slate-500 hover:text-slate-900"
                    aria-label="Select trip for ZIP export"
                  >
                    {isChecked ? (
                      <CheckSquare className="w-5 h-5 text-amber-600" />
                    ) : (
                      <Square className="w-5 h-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInitialSectionFocus(null);
                      onSelectSession(s.id);
                    }}
                    className="flex-1 text-left min-w-0"
                  >
                    {(() => {
                      const sType = inferActivityType(s);
                      const sMeta = getActivityMeta(sType);
                      const isPr = allTimeRecords.recordSessionIds.has(s.id);
                      return (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-slate-700 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                {sMeta.shortLabel}
                              </span>
                              <h2 className="text-base font-bold text-slate-900 truncate">
                                {s.title}
                              </h2>
                              {isPr && (
                                <span
                                  title="Holds an all-time personal record"
                                  className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded"
                                >
                                  <Trophy className="w-2.5 h-2.5 text-amber-600" />
                                  PR
                                </span>
                              )}
                              {savedVideoIds.has(s.id) && (
                                <span className="shrink-0 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                  Saved Video
                                </span>
                              )}
                              {s.youtubeUrl ? (
                                <a
                                  href={s.youtubeUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Open published trip recap on YouTube"
                                  className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded hover:bg-rose-100"
                                >
                                  <Youtube className="w-2.5 h-2.5" />
                                  YouTube
                                  {(publishedClipCounts[s.id] ?? 0) > 0
                                    ? ` +${publishedClipCounts[s.id]}`
                                    : ''}
                                </a>
                              ) : (publishedClipCounts[s.id] ?? 0) > 0 ? (
                                <span
                                  title={`${publishedClipCounts[s.id]} original clip(s) published on YouTube`}
                                  className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded"
                                >
                                  <Youtube className="w-2.5 h-2.5" />
                                  {publishedClipCounts[s.id]} Clip{publishedClipCounts[s.id] === 1 ? '' : 's'}
                                </span>
                              ) : null}
                              {isTripSynced(s, syncedTripMap) ? (
                                <span
                                  title={`Synced on ${new Date(syncedTripMap[s.id]).toLocaleString()}`}
                                  className="shrink-0 text-[10px] font-semibold text-sky-700 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded"
                                >
                                  Synced
                                </span>
                              ) : syncedTripMap[s.id] ? (
                                <span
                                  title={`Updated since last sync (${new Date(syncedTripMap[s.id]).toLocaleString()})`}
                                  className="shrink-0 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded"
                                >
                                  Edited
                                </span>
                              ) : (
                                <span
                                  title="Not yet synced to another device"
                                  className="shrink-0 text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded"
                                >
                                  Unsynced
                                </span>
                              )}
                            </div>
                            <span className="text-xs font-mono text-slate-500">
                              {new Date(s.startTime).toLocaleDateString()} · {s.status}
                            </span>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-700">
                            <span>
                              {formatDistance(s.totalDistanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
                            </span>
                            <span>{formatElapsedClock(s.totalDurationSec)}</span>
                            <span>
                              {sMeta.isPaceSport
                                ? `Pace ${formatSpeedAsPace(s.averageSpeedMps, speedUnit)}`
                                : `Avg ${formatSpeed(s.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                            </span>
                            {s.elevationGainM > 0 && (
                              <span>+{formatElevation(s.elevationGainM, speedUnit)}</span>
                            )}
                            {s.startCoordinates && (
                              <span className="inline-flex items-center gap-1 text-slate-500">
                                <MapPin className="w-3 h-3" />
                                {s.startAddress ||
                                  `${s.startCoordinates.latitude.toFixed(3)}, ${s.startCoordinates.longitude.toFixed(3)}`}
                              </span>
                            )}
                          </div>
                        </>
                      );
                    })()}
                  </button>

                  <div className="shrink-0 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setInitialSectionFocus('showcase');
                        onSelectSession(s.id);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1"
                    >
                      <LayoutTemplate className="w-3.5 h-3.5 text-slate-600" />
                      <span className="hidden sm:inline">Showcase</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setInitialSectionFocus('video');
                        onSelectSession(s.id);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs font-semibold hover:bg-amber-100 inline-flex items-center gap-1"
                    >
                      <Film className="w-3.5 h-3.5 text-amber-600" />
                      <span className="hidden sm:inline">Video &amp; YouTube</span>
                      <span className="sm:hidden">Video</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTrip(s)}
                      className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      aria-label="Delete trip"
                      title="Delete trip (can undo)"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {syncJobs.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
            Recent ZIP Sync Transfers ({syncJobs.length})
          </h2>
          <div className="divide-y divide-slate-100 text-xs font-mono text-slate-700">
            {syncJobs.slice(0, 5).map((job) => (
              <div key={job.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {job.direction.toUpperCase()} · {job.trackingId} · {job.fileCount} files
                </span>
                <span className="text-slate-500">
                  SHA-256 {job.checksum.slice(0, 12)}... ·{' '}
                  {new Date(job.lastSyncTime).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {pendingDeleteBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[9500] flex items-center gap-3 rounded-2xl bg-slate-900 text-white px-4 py-2.5 shadow-2xl border border-slate-700 text-xs max-w-[92vw]"
        >
          <span className="font-medium truncate">
            {pendingDeleteBanner.label}
          </span>
          <button
            type="button"
            onClick={handleUndoDeleteTrip}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold hover:bg-amber-400"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            onClick={() => void commitPendingDeleteTrip()}
            aria-label="Dismiss delete notice"
            className="shrink-0 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
