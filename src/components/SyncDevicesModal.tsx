import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileCheck2,
  Link2,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useOnlineStatus} from '../hooks/usePWAInstall';
import {recordBackupTimestamp} from '../services/backupStatus';
import {copyTextToClipboard} from '../services/clipboard';
import {idbCache} from '../services/indexedDb';
import {
  getConfiguredApiBaseUrl,
  getShareOrigin,
  isNativeApp,
} from '../services/nativeBridge';
import {
  ArchiveTooLargeError,
  MOBILE_MEMORY_WARNING_BYTES,
  NothingChangedError,
  cancelReceivePairingSession,
  cancelSendRelayTransfer,
  checkPairingReadyForSend,
  checkPairingTransferReceipt,
  checkRelayTransferReceipt,
  createReceivePairingSession,
  downloadAndImportPairedTransfer,
  getPairingSessionStatus,
  inspectTripChangesForSync,
  receiveSessionsFromTransferRelay,
  sendSessionsToPairing,
  sendSessionsToTransferRelay,
  type ReceivePairingSession,
  type SyncChangesPreviewResult,
  type SyncConflictRecord,
  type SyncReceivedFile,
  type SyncReceiveProgress,
  type SyncUploadProgress,
} from '../services/syncArchiveService';
import {parseSyncLinkInput, type ParsedSyncLink} from '../services/syncCrypto';
import {
  clearDeletedTripTombstones,
  clearSyncHistory,
  computeMediaFingerprints,
  computePointsHash,
  computeRecapFingerprint,
  computeTripConflictDiffs,
  computeTripMetaHash,
  getSyncStorageHealth,
  getUnsyncedSessions,
  isTripSynced,
  loadDeletedTripTombstones,
  loadPendingSyncReceipts,
  loadSyncedTripTimestamps,
  loadSyncHistory,
  pruneStaleSyncSnapshots,
  recordSyncHistoryEntry,
  removePendingSyncReceipt,
  removeSyncedTripIds,
  saveLastSyncedSettingsHash,
  savePendingSyncReceipt,
  saveTripSyncSnapshots,
  type DeletedTripTombstone,
  type TripSyncSnapshot,
} from '../services/syncSettingsBundle';
import type {TrackingSession} from '../types/tracking';
import {SyncQrScanner} from './SyncQrScanner';

export type SyncModalTab = 'receive' | 'send';

export interface SyncImportResult {
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
  restoredSettings: string[];
  newCount: number;
  updatedCount: number;
  deltaUpdatedCount?: number;
  skippedCount?: number;
  transferredBytes?: number;
  receivedFiles?: SyncReceivedFile[];
  conflicts?: SyncConflictRecord[];
  pendingDeletions?: DeletedTripTombstone[];
  missingBaseTripIds?: string[];
}

export interface SyncDevicesModalProps {
  open: boolean;
  initialTab: SyncModalTab;
  incomingLink: ParsedSyncLink | null;
  onConsumeIncomingLink?: () => void;
  sessions: TrackingSession[];
  checkedIds: Set<string>;
  savedVideoIds: Set<string>;
  includeVideos: boolean;
  onToggleIncludeVideos: (next: boolean) => void;
  onClose: () => void;
  onImportSuccess: (info: SyncImportResult) => Promise<void> | void;
  onOpenSession?: (sessionId: string) => void;
  onNotice: (text: string) => void;
  onVideosCleared: (removedClips: number, removedRecaps: number) => Promise<void> | void;
}

function formatCountdown(expiresAt: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.floor((expiresAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTransferSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const rounded = Math.round(bytes);
  if (rounded < 1024) return `${rounded.toLocaleString()} B`;
  return `${formatBytes(rounded)} (${rounded.toLocaleString()} bytes)`;
}

function formatSendPhaseLabel(status: SyncUploadProgress): string {
  switch (status.phase) {
    case 'preparing':
      return 'Preparing archive…';
    case 'encrypting':
      return 'Encrypting locally…';
    case 'uploading':
      return `Uploading… ${status.pct}%`;
    case 'finalizing':
      return 'Finalizing transfer…';
    case 'done':
      return 'Transfer complete';
  }
}

function formatReceivePhaseLabel(status: SyncReceiveProgress): string {
  switch (status.phase) {
    case 'downloading':
      return status.totalBytes > 0
        ? `Downloading… ${status.pct}%`
        : 'Downloading encrypted transfer…';
    case 'decrypting':
      return 'Decrypting locally…';
    case 'verifying':
      return status.totalFiles > 0
        ? `Verifying file ${Math.min(status.completedFiles + 1, status.totalFiles)} / ${status.totalFiles}…`
        : 'Verifying files…';
    case 'importing':
      return 'Saving trips & media…';
    case 'done':
      return 'Transfer verified & saved';
  }
}

function formatArchiveEntryName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 2) return filePath;
  return parts.slice(-2).join('/');
}

