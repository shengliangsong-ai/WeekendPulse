import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Link2,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {useCallback, useEffect, useRef, useState} from 'react';
import {copyTextToClipboard} from '../services/clipboard';
import {idbCache} from '../services/indexedDb';
import {getShareOrigin} from '../services/nativeBridge';
import {
  cancelReceivePairingSession,
  checkPairingReadyForSend,
  createReceivePairingSession,
  downloadAndImportPairedTransfer,
  getPairingSessionStatus,
  receiveSessionsFromTransferRelay,
  sendSessionsToPairing,
  sendSessionsToTransferRelay,
  type ReceivePairingSession,
} from '../services/syncArchiveService';
import {parseSyncLinkInput, type ParsedSyncLink} from '../services/syncCrypto';
import type {TrackingSession} from '../types/tracking';

export type SyncModalTab = 'receive' | 'send';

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
  onImportSuccess: (info: {
    importedSessions: TrackingSession[];
    totalPoints: number;
    totalMedia: number;
  }) => Promise<void> | void;
  onNotice: (text: string) => void;
  onVideosCleared: (removedClips: number, removedRecaps: number) => Promise<void> | void;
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
  onNotice,
  onVideosCleared,
}: SyncDevicesModalProps) {
  const [tab, setTab] = useState<SyncModalTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  // Receive (Show Pairing QR) state
  const [pairSession, setPairSession] = useState<ReceivePairingSession | null>(null);
  const [pairQrUrl, setPairQrUrl] = useState<string>('');
  const [pairLink, setPairLink] = useState<string>('');
  const [pairStatus, setPairStatus] = useState<
    'creating' | 'waiting' | 'uploading' | 'downloading' | 'done' | 'error'
  >('creating');
  const [pairUploadPct, setPairUploadPct] = useState<number>(0);
  const [copiedPairLink, setCopiedPairLink] = useState(false);
  const pairSessionRef = useRef<ReceivePairingSession | null>(null);
  const importedPairRef = useRef<string | null>(null);

  // Manual paste link / code in Receive tab
  const [manualReceiveInput, setManualReceiveInput] = useState('');
  // Pending confirmation when opening a sender's /?sync=... link
  const [pendingSendPickup, setPendingSendPickup] = useState<ParsedSyncLink | null>(null);

  // Send tab: active paired receiver (scanned/pasted QR)
  const [activeTargetPair, setActiveTargetPair] = useState<ParsedSyncLink | null>(null);
  const [pairCheckStatus, setPairCheckStatus] = useState<'idle' | 'checking' | 'ready' | 'error'>('idle');
  const [pastePairInput, setPastePairInput] = useState('');
  const [pairSentDone, setPairSentDone] = useState<{bytes: number; totalFiles: number} | null>(null);

  // Send tab: sender-created one-time QR/code fallback
  const [relayResult, setRelayResult] = useState<{
    code: string;
    expiresAt: number;
    bytes: number;
    totalFiles: number;
    qrDataUrl: string;
    shareUrl: string;
    sessionIds: string[];
  } | null>(null);
  const [copiedSendLink, setCopiedSendLink] = useState(false);
  const [confirmClearVideos, setConfirmClearVideos] = useState(false);

  const targetSessionIds =
    checkedIds.size > 0 ? Array.from(checkedIds) : sessions.map((s) => s.id);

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

  // Initialize modal state when opened or when an incoming QR link arrives
  useEffect(() => {
    if (!open) return;
    setError(null);
    setProgress(null);
    setPairSentDone(null);
    setConfirmClearVideos(false);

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

  // Escape key closes modal
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        cleanupActivePairing();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, cleanupActivePairing, onClose]);

  // Create a receiver pairing QR session
  const startReceivePairing = useCallback(async () => {
    cleanupActivePairing();
    setError(null);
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
    if (tab === 'receive' && !pendingSendPickup && !pairSession && pairStatus !== 'done' && pairStatus !== 'error') {
      void startReceivePairing();
    }
  }, [open, tab, pendingSendPickup, pairSession, pairStatus, startReceivePairing, cleanupActivePairing]);

  // Reset error/done state when switching to Receive after closing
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
      setConfirmClearVideos(false);
    }
  }, [open]);

  // Poll active pairing session while waiting for the other device to push
  useEffect(() => {
    if (!open || tab !== 'receive' || !pairSession || pendingSendPickup) return;
    if (pairStatus !== 'waiting' && pairStatus !== 'uploading') return;

    let cancelled = false;
    const poll = async () => {
      try {
        const status = await getPairingSessionStatus(
          pairSession.pairId,
          pairSession.receiveToken
        );
        if (cancelled) return;

        if (status.status === 'uploading') {
          setPairStatus('uploading');
          if (status.totalChunks > 0) {
            setPairUploadPct(Math.round((status.receivedCount / status.totalChunks) * 100));
          }
        } else if (status.status === 'ready' && importedPairRef.current !== pairSession.pairId) {
          importedPairRef.current = pairSession.pairId;
          setPairStatus('downloading');
          setError(null);
          try {
            const imported = await downloadAndImportPairedTransfer(
              pairSession.pairId,
              pairSession.receiveToken,
              pairSession.encryptionKey
            );
            if (cancelled) return;
            pairSessionRef.current = null;
            setPairStatus('done');
            await onImportSuccess(imported);
            onNotice(
              `Synced ${imported.importedSessions.length} trip(s), ${imported.totalPoints} GPS points, and ${imported.totalMedia} media file(s) securely.`
            );
            onClose();
          } catch (importErr) {
            if (!cancelled) {
              setPairStatus('error');
              setError(
                importErr instanceof Error
                  ? importErr.message
                  : 'Failed decrypting or importing transfer.'
              );
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          setPairStatus('error');
          setError(err instanceof Error ? err.message : 'Pairing session expired.');
        }
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 2200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, tab, pairSession, pairStatus, pendingSendPickup, onImportSuccess, onNotice, onClose]);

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

  const handleConfirmPendingPickup = async () => {
    if (!pendingSendPickup) return;
    setBusy(true);
    setError(null);
    try {
      const res = await receiveSessionsFromTransferRelay(pendingSendPickup.id, {
        key: pendingSendPickup.key,
        pickupToken: pendingSendPickup.pickupToken,
      });
      await onImportSuccess(res);
      onNotice(
        `Imported ${res.importedSessions.length} trip(s), ${res.totalPoints} GPS points, and ${res.totalMedia} media file(s).`
      );
      setPendingSendPickup(null);
      onClose();
    } catch (err) {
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
      // User accidentally pasted a receiver pairing link into Receive — guide them straight to Send
      setTab('send');
      setActiveTargetPair(parsed);
      setManualReceiveInput('');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await receiveSessionsFromTransferRelay(parsed.id, {
        key: parsed.key,
        pickupToken: parsed.pickupToken,
      });
      await onImportSuccess(res);
      onNotice(
        `Imported ${res.importedSessions.length} trip(s), ${res.totalPoints} GPS points, and ${res.totalMedia} media file(s).`
      );
      setManualReceiveInput('');
      onClose();
    } catch (err) {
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

  const handleSendToPairedReceiver = async () => {
    if (!activeTargetPair || !activeTargetPair.key || !activeTargetPair.uploadToken) return;
    if (targetSessionIds.length === 0) {
      setError('You have no saved trips to send yet.');
      return;
    }
    setBusy(true);
    setProgress(0);
    setError(null);
    try {
      const res = await sendSessionsToPairing(
        activeTargetPair.id,
        activeTargetPair.uploadToken,
        activeTargetPair.key,
        targetSessionIds,
        {
          excludeVideos: !includeVideos,
          onProgress: setProgress,
        }
      );
      setPairSentDone(res);
      setActiveTargetPair(null);
      setPairCheckStatus('idle');
      onNotice(
        `Encrypted & sent ${targetSessionIds.length} trip(s) (${(
          res.bytes /
          (1024 * 1024)
        ).toFixed(2)} MB).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed sending trips.');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleCreateOneTimeSendQr = async () => {
    if (targetSessionIds.length === 0) {
      setError('Select at least one trip to send.');
      return;
    }
    setBusy(true);
    setProgress(0);
    setError(null);
    setConfirmClearVideos(false);
    try {
      const res = await sendSessionsToTransferRelay(targetSessionIds, {
        excludeVideos: !includeVideos,
        onProgress: setProgress,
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
        expiresAt: res.expiresAt,
        bytes: res.bytes,
        totalFiles: res.totalFiles,
        qrDataUrl,
        shareUrl,
        sessionIds: targetSessionIds,
      });
      setCopiedSendLink(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create encrypted transfer.');
    } finally {
      setBusy(false);
      setProgress(null);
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
    if (busy) return;
    cleanupActivePairing();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={handleCloseClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-devices-title"
    >
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3
              id="sync-devices-title"
              className="text-lg font-bold text-slate-900 flex items-center gap-2"
            >
              <ArrowLeftRight className="w-5 h-5 text-amber-600" />
              Sync Devices
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-emerald-600" />
              End-to-end encrypted · one-time pickup · works Phone ↔ Computer ↔ Phone
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleCloseClick}
            aria-label="Close Sync Devices"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError(null);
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
            disabled={busy}
            onClick={() => {
              setError(null);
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

        {/* Error Alert */}
        {error && (
          <div
            role="alert"
            aria-live="assertive"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          >
            {error}
          </div>
        )}

        {/* === RECEIVE TAB === */}
        {tab === 'receive' && pendingSendPickup && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-800 space-y-1">
                <div className="font-bold text-sm text-slate-900">
                  Import Encrypted Trips from Another Device?
                </div>
                <p>
                  Transfer <strong className="font-mono">{pendingSendPickup.id}</strong> is ready.
                  Approve only if you just sent this transfer. It will be decrypted locally,
                  verified with SHA-256, and deleted from the relay immediately.
                </p>
                {!pendingSendPickup.key && (
                  <p className="text-amber-800 font-semibold">
                    Note: This link did not include an encryption key fragment (#k=…). It will only
                    work for older unencrypted transfers.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmPendingPickup()}
                className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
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

        {tab === 'receive' && !pendingSendPickup && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col items-center text-center gap-3">
              {pairStatus === 'creating' && (
                <div className="py-10 flex flex-col items-center gap-2 text-xs text-slate-600">
                  <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
                  Creating encrypted pairing QR code...
                </div>
              )}

              {(pairStatus === 'waiting' || pairStatus === 'uploading' || pairStatus === 'downloading') &&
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
                      <p className="text-xs text-slate-600 max-w-xs">
                        {pairStatus === 'waiting'
                          ? 'Open Weekend Pulse on your phone (or another computer) by scanning this QR. You’ll confirm before anything is sent.'
                          : 'Keep this window open for a few seconds until import finishes.'}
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
                    {pairStatus === 'downloading' && (
                      <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                    )}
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
                <div className="py-6 flex flex-col items-center gap-2.5">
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
              <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-slate-500" />
                Or paste a Sync Link copied from the sending device
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualReceiveInput}
                  onChange={(e) => setManualReceiveInput(e.target.value)}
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
            </div>
          </div>
        )}

        {/* === SEND TAB === */}
        {tab === 'send' && (
          <div className="space-y-4">
            {/* Shared options */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
              <span className="font-semibold text-slate-800">
                {checkedIds.size > 0
                  ? `${checkedIds.size} selected trip(s) ready`
                  : `All ${sessions.length} saved trip(s) ready`}
              </span>
              <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeVideos}
                  onChange={(e) => onToggleIncludeVideos(e.target.checked)}
                />
                Include videos
              </label>
            </div>

            {pairSentDone && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex items-start gap-2.5 text-xs text-emerald-950">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Encrypted transfer sent!</div>
                  <p className="text-emerald-900 mt-0.5">
                    Sent {(pairSentDone.bytes / (1024 * 1024)).toFixed(2)} MB ({pairSentDone.totalFiles}{' '}
                    file(s)). Your other device will import it automatically and delete the temporary
                    copy from the server.
                  </p>
                </div>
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
                      trips will be encrypted on this device before uploading.
                    </p>
                    {pairCheckStatus === 'checking' && (
                      <div className="text-slate-600 inline-flex items-center gap-1.5 pt-0.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Checking pairing session…
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      busy ||
                      pairCheckStatus !== 'ready' ||
                      targetSessionIds.length === 0
                    }
                    onClick={() => void handleSendToPairedReceiver()}
                    className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    {progress !== null
                      ? `Encrypting & Sending ${progress}%…`
                      : `Encrypt & Send ${targetSessionIds.length} Trip(s)`}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setActiveTargetPair(null);
                      setPairCheckStatus('idle');
                    }}
                    className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel Pairing
                  </button>
                </div>
              </div>
            )}

            {/* Case 2: Standard Send -> create QR/Link OR paste receiver's pairing link */}
            {!activeTargetPair && !relayResult && (
              <div className="space-y-3">
                <button
                  type="button"
                  disabled={busy || targetSessionIds.length === 0}
                  onClick={() => void handleCreateOneTimeSendQr()}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
                  {progress !== null
                    ? `Encrypting & Uploading ${progress}%…`
                    : `Create Encrypted Sync QR (${targetSessionIds.length} trip${
                        targetSessionIds.length === 1 ? '' : 's'
                      })`}
                </button>

                <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                  <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-slate-500" />
                    Have a Pairing Link from the receiving device?
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={pastePairInput}
                      onChange={(e) => setPastePairInput(e.target.value)}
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
                  <p className="text-xs text-slate-600 max-w-sm">
                    Scan this QR on the receiving device (or copy the full encrypted link). It
                    self-destructs right after one download (max 30 min ·{' '}
                    {(relayResult.bytes / (1024 * 1024)).toFixed(2)} MB).
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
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
                    <button
                      type="button"
                      onClick={() => setConfirmClearVideos(true)}
                      className="min-h-[38px] px-3 rounded-xl border border-rose-200 bg-white text-xs font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear Videos on Device
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRelayResult(null);
                      setConfirmClearVideos(false);
                    }}
                    className="min-h-[38px] px-3 rounded-xl text-xs font-semibold text-slate-600 hover:bg-emerald-100"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
