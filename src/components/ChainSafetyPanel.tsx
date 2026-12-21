import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Link2,
  MapPin,
  Radio,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  haversineMeters,
} from '../services/gpsFilter';
import {
  analyzeChainSafety,
  buildRollCallSummary,
  formatMetersCompact,
  HOP_RANGE_OPTIONS_M,
  ROLL_CALL_OK_PREFIX,
  ROLL_CALL_PREFIX,
} from '../services/meshChainSafety';
import {
  getNativeCapabilities,
  triggerHaptic,
} from '../services/nativeBridge';
import type {LiveChatMessage, LiveRoomPeer} from '../types/liveRoom';
import type {SpeedUnit} from '../types/tracking';

interface ChainSafetyPanelProps {
  roomId: string | null;
  peers: LiveRoomPeer[];
  messages: LiveChatMessage[];
  selfPeerId: string | null;
  speedUnit: SpeedUnit;
  hopRangeM: number;
  onChangeHopRangeM: (meters: number) => void;
  shareLocationEnabled: boolean;
  onToggleShareLocation: (enabled: boolean) => void;
  onSendRoomMessage?: (text: string) => void;
}

const VOICE_ALERT_KEY = 'weekend_pulse_chain_voice_alert_v1';

function loadVoiceAlertPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(VOICE_ALERT_KEY) === '1';
  } catch {
    return false;
  }
}

