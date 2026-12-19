import {
  AlertTriangle,
  Battery,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  MapPin,
  Mic,
  MicOff,
  Phone,
  QrCode,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Volume2,
  VolumeX,
  MessageSquare,
} from 'lucide-react';
import QRCode from 'qrcode';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {copyTextToClipboard} from '../services/clipboard';
import {
  generateSafetyCode,
  loadSafetyConfig,
  safetyClient,
  saveSafetyConfig,
} from '../services/safetyClient';
import {trackingSessionController} from '../services/sessionManager';
import type {
  SafetyAudioClip,
  SafetyBreadcrumb,
  SafetyClientSnapshot,
  SafetyContactConfig,
  SafetyRole,
} from '../types/safety';
import type {LiveTrackingSnapshot, SpeedUnit} from '../types/tracking';

interface SafetyModeScreenProps {
  snapshot: SafetyClientSnapshot;
  trackingSnapshot: LiveTrackingSnapshot;
  speedUnit: SpeedUnit;
  initialCode?: string | null;
  initialRole?: SafetyRole | null;
  autoTriggerSos?: boolean;
  onConsumeParams?: () => void;
  onOpenLiveRoom?: () => void;
}

const HOLD_DURATION_MS = 1500;
const TRIPLE_TAP_WINDOW_MS = 1800;