export function SyncDevicesModal({
  open,
  initialTab,
  incomingLink,
  onConsumeIncomingLink,
  sessions,
  checkedIds,
  savedVideoIds,
  includeVideos,
  onToggleIncludeVideos,
  onClose,
  onImportSuccess,
  onOpenSession,
  onNotice,
  onVideosCleared,
}: SyncDevicesModalProps) {
  const isOnline = useOnlineStatus();
  const [tab, setTab] = useState<SyncModalTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [sendStatus, setSendStatus] = useState<SyncUploadProgress | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scannerOpen, setScannerOpen] = useState(false);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeDeletions, setIncludeDeletions] = useState(false);
  const [sendScope, setSendScope] = useState<'unsynced' | 'selected' | 'all'>('unsynced');
  const [syncedVersion, setSyncedVersion] = useState(0);
  const [deletedVersion, setDeletedVersion] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [showSyncHistory, setShowSyncHistory] = useState(false);
  const [changesPreview, setChangesPreview] = useState<SyncChangesPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [conflictOverrides, setConflictOverrides] = useState<Record<string, 'local' | 'incoming'>>({});
  const [handledDeletionIds, setHandledDeletionIds] = useState<Record<string, 'deleted' | 'kept'>>({});
  const [pendingReceipt, setPendingReceipt] = useState<{
    kind: 'pair' | 'relay';
    id: string;
    uploadToken: string;
    pendingSnapshots: Record<string, TripSyncSnapshot>;
    pendingExportedIds: string[];
    pendingSettingsHash: string | null;
    pendingDeletedIds: string[];
    bytes?: number;
    totalFiles?: number;
    confirmed: boolean;
    acknowledgedAt: number | null;
  } | null>(null);
  const committedReceiptKeyRef = useRef<string | null>(null);

  // Receive (Show Pairing QR) state
  const [pairSession, setPairSession] = useState<ReceivePairingSession | null>(null);
  const [pairQrUrl, setPairQrUrl] = useState<string>('');
  const [pairLink, setPairLink] = useState<string>('');
  const [pairStatus, setPairStatus] = useState<
    'creating' | 'waiting' | 'uploading' | 'downloading' | 'done' | 'error'
  >('creating');
  const [pairUploadPct, setPairUploadPct] = useState<number>(0);
  const [copiedPairLink, setCopiedPairLink] = useState(false);
  const [receiveCompleted, setReceiveCompleted] = useState<SyncImportResult | null>(null);
  const [receiveProgress, setReceiveProgress] = useState<SyncReceiveProgress | null>(null);
  const [showReceivedFiles, setShowReceivedFiles] = useState(false);
  const pairSessionRef = useRef<ReceivePairingSession | null>(null);
  const importedPairRef = useRef<string | null>(null);
  const lastReadyBytesRef = useRef<number>(0);
  const isOpenRef = useRef(open);
  const onImportSuccessRef = useRef(onImportSuccess);
  const onNoticeRef = useRef(onNotice);
  useEffect(() => {
    isOpenRef.current = open;
  }, [open]);
  useEffect(() => {
    onImportSuccessRef.current = onImportSuccess;
  }, [onImportSuccess]);
  useEffect(() => {
    onNoticeRef.current = onNotice;
  }, [onNotice]);

  // Manual paste link / code in Receive tab
  const [manualReceiveInput, setManualReceiveInput] = useState('');
  // Pending confirmation when opening/scanning a sender's /?sync=... link
  const [pendingSendPickup, setPendingSendPickup] = useState<ParsedSyncLink | null>(null);

  // Send tab: active paired receiver (scanned/pasted QR)
  const [activeTargetPair, setActiveTargetPair] = useState<ParsedSyncLink | null>(null);
  const [pairCheckStatus, setPairCheckStatus] = useState<'idle' | 'checking' | 'ready' | 'error'>('idle');
  const [pastePairInput, setPastePairInput] = useState('');
  const [pairSentDone, setPairSentDone] = useState<{
    bytes: number;
    totalFiles: number;
    deltaTripCount: number;
    fullTripCount: number;
    skippedUnchangedCount: number;
    deltaPartsSummary: string[];
  } | null>(null);

  // Send tab: sender-created one-time QR/code fallback
  const [relayResult, setRelayResult] = useState<{
    code: string;
    uploadToken: string;
    expiresAt: number;
    bytes: number;
    totalFiles: number;
    qrDataUrl: string;
    shareUrl: string;
    sessionIds: string[];
    deltaTripCount: number;
    fullTripCount: number;
    skippedUnchangedCount: number;
    deltaPartsSummary: string[];
  } | null>(null);
  const [copiedSendLink, setCopiedSendLink] = useState(false);
  const [confirmClearVideos, setConfirmClearVideos] = useState(false);
  const [revokingSend, setRevokingSend] = useState(false);
  const [oversizedRetryKind, setOversizedRetryKind] = useState<'pair' | 'relay' | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const onSyncedUpdate = () => setSyncedVersion((v) => v + 1);
    window.addEventListener('wp-synced-trips-updated', onSyncedUpdate);
    return () => window.removeEventListener('wp-synced-trips-updated', onSyncedUpdate);
  }, []);

  const syncedMap = useMemo(() => {
    void syncedVersion;
    return open ? loadSyncedTripTimestamps() : {};
  }, [open, syncedVersion]);

  const unsyncedSessions = useMemo(() => {
    void syncedVersion;
    return open ? getUnsyncedSessions(sessions) : [];
  }, [open, sessions, syncedVersion]);

  const alreadySyncedCount = Math.max(0, sessions.length - unsyncedSessions.length);

  const selectedAlreadySyncedCount = useMemo(() => {
    if (checkedIds.size === 0) return 0;
    let count = 0;
    for (const s of sessions) {
      if (checkedIds.has(s.id) && isTripSynced(s, syncedMap)) count += 1;
    }
    return count;
  }, [checkedIds, sessions, syncedMap]);

  const targetSessionIds = useMemo(() => {
    if (sendScope === 'selected' && checkedIds.size > 0) {
      return Array.from(checkedIds);
    }
    if (sendScope === 'all') {
      return sessions.map((s) => s.id);
    }
    // Default ('unsynced'): strictly send ONLY new/edited trips — never re-send already-synced data
    return unsyncedSessions.map((s) => s.id);
  }, [sendScope, unsyncedSessions, checkedIds, sessions]);

  const targetSessionsPreview = useMemo(() => {
    const idSet = new Set(targetSessionIds);
    return sessions.filter((s) => idSet.has(s.id));
  }, [sessions, targetSessionIds]);

  const deletedTombstones = useMemo(() => {
    void deletedVersion;
    return open ? loadDeletedTripTombstones() : [];
  }, [open, deletedVersion]);

  const canSendNow =
    targetSessionIds.length > 0 ||
    includeSettings ||
    (includeDeletions && deletedTombstones.length > 0);
  const missingNativeApiUrl = isNativeApp() && !getConfiguredApiBaseUrl();
  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleShareUrl = async (url: string, title: string) => {
    try {
      await navigator.share({title, url});
    } catch {
      // User cancelled or share sheet unavailable
    }
  };

  // Live 1s countdown clock when an active QR code is shown + auto-expire at 00:00
  useEffect(() => {
    if (!open || (!pairSession && !relayResult)) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pairSession, relayResult]);

  // Keep the screen awake during active uploads, downloads, or pairing waits
  const shouldHoldWakeLock =
    open &&
    (busy ||
      pairStatus === 'uploading' ||
      pairStatus === 'downloading' ||
      (tab === 'receive' && pairStatus === 'waiting'));
  useEffect(() => {
    if (!shouldHoldWakeLock) return;
    const wakeLockApi = (navigator as Navigator & {
      wakeLock?: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>};
    }).wakeLock;
    if (!wakeLockApi) return;

    let released = false;
    let sentinel: {release: () => Promise<void>} | null = null;
    const acquire = async () => {
      try {
        const lock = await wakeLockApi.request('screen');
        if (released) {
          void lock.release().catch(() => {});
        } else {
          sentinel = lock;
        }
      } catch {
        // Ignore wake lock denials (low battery / unsupported webview)
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !released && !sentinel) {
        void acquire();
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [shouldHoldWakeLock]);

  // Clean up active pairing session on close/unmount
  const cleanupActivePairing = useCallback(() => {
    const active = pairSessionRef.current;
    if (active && importedPairRef.current !== active.pairId) {
      void cancelReceivePairingSession(active.pairId, active.receiveToken);
    }
    pairSessionRef.current = null;
    setPairSession(null);
    setPairQrUrl('');
    setPairLink('');
  }, []);

  const pairExpired = Boolean(
    pairSession && pairStatus === 'waiting' && nowMs >= pairSession.expiresAt
  );
  const sendExpired = Boolean(relayResult && nowMs >= relayResult.expiresAt);

  useEffect(() => {
    if (pairExpired && pairSession) {
      cleanupActivePairing();
      setPairStatus('error');
      setError('Pairing QR code expired. Generate a fresh QR code to continue.');
    }
  }, [pairExpired, pairSession, cleanupActivePairing]);

  // Initialize modal state when opened or when an incoming QR link arrives
  useEffect(() => {
    if (!open) return;
    setError(null);
    setProgress(null);
    setSendStatus(null);
    setPairSentDone(null);
    setReceiveCompleted(null);
    setReceiveProgress(null);
    setShowReceivedFiles(false);
    setConfirmClearVideos(false);
    setScannerOpen(false);
    setSendScope(checkedIds.size > 0 ? 'selected' : 'unsynced');
    setIncludeDeletions(false);
    setConflictOverrides({});
    setHandledDeletionIds({});
    setChangesPreview(null);
    setOversizedRetryKind(null);
    setDeletedVersion((v) => v + 1);
    setHistoryVersion((v) => v + 1);
    if (sessions.length > 0) {
      pruneStaleSyncSnapshots(new Set(sessions.map((s) => s.id)));
    }
    const persisted = loadPendingSyncReceipts()[0];
    if (persisted) {
      setPendingReceipt({
        kind: persisted.kind,
        id: persisted.id,
        uploadToken: persisted.uploadToken,
        pendingSnapshots: persisted.pendingSnapshots,
        pendingExportedIds: persisted.pendingExportedIds,
        pendingSettingsHash: persisted.pendingSettingsHash,
        pendingDeletedIds: persisted.pendingDeletedIds,
        bytes: persisted.bytes,
        totalFiles: persisted.totalFiles,
        confirmed: false,
        acknowledgedAt: null,
      });
    }
    lastReadyBytesRef.current = 0;
    window.scrollTo({top: 0});

    if (incomingLink) {
      if (incomingLink.kind === 'pair') {
        setTab('send');
        setActiveTargetPair(incomingLink);
        setPendingSendPickup(null);
        setRelayResult(null);
        onConsumeIncomingLink?.();
      } else {
        setTab('receive');
        setPendingSendPickup(incomingLink);
        setActiveTargetPair(null);
        onConsumeIncomingLink?.();
      }
      return;
    }

    setTab(initialTab);
  }, [open, initialTab, incomingLink, onConsumeIncomingLink]);

  const recordReceivedHistory = useCallback((info: SyncImportResult) => {
    recordSyncHistoryEntry({
      direction: 'received',
      tripCount: info.importedSessions.length,
      deltaCount: info.deltaUpdatedCount ?? 0,
      skippedCount: info.skippedCount ?? 0,
      bytes: info.transferredBytes ?? 0,
      settingsIncluded: info.restoredSettings.length > 0,
      status: 'verified',
    });
    setHistoryVersion((v) => v + 1);
  }, []);

  const commitPendingReceipt = useCallback(
    (
      receipt: {
        kind: 'pair' | 'relay';
        id: string;
        uploadToken: string;
        pendingSnapshots: Record<string, TripSyncSnapshot>;
        pendingExportedIds: string[];
        pendingSettingsHash: string | null;
        pendingDeletedIds: string[];
        bytes?: number;
        totalFiles?: number;
        confirmed: boolean;
        acknowledgedAt: number | null;
      },
      acknowledgedAt: number | null,
      manual = false
    ) => {
      const receiptKey = `${receipt.kind}:${receipt.id}`;
      if (committedReceiptKeyRef.current === receiptKey) return;
      committedReceiptKeyRef.current = receiptKey;

      if (Object.keys(receipt.pendingSnapshots).length > 0) {
        saveTripSyncSnapshots(receipt.pendingSnapshots);
      }
      if (receipt.pendingSettingsHash) {
        saveLastSyncedSettingsHash(receipt.pendingSettingsHash);
      }
      if (receipt.pendingDeletedIds.length > 0) {
        clearDeletedTripTombstones(receipt.pendingDeletedIds);
        setDeletedVersion((v) => v + 1);
      }
      if (receipt.pendingExportedIds.length > 0) {
        recordBackupTimestamp('relay', receipt.pendingExportedIds.length);
      }
      removePendingSyncReceipt(receipt.kind, receipt.id);
      recordSyncHistoryEntry({
        id: `sent-${receipt.kind}-${receipt.id}`,
        direction: 'sent',
        tripCount: receipt.pendingExportedIds.length,
        bytes: receipt.bytes ?? 0,
        settingsIncluded: Boolean(receipt.pendingSettingsHash),
        status: manual ? 'manual' : 'confirmed',
      });
      setSyncedVersion((v) => v + 1);
      setHistoryVersion((v) => v + 1);
      setPendingReceipt((prev) =>
        prev && `${prev.kind}:${prev.id}` === receiptKey
          ? {...prev, confirmed: true, acknowledgedAt: acknowledgedAt ?? Date.now()}
          : prev
      );
      onNoticeRef.current(
        manual
          ? 'Marked as synced.'
          : 'Receiver confirmed download & verification — marked synced!'
      );
    },
    []
  );

  // Poll server receipt endpoint until the receiving device downloads/acknowledges (or expires)
  useEffect(() => {
    if (!open || !isOnline || !pendingReceipt || pendingReceipt.confirmed) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res =
          pendingReceipt.kind === 'pair'
            ? await checkPairingTransferReceipt(pendingReceipt.id, pendingReceipt.uploadToken)
            : await checkRelayTransferReceipt(pendingReceipt.id, pendingReceipt.uploadToken);
        if (cancelled) return;
        if (res.received) {
          commitPendingReceipt(pendingReceipt, res.acknowledgedAt, false);
        } else if (res.expired) {
          removePendingSyncReceipt(pendingReceipt.kind, pendingReceipt.id);
          setPendingReceipt(null);
          onNoticeRef.current(
            'Previous pending transfer expired or was cancelled before confirmation.'
          );
        }
      } catch {
        // Ignore transient poll errors; next tick retries
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 2000);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, isOnline, pendingReceipt, commitPendingReceipt]);

  // Live "What changed" preview & estimated bytes on Send tab
  useEffect(() => {
    if (!open || tab !== 'send' || relayResult || pairSentDone) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      void inspectTripChangesForSync(targetSessionIds, {
        excludeVideos: !includeVideos,
        includeSettings,
        includeDeletions: includeDeletions && deletedTombstones.length > 0,
        forceFull: sendScope === 'all',
      })
        .then((res) => {
          if (!cancelled) setChangesPreview(res);
        })
        .catch(() => {
          if (!cancelled) setChangesPreview(null);
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    tab,
    relayResult,
    pairSentDone,
    targetSessionIds,
    includeVideos,
    includeSettings,
    includeDeletions,
    deletedTombstones.length,
    sendScope,
    syncedVersion,
  ]);

  // Escape key closes scanner first, then modal
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (scannerOpen) {
        setScannerOpen(false);
        return;
      }
      if (!busy && pairStatus !== 'downloading') {
        cleanupActivePairing();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, scannerOpen, busy, pairStatus, cleanupActivePairing, onClose]);

  // Create a receiver pairing QR session
  const startReceivePairing = useCallback(async () => {
    cleanupActivePairing();
    setError(null);
    setReceiveCompleted(null);
    setReceiveProgress(null);
    setShowReceivedFiles(false);
    setPairStatus('creating');
    setPairUploadPct(0);
    setCopiedPairLink(false);
    importedPairRef.current = null;

    try {
      const created = await createReceivePairingSession();
      const url = `${getShareOrigin()}/?pair=${created.pairId}#k=${encodeURIComponent(
        created.encryptionKey
      )}&u=${created.uploadToken}`;
      const qr = await QRCode.toDataURL(url, {width: 220, margin: 1});
      pairSessionRef.current = created;
      setPairSession(created);
      setPairLink(url);
      setPairQrUrl(qr);
      setPairStatus('waiting');
    } catch (err) {
      setPairStatus('error');
      setError(err instanceof Error ? err.message : 'Unable to start pairing QR code.');
    }
  }, [cleanupActivePairing]);

  // Auto-start pairing QR when user is on Receive tab without a pending pickup link
  useEffect(() => {
    if (!open) {
      cleanupActivePairing();
      return;
    }
    if (
      tab === 'receive' &&
      !pendingSendPickup &&
      !receiveCompleted &&
      !scannerOpen &&
      !pairSession &&
      pairStatus !== 'done' &&
      pairStatus !== 'error'
    ) {
      void startReceivePairing();
    }
  }, [
    open,
    tab,
    pendingSendPickup,
    receiveCompleted,
    scannerOpen,
    pairSession,
    pairStatus,
    startReceivePairing,
    cleanupActivePairing,
  ]);

  // Reset state when modal closes
  useEffect(() => {
    if (!open) {
      setPairStatus('creating');
      setPendingSendPickup(null);
      setActiveTargetPair(null);
      setPairCheckStatus('idle');
      setManualReceiveInput('');
      setPastePairInput('');
      setRelayResult(null);
      setPairSentDone(null);
      setReceiveCompleted(null);
      setReceiveProgress(null);
      setShowReceivedFiles(false);
      importedPairRef.current = null;
      setSendStatus(null);
      setProgress(null);
      setConfirmClearVideos(false);
      setScannerOpen(false);
      setSendScope('unsynced');
      setOversizedRetryKind(null);
    }
  }, [open]);

  const formatImportSummary = (res: SyncImportResult): string => {
    const parts: string[] = [];
    if (res.importedSessions.length > 0) {
      const details: string[] = [];
      if (res.newCount > 0) details.push(`${res.newCount} new`);
      if (res.updatedCount > 0) {
        details.push(
          res.deltaUpdatedCount && res.deltaUpdatedCount > 0
            ? `${res.updatedCount} delta updated`
            : `${res.updatedCount} updated`
        );
      }
      const dupeLabel = details.length > 0 ? ` (${details.join(', ')})` : '';
      parts.push(
        `${res.importedSessions.length} trip(s)${dupeLabel}, ${res.totalPoints} GPS points, ${res.totalMedia} media file(s)`
      );
    }
    if (res.skippedCount && res.skippedCount > 0) {
      parts.push(`${res.skippedCount} unchanged (skipped)`);
    }
    if (res.restoredSettings.length > 0) {
      parts.push(`settings (${res.restoredSettings.join(', ')})`);
    }
    const bytesSuffix =
      res.transferredBytes && res.transferredBytes > 0
        ? ` · ${formatTransferSize(res.transferredBytes)} received`
        : '';
    return parts.length > 0
      ? `Synced ${parts.join(' + ')} securely${bytesSuffix}.`
      : `All trips were already synced${bytesSuffix}.`;
  };

  // Poll active pairing session while waiting for the other device to push
  useEffect(() => {
    if (!open || !isOnline || tab !== 'receive' || !pairSession || pendingSendPickup) return;
    if (pairStatus !== 'waiting' && pairStatus !== 'uploading') return;

    const currentPair = pairSession;
    let pollStopped = false;
    let timer = 0;

    const runPairedImport = async (targetPair: ReceivePairingSession, expectedBytes: number) => {
      const isStillActive = () =>
        isOpenRef.current && importedPairRef.current === targetPair.pairId;

      lastReadyBytesRef.current = expectedBytes;
      setPairStatus('downloading');
      setReceiveProgress({
        phase: 'downloading',
        pct: 2,
        bytesReceived: 0,
        totalBytes: expectedBytes,
        completedFiles: 0,
        totalFiles: 0,
        receivedFiles: [],
      });
      setError(null);
      try {
        const imported = await downloadAndImportPairedTransfer(
          targetPair.pairId,
          targetPair.receiveToken,
          targetPair.encryptionKey,
          {
            expectedBytes,
            onStatus: (info) => {
              if (isStillActive()) setReceiveProgress(info);
            },
          }
        );
        if (!isStillActive()) return;
        pairSessionRef.current = null;
        setPairStatus('done');
        setConflictOverrides({});
        setHandledDeletionIds({});
        setReceiveCompleted(imported);
        recordReceivedHistory(imported);
        setShowReceivedFiles((imported.receivedFiles?.length ?? 0) <= 8);
        setReceiveProgress(null);
        await onImportSuccessRef.current(imported);
        onNoticeRef.current(formatImportSummary(imported));
      } catch (importErr) {
        if (!isStillActive()) return;
        setReceiveProgress(null);
        setPairStatus('error');
        setError(
          importErr instanceof Error
            ? importErr.message
            : 'Failed decrypting or importing transfer.'
        );
      }
    };

    const poll = async () => {
      if (pollStopped) return;
      try {
        const status = await getPairingSessionStatus(
          currentPair.pairId,
          currentPair.receiveToken
        );
        if (pollStopped) return;

        if (status.status === 'uploading') {
          setPairStatus('uploading');
          if (status.totalChunks > 0) {
            setPairUploadPct(Math.round((status.receivedCount / status.totalChunks) * 100));
          }
        } else if (status.status === 'ready' && importedPairRef.current !== currentPair.pairId) {
          importedPairRef.current = currentPair.pairId;
          pollStopped = true;
          window.clearInterval(timer);
          void runPairedImport(currentPair, status.bytes || status.expectedBytes || 0);
        }
      } catch (err) {
        if (!pollStopped) {
          pollStopped = true;
          window.clearInterval(timer);
          setPairStatus('error');
          setError(err instanceof Error ? err.message : 'Pairing session expired.');
        }
      }
    };

    void poll();
    timer = window.setInterval(() => {
      void poll();
    }, 2200);
    return () => {
      pollStopped = true;
      window.clearInterval(timer);
    };
  }, [open, isOnline, tab, pairSession, pairStatus, pendingSendPickup]);

  // Verify scanned/pasted target pairing slot on Send tab
  useEffect(() => {
    if (!open || tab !== 'send' || !activeTargetPair || activeTargetPair.kind !== 'pair') {
      return;
    }
    if (!activeTargetPair.uploadToken) return;
    let cancelled = false;
    setPairCheckStatus('checking');
    setError(null);
    void checkPairingReadyForSend(activeTargetPair.id, activeTargetPair.uploadToken)
      .then((info) => {
        if (cancelled) return;
        if (info.status === 'waiting') {
          setPairCheckStatus('ready');
        } else {
          setPairCheckStatus('error');
          setError('This pairing QR code was already used. Show a fresh QR on the receiving device.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPairCheckStatus('error');
        setError(err instanceof Error ? err.message : 'Pairing session expired or cancelled.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, activeTargetPair]);

  const handleScannedQrText = (decoded: string) => {
    setScannerOpen(false);
    const parsed = parseSyncLinkInput(decoded);
    if (!parsed) {
      setError('That QR code is not a valid Weekend Pulse Sync or Pairing link.');
      return;
    }
    setError(null);
    if (parsed.kind === 'pair') {
      cleanupActivePairing();
      setTab('send');
      setActiveTargetPair(parsed);
      setPendingSendPickup(null);
      setRelayResult(null);
    } else {
      setTab('receive');
      setPendingSendPickup(parsed);
      setActiveTargetPair(null);
    }
  };

  const handleConfirmPendingPickup = async () => {
    if (!pendingSendPickup) return;
    setBusy(true);
    setReceiveProgress({
      phase: 'downloading',
      pct: 2,
      bytesReceived: 0,
      totalBytes: 0,
      completedFiles: 0,
      totalFiles: 0,
      receivedFiles: [],
    });
    setError(null);
    try {
      const res = await receiveSessionsFromTransferRelay(pendingSendPickup.id, {
        key: pendingSendPickup.key,
        pickupToken: pendingSendPickup.pickupToken,
        onStatus: setReceiveProgress,
      });
      cleanupActivePairing();
      setPairStatus('done');
      setPendingSendPickup(null);
      setConflictOverrides({});
      setHandledDeletionIds({});
      setReceiveCompleted(res);
      recordReceivedHistory(res);
      setShowReceivedFiles((res.receivedFiles?.length ?? 0) <= 8);
      setReceiveProgress(null);
      await onImportSuccess(res);
      onNotice(formatImportSummary(res));
    } catch (err) {
      setReceiveProgress(null);
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleManualReceiveSubmit = async () => {
    const parsed = parseSyncLinkInput(manualReceiveInput);
    if (!parsed) {
      setError('Paste the full encrypted Sync Link or enter a 6-digit code.');
      return;
    }
    if (parsed.kind === 'pair') {
      cleanupActivePairing();
      setTab('send');
      setActiveTargetPair(parsed);
      setManualReceiveInput('');
      return;
    }
    setBusy(true);
    setReceiveProgress({
      phase: 'downloading',
      pct: 2,
      bytesReceived: 0,
      totalBytes: 0,
      completedFiles: 0,
      totalFiles: 0,
      receivedFiles: [],
    });
    setError(null);
    try {
      const res = await receiveSessionsFromTransferRelay(parsed.id, {
        key: parsed.key,
        pickupToken: parsed.pickupToken,
        onStatus: setReceiveProgress,
      });
      cleanupActivePairing();
      setPairStatus('done');
      setManualReceiveInput('');
      setConflictOverrides({});
      setHandledDeletionIds({});
      setReceiveCompleted(res);
      recordReceivedHistory(res);
      setShowReceivedFiles((res.receivedFiles?.length ?? 0) <= 8);
      setReceiveProgress(null);
      await onImportSuccess(res);
      onNotice(formatImportSummary(res));
    } catch (err) {
      setReceiveProgress(null);
      setError(err instanceof Error ? err.message : 'Unable to receive transfer.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyPastedPairLink = () => {
    const parsed = parseSyncLinkInput(pastePairInput);
    if (!parsed || parsed.kind !== 'pair' || !parsed.key || !parsed.uploadToken) {
      setError('Paste a valid Pairing Link copied from the receiving device.');
      return;
    }
    setError(null);
    setActiveTargetPair(parsed);
    setPastePairInput('');
  };

  const handleSendToPairedReceiver = async (overrideExcludeVideos?: boolean) => {
    if (!activeTargetPair || !activeTargetPair.key || !activeTargetPair.uploadToken) return;
    if (!isOnline) {
      setError('You are offline. Reconnect to Wi-Fi or cellular to send trips.');
      return;
    }
    if (!canSendNow) {
      setError('Select at least one trip (or enable Include settings) to send.');
      return;
    }
    const excludeVideos = overrideExcludeVideos ?? !includeVideos;
    const sendDeletions = includeDeletions && deletedTombstones.length > 0;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setBusy(true);
    setProgress(0);
    setSendStatus({pct: 0, phase: 'preparing', bytesSent: 0, totalBytes: 0});
    setError(null);
    setOversizedRetryKind(null);
    committedReceiptKeyRef.current = null;
    setPendingReceipt(null);
    try {
      const pairId = activeTargetPair.id;
      const uploadToken = activeTargetPair.uploadToken;
      const res = await sendSessionsToPairing(
        pairId,
        uploadToken,
        activeTargetPair.key,
        targetSessionIds,
        {
          excludeVideos,
          includeSettings,
          includeDeletions: sendDeletions,
          forceFull: sendScope === 'all',
          waitForReceipt: true,
          onProgress: setProgress,
          onStatus: setSendStatus,
          signal: controller.signal,
        }
      );
      setPairSentDone(res);
      setActiveTargetPair(null);
      setPairCheckStatus('idle');
      const hasPendingCommit =
        Object.keys(res.pendingSnapshots).length > 0 ||
        Boolean(res.pendingSettingsHash) ||
        res.pendingDeletedIds.length > 0;
      if (hasPendingCommit) {
        savePendingSyncReceipt({
          kind: 'pair',
          id: pairId,
          uploadToken,
          pendingSnapshots: res.pendingSnapshots,
          pendingExportedIds: res.pendingExportedIds,
          pendingSettingsHash: res.pendingSettingsHash,
          pendingDeletedIds: res.pendingDeletedIds,
          bytes: res.bytes,
          totalFiles: res.totalFiles,
        });
        setPendingReceipt({
          kind: 'pair',
          id: pairId,
          uploadToken,
          pendingSnapshots: res.pendingSnapshots,
          pendingExportedIds: res.pendingExportedIds,
          pendingSettingsHash: res.pendingSettingsHash,
          pendingDeletedIds: res.pendingDeletedIds,
          bytes: res.bytes,
          totalFiles: res.totalFiles,
          confirmed: false,
          acknowledgedAt: null,
        });
      }
      const sentCount = res.deltaTripCount + res.fullTripCount;
      const modeDetail =
        res.deltaTripCount > 0 && res.fullTripCount === 0
          ? ` (delta: ${res.deltaPartsSummary.join(', ')})`
          : res.deltaTripCount > 0
            ? ` (${res.fullTripCount} full, ${res.deltaTripCount} delta)`
            : '';
      const skipDetail =
        res.skippedUnchangedCount > 0
          ? ` · ${res.skippedUnchangedCount} unchanged skipped`
          : '';
      onNotice(
        `Uploaded ${sentCount} trip(s)${modeDetail}${skipDetail} · ${formatTransferSize(res.bytes)}. Waiting for receiver to confirm…`
      );
    } catch (err) {
      if (err instanceof NothingChangedError) {
        setActiveTargetPair(null);
        setPairCheckStatus('idle');
        onNotice(err.message);
      } else if (err instanceof DOMException && err.name === 'AbortError') {
        onNotice('Upload cancelled.');
      } else {
        if (err instanceof ArchiveTooLargeError && err.includesVideos && !excludeVideos) {
          setOversizedRetryKind('pair');
        }
        setError(err instanceof Error ? err.message : 'Failed sending trips.');
      }
    } finally {
      uploadAbortRef.current = null;
      setBusy(false);
      setProgress(null);
      setSendStatus(null);
    }
  };

  const handleCreateOneTimeSendQr = async (overrideExcludeVideos?: boolean) => {
    if (!isOnline) {
      setError('You are offline. Reconnect to Wi-Fi or cellular (or use Export ZIP via AirDrop).');
      return;
    }
    if (!canSendNow) {
      setError('Select at least one trip (or enable Include settings) to send.');
      return;
    }
    const excludeVideos = overrideExcludeVideos ?? !includeVideos;
    const sendDeletions = includeDeletions && deletedTombstones.length > 0;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setBusy(true);
    setProgress(0);
    setSendStatus({pct: 0, phase: 'preparing', bytesSent: 0, totalBytes: 0});
    setError(null);
    setOversizedRetryKind(null);
    setConfirmClearVideos(false);
    committedReceiptKeyRef.current = null;
    setPendingReceipt(null);
    try {
      const res = await sendSessionsToTransferRelay(targetSessionIds, {
        excludeVideos,
        includeSettings,
        includeDeletions: sendDeletions,
        forceFull: sendScope === 'all',
        waitForReceipt: true,
        onProgress: setProgress,
        onStatus: setSendStatus,
        signal: controller.signal,
      });
      const shareUrl = `${getShareOrigin()}/?sync=${res.code}#k=${encodeURIComponent(
        res.encryptionKey
      )}&p=${res.pickupToken}`;
      const qrDataUrl = await QRCode.toDataURL(shareUrl, {
        width: 220,
        margin: 1,
      });
      setRelayResult({
        code: res.code,
        uploadToken: res.uploadToken,
        expiresAt: res.expiresAt,
        bytes: res.bytes,
        totalFiles: res.totalFiles,
        qrDataUrl,
        shareUrl,
        sessionIds: targetSessionIds,
        deltaTripCount: res.deltaTripCount,
        fullTripCount: res.fullTripCount,
        skippedUnchangedCount: res.skippedUnchangedCount,
        deltaPartsSummary: res.deltaPartsSummary,
      });
      const hasPendingCommit =
        Object.keys(res.pendingSnapshots).length > 0 ||
        Boolean(res.pendingSettingsHash) ||
        res.pendingDeletedIds.length > 0;
      if (hasPendingCommit) {
        savePendingSyncReceipt({
          kind: 'relay',
          id: res.code,
          uploadToken: res.uploadToken,
          pendingSnapshots: res.pendingSnapshots,
          pendingExportedIds: res.pendingExportedIds,
          pendingSettingsHash: res.pendingSettingsHash,
          pendingDeletedIds: res.pendingDeletedIds,
          bytes: res.bytes,
          totalFiles: res.totalFiles,
          expiresAt: res.expiresAt,
        });
        setPendingReceipt({
          kind: 'relay',
          id: res.code,
          uploadToken: res.uploadToken,
          pendingSnapshots: res.pendingSnapshots,
          pendingExportedIds: res.pendingExportedIds,
          pendingSettingsHash: res.pendingSettingsHash,
          pendingDeletedIds: res.pendingDeletedIds,
          bytes: res.bytes,
          totalFiles: res.totalFiles,
          confirmed: false,
          acknowledgedAt: null,
        });
      }
      setCopiedSendLink(false);
    } catch (err) {
      if (err instanceof NothingChangedError) {
        onNotice(err.message);
      } else if (err instanceof DOMException && err.name === 'AbortError') {
        onNotice('Upload cancelled.');
      } else {
        if (err instanceof ArchiveTooLargeError && err.includesVideos && !excludeVideos) {
          setOversizedRetryKind('relay');
        }
        setError(err instanceof Error ? err.message : 'Unable to create encrypted transfer.');
      }
    } finally {
      uploadAbortRef.current = null;
      setBusy(false);
      setProgress(null);
      setSendStatus(null);
    }
  };

  const handleRevokeSendRelay = async () => {
    if (!relayResult) return;
    setRevokingSend(true);
    try {
      await cancelSendRelayTransfer(relayResult.code, relayResult.uploadToken);
      removePendingSyncReceipt('relay', relayResult.code);
      setRelayResult(null);
      setPendingReceipt(null);
      setConfirmClearVideos(false);
      onNotice('Transfer cancelled and deleted from the relay.');
    } finally {
      setRevokingSend(false);
    }
  };

  const handleResolveConflict = async (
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
    setConflictOverrides((prev) => ({...prev, [conflict.sessionId]: choice}));
    if (receiveCompleted) {
      await onImportSuccessRef.current(receiveCompleted);
    }
    onNoticeRef.current(
      choice === 'local'
        ? `Kept this device’s version of "${conflict.title}".`
        : `Applied incoming version of "${conflict.title}".`
    );
  };

  const handleRemoteDeletion = async (
    tombstone: DeletedTripTombstone,
    action: 'delete' | 'keep'
  ) => {
    if (action === 'delete') {
      await idbCache.deleteTrackingSessionCascade(tombstone.id);
      removeSyncedTripIds([tombstone.id]);
      setHandledDeletionIds((prev) => ({...prev, [tombstone.id]: 'deleted'}));
      if (receiveCompleted) {
        await onImportSuccessRef.current(receiveCompleted);
      }
      onNoticeRef.current(`Deleted "${tombstone.title || tombstone.id}" from this device.`);
    } else {
      setHandledDeletionIds((prev) => ({...prev, [tombstone.id]: 'kept'}));
      onNoticeRef.current(`Kept "${tombstone.title || tombstone.id}" on this device.`);
    }
  };

  const handleClearVideosForSent = async (sessionIds: string[]) => {
    let removedClips = 0;
    let removedRecaps = 0;
    for (const sid of sessionIds) {
      const media = await idbCache.getMediaForSession(sid);
      for (const m of media) {
        if (m.mediaType === 'video') {
          await idbCache.deleteMediaRecord(m.id);
          removedClips += 1;
        }
      }
      if (savedVideoIds.has(sid)) {
        await idbCache.deleteVideo(sid).catch(() => {});
        removedRecaps += 1;
      }
    }
    setConfirmClearVideos(false);
    await onVideosCleared(removedClips, removedRecaps);
  };

  if (!open) return null;

  const handleCloseClick = () => {
    if (busy || revokingSend || pairStatus === 'downloading') return;
    setScannerOpen(false);
    cleanupActivePairing();
    onClose();
  };

  const pairCountdown = pairSession ? formatCountdown(pairSession.expiresAt, nowMs) : null;
  const sendCountdown = relayResult ? formatCountdown(relayResult.expiresAt, nowMs) : null;

  const activeSendProgress =
    sendStatus ??
    (progress !== null
      ? {pct: progress, phase: 'uploading' as const, bytesSent: 0, totalBytes: 0}
      : {pct: 0, phase: 'preparing' as const, bytesSent: 0, totalBytes: 0});
  const sendProgressLabel = formatSendPhaseLabel(activeSendProgress);
  const sendProgressBytesLabel =
    activeSendProgress.totalBytes > 0
      ? activeSendProgress.phase === 'uploading'
        ? `${formatBytes(activeSendProgress.bytesSent)} / ${formatBytes(activeSendProgress.totalBytes)}`
        : formatBytes(activeSendProgress.totalBytes)
      : `${activeSendProgress.pct}%`;

  const handleRetryPairedDownload = async () => {
    const active = pairSessionRef.current ?? pairSession;
    if (!active) {
      void startReceivePairing();
      return;
    }
    importedPairRef.current = active.pairId;
    const expectedBytes = lastReadyBytesRef.current;
    setPairStatus('downloading');
    setReceiveProgress({
      phase: 'downloading',
      pct: 2,
      bytesReceived: 0,
      totalBytes: expectedBytes,
      completedFiles: 0,
      totalFiles: 0,
      receivedFiles: [],
    });
    setError(null);
    try {
      const imported = await downloadAndImportPairedTransfer(
        active.pairId,
        active.receiveToken,
        active.encryptionKey,
        {
          expectedBytes,
          onStatus: (info) => {
            if (isOpenRef.current) setReceiveProgress(info);
          },
        }
      );
      if (!isOpenRef.current) return;
      pairSessionRef.current = null;
      setPairStatus('done');
      setConflictOverrides({});
      setHandledDeletionIds({});
      setReceiveCompleted(imported);
      recordReceivedHistory(imported);
      setShowReceivedFiles((imported.receivedFiles?.length ?? 0) <= 8);
      setReceiveProgress(null);
      await onImportSuccessRef.current(imported);
      onNoticeRef.current(formatImportSummary(imported));
    } catch (importErr) {
      if (!isOpenRef.current) return;
      setReceiveProgress(null);
      setPairStatus('error');
      setError(
        importErr instanceof Error
          ? importErr.message
          : 'Failed decrypting or importing transfer.'
      );
    }
  };

  const renderSendProgressBar = () => {
    const isIndeterminate =
      activeSendProgress.phase === 'preparing' ||
      activeSendProgress.phase === 'encrypting' ||
      activeSendProgress.phase === 'finalizing';
    return (
      <div
        className="rounded-xl border-2 border-emerald-400 bg-emerald-50/70 p-3.5 space-y-2.5 shadow-xs"
        aria-live="polite"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-900 inline-flex items-center gap-1.5 min-w-0">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-700 shrink-0" />
            <span className="truncate">{sendProgressLabel}</span>
          </span>
          <span className="font-mono text-xs font-bold text-emerald-900 tabular-nums shrink-0">
            {sendProgressBytesLabel}
          </span>
        </div>
        <div
          className="w-full h-3 rounded-full bg-white border border-emerald-200 overflow-hidden"
          role="progressbar"
          aria-label={sendProgressLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.max(0, Math.min(100, activeSendProgress.pct))}
        >
          <div
            className={`h-full rounded-full bg-emerald-600 transition-all duration-150 ${
              isIndeterminate ? 'animate-pulse' : ''
            }`}
            style={{width: `${Math.max(6, Math.min(100, activeSendProgress.pct))}%`}}
          />
        </div>
        {activeSendProgress.note && (
          <div className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
            {activeSendProgress.note}
          </div>
        )}
        <p className="text-[11px] text-slate-700">
          Keep this screen open until the encrypted transfer finishes.
        </p>
      </div>
    );
  };

  const renderReceiveProgressPanel = (status: SyncReceiveProgress) => {
    const phaseLabel = formatReceivePhaseLabel(status);
    const metricLabel =
      status.phase === 'downloading'
        ? status.totalBytes > 0
          ? `${formatBytes(status.bytesReceived)} / ${formatBytes(status.totalBytes)}`
          : status.bytesReceived > 0
            ? formatBytes(status.bytesReceived)
            : `${status.pct}%`
        : status.totalFiles > 0
          ? `${status.completedFiles} / ${status.totalFiles} files`
          : status.totalBytes > 0
            ? formatBytes(status.totalBytes)
            : `${status.pct}%`;
    const recentFiles = status.receivedFiles.slice().reverse();

    return (
      <div
        className="w-full rounded-xl border border-emerald-200 bg-white p-3 space-y-2.5 text-left"
        aria-live="polite"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5 min-w-0">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
            <span className="truncate">{phaseLabel}</span>
          </span>
          <span className="font-mono text-[11px] font-semibold text-slate-600 tabular-nums shrink-0">
            {metricLabel}
          </span>
        </div>
        <div
          className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden"
          role="progressbar"
          aria-label={phaseLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.max(0, Math.min(100, status.pct))}
        >
          <div
            className="h-full rounded-full bg-emerald-600 transition-all duration-150"
            style={{width: `${Math.max(4, Math.min(100, status.pct))}%`}}
          />
        </div>
        {status.note && (
          <div className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
            {status.note}
          </div>
        )}
        {status.currentFile && (
          <div className="text-[11px] text-slate-600 truncate">
            <span className="font-semibold text-slate-700">
              {status.phase === 'importing' ? 'Importing: ' : 'Checking: '}
            </span>
            <span className="font-mono" title={status.currentFile}>
              {status.phase === 'importing'
                ? status.currentFile
                : formatArchiveEntryName(status.currentFile)}
            </span>
          </div>
        )}
        {recentFiles.length > 0 && (
          <div className="rounded-lg border border-slate-100 bg-slate-50/80 divide-y divide-slate-100 max-h-36 overflow-y-auto">
            {recentFiles.map((f) => (
              <div
                key={f.path}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                title={f.path}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0 text-slate-800">
                  <FileCheck2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="font-mono truncate">{formatArchiveEntryName(f.path)}</span>
                </span>
                <span className="font-mono text-slate-500 tabular-nums shrink-0">
                  {formatBytes(f.bytes)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      className="max-w-2xl mx-auto px-4 py-4 sm:py-6 space-y-4"
      aria-labelledby="sync-devices-title"
    >
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs p-4 sm:p-5 space-y-4">
        {/* Top Bar (Full-page inline view, no pop-up overlay) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={busy || revokingSend || pairStatus === 'downloading'}
            onClick={handleCloseClick}
            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Trips
          </button>
          <span className="text-[11px] text-slate-500 inline-flex items-center gap-1 font-medium">
            <Lock className="w-3.5 h-3.5 text-emerald-600" />
            End-to-end encrypted
          </span>
        </div>

        {/* Title */}
        <div>
          <h2
            id="sync-devices-title"
            className="text-xl font-bold text-slate-900 flex items-center gap-2"
          >
            <ArrowLeftRight className="w-5 h-5 text-amber-600" />
            Sync Devices
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            One-time encrypted pickup · Phone ↔ Computer ↔ Phone
          </p>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            disabled={busy || pairStatus === 'downloading'}
            onClick={() => {
              setError(null);
              setScannerOpen(false);
              setTab('receive');
            }}
            className={`min-h-[40px] rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'receive'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <QrCode className="w-4 h-4 text-amber-600" />
            Receive (Show QR)
          </button>
          <button
            type="button"
            disabled={busy || pairStatus === 'downloading'}
            onClick={() => {
              setError(null);
              setScannerOpen(false);
              cleanupActivePairing();
              setTab('send');
            }}
            className={`min-h-[40px] rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'send'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Send className="w-4 h-4 text-emerald-600" />
            Send Trips
          </button>
        </div>

        {/* Offline Banner */}
        {!isOnline && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2"
          >
            <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong className="font-bold">You’re offline.</strong> Sync polling is paused and will
              resume automatically when you reconnect. You can still use{' '}
              <strong>Export ZIP / Share Backup</strong> offline via AirDrop.
            </div>
          </div>
        )}

        {/* Native iOS Missing Server URL Notice */}
        {missingNativeApiUrl && (
          <div
            role="alert"
            className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
          >
            <strong className="font-bold">Relay server URL not configured:</strong> Set{' '}
            <code className="font-mono bg-amber-100 px-1 rounded">VITE_API_BASE_URL</code> before
            running <code className="font-mono bg-amber-100 px-1 rounded">npm run cap:sync</code>{' '}
            to use wireless QR sync. Meanwhile, use{' '}
            <strong>Files &amp; Backup → Share Backup ZIP (AirDrop)</strong> offline.
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div
            role="alert"
            aria-live="assertive"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 space-y-2"
          >
            <div>{error}</div>
            {oversizedRetryKind && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const kind = oversizedRetryKind;
                  onToggleIncludeVideos(false);
                  setOversizedRetryKind(null);
                  if (kind === 'pair') {
                    void handleSendToPairedReceiver(true);
                  } else {
                    void handleCreateOneTimeSendQr(true);
                  }
                }}
                className="min-h-[34px] px-3 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold disabled:opacity-50"
              >
                Retry without videos
              </button>
            )}
          </div>
        )}

        {/* === RECEIVE TAB === */}
        {tab === 'receive' && receiveCompleted && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-2xl border border-emerald-300 bg-emerald-50 p-5 flex flex-col items-center text-center gap-3.5"
          >
            <div className="w-12 h-12 rounded-full bg-emerald-100 border border-emerald-300 flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-emerald-700" />
            </div>
            <div className="space-y-1">
              <h4 className="text-base font-bold text-slate-900">Sync Complete!</h4>
              <p className="text-xs text-emerald-900 flex items-center justify-center gap-1 font-medium">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                Decrypted locally &amp; SHA-256 verified
              </p>
            </div>
            <div className="w-full max-w-sm rounded-xl border border-emerald-200 bg-white px-4 py-3 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Total Received &amp; Verified
              </div>
              <div className="text-lg font-bold font-mono text-slate-900 tabular-nums">
                {receiveCompleted.transferredBytes && receiveCompleted.transferredBytes > 0
                  ? formatBytes(receiveCompleted.transferredBytes)
                  : '0 B'}
              </div>
              {receiveCompleted.transferredBytes && receiveCompleted.transferredBytes >= 1024 ? (
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {Math.round(receiveCompleted.transferredBytes).toLocaleString()} bytes
                </div>
              ) : null}
              <div className="pt-1.5 border-t border-slate-100 text-xs text-slate-700 space-y-0.5">
                {receiveCompleted.importedSessions.length > 0 && (
                  <div>
                    <strong>{receiveCompleted.importedSessions.length}</strong> trip(s)
                    {receiveCompleted.updatedCount > 0
                      ? ` (${receiveCompleted.newCount} new, ${receiveCompleted.updatedCount} ${
                          receiveCompleted.deltaUpdatedCount ? 'delta updated' : 'updated'
                        })`
                      : ''}{' '}
                    · <strong>{receiveCompleted.totalPoints.toLocaleString()}</strong> GPS pts ·{' '}
                    <strong>{receiveCompleted.totalMedia}</strong> media file(s)
                  </div>
                )}
                {receiveCompleted.skippedCount && receiveCompleted.skippedCount > 0 ? (
                  <div className="text-emerald-800 font-medium">
                    <strong>{receiveCompleted.skippedCount}</strong> unchanged trip(s) skipped
                    (no duplicate rewrite)
                  </div>
                ) : null}
                {receiveCompleted.restoredSettings.length > 0 && (
                  <div>
                    Restored settings: <strong>{receiveCompleted.restoredSettings.join(', ')}</strong>
                  </div>
                )}
                {receiveCompleted.importedSessions.length === 0 &&
                  !receiveCompleted.skippedCount &&
                  receiveCompleted.restoredSettings.length === 0 && (
                    <div>No new items were found in this transfer.</div>
                  )}
              </div>
            </div>
            {receiveCompleted.receivedFiles && receiveCompleted.receivedFiles.length > 0 && (
              <div className="w-full max-w-sm text-left space-y-1.5">
                <button
                  type="button"
                  onClick={() => setShowReceivedFiles((prev) => !prev)}
                  className="w-full min-h-[34px] px-3 rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50/60 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <FileCheck2 className="w-3.5 h-3.5 text-emerald-700" />
                    Verified files ({receiveCompleted.receivedFiles.length})
                  </span>
                  {showReceivedFiles ? (
                    <ChevronUp className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-emerald-700" />
                  )}
                </button>
                {showReceivedFiles && (
                  <div className="rounded-xl border border-emerald-200 bg-white divide-y divide-slate-100 max-h-40 overflow-y-auto">
                    {receiveCompleted.receivedFiles.map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
                        title={f.path}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0 text-slate-800">
                          <FileCheck2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="font-mono truncate">
                            {formatArchiveEntryName(f.path)}
                          </span>
                        </span>
                        <span className="font-mono text-slate-500 tabular-nums shrink-0">
                          {formatBytes(f.bytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {receiveCompleted.missingBaseTripIds && receiveCompleted.missingBaseTripIds.length > 0 && (
              <div className="w-full max-w-sm rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-left text-xs text-amber-950 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>{receiveCompleted.missingBaseTripIds.length} delta update(s) needed a full copy:</strong>{' '}
                  Switch the sending device to <strong>All</strong> and send once to restore the complete trip(s).
                </div>
              </div>
            )}
            {receiveCompleted.conflicts && receiveCompleted.conflicts.length > 0 && (
              <div className="w-full max-w-sm text-left space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wide text-amber-900 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Edited on both devices ({receiveCompleted.conflicts.length})
                </div>
                {receiveCompleted.conflicts.map((conflict) => {
                  const activeChoice = conflictOverrides[conflict.sessionId] ?? conflict.kept;
                  const diffs = computeTripConflictDiffs(
                    conflict.localSession,
                    conflict.incomingSession
                  );
                  return (
                    <div
                      key={conflict.sessionId}
                      className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 space-y-2 text-xs text-slate-800"
                    >
                      <div className="font-semibold text-slate-900 truncate">{conflict.title}</div>
                      <div className="text-[11px] text-amber-950">
                        Kept{' '}
                        <strong>
                          {activeChoice === 'local' ? 'this device’s version' : 'incoming version'}
                        </strong>
                        . Compare changes below before switching:
                      </div>
                      {diffs.length > 0 && (
                        <div className="rounded-lg border border-amber-200 bg-white overflow-hidden">
                          <div className="grid grid-cols-[72px_1fr_1fr] gap-1.5 px-2 py-1 bg-amber-100/70 text-[10px] font-bold uppercase tracking-wide text-amber-950">
                            <span>Field</span>
                            <span>This Device</span>
                            <span>Incoming</span>
                          </div>
                          <div className="divide-y divide-slate-100">
                            {diffs.map((d) => (
                              <div
                                key={d.label}
                                className="grid grid-cols-[72px_1fr_1fr] gap-1.5 px-2 py-1.5 text-[11px] items-start"
                              >
                                <span className="font-semibold text-slate-500">{d.label}</span>
                                <span
                                  className={`break-words ${
                                    activeChoice === 'local'
                                      ? 'font-semibold text-emerald-800'
                                      : 'text-slate-700'
                                  }`}
                                >
                                  {d.localValue}
                                </span>
                                <span
                                  className={`break-words ${
                                    activeChoice === 'incoming'
                                      ? 'font-semibold text-emerald-800'
                                      : 'text-slate-700'
                                  }`}
                                >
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
                          onClick={() => void handleResolveConflict(conflict, 'local')}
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
                          onClick={() => void handleResolveConflict(conflict, 'incoming')}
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
            {receiveCompleted.pendingDeletions && receiveCompleted.pendingDeletions.length > 0 && (
              <div className="w-full max-w-sm text-left space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-700 flex items-center gap-1.5">
                  <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                  Deleted on other device ({receiveCompleted.pendingDeletions.length})
                </div>
                {receiveCompleted.pendingDeletions.map((tomb) => {
                  const status = handledDeletionIds[tomb.id];
                  return (
                    <div
                      key={tomb.id}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 space-y-2 text-xs text-slate-800"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">
                          {tomb.title || tomb.id}
                        </span>
                        <span className="text-[10px] text-slate-500 shrink-0">
                          {new Date(tomb.deletedAt).toLocaleDateString()}
                        </span>
                      </div>
                      {status ? (
                        <div className="text-[11px] font-medium text-slate-600">
                          {status === 'deleted'
                            ? 'Deleted from this device.'
                            : 'Kept on this device.'}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleRemoteDeletion(tomb, 'delete')}
                            className="min-h-[30px] px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                          >
                            Delete Here
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRemoteDeletion(tomb, 'keep')}
                            className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-semibold"
                          >
                            Keep
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] text-slate-600 max-w-sm">
              The temporary encrypted copy has been deleted from the relay server.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {receiveCompleted.importedSessions.length === 1 && onOpenSession && (
                <button
                  type="button"
                  onClick={() => {
                    const tripId = receiveCompleted.importedSessions[0].id;
                    handleCloseClick();
                    onOpenSession(tripId);
                  }}
                  className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  Open Trip
                </button>
              )}
              <button
                type="button"
                onClick={handleCloseClick}
                className={
                  receiveCompleted.importedSessions.length === 1 && onOpenSession
                    ? 'min-h-[42px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold'
                    : 'min-h-[42px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold'
                }
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => void startReceivePairing()}
                className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Receive Another
              </button>
            </div>
          </div>
        )}

        {tab === 'receive' && !receiveCompleted && pendingSendPickup && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-800 space-y-1">
                <div className="font-bold text-sm text-slate-900">
                  Import Encrypted Transfer?
                </div>
                <p>
                  Transfer <strong className="font-mono">{pendingSendPickup.id}</strong> is ready.
                  Approve only if you just sent this transfer. It will be decrypted locally,
                  verified with SHA-256, and deleted from the relay immediately.
                </p>
                {!pendingSendPickup.key && (
                  <p className="text-amber-800 font-semibold">
                    Note: This link did not include an encryption key fragment (#k=…). It only works
                    for older unencrypted transfers.
                  </p>
                )}
              </div>
            </div>
            {busy && receiveProgress && renderReceiveProgressPanel(receiveProgress)}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmPendingPickup()}
                className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                {busy ? 'Decrypting & Importing...' : 'Approve & Import'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingSendPickup(null)}
                className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {tab === 'receive' && !receiveCompleted && !pendingSendPickup && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col items-center text-center gap-3">
              {pairStatus === 'creating' && (
                <div className="py-10 flex flex-col items-center gap-2 text-xs text-slate-600">
                  <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
                  Creating encrypted pairing QR code...
                </div>
              )}

              {(pairStatus === 'waiting' ||
                pairStatus === 'uploading' ||
                pairStatus === 'downloading') &&
                pairQrUrl && (
                  <>
                    <img
                      src={pairQrUrl}
                      alt="Encrypted device pairing QR code"
                      className="w-48 h-48 rounded-xl border border-slate-200 bg-white p-2 shadow-xs"
                    />
                    <div className="space-y-1">
                      <div className="text-sm font-bold text-slate-900">
                        {pairStatus === 'waiting'
                          ? 'Scan with your other device’s Camera'
                          : pairStatus === 'uploading'
                            ? `Receiving encrypted transfer… ${pairUploadPct}%`
                            : 'Decrypting & verifying SHA-256…'}
                      </div>
                      {pairCountdown && pairStatus !== 'downloading' && (
                        <div className="text-[11px] font-mono font-semibold text-slate-500 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Expires in {pairCountdown}
                        </div>
                      )}
                      <p className="text-xs text-slate-600 max-w-xs">
                        {pairStatus === 'waiting'
                          ? 'Scan this QR from your sending device (Camera app or Sync Devices → Scan QR). You’ll confirm before anything is sent.'
                          : pairStatus === 'uploading'
                            ? 'Receiving encrypted transfer from your other device…'
                            : 'Transfer received — decrypting, verifying SHA-256, and saving locally…'}
                      </p>
                    </div>
                    {pairStatus === 'uploading' && (
                      <div className="w-full max-w-xs h-2 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 transition-all"
                          style={{width: `${Math.max(8, pairUploadPct)}%`}}
                        />
                      </div>
                    )}
                    {pairStatus === 'downloading' &&
                      (receiveProgress ? (
                        renderReceiveProgressPanel(receiveProgress)
                      ) : (
                        <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                      ))}
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextToClipboard(pairLink);
                          if (ok) {
                            setCopiedPairLink(true);
                            window.setTimeout(() => setCopiedPairLink(false), 2000);
                          }
                        }}
                        className="min-h-[38px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedPairLink ? 'Copied Pairing Link' : 'Copy Pairing Link'}
                      </button>
                      {canNativeShare && (
                        <button
                          type="button"
                          onClick={() => void handleShareUrl(pairLink, 'Weekend Pulse Pairing Link')}
                          className="min-h-[38px] px-3.5 rounded-xl border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-900 hover:bg-sky-100 inline-flex items-center gap-1.5"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          Share Link
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={pairStatus !== 'waiting'}
                        onClick={() => void startReceivePairing()}
                        className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        New QR
                      </button>
                    </div>
                  </>
                )}

              {pairStatus === 'error' && (
                <div className="py-5 flex flex-wrap items-center justify-center gap-2.5">
                  {lastReadyBytesRef.current > 0 && pairSession && (
                    <button
                      type="button"
                      onClick={() => void handleRetryPairedDownload()}
                      className="min-h-[40px] px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Download
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void startReceivePairing()}
                    className="min-h-[40px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Generate Fresh QR Code
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-slate-500" />
                  Sender showed a QR or link first?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setScannerOpen((prev) => !prev);
                  }}
                  className="min-h-[32px] px-2.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-amber-100"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {scannerOpen ? 'Hide Camera' : 'Scan QR'}
                </button>
              </div>
              {scannerOpen && tab === 'receive' && (
                <SyncQrScanner
                  label="Scan sender QR code"
                  onScan={handleScannedQrText}
                  onCancel={() => setScannerOpen(false)}
                />
              )}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualReceiveInput}
                  onChange={(e) => setManualReceiveInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !busy && manualReceiveInput.trim()) {
                      e.preventDefault();
                      void handleManualReceiveSubmit();
                    }
                  }}
                  placeholder="https://…/?sync=123456#k=…"
                  className="flex-1 min-w-0 min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busy || !manualReceiveInput.trim()}
                  onClick={() => void handleManualReceiveSubmit()}
                  className="min-h-[40px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-45 shrink-0"
                >
                  {busy ? 'Syncing…' : 'Import'}
                </button>
              </div>
              {busy && receiveProgress && renderReceiveProgressPanel(receiveProgress)}
            </div>
          </div>
        )}

        {/* === SEND TAB === */}
        {tab === 'send' && (
          <div className="space-y-4">
            {/* Scope & content options */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  {sendScope === 'unsynced'
                    ? unsyncedSessions.length > 0
                      ? `${unsyncedSessions.length} new/edited trip(s) to send`
                      : sessions.length > 0
                        ? `All ${sessions.length} trip(s) already synced`
                        : 'No saved trips yet'
                    : sendScope === 'selected'
                      ? `${checkedIds.size} selected trip(s)`
                      : `Force resending all ${sessions.length} trip(s)`}
                </span>
                {sessions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {checkedIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setSendScope('selected')}
                        className={`min-h-[26px] px-2 rounded-lg text-[11px] font-bold border transition-colors ${
                          sendScope === 'selected'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        Selected ({checkedIds.size})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSendScope('unsynced')}
                      className={`min-h-[26px] px-2 rounded-lg text-[11px] font-bold border transition-colors ${
                        sendScope === 'unsynced'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                      }`}
                    >
                      Unsynced ({unsyncedSessions.length})
                    </button>
                    {alreadySyncedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setSendScope('all')}
                        className={`min-h-[26px] px-2 rounded-lg text-[11px] font-bold border transition-colors ${
                          sendScope === 'all'
                            ? 'bg-amber-600 text-white border-amber-600'
                            : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-50'
                        }`}
                      >
                        All ({sessions.length})
                      </button>
                    )}
                  </div>
                )}
              </div>

              {sendScope === 'unsynced' && alreadySyncedCount > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-900 flex items-start gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    {unsyncedSessions.length === 0
                      ? `No new or edited trips to re-send. ${alreadySyncedCount} already-synced trip(s) will be skipped automatically.`
                      : `Skipping ${alreadySyncedCount} already-synced trip(s) so you don’t re-send duplicates.`}
                  </span>
                </div>
              )}

              {sendScope === 'selected' && selectedAlreadySyncedCount > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  {selectedAlreadySyncedCount} of {checkedIds.size} selected trip(s) were already
                  synced. Tap <strong>Unsynced ({unsyncedSessions.length})</strong> to skip them.
                </div>
              )}

              {sendScope === 'all' && alreadySyncedCount > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  Force-resend mode: includes {alreadySyncedCount} already-synced trip(s). Unchanged
                  trips are still skipped automatically on the receiving device.
                </div>
              )}

              {targetSessionsPreview.length > 0 && (
                <div className="text-[11px] text-slate-600">
                  <span className="font-semibold text-slate-700">Sending: </span>
                  {targetSessionsPreview
                    .slice(0, 3)
                    .map((s) => s.title || s.id)
                    .join(', ')}
                  {targetSessionsPreview.length > 3
                    ? ` + ${targetSessionsPreview.length - 3} more`
                    : ''}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-slate-700 pt-0.5">
                <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeVideos}
                    onChange={(e) => onToggleIncludeVideos(e.target.checked)}
                  />
                  Include videos
                </label>
                <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeSettings}
                    onChange={(e) => setIncludeSettings(e.target.checked)}
                  />
                  Include settings, gear &amp; goals
                </label>
                {deletedTombstones.length > 0 && (
                  <label className="inline-flex items-center gap-2 font-medium cursor-pointer text-rose-800">
                    <input
                      type="checkbox"
                      checked={includeDeletions}
                      onChange={(e) => setIncludeDeletions(e.target.checked)}
                    />
                    Include {deletedTombstones.length} deleted trip(s) (asks before deleting)
                  </label>
                )}
              </div>

              {!relayResult && !pairSentDone && (changesPreview || previewLoading) && (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-slate-800">What changed</span>
                    <span className="font-mono text-slate-600 tabular-nums">
                      {previewLoading
                        ? 'Calculating…'
                        : changesPreview
                          ? `Est. ${formatBytes(changesPreview.totalEstimatedBytes)}`
                          : ''}
                    </span>
                  </div>
                  {changesPreview && (
                    <div className="space-y-1 text-[11px] text-slate-700">
                      {changesPreview.items.slice(0, 5).map((item) => (
                        <div key={item.sessionId} className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate">
                            <span
                              className={`font-semibold ${
                                item.mode === 'skip'
                                  ? 'text-slate-400'
                                  : item.mode === 'delta'
                                    ? 'text-sky-700'
                                    : 'text-emerald-700'
                              }`}
                            >
                              {item.mode === 'skip'
                                ? 'Unchanged'
                                : item.mode === 'delta'
                                  ? 'Delta'
                                  : 'New'}
                            </span>{' '}
                            <span className="text-slate-900">{item.title}</span>
                            {item.mode !== 'skip' && item.labels.length > 0 && (
                              <span className="text-slate-500"> · {item.labels.join(', ')}</span>
                            )}
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums shrink-0">
                            {item.mode === 'skip' ? '0 B' : formatBytes(item.estimatedBytes)}
                          </span>
                        </div>
                      ))}
                      {changesPreview.items.length > 5 && (
                        <div className="text-[10px] text-slate-500">
                          + {changesPreview.items.length - 5} more trip(s)
                        </div>
                      )}
                      {includeSettings && (
                        <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-slate-100">
                          <span className={changesPreview.settingsChanged ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                            {changesPreview.settingsChanged
                              ? 'Settings & goals changed (will send)'
                              : 'Settings unchanged (will skip)'}
                          </span>
                        </div>
                      )}
                      {includeDeletions && changesPreview.deletedTripCount > 0 && (
                        <div className="text-rose-700 font-medium">
                          {changesPreview.deletedTripCount} deletion(s) included (receiver will confirm)
                        </div>
                      )}
                      {includeVideos && changesPreview.totalEstimatedBytes >= MOBILE_MEMORY_WARNING_BYTES && (
                        <div className="mt-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-950">
                          <span className="inline-flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                            <span>
                              Large transfer ({formatBytes(changesPreview.totalEstimatedBytes)}). On
                              mobile browsers, video syncs may reload the tab.
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => onToggleIncludeVideos(false)}
                            className="min-h-[26px] px-2 rounded-md border border-amber-400 bg-white text-[10px] font-bold text-amber-900 hover:bg-amber-100 shrink-0"
                          >
                            Send without videos
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {pairSentDone && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2.5 text-xs text-emerald-950">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Encrypted transfer uploaded!</div>
                    <p className="text-emerald-900 mt-0.5">
                      Sent <strong>{formatTransferSize(pairSentDone.bytes)}</strong> (
                      {pairSentDone.totalFiles} file(s)
                      {pairSentDone.deltaTripCount > 0
                        ? ` · smart delta: ${pairSentDone.deltaPartsSummary.join(', ')}`
                        : ''}
                      {pairSentDone.skippedUnchangedCount > 0
                        ? ` · ${pairSentDone.skippedUnchangedCount} unchanged skipped`
                        : ''}
                      ). Your other device will merge it automatically and delete the temporary copy
                      from the server.
                    </p>
                  </div>
                </div>
                {pendingReceipt && pendingReceipt.kind === 'pair' && (
                  <div
                    className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] ${
                      pendingReceipt.confirmed
                        ? 'border-emerald-300 bg-white text-emerald-900 font-semibold'
                        : 'border-amber-300 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {pendingReceipt.confirmed ? (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          Confirmed received &amp; verified — marked synced!
                        </>
                      ) : (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700 shrink-0" />
                          Waiting for receiver to confirm download…
                        </>
                      )}
                    </span>
                    {!pendingReceipt.confirmed && (
                      <button
                        type="button"
                        onClick={() => commitPendingReceipt(pendingReceipt, Date.now(), true)}
                        className="min-h-[26px] px-2 rounded-md border border-amber-400 bg-white text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        Mark Synced Manually
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Case 1: Paired with a receiver's QR code */}
            {activeTargetPair && activeTargetPair.kind === 'pair' && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/80 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-slate-800 space-y-1">
                    <div className="font-bold text-sm text-slate-900">
                      Paired Device Ready — Confirm Send
                    </div>
                    <p>
                      Only continue if you just scanned this QR code on your receiving device. Your
                      data will be encrypted locally before uploading.
                    </p>
                    {pairCheckStatus === 'checking' && (
                      <div className="text-slate-600 inline-flex items-center gap-1.5 pt-0.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Checking pairing session…
                      </div>
                    )}
                  </div>
                </div>
                {busy && renderSendProgressBar()}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || pairCheckStatus !== 'ready' || !canSendNow}
                    onClick={() => void handleSendToPairedReceiver()}
                    className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    {progress !== null
                      ? `Encrypting & Sending ${progress}%…`
                      : targetSessionIds.length > 0
                        ? `Encrypt & Send ${targetSessionIds.length} Trip(s)`
                        : includeSettings
                          ? 'Encrypt & Send Settings Only'
                          : includeDeletions && deletedTombstones.length > 0
                            ? `Sync ${deletedTombstones.length} Deletion(s)`
                            : 'All Trips Already Synced'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (busy) {
                        uploadAbortRef.current?.abort();
                        return;
                      }
                      setActiveTargetPair(null);
                      setPairCheckStatus('idle');
                    }}
                    className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {busy ? 'Cancel Upload' : 'Cancel Pairing'}
                  </button>
                </div>
              </div>
            )}

            {/* Case 2: Standard Send -> Inline Receiver QR Scanner, Create QR, or Paste Pairing Link */}
            {!activeTargetPair && !relayResult && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setScannerOpen((prev) => !prev);
                    }}
                    className="min-h-[46px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
                  >
                    <Camera className="w-4 h-4" />
                    {scannerOpen ? 'Hide Camera' : 'Scan Receiver QR'}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !canSendNow}
                    onClick={() => void handleCreateOneTimeSendQr()}
                    className="min-h-[46px] px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <QrCode className="w-4 h-4" />
                    )}
                    {progress !== null
                      ? `Uploading ${progress}%…`
                      : targetSessionIds.length > 0
                        ? `Create Sync QR (${targetSessionIds.length})`
                        : includeSettings
                          ? 'Create Settings QR'
                          : includeDeletions && deletedTombstones.length > 0
                            ? `Create Deletion QR (${deletedTombstones.length})`
                            : 'All Trips Already Synced'}
                  </button>
                </div>

                {scannerOpen && tab === 'send' && (
                  <SyncQrScanner
                    label="Scan receiver QR code"
                    onScan={handleScannedQrText}
                    onCancel={() => setScannerOpen(false)}
                  />
                )}

                {busy && (
                  <div className="space-y-2">
                    {renderSendProgressBar()}
                    <button
                      type="button"
                      onClick={() => uploadAbortRef.current?.abort()}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      Cancel Upload
                    </button>
                  </div>
                )}

                <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                  <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-slate-500" />
                    Or paste a Pairing Link from the receiving device
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={pastePairInput}
                      onChange={(e) => setPastePairInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !busy && pastePairInput.trim()) {
                          e.preventDefault();
                          handleApplyPastedPairLink();
                        }
                      }}
                      placeholder="https://…/?pair=…#k=…"
                      className="flex-1 min-w-0 min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={busy || !pastePairInput.trim()}
                      onClick={handleApplyPastedPairLink}
                      className="min-h-[40px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-45 shrink-0"
                    >
                      Pair
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Case 3: Created one-time encrypted QR/Link for receiver to scan */}
            {relayResult && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex flex-col items-center text-center gap-3">
                {sendExpired ? (
                  <div className="py-4 space-y-2">
                    <div className="text-sm font-bold text-rose-800">Sync QR Expired</div>
                    <p className="text-xs text-slate-600 max-w-sm">
                      This one-time transfer link expired after 30 minutes. Generate a fresh QR to
                      send again.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setRelayResult(null);
                        setConfirmClearVideos(false);
                      }}
                      className="min-h-[38px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
                    >
                      Generate Fresh QR
                    </button>
                  </div>
                ) : (
                  <>
                    <img
                      src={relayResult.qrDataUrl}
                      alt={`Encrypted sync QR code ${relayResult.code}`}
                      className="w-44 h-44 rounded-xl border border-slate-200 bg-white p-2 shadow-xs"
                    />
                    <div className="space-y-1">
                      <div className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                        One-Time Encrypted Sync Ready
                      </div>
                      <div className="text-2xl font-mono font-bold tracking-[0.2em] text-slate-900">
                        {relayResult.code}
                      </div>
                      {sendCountdown && (
                        <div className="text-[11px] font-mono font-semibold text-slate-500 inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Expires in {sendCountdown}
                        </div>
                      )}
                      <p className="text-xs text-slate-600 max-w-sm">
                        Scan this QR on the receiving device (or copy the full encrypted link). It
                        self-destructs right after one download (
                        <strong>{formatTransferSize(relayResult.bytes)}</strong>
                        {relayResult.deltaTripCount > 0
                          ? ` · delta: ${relayResult.deltaPartsSummary.join(', ')}`
                          : ''}
                        {relayResult.skippedUnchangedCount > 0
                          ? ` · ${relayResult.skippedUnchangedCount} unchanged skipped`
                          : ''}
                        ).
                      </p>
                      {pendingReceipt && pendingReceipt.kind === 'relay' && (
                        <div
                          className={`mt-2 w-full max-w-sm rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-left ${
                            pendingReceipt.confirmed
                              ? 'border-emerald-300 bg-white text-emerald-900 font-semibold'
                              : 'border-amber-300 bg-amber-50 text-amber-950'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            {pendingReceipt.confirmed ? (
                              <>
                                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                Confirmed received &amp; verified — marked synced!
                              </>
                            ) : (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700 shrink-0" />
                                Waiting for receiver to confirm download…
                              </>
                            )}
                          </span>
                          {!pendingReceipt.confirmed && (
                            <button
                              type="button"
                              onClick={() => commitPendingReceipt(pendingReceipt, Date.now(), true)}
                              className="min-h-[26px] px-2 rounded-md border border-amber-400 bg-white text-[10px] font-bold text-amber-900 hover:bg-amber-100"
                            >
                              Mark Synced Manually
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {!sendExpired && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextToClipboard(relayResult.shareUrl);
                          if (ok) {
                            setCopiedSendLink(true);
                            window.setTimeout(() => setCopiedSendLink(false), 2000);
                          }
                        }}
                        className="min-h-[38px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedSendLink ? 'Copied Link' : 'Copy Encrypted Sync Link'}
                      </button>
                      {canNativeShare && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleShareUrl(relayResult.shareUrl, 'Weekend Pulse Encrypted Sync Link')
                          }
                          className="min-h-[38px] px-3.5 rounded-xl border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-900 hover:bg-sky-100 inline-flex items-center gap-1.5"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          Share
                        </button>
                      )}
                    </>
                  )}
                  {confirmClearVideos ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleClearVideosForSent(relayResult.sessionIds)}
                        className="min-h-[38px] px-3 rounded-xl bg-rose-600 text-white text-xs font-semibold"
                      >
                        Confirm Clear Videos
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearVideos(false)}
                        className="min-h-[38px] px-2.5 rounded-xl text-xs text-slate-600 hover:bg-emerald-100"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    relayResult.sessionIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setConfirmClearVideos(true)}
                        className="min-h-[38px] px-3 rounded-xl border border-rose-200 bg-white text-xs font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear Videos on Device
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    disabled={revokingSend}
                    onClick={() => void handleRevokeSendRelay()}
                    className="min-h-[38px] px-3 rounded-xl border border-rose-300 bg-rose-50 text-xs font-semibold text-rose-800 hover:bg-rose-100 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {revokingSend ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <X className="w-3.5 h-3.5" />
                    )}
                    Cancel &amp; Delete
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Resumed pending confirmation banner (persisted across screen closes / app switches) */}
        {pendingReceipt && !pairSentDone && !relayResult && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
              pendingReceipt.confirmed
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold'
                : 'border-amber-300 bg-amber-50 text-amber-950'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {pendingReceipt.confirmed ? (
                <>
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  Previous transfer confirmed received — marked synced!
                </>
              ) : (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                  Waiting for receiver to confirm your last transfer ({pendingReceipt.pendingExportedIds.length} trip(s))…
                </>
              )}
            </span>
            {!pendingReceipt.confirmed && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => commitPendingReceipt(pendingReceipt, Date.now(), true)}
                  className="min-h-[28px] px-2.5 rounded-lg border border-amber-400 bg-white text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                >
                  Mark Synced
                </button>
                <button
                  type="button"
                  onClick={() => {
                    removePendingSyncReceipt(pendingReceipt.kind, pendingReceipt.id);
                    setPendingReceipt(null);
                  }}
                  className="min-h-[28px] px-2 rounded-lg text-[11px] text-amber-900/80 hover:bg-amber-100"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {/* Recent sync activity & storage health */}
        {(() => {
          void historyVersion;
          void syncedVersion;
          const history = open ? loadSyncHistory() : [];
          const storage = open ? getSyncStorageHealth() : null;
          if (!storage || (history.length === 0 && !storage.tight && storage.snapshotCount === 0)) {
            return null;
          }
          return (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowSyncHistory((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-slate-900 text-left"
                >
                  <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>
                    Recent sync activity ({history.length}) · {formatBytes(storage.syncBytes)} metadata
                  </span>
                  {showSyncHistory ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  )}
                </button>
                {storage.tight && (
                  <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded">
                    Storage tight
                  </span>
                )}
              </div>
              {storage.warning && (
                <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  {storage.warning}
                </div>
              )}
              {showSyncHistory && (
                <div className="space-y-2 pt-1 border-t border-slate-200">
                  {history.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No recent sync events yet.</div>
                  ) : (
                    <div className="divide-y divide-slate-200/80 max-h-40 overflow-y-auto bg-white rounded-lg border border-slate-200">
                      {history.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="min-w-0 truncate text-slate-800">
                            <span
                              className={`font-semibold ${
                                entry.direction === 'sent' ? 'text-sky-700' : 'text-emerald-700'
                              }`}
                            >
                              {entry.direction === 'sent' ? 'Sent' : 'Received'}
                            </span>{' '}
                            {entry.tripCount} trip(s)
                            {entry.deltaCount ? ` (${entry.deltaCount} delta)` : ''}
                            {entry.settingsIncluded ? ' + settings' : ''}
                            {entry.status === 'manual' ? ' · manual' : ''}
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums shrink-0">
                            {entry.bytes > 0 ? `${formatBytes(entry.bytes)} · ` : ''}
                            {new Date(entry.timestamp).toLocaleTimeString([], {
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500">
                      {storage.snapshotCount} snapshot(s) · {storage.tombstoneCount} tombstone(s)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const removed = pruneStaleSyncSnapshots(new Set(sessions.map((s) => s.id)));
                          setSyncedVersion((v) => v + 1);
                          setHistoryVersion((v) => v + 1);
                          onNotice(
                            removed > 0
                              ? `Cleaned up ${removed} stale sync record(s).`
                              : 'No stale sync records found.'
                          );
                        }}
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100"
                      >
                        Clean up stale
                      </button>
                      {history.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            clearSyncHistory();
                            setHistoryVersion((v) => v + 1);
                          }}
                          className="px-2 py-1 rounded text-slate-500 hover:bg-slate-200/70"
                        >
                          Clear log
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </section>
  );
}