function saveVoiceAlertPref(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_ALERT_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function formatPeerDistance(meters: number, unit: SpeedUnit): string {
  const val = unit === 'mph' ? meters / 1609.344 : meters / 1000;
  const label = distanceUnitLabel(unit);
  if (val >= 100) return `${Math.round(val).toLocaleString()} ${label}`;
  return `${formatDistance(meters, unit)} ${label}`;
}

function formatAgeLabel(ageSec: number): string {
  if (ageSec < 60) return `${ageSec}s ago`;
  return `${Math.round(ageSec / 60)}m ago`;
}

export function ChainSafetyPanel({
  roomId,
  peers,
  messages,
  selfPeerId,
  speedUnit,
  hopRangeM,
  onChangeHopRangeM,
  shareLocationEnabled,
  onToggleShareLocation,
  onSendRoomMessage,
}: ChainSafetyPanelProps) {
  const [voiceAlertsEnabled, setVoiceAlertsEnabled] = useState<boolean>(() =>
    loadVoiceAlertPref()
  );
  const [mapView, setMapView] = useState<'chain' | 'pins'>('chain');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastAlertedKeyRef = useRef<string | null>(null);
  const capabilities = useMemo(() => getNativeCapabilities(), []);

  // Periodically tick so stale GPS detection (>60s) updates automatically even if no new messages arrive
  const hasAnyLocations = useMemo(
    () => peers.some((p) => Boolean(p.location)),
    [peers]
  );
  useEffect(() => {
    if (!hasAnyLocations) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, [hasAnyLocations]);

  const analysis = useMemo(
    () => analyzeChainSafety(peers, selfPeerId, hopRangeM, {nowMs}),
    [peers, selfPeerId, hopRangeM, nowMs]
  );

  const rollCall = useMemo(
    () => buildRollCallSummary(messages, peers, selfPeerId),
    [messages, peers, selfPeerId]
  );

  // Trigger tactile haptic + optional spoken cue when entering separation state
  useEffect(() => {
    const selfAlert = analysis.selfAlert;
    const alertKey = selfAlert
      ? `${roomId ?? ''}:self:${selfAlert.nearestMainPeerId ?? 'none'}`
      : null;

    if (!alertKey) {
      lastAlertedKeyRef.current = null;
      return;
    }

    if (lastAlertedKeyRef.current === alertKey) return;
    lastAlertedKeyRef.current = alertKey;

    triggerHaptic('medium');

    if (
      voiceAlertsEnabled &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      try {
        window.speechSynthesis.cancel();
        const distText =
          selfAlert?.distanceToMainM != null
            ? `${Math.round(selfAlert.distanceToMainM)} meters`
            : '';
        const dirText = selfAlert?.compassDir ? `heading ${selfAlert.compassDir}` : '';
        const target = selfAlert?.nearestMainPeerName ?? 'the main group';
        const utterance = new SpeechSynthesisUtterance(
          `Team safety alert. You are out of peer range. Walk ${dirText} ${distText} back toward ${target}.`
        );
        utterance.rate = 1.02;
        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore speech synthesis errors on restricted mobile browsers
      }
    }
  }, [analysis.selfAlert, roomId, voiceAlertsEnabled]);

  const toggleVoiceAlerts = () => {
    setVoiceAlertsEnabled((prev) => {
      const next = !prev;
      saveVoiceAlertPref(next);
      return next;
    });
  };

  // Compute SVG layout positions for all peers with GPS (including stale pins drawn in gray)
  const chartLayout = useMemo(() => {
    const located = peers
      .filter((p) => Boolean(p.location))
      .sort((a, b) => {
        if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
        return a.id.localeCompare(b.id);
      });

    if (located.length === 0) {
      return {
        nodes: [] as Array<{
          peer: LiveRoomPeer;
          label: string;
          x: number;
          y: number;
          inMain: boolean;
          isStale: boolean;
          ageSec: number;
          isSelf: boolean;
        }>,
        byId: new Map<string, {x: number; y: number}>(),
        selfPeer: null as LiveRoomPeer | null,
        isRemoteMultiCity: false,
      };
    }

    const lats = located.map((p) => p.location!.lat);
    const lngs = located.map((p) => p.location!.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const spanLat = Math.max(0.0008, maxLat - minLat);
    const spanLng = Math.max(0.0008, maxLng - minLng);
    const mainSet = new Set(analysis.mainGroupIds);
    const staleSet = new Set(analysis.stalePeerIds);
    const statusMap = new Map(analysis.peerStatuses.map((s) => [s.peerId, s]));

    let maxSpreadM = 0;
    for (let i = 0; i < located.length; i++) {
      for (let j = i + 1; j < located.length; j++) {
        const d = haversineMeters(
          located[i].location!.lat,
          located[i].location!.lng,
          located[j].location!.lat,
          located[j].location!.lng
        );
        if (d > maxSpreadM) maxSpreadM = d;
      }
    }

    const byId = new Map<string, {x: number; y: number}>();
    const nodes = located.map((peer, idx) => {
      const loc = peer.location!;
      const nx =
        located.length === 1 || maxLng - minLng < 1e-6
          ? 0.5
          : (loc.lng - minLng) / spanLng;
      const ny =
        located.length === 1 || maxLat - minLat < 1e-6
          ? 0.5
          : 1 - (loc.lat - minLat) / spanLat;
      const x = 40 + nx * 320;
      const y = 30 + ny * 130;
      byId.set(peer.id, {x, y});
      return {
        peer,
        label: statusMap.get(peer.id)?.label ?? `p${idx + 1}`,
        x,
        y,
        inMain: mainSet.has(peer.id),
        isStale: staleSet.has(peer.id),
        ageSec: Math.max(0, Math.round((nowMs - loc.updatedAt) / 1000)),
        isSelf: peer.id === selfPeerId,
      };
    });

    const selfPeer = located.find((p) => p.id === selfPeerId) ?? null;
    return {nodes, byId, selfPeer, isRemoteMultiCity: maxSpreadM > 50_000};
  }, [peers, analysis.mainGroupIds, analysis.stalePeerIds, analysis.peerStatuses, selfPeerId, nowMs]);

  const statusBadge = (() => {
    if (analysis.locatedPeerCount < 2) {
      if (analysis.stalePeerCount > 0) {
        return {
          label: `${analysis.stalePeerCount} Stale GPS`,
          className: 'bg-slate-100 text-slate-700 border-slate-300',
          icon: AlertTriangle,
        };
      }
      return {
        label: 'Waiting for Peers',
        className: 'bg-slate-100 text-slate-600 border-slate-200',
        icon: Radio,
      };
    }
    if (analysis.selfIsolated) {
      return {
        label: 'Separated — Walk Back',
        className: 'bg-rose-100 text-rose-900 border-rose-300',
        icon: ShieldAlert,
      };
    }
    if (analysis.isolatedPeers.length > 0) {
      return {
        label: `${analysis.isolatedPeers.length} Out of Range`,
        className: 'bg-amber-100 text-amber-950 border-amber-300',
        icon: AlertTriangle,
      };
    }
    if (analysis.hasWeakLink) {
      return {
        label: 'Chain Stretching',
        className: 'bg-amber-50 text-amber-900 border-amber-200',
        icon: AlertTriangle,
      };
    }
    return {
      label: 'All Connected',
      className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      icon: ShieldCheck,
    };
  })();

  const StatusIcon = statusBadge.icon;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <Link2 className="w-4 h-4 text-emerald-600" />
          <h2 className="text-sm font-bold text-slate-900">
            Team Chain Safety &amp; Map
          </h2>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusBadge.className}`}
          >
            <StatusIcon className="w-3 h-3" />
            {statusBadge.label}
          </span>
          {chartLayout.isRemoteMultiCity && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold uppercase tracking-wider">
              Multi-City
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Unified Chain vs Pins Map Switcher */}
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setMapView('chain')}
              className={`px-2 py-1 rounded-md transition-colors ${
                mapView === 'chain'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Chain
            </button>
            <button
              type="button"
              onClick={() => setMapView('pins')}
              className={`px-2 py-1 rounded-md transition-colors ${
                mapView === 'pins'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pins
            </button>
          </div>

          <button
            type="button"
            onClick={toggleVoiceAlerts}
            aria-label={voiceAlertsEnabled ? 'Mute voice separation alerts' : 'Enable voice separation alerts'}
            className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 ${
              voiceAlertsEnabled
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {voiceAlertsEnabled ? (
              <Volume2 className="w-3.5 h-3.5" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleShareLocation(!shareLocationEnabled)}
            className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 ${
              shareLocationEnabled
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <MapPin className="w-3.5 h-3.5" />
            {shareLocationEnabled ? 'Sharing GPS' : 'Share GPS'}
          </button>
        </div>
      </div>

      {/* High-contrast Self Separation Alert */}
      {analysis.selfAlert && (
        <div className="rounded-xl border-2 border-rose-500 bg-rose-50 p-3.5 text-rose-950 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-bold">
                  Cannot reach main team — walk back now
                </div>
                <p className="text-xs text-rose-900">
                  Move{' '}
                  {analysis.selfAlert.compassDir ? (
                    <strong className="font-mono">{analysis.selfAlert.compassDir}</strong>
                  ) : (
                    'back'
                  )}{' '}
                  {analysis.selfAlert.bearingDeg != null && (
                    <span className="font-mono">({Math.round(analysis.selfAlert.bearingDeg)}°) </span>
                  )}
                  {analysis.selfAlert.distanceToMainM != null && (
                    <>
                      about{' '}
                      <strong className="font-mono">
                        {formatMetersCompact(analysis.selfAlert.distanceToMainM)}
                      </strong>{' '}
                    </>
                  )}
                  toward{' '}
                  <strong>{analysis.selfAlert.nearestMainPeerName ?? 'the main group'}</strong>{' '}
                  to rejoin the {formatMetersCompact(hopRangeM)} safe peer range.
                </p>
              </div>
            </div>
            {analysis.selfAlert.bearingDeg != null && (
              <div className="w-10 h-10 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0">
                <Compass
                  className="w-5 h-5"
                  style={{
                    transform: `rotate(${Math.round(analysis.selfAlert.bearingDeg)}deg)`,
                  }}
                />
              </div>
            )}
          </div>
          {onSendRoomMessage && (
            <button
              type="button"
              onClick={() =>
                onSendRoomMessage(
                  `⚠️ Separated from main team — heading back ${analysis.selfAlert?.compassDir ?? ''} (~${Math.round(analysis.selfAlert?.distanceToMainM ?? 0)} m) toward ${analysis.selfAlert?.nearestMainPeerName ?? 'group'}.`
                )
              }
              className="min-h-[34px] px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
            >
              Send Regroup Alert to Team
            </button>
          )}
        </div>
      )}

      {/* Teammate Out-of-Range Warning (when self is in the main group) */}
      {!analysis.selfAlert && analysis.isolatedPeers.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {analysis.isolatedPeers.length === 1
                ? '1 hiker lost link with the main chain'
                : `${analysis.isolatedPeers.length} hikers lost link with the main chain`}
            </span>
          </div>
          <div className="space-y-1">
            {analysis.isolatedPeers.map((alert) => (
              <div key={alert.peerId} className="text-[11px] flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>{alert.peerName}</strong> is{' '}
                  <strong className="font-mono">
                    {alert.distanceToMainM != null
                      ? formatMetersCompact(alert.distanceToMainM)
                      : 'out of range'}
                  </strong>{' '}
                  from {alert.nearestMainPeerName ?? 'main group'}
                  {alert.compassDir ? ` (should walk ${alert.compassDir})` : ''}
                </span>
              </div>
            ))}
          </div>
          {onSendRoomMessage && (
            <button
              type="button"
              onClick={() => {
                const first = analysis.isolatedPeers[0];
                onSendRoomMessage(
                  `⚠️ Hold up & regroup — ${first.peerName} is ${Math.round(first.distanceToMainM ?? 0)} m outside the chain range.`
                );
              }}
              className="min-h-[30px] px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold"
            >
              Ask Team to Pause &amp; Regroup
            </button>
          )}
        </div>
      )}

      {/* Roll Call Check-In Bar */}
      {onSendRoomMessage && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <UserCheck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
            {rollCall.active ? (
              <span className="text-[11px] text-slate-700">
                <strong className="text-slate-900">
                  Roll Call: {rollCall.checkedInIds.length}/{peers.length} OK
                </strong>
                {rollCall.waitingPeers.length > 0 ? (
                  <span className="text-amber-800 ml-1">
                    · Waiting: {rollCall.waitingPeers.map((p) => p.name).join(', ')}
                  </span>
                ) : (
                  <span className="text-emerald-700 font-semibold ml-1">
                    · Everyone confirmed
                  </span>
                )}
              </span>
            ) : (
              <span className="text-[11px] text-slate-600">
                Need a quick headcount? Start a team Roll Call.
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {rollCall.active && !rollCall.selfCheckedIn && (
              <button
                type="button"
                onClick={() => onSendRoomMessage(`${ROLL_CALL_OK_PREFIX} I'm OK & checking in.`)}
                className="min-h-[28px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" />
                I&apos;m OK
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onSendRoomMessage(
                  `${ROLL_CALL_PREFIX} Team check-in — tap "I'm OK" if you're safe.`
                )
              }
              className="min-h-[28px] px-2.5 rounded-lg border border-sky-200 bg-white hover:bg-sky-50 text-sky-900 text-[11px] font-semibold"
            >
              {rollCall.active ? 'New Roll Call' : 'Roll Call'}
            </button>
          </div>
        </div>
      )}

      {/* Hop Range Selector & Summary Metrics (Chain mode) */}
      {mapView === 'chain' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-slate-600 mr-1">Safe hop range:</span>
            {HOP_RANGE_OPTIONS_M.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChangeHopRangeM(m)}
                className={`px-2 py-0.5 rounded-md font-mono font-bold transition-colors ${
                  hopRangeM === m
                    ? 'bg-slate-900 text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {m} m
              </button>
            ))}
          </div>
          <div className="font-mono text-slate-600">
            Live: <strong className="text-slate-900">{analysis.mainGroupSize}</strong>/
            {analysis.locatedPeerCount} linked
            {analysis.stalePeerCount > 0 && (
              <span className="ml-2 text-slate-500 font-semibold">
                · {analysis.stalePeerCount} stale
              </span>
            )}
            {analysis.bridgeEdgeCount > 0 && analysis.locatedPeerCount >= 3 && (
              <span className="ml-2 text-amber-700 font-semibold">
                · {analysis.bridgeEdgeCount} bridge{analysis.bridgeEdgeCount === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Unified Chain Topology / Pins SVG Map */}
      {chartLayout.nodes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500 space-y-1">
          <p className="font-semibold text-slate-700">
            {shareLocationEnabled ? 'Waiting for GPS fix...' : 'No hikers sharing GPS yet'}
          </p>
          <p>
            Turn on <strong>Share GPS</strong> so everyone forms a live chain (p1 ↔ p2 ↔ p3 …) with automatic distance checks, stale-pin detection (&gt;60s), and walk-back alerts.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <svg
            viewBox="0 0 400 190"
            className="w-full h-48 rounded-xl border border-slate-200 bg-slate-50"
            role="img"
            aria-label={mapView === 'chain' ? 'Team peer-to-peer chain topology' : 'Live group participant pins'}
          >
            <defs>
              <pattern id="chainGrid" width="28" height="28" patternUnits="userSpaceOnUse">
                <path d="M 28 0 L 0 0 0 28" fill="none" stroke="#E2E8F0" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="400" height="190" fill="url(#chainGrid)" />

            {/* Connected chain links within hopRangeM (Chain view only, fresh fixes only) */}
            {mapView === 'chain' &&
              analysis.edges.map((edge) => {
                const a = chartLayout.byId.get(edge.fromId);
                const b = chartLayout.byId.get(edge.toId);
                if (!a || !b) return null;
                const midX = (a.x + b.x) / 2;
                const midY = (a.y + b.y) / 2;
                const stroke =
                  edge.loadRatio >= 0.8
                    ? '#D97706'
                    : edge.isBridge
                      ? '#0EA5E9'
                      : '#10B981';
                return (
                  <g key={`${edge.fromId}-${edge.toId}`}>
                    <line
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={stroke}
                      strokeWidth={edge.loadRatio >= 0.8 ? 2.5 : 2}
                      strokeDasharray={edge.isBridge || edge.loadRatio >= 0.8 ? '5 4' : undefined}
                    />
                    <rect
                      x={midX - 18}
                      y={midY - 8}
                      width="36"
                      height="14"
                      rx="4"
                      fill="#FFFFFF"
                      fillOpacity="0.92"
                      stroke="#CBD5E1"
                      strokeWidth="0.7"
                    />
                    <text
                      x={midX}
                      y={midY + 2}
                      textAnchor="middle"
                      className="fill-slate-700 text-[8px] font-mono font-bold"
                    >
                      {formatMetersCompact(edge.distanceM)}
                    </text>
                  </g>
                );
              })}

            {/* Return guide line for separated hikers */}
            {mapView === 'chain' &&
              analysis.isolatedPeers.map((alert) => {
                if (!alert.nearestMainPeerId) return null;
                const a = chartLayout.byId.get(alert.peerId);
                const b = chartLayout.byId.get(alert.nearestMainPeerId);
                if (!a || !b) return null;
                return (
                  <line
                    key={`return-${alert.peerId}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke="#E11D48"
                    strokeWidth="1.8"
                    strokeDasharray="3 4"
                    strokeOpacity="0.8"
                  />
                );
              })}

            {/* Hiker Nodes */}
            {chartLayout.nodes.map((node) => {
              const fill = node.isStale
                ? '#94A3B8'
                : mapView === 'pins' || node.inMain
                  ? node.peer.color
                  : '#E11D48';
              return (
                <g key={node.peer.id}>
                  {node.isSelf && (
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r="13"
                      fill="none"
                      stroke={node.isStale ? '#94A3B8' : node.inMain ? '#10B981' : '#E11D48'}
                      strokeWidth="2"
                      strokeDasharray={node.isStale ? '3 2' : undefined}
                      strokeOpacity="0.6"
                    />
                  )}
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={mapView === 'chain' ? 9 : 7}
                    fill={fill}
                    stroke="#FFFFFF"
                    strokeWidth="2"
                  />
                  {mapView === 'chain' && (
                    <text
                      x={node.x}
                      y={node.y + 3}
                      textAnchor="middle"
                      className="fill-white text-[8px] font-mono font-bold"
                    >
                      {node.label}
                    </text>
                  )}
                  <text
                    x={node.x}
                    y={node.y - 14}
                    textAnchor="middle"
                    className={`text-[9px] font-semibold ${
                      node.isStale ? 'fill-slate-500' : 'fill-slate-800'
                    }`}
                  >
                    {node.peer.name}
                    {node.isSelf ? ' (You)' : ''}
                    {node.isStale ? ' (Stale)' : ''}
                  </text>
                </g>
              );
            })}
          </svg>

          {analysis.locatedPeerCount === 1 && analysis.stalePeerCount === 0 && (
            <p className="text-[11px] text-slate-500 text-center">
              Only 1 hiker is sharing live GPS right now. When teammates share GPS, direct chain links and hop counts appear automatically.
            </p>
          )}

          {/* Compact Legend (Chain view) */}
          {mapView === 'chain' && (
            <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-500 px-1">
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-0.5 bg-emerald-500 inline-block" /> Safe link
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-sky-500 inline-block" /> Bridge link
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-amber-600 inline-block" /> Stretching (&gt;80%)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-rose-600 inline-block" /> Walk back path
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-slate-400 inline-block" /> Stale (&gt;60s)
              </span>
            </div>
          )}

          {/* Per-hiker status list */}
          {mapView === 'chain' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
              {analysis.peerStatuses.map((s) => (
                <div
                  key={s.peerId}
                  className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] ${
                    !s.hasLocation
                      ? 'border-slate-200 bg-slate-50 text-slate-500'
                      : s.isStale
                        ? 'border-slate-300 border-dashed bg-slate-50 text-slate-600'
                        : s.inMainGroup
                          ? 'border-emerald-200 bg-emerald-50/40 text-slate-800'
                          : 'border-rose-300 bg-rose-50 text-rose-950'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="font-mono text-[10px] font-bold px-1 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                      {s.label}
                    </span>
                    <span className="font-semibold truncate">
                      {s.name}
                      {s.peerId === selfPeerId ? ' (You)' : ''}
                    </span>
                  </span>
                  <span className="font-mono text-[10px] shrink-0">
                    {!s.hasLocation ? (
                      'No GPS'
                    ) : s.isStale ? (
                      <span className="text-slate-500">
                        Stale · {s.locationAgeSec != null ? formatAgeLabel(s.locationAgeSec) : 'old'}
                      </span>
                    ) : !s.inMainGroup && s.distanceToMainM != null ? (
                      <strong className="text-rose-700">
                        {formatMetersCompact(s.distanceToMainM)} {s.returnCompassDir ?? ''}
                      </strong>
                    ) : s.hopsFromMainAnchor !== null ? (
                      `${s.hopsFromMainAnchor} hop${s.hopsFromMainAnchor === 1 ? '' : 's'} · ${s.directNeighborCount} link${s.directNeighborCount === 1 ? '' : 's'}`
                    ) : (
                      'Waiting'
                    )}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {chartLayout.nodes.map((n) => {
                const loc = n.peer.location!;
                const distanceFromSelf =
                  chartLayout.selfPeer?.location && n.peer.id !== chartLayout.selfPeer.id
                    ? haversineMeters(
                        chartLayout.selfPeer.location.lat,
                        chartLayout.selfPeer.location.lng,
                        loc.lat,
                        loc.lng
                      )
                    : null;
                return (
                  <span
                    key={n.peer.id}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono ${
                      n.isStale
                        ? 'bg-slate-100 border-slate-300 border-dashed text-slate-500'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{backgroundColor: n.isStale ? '#94A3B8' : n.peer.color}}
                    />
                    <span className="font-sans font-semibold">{n.peer.name}</span>
                    <span className="text-slate-400">
                      {distanceFromSelf !== null
                        ? `${formatPeerDistance(distanceFromSelf, speedUnit)} away · `
                        : `${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)} · `}
                      {formatAgeLabel(n.ageSec)}
                      {n.isStale ? ' · Stale' : ''}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Honest Transport Capability Note */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 flex items-start gap-2 text-[11px] text-slate-600">
        <WifiOff className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <span>
          {capabilities.hasMeshRelayPlugin ? (
            <>
              <strong className="text-slate-900">Native offline mesh radio ready:</strong>{' '}
              peer-to-peer relays run directly across nearby phones with zero cell signal.
            </>
          ) : (
            <>
              <strong className="text-slate-900">Connection note:</strong>{' '}
              Web browsers need cell/Wi-Fi for live relays; true zero-LTE mesh (<span className="font-mono">p1 ↔ p2 … ↔ p20</span>) requires the native iOS/Android build with Multipeer Connectivity / Nearby Connections.
            </>
          )}
        </span>
      </div>
    </section>
  );
}