function sanitizePhone(raw: string): string {
  return raw.replace(/[^\d+*#]/g, '').slice(0, 24);
}

function formatAge(timestamp: number | null | undefined, nowMs: number): string {
  if (!timestamp) return 'Waiting';
  const sec = Math.max(0, Math.round((nowMs - timestamp) / 1000));
  if (sec < 5) return 'Just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s ago`;
  const hrs = Math.floor(min / 60);
  return `${hrs}h ${min % 60}m ago`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatCoord(val: number): string {
  return val.toFixed(5);
}

function formatAccuracy(meters: number | undefined, unit: SpeedUnit): string {
  if (meters == null || !Number.isFinite(meters)) return '—';
  if (unit === 'mph') {
    const ft = Math.round(meters * 3.28084);
    return `±${ft} ft`;
  }
  return `±${Math.round(meters)} m`;
}

function base64ToBlob(base64: string, mimeType: string): Blob | null {
  try {
    const binary = window.atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], {type: mimeType || 'audio/webm'});
  } catch {
    return null;
  }
}

function audioFileExt(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

function SafetyAudioClipRow({
  clip,
  index,
  total,
}: {
  clip: SafetyAudioClip;
  index: number;
  total: number;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const blob = base64ToBlob(clip.dataBase64, clip.mimeType);
    if (!blob) {
      setUrl(null);
      return;
    }
    const objUrl = URL.createObjectURL(blob);
    setUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [clip.id, clip.dataBase64, clip.mimeType]);

  const handleDownload = () => {
    const blob = base64ToBlob(clip.dataBase64, clip.mimeType);
    if (!blob) return;
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    const stamp = new Date(clip.createdAt).toISOString().replace(/[:.]/g, '-');
    a.download = `safety-audio-${stamp}.${audioFileExt(clip.mimeType)}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
  };

  const labelNum = total - index;
  const timeStr = new Date(clip.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono font-bold text-slate-900">Clip #{labelNum}</span>
          <span className="text-slate-500">{timeStr}</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-600">{clip.durationSec}s</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-500">{formatBytes(clip.sizeBytes)}</span>
        </div>
        <button
          type="button"
          onClick={handleDownload}
          className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" />
          Download
        </button>
      </div>
      {url ? (
        <audio controls preload="metadata" src={url} className="w-full h-9" />
      ) : (
        <p className="text-xs text-rose-600">Unable to decode this audio clip.</p>
      )}
    </div>
  );
}

function SafetyBreadcrumbMap({
  breadcrumbs,
  latest,
}: {
  breadcrumbs: SafetyBreadcrumb[];
  latest: SafetyBreadcrumb | null;
}) {
  const points = useMemo(() => {
    if (breadcrumbs.length > 0) return breadcrumbs;
    return latest ? [latest] : [];
  }, [breadcrumbs, latest]);

  if (points.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 h-52 flex flex-col items-center justify-center gap-2 text-center px-4">
        <MapPin className="w-7 h-7 text-slate-400" />
        <p className="text-sm font-semibold text-slate-700">Waiting for GPS signal</p>
        <p className="text-xs text-slate-500">
          As soon as the child&apos;s phone gets a fix, their live trail appears here.
        </p>
      </div>
    );
  }

  const width = 400;
  const height = 220;
  const pad = 26;

  let minLat = points[0].lat;
  let maxLat = points[0].lat;
  let minLng = points[0].lng;
  let maxLng = points[0].lng;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }

  const latSpan = Math.max(0.0008, maxLat - minLat);
  const lngSpan = Math.max(0.0008, maxLng - minLng);

  const toX = (lng: number) =>
    pad + ((lng - minLng) / lngSpan) * (width - pad * 2);
  const toY = (lat: number) =>
    height - pad - ((lat - minLat) / latSpan) * (height - pad * 2);

  const polyline = points.map((p) => `${toX(p.lng).toFixed(1)},${toY(p.lat).toFixed(1)}`).join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const lastX = toX(last.lng);
  const lastY = toY(last.lat);

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-900 overflow-hidden relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 block"
        role="img"
        aria-label="Child live GPS breadcrumb trail"
      >
        <defs>
          <pattern id="safety-grid" width="32" height="32" patternUnits="userSpaceOnUse">
            <path
              d="M 32 0 L 0 0 0 32"
              fill="none"
              stroke="rgba(148,163,184,0.14)"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="url(#safety-grid)" />
        {points.length > 1 && (
          <polyline
            fill="none"
            stroke="#f59e0b"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polyline}
          />
        )}
        {points.length > 1 && (
          <circle
            cx={toX(first.lng)}
            cy={toY(first.lat)}
            r="5"
            fill="#10b981"
            stroke="#0f172a"
            strokeWidth="2"
          />
        )}
        {points.map((p, idx) =>
          idx === 0 || idx === points.length - 1 ? null : (
            <circle
              key={`${p.timestamp}-${idx}`}
              cx={toX(p.lng)}
              cy={toY(p.lat)}
              r="2.5"
              fill="#fcd34d"
              opacity="0.7"
            />
          )
        )}
        <circle cx={lastX} cy={lastY} r="14" fill="rgba(244,63,94,0.28)" />
        <circle
          cx={lastX}
          cy={lastY}
          r="6.5"
          fill="#f43f5e"
          stroke="#ffffff"
          strokeWidth="2.5"
        />
      </svg>
      <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-[11px] font-mono text-slate-200 pointer-events-none">
        <span className="bg-slate-950/80 px-2 py-0.5 rounded">
          {points.length} {points.length === 1 ? 'fix' : 'fixes'}
        </span>
        <span className="bg-slate-950/80 px-2 py-0.5 rounded">
          {formatCoord(last.lat)}, {formatCoord(last.lng)}
        </span>
      </div>
    </div>
  );
}

export function SafetyModeScreen({
  snapshot,
  trackingSnapshot,
  speedUnit,
  initialCode,
  initialRole,
  autoTriggerSos,
  onConsumeParams,
  onOpenLiveRoom,
}: SafetyModeScreenProps) {
  const [config, setConfig] = useState<SafetyContactConfig>(() => {
    const loaded = loadSafetyConfig();
    if (initialCode && initialCode.length >= 4) {
      return {...loaded, safetyCode: initialCode};
    }
    return loaded;
  });
  const [mode, setMode] = useState<SafetyRole>(() =>
    initialRole ? initialRole : snapshot.role === 'parent' ? 'parent' : 'child'
  );
  const [parentCodeInput, setParentCodeInput] = useState<string>(() =>
    initialCode && initialCode.length >= 4 ? initialCode : config.safetyCode
  );
  const [holdProgress, setHoldProgress] = useState(0);
  const [tapCount, setTapCount] = useState(0);
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmClearParent, setConfirmClearParent] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'parent' | 'sos' | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [customNote, setCustomNote] = useState('');

  const holdStartRef = useRef<number | null>(null);
  const holdRafRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const tapTimesRef = useRef<number[]>([]);
  const tapResetTimerRef = useRef<number | null>(null);
  const autoSosFiredRef = useRef(false);
  const paramsConsumedRef = useRef(false);

  const updateConfig = useCallback((patch: Partial<SafetyContactConfig>) => {
    setConfig((prev) => {
      const next = {...prev, ...patch};
      saveSafetyConfig(next);
      return next;
    });
  }, []);

  // Periodic age ticker (every 5s)
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  // Deep-link handling (?safety=CODE & ?sos=1)
  useEffect(() => {
    if (paramsConsumedRef.current) return;
    if (!initialCode && !initialRole && !autoTriggerSos) return;
    paramsConsumedRef.current = true;

    const cleanCode = initialCode
      ? initialCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24)
      : config.safetyCode;

    if (initialRole === 'parent' && cleanCode.length >= 4) {
      setMode('parent');
      setParentCodeInput(cleanCode);
      safetyClient.connect(cleanCode, 'parent', config.parentName || 'Parent');
    } else if (initialRole === 'child' && cleanCode.length >= 4) {
      setMode('child');
      updateConfig({safetyCode: cleanCode});
      setParentCodeInput(cleanCode);
    }

    onConsumeParams?.();
  }, [initialCode, initialRole, autoTriggerSos, config.parentName, config.safetyCode, onConsumeParams, updateConfig]);

  const fireSafetyAlert = useCallback(async () => {
    const code = config.safetyCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    if (code.length < 4) return;

    const labelName = config.childName.trim() || 'Child';
    if (
      trackingSnapshot.status === 'IDLE' ||
      trackingSnapshot.status === 'COMPLETED' ||
      trackingSnapshot.status === 'INTERRUPTED'
    ) {
      void trackingSessionController.startNewSession(`Safety Check-In — ${labelName}`);
    }

    await safetyClient.triggerSafetyAlert({
      code,
      childName: labelName,
      silentMode: config.silentMode,
      recordAudio: config.recordAudio,
      note: customNote.trim() || 'Eyes-free safety alert triggered',
      lat: trackingSnapshot.lastPoint?.latitude ?? null,
      lng: trackingSnapshot.lastPoint?.longitude ?? null,
      accuracyM: trackingSnapshot.gpsAccuracyM ?? null,
    });
  }, [
    config.childName,
    config.recordAudio,
    config.safetyCode,
    config.silentMode,
    customNote,
    trackingSnapshot.gpsAccuracyM,
    trackingSnapshot.lastPoint,
    trackingSnapshot.status,
  ]);

  // One-shot auto-trigger when opened via /?safety=CODE&sos=1 shortcut URL
  useEffect(() => {
    if (!autoTriggerSos || autoSosFiredRef.current) return;
    autoSosFiredRef.current = true;
    setMode('child');
    void fireSafetyAlert();
  }, [autoTriggerSos, fireSafetyAlert]);

  const parentMonitorUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${window.location.origin}/?safety=${encodeURIComponent(config.safetyCode)}`;
  }, [config.safetyCode]);

  const shortcutSosUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${window.location.origin}/?safety=${encodeURIComponent(config.safetyCode)}&sos=1`;
  }, [config.safetyCode]);

  useEffect(() => {
    if (!showQr || !parentMonitorUrl) return;
    let active = true;
    void QRCode.toDataURL(parentMonitorUrl, {width: 192, margin: 1})
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [showQr, parentMonitorUrl]);

  // Clean up hold animation on unmount
  useEffect(() => {
    return () => {
      if (holdRafRef.current) window.cancelAnimationFrame(holdRafRef.current);
      if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    };
  }, []);

  const cancelHold = useCallback(() => {
    holdStartRef.current = null;
    if (holdRafRef.current) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    setHoldProgress(0);
  }, []);

  const startHold = useCallback(() => {
    if (snapshot.roomState?.active && snapshot.role === 'child') return;
    holdTriggeredRef.current = false;
    holdStartRef.current = performance.now();

    const tick = (now: number) => {
      if (holdStartRef.current === null) return;
      const elapsed = now - holdStartRef.current;
      const pct = Math.min(1, elapsed / HOLD_DURATION_MS);
      setHoldProgress(pct);
      if (pct >= 1) {
        holdTriggeredRef.current = true;
        holdStartRef.current = null;
        setHoldProgress(0);
        setTapCount(0);
        tapTimesRef.current = [];
        void fireSafetyAlert();
        return;
      }
      holdRafRef.current = window.requestAnimationFrame(tick);
    };
    holdRafRef.current = window.requestAnimationFrame(tick);
  }, [fireSafetyAlert, snapshot.role, snapshot.roomState?.active]);

  const registerQuickTap = useCallback(() => {
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    if (snapshot.roomState?.active && snapshot.role === 'child') return;
    const now = Date.now();
    const recent = tapTimesRef.current.filter((t) => now - t <= TRIPLE_TAP_WINDOW_MS);
    recent.push(now);
    tapTimesRef.current = recent;
    setTapCount(recent.length);
    if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    tapResetTimerRef.current = window.setTimeout(() => {
      tapTimesRef.current = [];
      setTapCount(0);
    }, TRIPLE_TAP_WINDOW_MS);

    if (recent.length >= 3) {
      tapTimesRef.current = [];
      setTapCount(0);
      if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
      void fireSafetyAlert();
    }
  }, [fireSafetyAlert, snapshot.role, snapshot.roomState?.active]);

  const handleCopy = async (kind: 'parent' | 'sos') => {
    const target = kind === 'parent' ? parentMonitorUrl : shortcutSosUrl;
    const ok = await copyTextToClipboard(target);
    if (ok) {
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handleConnectChildStandby = () => {
    safetyClient.connect(config.safetyCode, 'child', config.childName || 'Child');
  };

  const handleConnectParent = () => {
    const clean = parentCodeInput.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    if (clean.length < 4) return;
    setParentCodeInput(clean);
    safetyClient.connect(clean, 'parent', config.parentName || 'Parent');
  };

  const handleStopAlertChild = () => {
    if (!confirmStop) {
      setConfirmStop(true);
      window.setTimeout(() => setConfirmStop(false), 4000);
      return;
    }
    setConfirmStop(false);
    safetyClient.clearAlert();
    if (trackingSnapshot.status === 'RECORDING') {
      void trackingSessionController.completeCurrentSession();
    }
  };

  const handleClearAlertParent = () => {
    if (!confirmClearParent) {
      setConfirmClearParent(true);
      window.setTimeout(() => setConfirmClearParent(false), 4000);
      return;
    }
    setConfirmClearParent(false);
    safetyClient.clearAlert();
  };

  const safePhone = sanitizePhone(config.parentPhone);
  const latestLoc = snapshot.roomState?.latestLocation ?? null;
  const fallbackLoc = trackingSnapshot.lastPoint
    ? {
        lat: trackingSnapshot.lastPoint.latitude,
        lng: trackingSnapshot.lastPoint.longitude,
      }
    : latestLoc;
  const smsBody = fallbackLoc
    ? `Safety alert from ${config.childName || 'me'}. Live map: ${parentMonitorUrl} — GPS: https://www.google.com/maps?q=${fallbackLoc.lat.toFixed(6)},${fallbackLoc.lng.toFixed(6)}`
    : `Safety alert from ${config.childName || 'me'}. Please open live monitor: ${parentMonitorUrl}`;

  const isChildAlertActive =
    snapshot.role === 'child' && Boolean(snapshot.roomState?.active);
  const isParentAlertActive =
    snapshot.role === 'parent' && Boolean(snapshot.roomState?.active);

  const reversedClips = useMemo(() => {
    const list = snapshot.roomState?.audioClips ?? [];
    return [...list].reverse();
  }, [snapshot.roomState?.audioClips]);

  const ringCircumference = 2 * Math.PI * 44;
  const ringOffset = ringCircumference * (1 - holdProgress);

  return (
    <div className="space-y-4">
      {/* Header & Role Switcher */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              snapshot.roomState?.active
                ? 'bg-rose-600 text-white animate-pulse'
                : 'bg-slate-900 text-amber-400'
            }`}
          >
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 leading-tight">
              Child Safety Mode
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Eyes-free trigger, live GPS tracking, parent alerts &amp; best-effort audio clips.
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-xl bg-slate-100 p-1 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setMode('child')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              mode === 'child'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            Child Mode
          </button>
          <button
            type="button"
            onClick={() => setMode('parent')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
              mode === 'parent'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Parent Monitor
            {isParentAlertActive && (
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
            )}
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {snapshot.errorMessage && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 flex items-center justify-between gap-2">
          <span>{snapshot.errorMessage}</span>
          <button
            type="button"
            onClick={() => safetyClient.clearError()}
            className="font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
      {snapshot.noticeMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{snapshot.noticeMessage}</span>
        </div>
      )}

      {/* ==================== CHILD MODE ==================== */}
      {mode === 'child' && (
        <div className="space-y-4">
          {/* Acknowledged Banner */}
          {isChildAlertActive && snapshot.roomState?.acknowledgedAt && (
            <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-600 text-white p-4 flex items-center gap-3 shadow-sm">
              <CheckCircle2 className="w-7 h-7 shrink-0" />
              <div>
                <p className="text-base font-bold leading-tight">
                  {snapshot.roomState.acknowledgedBy || 'Parent'} is watching
                </p>
                <p className="text-xs text-emerald-100 mt-0.5">
                  Your alert was received{' '}
                  {formatAge(snapshot.roomState.acknowledgedAt, nowMs)}. Keep your phone with you.
                </p>
              </div>
            </div>
          )}

          {/* Giant Eyes-Free Safety Pad */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                startHold();
              }}
              onPointerUp={() => {
                cancelHold();
                registerQuickTap();
              }}
              onPointerCancel={cancelHold}
              onPointerLeave={cancelHold}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                  e.preventDefault();
                  startHold();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  cancelHold();
                  registerQuickTap();
                }
              }}
              aria-label={
                isChildAlertActive
                  ? 'Safety alert active and tracking GPS'
                  : 'Eyes-free safety button: press and hold 1.5 seconds or tap 3 times quickly'
              }
              className={`w-full min-h-[230px] rounded-2xl touch-none select-none flex flex-col items-center justify-center gap-3 px-6 py-8 transition-colors focus:outline-none focus:ring-4 focus:ring-amber-400 ${
                isChildAlertActive
                  ? 'bg-rose-600 text-white shadow-inner'
                  : holdProgress > 0
                    ? 'bg-rose-700 text-white'
                    : 'bg-slate-900 hover:bg-slate-800 active:bg-rose-700 text-white'
              }`}
            >
              <div className="relative w-24 h-24 flex items-center justify-center">
                <svg className="w-24 h-24 -rotate-90" viewBox="0 0 100 100">
                  <circle
                    cx="50"
                    cy="50"
                    r="44"
                    fill="none"
                    stroke="rgba(255,255,255,0.2)"
                    strokeWidth="6"
                  />
                  {!isChildAlertActive && (
                    <circle
                      cx="50"
                      cy="50"
                      r="44"
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                    />
                  )}
                </svg>
                <div className="absolute inset-0 flex items-center justify-center">
                  {isChildAlertActive ? (
                    <ShieldAlert className="w-11 h-11 text-white animate-pulse" />
                  ) : (
                    <AlertTriangle className="w-11 h-11 text-amber-400" />
                  )}
                </div>
              </div>

              {isChildAlertActive ? (
                <>
                  <span className="text-2xl font-extrabold tracking-tight">
                    ALERT SENT — TRACKING
                  </span>
                  <span className="text-xs text-rose-100 text-center max-w-sm">
                    GPS tracking &amp; live sharing are active.
                    {snapshot.audioRecording
                      ? ' Recording 15s audio clips.'
                      : ' Audio mic unavailable.'}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-2xl font-extrabold tracking-tight text-center">
                    {holdProgress > 0 ? 'KEEP HOLDING…' : 'EYES-FREE SAFETY PAD'}
                  </span>
                  <span className="text-sm text-slate-300 text-center max-w-sm">
                    Press &amp; hold <strong className="text-white">1.5 sec</strong> OR{' '}
                    <strong className="text-white">tap 3 times quickly</strong> anywhere here.
                  </span>
                  {tapCount > 0 && (
                    <span className="px-3 py-1 rounded-full bg-amber-500 text-slate-950 text-xs font-bold">
                      Tap {tapCount} of 3…
                    </span>
                  )}
                </>
              )}
            </button>

            {/* Active Child Status Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-slate-500">Connection</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">
                  {snapshot.connectionStatus}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-slate-500">Parents Watching</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {snapshot.parentCount}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-slate-500">GPS Signal</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {trackingSnapshot.gpsStatus === 'locked'
                    ? formatAccuracy(trackingSnapshot.gpsAccuracyM ?? undefined, speedUnit)
                    : trackingSnapshot.gpsStatus.toUpperCase()}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-slate-500">Audio Clips</div>
                <div className="font-bold mt-0.5 inline-flex items-center gap-1">
                  {snapshot.audioRecording ? (
                    <span className="text-rose-600 inline-flex items-center gap-1">
                      <Mic className="w-3.5 h-3.5 animate-pulse" /> Recording
                    </span>
                  ) : (
                    <span className="text-slate-600 inline-flex items-center gap-1">
                      <MicOff className="w-3.5 h-3.5" /> Standby
                    </span>
                  )}
                </div>
              </div>
            </div>

            {snapshot.audioError && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {snapshot.audioError}
              </p>
            )}

            {/* Stop Alert / Connect Standby Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {isChildAlertActive ? (
                <button
                  type="button"
                  onClick={handleStopAlertChild}
                  className={`min-h-[44px] px-4 rounded-xl text-sm font-bold inline-flex items-center gap-2 transition-colors ${
                    confirmStop
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-slate-200 hover:bg-slate-300 text-slate-900'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {confirmStop ? 'Tap Again to Confirm I Am Safe' : "I'm Safe / Stop Alert"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectChildStandby}
                  className="min-h-[40px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-800"
                >
                  {snapshot.connectionStatus === 'connected' && snapshot.role === 'child'
                    ? 'Ready on Standby'
                    : 'Connect Standby Channel'}
                </button>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => updateConfig({silentMode: !config.silentMode})}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    config.silentMode
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  {config.silentMode ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                  Silent: {config.silentMode ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => updateConfig({recordAudio: !config.recordAudio})}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    config.recordAudio
                      ? 'border-rose-600 bg-rose-50 text-rose-800'
                      : 'border-slate-300 bg-white text-slate-700'
                  }`}
                >
                  {config.recordAudio ? (
                    <Mic className="w-3.5 h-3.5" />
                  ) : (
                    <MicOff className="w-3.5 h-3.5" />
                  )}
                  Audio: {config.recordAudio ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          </div>

          {/* Direct Backup Call / SMS Buttons */}
          {safePhone && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <a
                href={`tel:${safePhone}`}
                className="min-h-[54px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
              >
                <Phone className="w-4 h-4" />
                Call {config.parentName || 'Parent'} ({config.parentPhone})
              </a>
              <a
                href={`sms:${safePhone}?body=${encodeURIComponent(smsBody)}`}
                className="min-h-[54px] rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
              >
                <MessageSquare className="w-4 h-4" />
                Text {config.parentName || 'Parent'} Location
              </a>
            </div>
          )}

          {/* Setup & Share Links */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-4">
            <h2 className="text-sm font-bold text-slate-900">Safety Contact &amp; Share Links</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs font-semibold text-slate-600 space-y-1">
                <span>Child Name</span>
                <input
                  type="text"
                  maxLength={32}
                  value={config.childName}
                  onChange={(e) => updateConfig({childName: e.target.value})}
                  placeholder="e.g. Maya"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 font-normal focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600 space-y-1">
                <span>Parent Name</span>
                <input
                  type="text"
                  maxLength={32}
                  value={config.parentName}
                  onChange={(e) => updateConfig({parentName: e.target.value})}
                  placeholder="e.g. Mom"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 font-normal focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </label>
              <label className="text-xs font-semibold text-slate-600 space-y-1">
                <span>Parent Phone (Call/SMS backup)</span>
                <input
                  type="tel"
                  maxLength={24}
                  value={config.parentPhone}
                  onChange={(e) => updateConfig({parentPhone: e.target.value})}
                  placeholder="+1 555 0100"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 font-normal focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-slate-600 space-y-1">
                <span>Private Safety Code</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={24}
                    value={config.safetyCode}
                    onChange={(e) => {
                      const next = e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9-]/g, '')
                        .slice(0, 24);
                      updateConfig({safetyCode: next});
                    }}
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const code = generateSafetyCode();
                      updateConfig({safetyCode: code});
                      setParentCodeInput(code);
                    }}
                    className="px-3 py-2 rounded-lg border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    New
                  </button>
                </div>
              </label>

              <label className="text-xs font-semibold text-slate-600 space-y-1">
                <span>Optional Alert Message</span>
                <input
                  type="text"
                  maxLength={120}
                  value={customNote}
                  onChange={(e) => setCustomNote(e.target.value)}
                  placeholder="e.g. Walking home from school"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm text-slate-900 font-normal focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </label>
            </div>

            {/* Share Buttons */}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleCopy('parent')}
                className="min-h-[40px] px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedKey === 'parent' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'parent' ? 'Copied Parent Link!' : 'Copy Parent Monitor Link'}
              </button>
              <button
                type="button"
                onClick={() => void handleCopy('sos')}
                className="min-h-[40px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {copiedKey === 'sos' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'sos' ? 'Copied SOS Shortcut!' : 'Copy 1-Tap SOS Shortcut URL'}
              </button>
              <button
                type="button"
                onClick={() => setShowQr((v) => !v)}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <QrCode className="w-3.5 h-3.5" />
                {showQr ? 'Hide QR' : 'Parent QR Code'}
              </button>
            </div>

            {showQr && qrDataUrl && (
              <div className="flex flex-col sm:flex-row items-center gap-4 pt-2 border-t border-slate-100">
                <img
                  src={qrDataUrl}
                  alt={`QR code for parent monitor ${config.safetyCode}`}
                  className="w-36 h-36 rounded-xl border border-slate-200 bg-white p-1.5"
                />
                <div className="text-xs text-slate-600 space-y-1.5">
                  <p className="font-semibold text-slate-900">
                    Scan on parent&apos;s phone to open the live monitor
                  </p>
                  <p className="font-mono break-all text-[11px] bg-slate-50 border border-slate-200 rounded px-2 py-1">
                    {parentMonitorUrl}
                  </p>
                  <p>
                    Tip: Pin the <strong>1-Tap SOS Shortcut URL</strong> to an iPhone Action Button / Siri Shortcut or Android Home Screen for faster eyes-free launch.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== PARENT MONITOR ==================== */}
      {mode === 'parent' && (
        <div className="space-y-4">
          {/* Connect Bar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                maxLength={24}
                value={parentCodeInput}
                onChange={(e) =>
                  setParentCodeInput(
                    e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24)
                  )
                }
                placeholder="Enter Safety Code (e.g. SAFE-26XXXXXX)"
                className="flex-1 px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
              <button
                type="button"
                onClick={handleConnectParent}
                className="min-h-[44px] px-5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold shrink-0"
              >
                {snapshot.role === 'parent' && snapshot.connectionStatus === 'connected'
                  ? 'Reconnect'
                  : 'Connect & Monitor'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {snapshot.browserNotificationPermission !== 'unsupported' &&
                snapshot.browserNotificationPermission !== 'granted' && (
                  <button
                    type="button"
                    onClick={() => void safetyClient.requestNotificationPermission()}
                    className="min-h-[36px] px-3 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    Enable Browser Notifications
                  </button>
                )}
              {snapshot.browserNotificationPermission === 'granted' && (
                <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  Notifications Enabled
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  safetyClient.setSoundAlertsEnabled(!snapshot.soundAlertsEnabled)
                }
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                {snapshot.soundAlertsEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-slate-400" />
                )}
                Alert Chime: {snapshot.soundAlertsEnabled ? 'ON' : 'OFF'}
              </button>
              <span className="text-xs text-slate-500 ml-auto capitalize">
                Status: <strong>{snapshot.connectionStatus}</strong>
              </span>
            </div>
          </div>

          {/* Active Alert Banner */}
          {isParentAlertActive && snapshot.roomState && (
            <div className="rounded-2xl border-2 border-rose-600 bg-rose-600 text-white p-4 shadow-md space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="w-8 h-8 shrink-0 animate-pulse" />
                  <div>
                    <h2 className="text-lg font-extrabold leading-tight">
                      ACTIVE ALERT — {snapshot.roomState.childName || 'Child'}
                    </h2>
                    <p className="text-xs text-rose-100 mt-0.5">
                      {snapshot.roomState.note || 'Safety check-in triggered'} ·{' '}
                      {formatAge(snapshot.roomState.triggeredAt, nowMs)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    safetyClient.acknowledgeAlert(config.parentName || 'Parent')
                  }
                  className="min-h-[42px] px-4 rounded-xl bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {snapshot.roomState.acknowledgedAt
                    ? `Acknowledged (${snapshot.roomState.acknowledgedBy || 'Parent'})`
                    : 'Acknowledge Alert'}
                </button>
                <button
                  type="button"
                  onClick={handleClearAlertParent}
                  className="min-h-[42px] px-4 rounded-xl bg-rose-800 hover:bg-rose-900 text-white text-xs font-bold"
                >
                  {confirmClearParent ? 'Confirm Clear Alert' : 'Clear Alert'}
                </button>
                {onOpenLiveRoom && (
                  <button
                    type="button"
                    onClick={onOpenLiveRoom}
                    className="min-h-[42px] px-3 rounded-xl bg-rose-500/40 hover:bg-rose-500/60 text-white text-xs font-semibold"
                  >
                    Open Live Room
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Status Metrics */}
          {snapshot.role === 'parent' && snapshot.roomState && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-slate-500">State</div>
                  <div
                    className={`font-bold mt-0.5 ${
                      snapshot.roomState.active ? 'text-rose-600' : 'text-emerald-700'
                    }`}
                  >
                    {snapshot.roomState.active ? 'Alert Active' : 'Standby / Safe'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-slate-500">Last GPS Fix</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {formatAge(snapshot.roomState.latestLocation?.timestamp, nowMs)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-slate-500">Accuracy</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {formatAccuracy(snapshot.roomState.latestLocation?.accuracyM, speedUnit)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-slate-500 inline-flex items-center gap-1">
                    <Battery className="w-3.5 h-3.5" /> Battery
                  </div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {snapshot.roomState.batteryPct != null
                      ? `${snapshot.roomState.batteryPct}%`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 col-span-2 sm:col-span-1">
                  <div className="text-slate-500">Audio</div>
                  <div className="font-bold mt-0.5">
                    {snapshot.roomState.audioRecordingActive ? (
                      <span className="text-rose-600">Recording</span>
                    ) : (
                      <span className="text-slate-600">Idle</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Breadcrumb Trail Map */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Live GPS Trail
                    </h2>
                    <p className="text-xs text-slate-500">
                      {snapshot.parentCount} parent{' '}
                      {snapshot.parentCount === 1 ? 'viewer' : 'viewers'} connected ·
                      Green = start, Red = latest position
                    </p>
                  </div>
                  {snapshot.roomState.latestLocation && (
                    <a
                      href={`https://www.google.com/maps?q=${snapshot.roomState.latestLocation.lat},${snapshot.roomState.latestLocation.lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[36px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open in Google Maps
                    </a>
                  )}
                </div>

                <SafetyBreadcrumbMap
                  breadcrumbs={snapshot.roomState.breadcrumbs}
                  latest={snapshot.roomState.latestLocation}
                />
              </div>

              {/* Audio Clips */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Recorded Audio Clips (Rolling 15s)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Best-effort browser microphone capture (keeps latest 12 clips for 2 hours).
                    </p>
                  </div>
                  <span className="text-xs font-mono font-bold text-slate-600">
                    {reversedClips.length} / 12
                  </span>
                </div>

                {reversedClips.length === 0 ? (
                  <p className="text-xs text-slate-500 rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center">
                    No audio clips received yet. Clips arrive roughly every 15 seconds when microphone permission is granted on the child&apos;s device.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {reversedClips.map((clip, idx) => (
                      <SafetyAudioClipRow
                        key={clip.id}
                        clip={clip}
                        index={idx}
                        total={reversedClips.length}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Honest PWA / Browser Limitations Disclosure */}
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5">
        <p className="font-bold flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
          Important Browser &amp; Safety Limitations
        </p>
        <ul className="list-disc pl-5 space-y-1 text-amber-900 leading-relaxed">
          <li>
            As a web/PWA app, Weekend Pulse <strong>cannot silently wake a locked phone</strong> or trigger hardware buttons like native OS Emergency SOS. Keep the app open or pin the <strong>1-Tap SOS Shortcut URL</strong> to an iPhone Action Button / Siri Shortcut or Android Home Screen.
          </li>
          <li>
            <strong>Background GPS &amp; audio</strong> may pause on iOS Safari if the screen locks or the app is switched away. Use a dedicated native safety app for locked-screen emergency recording.
          </li>
          <li>
            <strong>Alerts require the parent monitor tab to be open</strong> (or allowed browser notifications). Automatic SMS/push delivery to a completely closed parent phone needs an external service (e.g., Twilio / Web Push VAPID). Always configure the <strong>Call</strong> and <strong>Text Location</strong> backup phone number above.
          </li>
          <li>
            Safety room alerts, GPS breadcrumbs, and rolling audio clips are stored temporarily in server memory for up to <strong>2 hours</strong> (cleared on server restart).
          </li>
        </ul>
      </div>
    </div>
  );
}
