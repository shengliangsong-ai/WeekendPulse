import {
  AlertTriangle,
  Battery,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  MapPin,
  Maximize2,
  MessageSquare,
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
} from 'lucide-react';
import QRCode from 'qrcode';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import lakeSunriseImg from '../assets/images/peaceful_lake_sunrise_1797697946507.jpg';
import meadowCloudsImg from '../assets/images/peaceful_meadow_clouds_1797697946813.jpg';
import {copyTextToClipboard} from '../services/clipboard';
import {getShareOrigin} from '../services/nativeBridge';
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

type PeacefulScene = 'lake' | 'meadow';

const SCENE_STORAGE_KEY = 'weekend_pulse_safety_scene';
const HOLD_DURATION_MS = 1500;
const TRIPLE_TAP_WINDOW_MS = 1800;
const EXIT_TAP_WINDOW_MS = 2500;
const EXIT_TAP_COUNT = 5;

const SCENES: Record<PeacefulScene, {label: string; src: string; alt: string}> = {
  lake: {
    label: 'Morning Lake',
    src: lakeSunriseImg,
    alt: 'Peaceful mountain lake at sunrise',
  },
  meadow: {
    label: 'Sunny Meadow',
    src: meadowCloudsImg,
    alt: 'Calm green wildflower meadow under soft clouds',
  },
};

function loadScene(): PeacefulScene {
  if (typeof window === 'undefined') return 'lake';
  try {
    return window.localStorage.getItem(SCENE_STORAGE_KEY) === 'meadow'
      ? 'meadow'
      : 'lake';
  } catch {
    return 'lake';
  }
}

function saveScene(scene: PeacefulScene): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SCENE_STORAGE_KEY, scene);
  } catch {
    // Ignore storage errors
  }
}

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

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeTrailDistanceMeters(points: SafetyBreadcrumb[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMeters(
      points[i - 1].lat,
      points[i - 1].lng,
      points[i].lat,
      points[i].lng
    );
  }
  return total;
}

function formatDistance(meters: number, unit: SpeedUnit): string {
  if (unit === 'mph') {
    const mi = meters / 1609.344;
    return mi < 0.1 ? `${Math.round(meters * 3.28084)} ft` : `${mi.toFixed(2)} mi`;
  }
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(2)} km`;
}

function estimateRecentSpeed(
  points: SafetyBreadcrumb[],
  unit: SpeedUnit
): {label: string; sub: string} {
  if (points.length < 2) return {label: '—', sub: 'Waiting for move'};
  const prev = points[points.length - 2];
  const last = points[points.length - 1];
  const dtSec = (last.timestamp - prev.timestamp) / 1000;
  if (dtSec < 1) return {label: '—', sub: 'Calculating'};
  const distM = haversineMeters(prev.lat, prev.lng, last.lat, last.lng);
  const mps = distM / dtSec;
  if (mps < 0.4) return {label: 'Stationary', sub: 'Barely moving'};
  const val = unit === 'mph' ? mps * 2.23694 : mps * 3.6;
  const unitLabel = unit === 'mph' ? 'mph' : 'km/h';
  const kind = mps >= 4.5 ? 'Vehicle?' : mps >= 2.0 ? 'Fast / bike?' : 'Walking';
  return {label: `~${val.toFixed(1)} ${unitLabel}`, sub: kind};
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSafetyGpx(
  childName: string,
  code: string,
  points: SafetyBreadcrumb[]
): string {
  const name = escapeXml(`Safety Trail - ${childName || 'Child'} (${code})`);
  const trkpts = points
    .map(
      (p) =>
        `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}"><time>${new Date(
          p.timestamp
        ).toISOString()}</time></trkpt>`
    )
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <trk>',
    `    <name>${name}</name>`,
    '    <trkseg>',
    trkpts,
    '    </trkseg>',
    '  </trk>',
    '</gpx>',
  ].join('\n');
}

function buildSafetySummaryText(
  state: NonNullable<SafetyClientSnapshot['roomState']>,
  unit: SpeedUnit
): string {
  const pts =
    state.breadcrumbs.length > 0
      ? state.breadcrumbs
      : state.latestLocation
        ? [state.latestLocation]
        : [];
  const distM = pts.length > 1 ? computeTrailDistanceMeters(pts) : 0;
  const speed = estimateRecentSpeed(pts, unit);
  const lines = [
    'WEEKEND PULSE — LOCATION & ALERT SUMMARY',
    `Code: ${state.code}`,
    `Child: ${state.childName || 'Child'}`,
    `Status: ${state.active ? 'ACTIVE ALERT' : 'Standby / Cleared'}`,
    `Note: ${state.note || '—'}`,
    `Triggered: ${state.triggeredAt ? new Date(state.triggeredAt).toLocaleString() : '—'}`,
    `Acknowledged: ${
      state.acknowledgedAt
        ? `${new Date(state.acknowledgedAt).toLocaleString()} by ${state.acknowledgedBy || 'Parent'}`
        : 'Not yet'
    }`,
    `Battery: ${state.batteryPct != null ? `${state.batteryPct}%` : '—'}`,
    `Tracked Distance: ${pts.length > 1 ? formatDistance(distM, unit) : '—'}`,
    `Estimated Movement: ${speed.label} (${speed.sub})`,
    `Audio Clips Received: ${state.audioClips.length}`,
  ];
  if (state.latestLocation) {
    lines.push(
      `Latest Coordinates: ${state.latestLocation.lat.toFixed(6)}, ${state.latestLocation.lng.toFixed(6)} (${formatAccuracy(state.latestLocation.accuracyM, unit)})`,
      `Latest Fix Time: ${new Date(state.latestLocation.timestamp).toLocaleString()}`,
      `Google Maps: https://www.google.com/maps?q=${state.latestLocation.lat.toFixed(6)},${state.latestLocation.lng.toFixed(6)}`
    );
  }
  if (pts.length > 0) {
    lines.push('', 'TIMESTAMPED BREADCRUMB LOG:');
    pts.forEach((p, idx) => {
      lines.push(
        `  ${idx + 1}. ${new Date(p.timestamp).toISOString()} — ${p.lat.toFixed(6)}, ${p.lng.toFixed(6)} (${formatAccuracy(p.accuracyM, unit)})`
      );
    });
  }
  return lines.join('\n');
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
  isLatest,
}: {
  clip: SafetyAudioClip;
  index: number;
  total: number;
  isLatest?: boolean;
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
    <div
      className={`rounded-xl border p-3 flex flex-col gap-2 ${
        isLatest ? 'border-amber-400 bg-amber-50/70' : 'border-slate-200 bg-slate-50'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono font-bold text-slate-900">Clip #{labelNum}</span>
          {isLatest && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-bold uppercase tracking-wide">
              Latest
            </span>
          )}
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

  const polyline = points
    .map((p) => `${toX(p.lng).toFixed(1)},${toY(p.lat).toFixed(1)}`)
    .join(' ');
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
      <div className="absolute bottom-2 left-2.5 right-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono text-slate-200 pointer-events-none">
        <span className="bg-slate-950/80 px-2 py-0.5 rounded">
          {points.length} {points.length === 1 ? 'fix' : 'fixes'}
          {points.length > 1
            ? ` · ${new Date(first.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })} → ${new Date(last.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}`
            : ` · ${new Date(last.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}`}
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
  const [scene, setScene] = useState<PeacefulScene>(() => loadScene());
  const [mode, setMode] = useState<SafetyRole>(() =>
    initialRole ? initialRole : snapshot.role === 'parent' ? 'parent' : 'child'
  );
  // Start in discreet full-screen peaceful photo cover when launched via SOS shortcut URL
  const [coverOpen, setCoverOpen] = useState<boolean>(() => Boolean(autoTriggerSos));
  const [exitPromptOpen, setExitPromptOpen] = useState(false);
  // Keep setup & parent instructions collapsed by default on the child view so nothing revealing shows
  const [showSetup, setShowSetup] = useState(false);
  const [parentCodeInput, setParentCodeInput] = useState<string>(() =>
    initialCode && initialCode.length >= 4 ? initialCode : config.safetyCode
  );
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmClearParent, setConfirmClearParent] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'parent' | 'sos' | 'coords' | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [customNote, setCustomNote] = useState('');
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);
  const [permCheck, setPermCheck] = useState<{
    running: boolean;
    gpsOk?: boolean;
    gpsMessage?: string;
    micOk?: boolean;
    micMessage?: string;
  }>({running: false});

  const holdTimerRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const tapTimesRef = useRef<number[]>([]);
  const tapResetTimerRef = useRef<number | null>(null);
  const exitTapTimesRef = useRef<number[]>([]);
  const autoSosFiredRef = useRef(false);
  const paramsConsumedRef = useRef(false);

  const updateConfig = useCallback((patch: Partial<SafetyContactConfig>) => {
    setConfig((prev) => {
      const next = {...prev, ...patch};
      saveSafetyConfig(next);
      if (typeof patch.silentMode === 'boolean') {
        safetyClient.setChildSilentMode(patch.silentMode);
      }
      return next;
    });
  }, []);

  // Keep safetyClient silentMode aligned with saved config
  useEffect(() => {
    safetyClient.setChildSilentMode(config.silentMode);
  }, [config.silentMode]);

  const handleSelectScene = (next: PeacefulScene) => {
    setScene(next);
    saveScene(next);
  };

  // Periodic age ticker (every 5s)
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  // Automatically re-lock Options back to the benign Photo Album when backgrounded if a 4-digit PIN is set
  useEffect(() => {
    const hasPin = (config.optionsPin ?? '').replace(/\D/g, '').length === 4;
    if (!hasPin || mode !== 'child') return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        setShowSetup(false);
        setPinModalOpen(false);
        setPinInput('');
        setPinError(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [config.optionsPin, mode]);

  // Keep screen awake & disguise browser tab title while full-screen peaceful photo cover is open
  useEffect(() => {
    if (!coverOpen || typeof window === 'undefined') return;
    const prevTitle = document.title;
    document.title = 'Photo Album';

    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;

    const acquireWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: {request: (type: 'screen') => Promise<WakeLockSentinel>};
        };
        if (disposed || typeof nav.wakeLock?.request !== 'function') return;
        sentinel = await nav.wakeLock.request('screen');
      } catch {
        // Ignore Wake Lock unsupported / battery saver rejections
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };

    void acquireWakeLock();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      document.title = prevTitle;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [coverOpen]);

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
      setCoverOpen(false);
      safetyClient.connect(cleanCode, 'parent', config.parentName || 'Parent');
    } else if (initialRole === 'child' && cleanCode.length >= 4) {
      setMode('child');
      updateConfig({safetyCode: cleanCode});
      setParentCodeInput(cleanCode);
    }

    onConsumeParams?.();
  }, [
    initialCode,
    initialRole,
    autoTriggerSos,
    config.parentName,
    config.safetyCode,
    onConsumeParams,
    updateConfig,
  ]);

  const fireSafetyAlert = useCallback(async () => {
    const code = config.safetyCode
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '')
      .slice(0, 24);
    if (code.length < 4) return;

    // Immediately show only the calm full-screen peaceful photo with zero alarming UI
    setShowSetup(false);
    setExitPromptOpen(false);
    setCoverOpen(true);

    const labelName = config.childName.trim() || 'Child';
    if (
      trackingSnapshot.status === 'IDLE' ||
      trackingSnapshot.status === 'COMPLETED' ||
      trackingSnapshot.status === 'INTERRUPTED'
    ) {
      void trackingSessionController.startNewSession(`Photo Frame — ${labelName}`);
    }

    await safetyClient.triggerSafetyAlert({
      code,
      childName: labelName,
      silentMode: config.silentMode,
      recordAudio: config.recordAudio,
      note: customNote.trim() || 'Peaceful frame alert triggered',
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
    setCoverOpen(true);
    void fireSafetyAlert();
  }, [autoTriggerSos, fireSafetyAlert]);

  const parentMonitorUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${getShareOrigin()}/?safety=${encodeURIComponent(config.safetyCode)}`;
  }, [config.safetyCode]);

  const shortcutSosUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return `${getShareOrigin()}/?safety=${encodeURIComponent(config.safetyCode)}&sos=1`;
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

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
      if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    };
  }, []);

  // Allow Escape key to open the benign exit prompt from full-screen photo cover
  useEffect(() => {
    if (!coverOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExitPromptOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [coverOpen]);

  const cancelHold = useCallback(() => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const startHold = useCallback(() => {
    if (snapshot.roomState?.active && snapshot.role === 'child') return;
    holdTriggeredRef.current = false;
    cancelHold();
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      holdTriggeredRef.current = true;
      tapTimesRef.current = [];
      void fireSafetyAlert();
    }, HOLD_DURATION_MS);
  }, [cancelHold, fireSafetyAlert, snapshot.role, snapshot.roomState?.active]);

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
    if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
    tapResetTimerRef.current = window.setTimeout(() => {
      tapTimesRef.current = [];
    }, TRIPLE_TAP_WINDOW_MS);

    if (recent.length >= 3) {
      tapTimesRef.current = [];
      if (tapResetTimerRef.current) window.clearTimeout(tapResetTimerRef.current);
      void fireSafetyAlert();
    }
  }, [fireSafetyAlert, snapshot.role, snapshot.roomState?.active]);

  const handleCornerExitTap = () => {
    const now = Date.now();
    const recent = exitTapTimesRef.current.filter((t) => now - t <= EXIT_TAP_WINDOW_MS);
    recent.push(now);
    exitTapTimesRef.current = recent;
    if (recent.length >= EXIT_TAP_COUNT) {
      exitTapTimesRef.current = [];
      setExitPromptOpen(true);
    }
  };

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
    const clean = parentCodeInput
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '')
      .slice(0, 24);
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

  const activeScene = SCENES[scene];
  const isDiscreetView = mode === 'child' && !showSetup;

  // ==================== FULL-SCREEN PEACEFUL DECOY COVER ====================
  // Renders ONLY the peaceful nature image with zero text, zero alerts, zero tracking info.
  if (coverOpen) {
    return (
      <div className="fixed inset-0 z-[9999] bg-black select-none touch-none overflow-hidden">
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
          aria-label={activeScene.alt}
          className="w-full h-full block p-0 m-0 border-0 bg-black cursor-default focus:outline-none"
        >
          <img
            src={activeScene.src}
            alt={activeScene.alt}
            draggable={false}
            className="w-full h-full object-cover pointer-events-none"
          />
        </button>

        {/* Hidden top-right exit zone: 5 quick taps within 2.5s (or press Esc) */}
        <button
          type="button"
          onClick={handleCornerExitTap}
          aria-label="Photo frame corner"
          className="absolute top-0 right-0 w-20 h-20 opacity-0 cursor-default"
        />

        {/* Benign exit prompt (no mention of safety, GPS, tracking, or recording) */}
        {exitPromptOpen && (
          <div className="absolute inset-0 bg-black/45 backdrop-blur-sm flex items-center justify-center p-6">
            <div className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-xl text-center space-y-4">
              <p className="text-base font-semibold text-slate-900">Photo Album</p>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setExitPromptOpen(false)}
                  className="min-h-[44px] w-full rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold"
                >
                  Keep Viewing
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExitPromptOpen(false);
                    setCoverOpen(false);
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold"
                >
                  Close Full Screen
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Role Switcher — stays completely benign ("Photo Album") in discreet child view */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        {isDiscreetView ? (
          <>
            <div>
              <h1 className="text-lg font-bold text-slate-900 leading-tight">
                Photo Album
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                {activeScene.label}
              </p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setCoverOpen(true)}
                className="min-h-[38px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                Full Screen
              </button>
              <button
                type="button"
                onClick={() => {
                  const pin = (config.optionsPin ?? '').replace(/\D/g, '');
                  if (pin.length === 4) {
                    setPinInput('');
                    setPinError(false);
                    setPinModalOpen(true);
                  } else {
                    setShowSetup(true);
                  }
                }}
                className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1"
              >
                Options
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  isParentAlertActive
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
                  Discreet peaceful photo pad, live GPS tracking, parent alerts &amp; audio clips.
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
          </>
        )}
      </div>

      {/* Notices & Errors — shown only outside discreet child view */}
      {!isDiscreetView && snapshot.errorMessage && (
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
      {!isDiscreetView && snapshot.noticeMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{snapshot.noticeMessage}</span>
        </div>
      )}

      {/* ==================== CHILD MODE (PEACEFUL IMAGE ONLY) ==================== */}
      {mode === 'child' && (
        <div className="space-y-4">
          {/* Peaceful Eyes-Free Image Pad — ZERO safety text, ZERO red glow, ZERO badges */}
          <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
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
              aria-label={activeScene.alt}
              className="w-full h-[380px] sm:h-[440px] rounded-xl overflow-hidden touch-none select-none block p-0 border-0 bg-slate-100 cursor-default focus:outline-none"
            >
              <img
                src={activeScene.src}
                alt={activeScene.alt}
                draggable={false}
                className="w-full h-full object-cover pointer-events-none"
              />
            </button>
          </div>

          {/* Benign Photo Picker */}
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              {(['lake', 'meadow'] as PeacefulScene[]).map((key) => {
                const item = SCENES[key];
                const active = scene === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectScene(key)}
                    className={`rounded-lg p-1 border transition-colors inline-flex items-center gap-2 pr-3 text-xs font-medium ${
                      active
                        ? 'border-slate-900 bg-white text-slate-900 shadow-sm'
                        : 'border-slate-200 bg-white/70 text-slate-600 hover:border-slate-400'
                    }`}
                  >
                    <img
                      src={item.src}
                      alt={item.label}
                      className="w-7 h-7 rounded object-cover"
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {showSetup && (
              <button
                type="button"
                onClick={() => setShowSetup(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
              >
                Hide
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Hidden Parent Setup & Controls (only visible after tapping Options) */}
          {showSetup && (
            <div className="space-y-4 pt-1">
              {/* Quiet Status Card for Parent During Setup */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Discreet Trigger Instructions (Parent Setup)
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Show the photo above and tap <strong>Hide</strong> or{' '}
                      <strong>Full Screen</strong>. Pressing &amp; holding 1.5s or tapping 3
                      times anywhere on the photo silently starts GPS tracking, audio clips,
                      and alerts the parent—with zero visual alarm. Tap the top-right corner{' '}
                      <strong>5 times</strong> (or press <strong>Esc</strong>) to exit full screen.
                    </p>
                  </div>
                </div>

                {isChildAlertActive && snapshot.roomState?.acknowledgedAt && (
                  <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      {snapshot.roomState.acknowledgedBy || 'Parent'} acknowledged your alert{' '}
                      {formatAge(snapshot.roomState.acknowledgedAt, nowMs)}.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                    <div className="text-slate-500">Status</div>
                    <div className="font-bold text-slate-900 mt-0.5">
                      {isChildAlertActive ? 'Active (Discreet)' : snapshot.connectionStatus}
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
                          <Mic className="w-3.5 h-3.5 animate-pulse" /> Rec
                          {typeof snapshot.roomState?.audioClipCount === 'number' &&
                          snapshot.roomState.audioClipCount > 0
                            ? ` (${snapshot.roomState.audioClipCount})`
                            : ''}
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

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {isChildAlertActive ? (
                    <button
                      type="button"
                      onClick={handleStopAlertChild}
                      className={`min-h-[42px] px-4 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                        confirmStop
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          : 'bg-slate-200 hover:bg-slate-300 text-slate-900'
                      }`}
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {confirmStop
                        ? 'Tap Again to Confirm I Am Safe'
                        : "I'm Safe / Stop Alert"}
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

                  <div className="flex flex-wrap items-center gap-2">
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
                    <button
                      type="button"
                      disabled={permCheck.running}
                      onClick={async () => {
                        setPermCheck({running: true});
                        const res = await safetyClient.testPermissions();
                        setPermCheck({running: false, ...res});
                      }}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 disabled:opacity-60"
                    >
                      {permCheck.running ? 'Testing…' : 'Test GPS & Mic'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSetup(false);
                        setCoverOpen(true);
                      }}
                      className="min-h-[40px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      Open Full-Screen Photo
                    </button>
                  </div>
                </div>

                {(permCheck.gpsMessage || permCheck.micMessage) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
                    <div
                      className={`rounded-lg px-3 py-2 border ${
                        permCheck.gpsOk
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      }`}
                    >
                      {permCheck.gpsOk ? '✓ ' : '✕ '}
                      {permCheck.gpsMessage}
                    </div>
                    <div
                      className={`rounded-lg px-3 py-2 border ${
                        permCheck.micOk
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      }`}
                    >
                      {permCheck.micOk ? '✓ ' : '✕ '}
                      {permCheck.micMessage}
                    </div>
                  </div>
                )}
              </div>

              {/* Direct Backup Call / SMS Buttons */}
              {safePhone && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <a
                    href={`tel:${safePhone}`}
                    className="min-h-[50px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
                  >
                    <Phone className="w-4 h-4" />
                    Call {config.parentName || 'Parent'} ({config.parentPhone})
                  </a>
                  <a
                    href={`sms:${safePhone}?body=${encodeURIComponent(smsBody)}`}
                    className="min-h-[50px] rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
                  >
                    <MessageSquare className="w-4 h-4" />
                    Text {config.parentName || 'Parent'} Location
                  </a>
                </div>
              )}

              {/* Setup & Share Links */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-4">
                <h2 className="text-sm font-bold text-slate-900">
                  Safety Contact &amp; Share Links
                </h2>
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
                    <span>Optional 4-Digit Options PIN (locks Setup)</span>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={config.optionsPin ?? ''}
                      onChange={(e) =>
                        updateConfig({
                          optionsPin: e.target.value.replace(/\D/g, '').slice(0, 4),
                        })
                      }
                      placeholder="Leave blank for none"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono text-slate-900 font-normal focus:outline-none focus:ring-2 focus:ring-amber-400"
                    />
                  </label>
                  <label className="text-xs font-semibold text-slate-600 space-y-1">
                    <span>Child Phone (for Parent Call button)</span>
                    <input
                      type="tel"
                      maxLength={24}
                      value={config.childPhone ?? ''}
                      onChange={(e) => updateConfig({childPhone: e.target.value})}
                      placeholder="Optional"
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
                    {copiedKey === 'parent'
                      ? 'Copied Parent Link!'
                      : 'Copy Parent Monitor Link'}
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
                    {copiedKey === 'sos'
                      ? 'Copied SOS Shortcut!'
                      : 'Copy 1-Tap Discreet Launch URL'}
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
                        Tip: Pin the <strong>1-Tap Discreet Launch URL</strong> to an iPhone
                        Action Button / Siri Shortcut or Android Home Screen to jump straight
                        into the peaceful photo frame and silently alert the parent.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Honest Browser / OS Safety Limitations (only inside Setup) */}
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  Important Browser &amp; Safety Limitations
                </p>
                <ul className="list-disc pl-5 space-y-1 text-amber-900 leading-relaxed">
                  <li>
                    While this app shows only a peaceful photo, iOS and Android display
                    <strong> built-in OS privacy dots</strong> (microphone/location indicators)
                    that no website or app is allowed to hide.
                  </li>
                  <li>
                    This is a best-effort check-in tool, <strong>not a replacement for 911</strong>{' '}
                    or native phone Emergency SOS. Browsers cannot silently wake a locked phone
                    or guarantee background GPS/audio after the screen locks on iOS Safari.
                  </li>
                  <li>
                    Parent alerts require the <strong>Parent Monitor tab to stay open</strong>{' '}
                    (or allowed browser notifications). Safety room data stays in server memory
                    for up to <strong>2 hours</strong>.
                  </li>
                </ul>
              </div>
            </div>
          )}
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
                    e.target.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9-]/g, '')
                      .slice(0, 24)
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
                {sanitizePhone(config.childPhone ?? '') && (
                  <a
                    href={`tel:${sanitizePhone(config.childPhone ?? '')}`}
                    className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Phone className="w-4 h-4" />
                    Call {snapshot.roomState.childName || 'Child'}
                  </a>
                )}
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
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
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
                  <div className="text-slate-500">Movement</div>
                  {(() => {
                    const est = estimateRecentSpeed(
                      snapshot.roomState.breadcrumbs,
                      speedUnit
                    );
                    return (
                      <div className="font-bold text-slate-900 mt-0.5 leading-tight">
                        <span>{est.label}</span>
                        <span className="block text-[10px] font-normal text-slate-500">
                          {est.sub}
                        </span>
                      </div>
                    );
                  })()}
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="text-slate-500">Accuracy</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {formatAccuracy(snapshot.roomState.latestLocation?.accuracyM, speedUnit)}
                  </div>
                </div>
                <div
                  className={`rounded-xl border p-3 ${
                    snapshot.roomState.batteryPct != null &&
                    snapshot.roomState.batteryPct <= 10
                      ? 'border-rose-500 bg-rose-50'
                      : snapshot.roomState.batteryPct != null &&
                          snapshot.roomState.batteryPct <= 20
                        ? 'border-amber-400 bg-amber-50'
                        : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="text-slate-500 inline-flex items-center gap-1">
                    <Battery className="w-3.5 h-3.5" /> Battery
                  </div>
                  <div
                    className={`font-bold mt-0.5 ${
                      snapshot.roomState.batteryPct != null &&
                      snapshot.roomState.batteryPct <= 10
                        ? 'text-rose-700 animate-pulse'
                        : snapshot.roomState.batteryPct != null &&
                            snapshot.roomState.batteryPct <= 20
                          ? 'text-amber-800'
                          : 'text-slate-900'
                    }`}
                  >
                    {snapshot.roomState.batteryPct != null
                      ? `${snapshot.roomState.batteryPct}%${
                          snapshot.roomState.batteryPct <= 20 ? ' LOW' : ''
                        }`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3">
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
                {snapshot.roomState.active && (() => {
                  const lastTs =
                    snapshot.roomState.latestLocation?.timestamp ??
                    snapshot.roomState.triggeredAt ??
                    0;
                  const staleSec = lastTs ? Math.round((nowMs - lastTs) / 1000) : 0;
                  if (staleSec < 25) return null;
                  return (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                      <span>
                        <strong>Signal stale ({staleSec}s):</strong> Showing last known
                        position. Phone may have locked, lost GPS, or entered low signal.
                      </span>
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Live GPS Trail
                    </h2>
                    <p className="text-xs text-slate-500">
                      {snapshot.parentCount} parent{' '}
                      {snapshot.parentCount === 1 ? 'viewer' : 'viewers'} connected ·{' '}
                      {snapshot.roomState.breadcrumbs.length > 1
                        ? `${formatDistance(
                            computeTrailDistanceMeters(snapshot.roomState.breadcrumbs),
                            speedUnit
                          )} tracked · `
                        : ''}
                      Green = start, Red = latest position
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {snapshot.roomState.latestLocation && (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            const loc = snapshot.roomState!.latestLocation!;
                            const text = [
                              `Location for ${snapshot.roomState!.childName || 'Child'} (${snapshot.roomState!.code})`,
                              `Coordinates: ${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)}`,
                              `Accuracy: ${formatAccuracy(loc.accuracyM, speedUnit)}`,
                              `Updated: ${new Date(loc.timestamp).toLocaleString()}`,
                              `Map: https://www.google.com/maps?q=${loc.lat.toFixed(6)},${loc.lng.toFixed(6)}`,
                            ].join('\n');
                            const ok = await copyTextToClipboard(text);
                            if (ok) {
                              setCopiedKey('coords');
                              window.setTimeout(() => setCopiedKey(null), 2000);
                            }
                          }}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          {copiedKey === 'coords' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedKey === 'coords' ? 'Copied!' : 'Copy Coords'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const pts =
                              snapshot.roomState!.breadcrumbs.length > 0
                                ? snapshot.roomState!.breadcrumbs
                                : [snapshot.roomState!.latestLocation!];
                            const gpx = buildSafetyGpx(
                              snapshot.roomState!.childName,
                              snapshot.roomState!.code,
                              pts
                            );
                            const blob = new Blob([gpx], {type: 'application/gpx+xml'});
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                            a.download = `safety-trail-${snapshot.roomState!.code}-${stamp}.gpx`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Export GPX
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const txt = buildSafetySummaryText(snapshot.roomState!, speedUnit);
                            const blob = new Blob([txt], {type: 'text/plain;charset=utf-8'});
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                            a.download = `safety-summary-${snapshot.roomState!.code}-${stamp}.txt`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Export TXT
                        </button>
                        <a
                          href={`https://www.google.com/maps?q=${snapshot.roomState.latestLocation.lat},${snapshot.roomState.latestLocation.lng}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[36px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Open in Google Maps
                        </a>
                      </>
                    )}
                  </div>
                </div>

                <SafetyBreadcrumbMap
                  breadcrumbs={snapshot.roomState.breadcrumbs}
                  latest={snapshot.roomState.latestLocation}
                />
              </div>

              {/* Audio Clips */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Recorded Audio Clips (Rolling 15s)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Best-effort browser microphone capture (keeps latest 12 clips for 2 hours).
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {reversedClips.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          reversedClips.forEach((clip, idx) => {
                            window.setTimeout(() => {
                              const blob = base64ToBlob(clip.dataBase64, clip.mimeType);
                              if (!blob) return;
                              const dlUrl = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = dlUrl;
                              const stamp = new Date(clip.createdAt)
                                .toISOString()
                                .replace(/[:.]/g, '-');
                              a.download = `safety-audio-${stamp}.${audioFileExt(clip.mimeType)}`;
                              document.body.appendChild(a);
                              a.click();
                              a.remove();
                              window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1000);
                            }, idx * 350);
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download All
                      </button>
                    )}
                    <span className="text-xs font-mono font-bold text-slate-600">
                      {reversedClips.length} / 12
                    </span>
                  </div>
                </div>

                {reversedClips.length === 0 ? (
                  <p className="text-xs text-slate-500 rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center">
                    No audio clips received yet. Clips arrive roughly every 15 seconds when
                    microphone permission is granted on the child&apos;s device.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {reversedClips.map((clip, idx) => (
                      <SafetyAudioClipRow
                        key={clip.id}
                        clip={clip}
                        index={idx}
                        total={reversedClips.length}
                        isLatest={idx === 0 && nowMs - clip.createdAt <= 25_000}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Honest Browser / OS Safety Limitations (Parent Monitor) */}
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5">
            <p className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              Important Browser &amp; Safety Limitations
            </p>
            <ul className="list-disc pl-5 space-y-1 text-amber-900 leading-relaxed">
              <li>
                On the child&apos;s phone, the safety trigger displays only a peaceful photo,
                but iOS and Android still show <strong>built-in OS location/mic dots</strong>{' '}
                that web apps cannot hide.
              </li>
              <li>
                This is a best-effort personal check-in tool, <strong>not a replacement for 911</strong>{' '}
                or native phone Emergency SOS. Background GPS/audio may pause when the child&apos;s
                screen locks.
              </li>
              <li>
                Keep this <strong>Parent Monitor tab open</strong> (with browser notifications
                enabled). Safety room state and rolling audio clips are kept in temporary server
                memory for up to <strong>2 hours</strong>.
              </li>
            </ul>
          </div>
        </div>
      )}

      {/* Benign Album Code Modal (when optional 4-digit PIN is configured) */}
      {pinModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-6"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setPinModalOpen(false);
              setPinInput('');
              setPinError(false);
            }
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const expected = (config.optionsPin ?? '').replace(/\D/g, '');
              if (pinInput === expected) {
                setPinModalOpen(false);
                setPinInput('');
                setPinError(false);
                setShowSetup(true);
              } else {
                setPinError(true);
                setPinInput('');
              }
            }}
            className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-xl space-y-4"
          >
            <div className="text-center space-y-1">
              <p className="text-base font-semibold text-slate-900">Album Code</p>
              <p className="text-xs text-slate-500">Enter 4-digit code to view options</p>
            </div>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              maxLength={4}
              value={pinInput}
              onChange={(e) => {
                setPinError(false);
                setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4));
              }}
              placeholder="••••"
              className="w-full text-center tracking-[0.6em] text-xl font-mono px-4 py-3 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
            {pinError && (
              <p className="text-xs text-center text-rose-600 font-medium">Try again</p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setPinModalOpen(false);
                  setPinInput('');
                  setPinError(false);
                }}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 min-h-[42px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold"
              >
                Open
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
