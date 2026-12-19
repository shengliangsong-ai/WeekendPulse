import {
  ArrowLeftRight,
  Camera,
  Copy,
  Download,
  Flag,
  Globe2,
  LogOut,
  MapPin,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Play,
  QrCode,
  Radio,
  Send,
  Share2,
  SwitchCamera,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  haversineMeters,
  speedUnitLabel,
} from '../services/gpsFilter';
import {liveRoomClient} from '../services/liveRoomClient';
import {trackingSessionController} from '../services/sessionManager';
import type {
  LiveRoomStateSnapshot,
  RecentRoomEntry,
} from '../types/liveRoom';
import type {LiveTrackingSnapshot, SpeedUnit} from '../types/tracking';

interface LiveRoomScreenProps {
  snapshot: LiveRoomStateSnapshot;
  trackingSnapshot?: LiveTrackingSnapshot;
  speedUnit?: SpeedUnit;
  initialRoomCode?: string | null;
  onConsumeRoomCode?: () => void;
}

const CHAT_ROOM_CODE_REGEX = /\b\d{2}[A-Z0-9]{4,10}-\d{1,4}\b/gi;

function extractOtherRoomCodes(text: string, currentRoomId: string | null): string[] {
  const matches = text.match(CHAT_ROOM_CODE_REGEX);
  if (!matches) return [];
  const unique = new Set<string>();
  const current = currentRoomId?.toUpperCase() ?? '';
  for (const m of matches) {
    const code = m.toUpperCase();
    if (code !== current) unique.add(code);
  }
  return Array.from(unique);
}

function formatPeerDistance(meters: number, unit: SpeedUnit): string {
  const val = unit === 'mph' ? meters / 1609.344 : meters / 1000;
  const label = distanceUnitLabel(unit);
  if (val >= 100) {
    return `${Math.round(val).toLocaleString()} ${label}`;
  }
  return `${formatDistance(meters, unit)} ${label}`;
}

const ROOM_PREFIX_KEY = 'weekend_pulse_room_prefix';
const ROOM_SEQ_KEY = 'weekend_pulse_room_seq';
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 unambiguous chars

function createRandomPrefix(): string {
  const year = String(new Date().getFullYear()).slice(-2);
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return `${year}${suffix}`;
}

function getOrCreateRoomPrefix(): string {
  try {
    const existing = window.localStorage.getItem(ROOM_PREFIX_KEY)?.trim().toUpperCase();
    if (existing && /^[A-Z0-9]{6,12}$/.test(existing)) {
      return existing;
    }
    const created = createRandomPrefix();
    window.localStorage.setItem(ROOM_PREFIX_KEY, created);
    window.localStorage.setItem(ROOM_SEQ_KEY, '1');
    return created;
  } catch {
    return createRandomPrefix();
  }
}

function peekCurrentRoomCode(): string {
  try {
    const prefix = getOrCreateRoomPrefix();
    const rawSeq = Number(window.localStorage.getItem(ROOM_SEQ_KEY) ?? '1');
    const seq = Number.isFinite(rawSeq) && rawSeq >= 1 ? Math.floor(rawSeq) : 1;
    return `${prefix}-${seq}`;
  } catch {
    return `${createRandomPrefix()}-1`;
  }
}

function nextRoomCode(resetPrefix = false): string {
  try {
    let prefix = resetPrefix ? createRandomPrefix() : getOrCreateRoomPrefix();
    let seq = 1;
    if (resetPrefix) {
      window.localStorage.setItem(ROOM_PREFIX_KEY, prefix);
    } else {
      const rawSeq = Number(window.localStorage.getItem(ROOM_SEQ_KEY) ?? '1');
      seq = Number.isFinite(rawSeq) && rawSeq >= 1 ? Math.floor(rawSeq) + 1 : 2;
    }
    window.localStorage.setItem(ROOM_SEQ_KEY, String(seq));
    return `${prefix}-${seq}`;
  } catch {
    return `${createRandomPrefix()}-1`;
  }
}

function VideoTile({
  stream,
  label,
  color,
  status,
  isSelf,
  mirror,
  spotlight,
  onToggleSpotlight,
}: {
  stream: MediaStream | null;
  label: string;
  color: string;
  status: string;
  isSelf: boolean;
  mirror: boolean;
  spotlight: boolean;
  onToggleSpotlight: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !stream) return;
    el.muted = true;
    el.playsInline = true;
    el.setAttribute('playsinline', 'true');
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    void el.play().catch(() => {});
  }, [stream]);

  return (
    <div
      className={`relative overflow-hidden rounded-2xl bg-slate-900 border border-slate-800 ${
        spotlight ? 'aspect-video col-span-full' : 'aspect-video'
      }`}
    >
      {stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={mirror ? {transform: 'scaleX(-1)'} : undefined}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-slate-400 text-xs p-3 text-center">
          <Video className="w-6 h-6 opacity-60" />
          <span>{status || 'Connecting video...'}</span>
        </div>
      )}

      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-2 pointer-events-none">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-black/65 backdrop-blur-xs px-2.5 py-1 text-[11px] font-semibold text-white max-w-[78%] truncate">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{backgroundColor: color}}
          />
          <span className="truncate">
            {label}
            {isSelf ? ' (You)' : ''}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleSpotlight}
          className="pointer-events-auto h-7 w-7 rounded-full bg-black/65 backdrop-blur-xs text-white hover:bg-black/85 inline-flex items-center justify-center shrink-0"
          aria-label={spotlight ? 'Return to multi-angle grid' : 'Expand camera angle'}
        >
          {spotlight ? (
            <Minimize2 className="w-3.5 h-3.5" />
          ) : (
            <Maximize2 className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      <div className="absolute bottom-2 left-2 pointer-events-none inline-flex items-center gap-1 rounded-full bg-black/60 backdrop-blur-xs px-2 py-0.5 text-[10px] font-mono font-semibold text-white">
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            status === 'Live' || isSelf ? 'bg-rose-500 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <span>{isSelf ? 'BROADCASTING' : status.toUpperCase()}</span>
      </div>
    </div>
  );
}

export function LiveRoomScreen({
  snapshot,
  trackingSnapshot,
  speedUnit = 'mph',
  initialRoomCode = null,
  onConsumeRoomCode,
}: LiveRoomScreenProps) {
  const [roomCodeInput, setRoomCodeInput] = useState(
    () => initialRoomCode || peekCurrentRoomCode()
  );
  const [nameInput, setNameInput] = useState(
    () => snapshot.displayName || ''
  );
  const [groupInput, setGroupInput] = useState(
    () => snapshot.groupLabel || ''
  );
  const [recentRooms, setRecentRooms] = useState<RecentRoomEntry[]>(() =>
    liveRoomClient.getRecentRooms()
  );
  const [showSwitchRoom, setShowSwitchRoom] = useState(false);
  const [switchCodeInput, setSwitchCodeInput] = useState('');
  const [autoStartOnCountdown, setAutoStartOnCountdown] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [handsFreeMode, setHandsFreeMode] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [spotlightOwnerId, setSpotlightOwnerId] = useState<string | null>(null);
  const [videoState, setVideoState] = useState(() =>
    liveRoomClient.getVideoSnapshot()
  );

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const triggeredStartAtRef = useRef<number | null>(null);
  const groupDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (groupDebounceRef.current) {
        window.clearTimeout(groupDebounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialRoomCode) {
      setRoomCodeInput(initialRoomCode);
      onConsumeRoomCode?.();
    }
  }, [initialRoomCode, onConsumeRoomCode]);

  useEffect(() => {
    return liveRoomClient.subscribeVideo(setVideoState);
  }, []);

  useEffect(() => {
    setRecentRooms(liveRoomClient.getRecentRooms());
  }, [snapshot.roomId, snapshot.groupLabel]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [snapshot.messages.length]);

  const hasSharedLocations = useMemo(
    () => snapshot.peers.some((p) => Boolean(p.location)),
    [snapshot.peers]
  );

  const hasEventCountdown = Boolean(snapshot.eventStart);

  useEffect(() => {
    if (!snapshot.activeSpeakerId || !snapshot.speakerStartedAt) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [snapshot.activeSpeakerId, snapshot.speakerStartedAt]);

  useEffect(() => {
    if (!hasEventCountdown) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [hasEventCountdown]);

  // Synchronized global event start trigger across time zones using server UTC clock offset
  useEffect(() => {
    const ev = snapshot.eventStart;
    if (!ev) return;
    const serverNowMs = nowMs + snapshot.serverClockOffsetMs;
    const remainingMs = ev.startAtMs - serverNowMs;
    if (remainingMs <= 0 && triggeredStartAtRef.current !== ev.startAtMs) {
      triggeredStartAtRef.current = ev.startAtMs;
      if (
        autoStartOnCountdown &&
        trackingSnapshot &&
        (trackingSnapshot.status === 'IDLE' ||
          trackingSnapshot.status === 'COMPLETED' ||
          trackingSnapshot.status === 'INTERRUPTED')
      ) {
        const title = snapshot.groupLabel
          ? `${snapshot.groupLabel} — ${snapshot.roomId ?? 'Live Event'}`
          : `${ev.label}${snapshot.roomId ? ` (${snapshot.roomId})` : ''}`;
        void trackingSessionController.startNewSession(title);
      }
    }
    if (remainingMs < -8_000) {
      liveRoomClient.clearEventStart();
    }
  }, [
    snapshot.eventStart,
    snapshot.serverClockOffsetMs,
    snapshot.groupLabel,
    snapshot.roomId,
    nowMs,
    autoStartOnCountdown,
    trackingSnapshot,
  ]);

  useEffect(() => {
    if (!hasSharedLocations) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, [hasSharedLocations]);

  useEffect(() => {
    if (
      spotlightOwnerId &&
      !snapshot.videoStreams.some((v) => v.ownerPeerId === spotlightOwnerId)
    ) {
      setSpotlightOwnerId(null);
    }
  }, [snapshot.videoStreams, spotlightOwnerId]);

  const inRoom =
    snapshot.roomId !== null &&
    (snapshot.connectionStatus === 'connected' ||
      snapshot.connectionStatus === 'reconnecting');

  const inviteUrl = useMemo(() => {
    if (!snapshot.roomId || typeof window === 'undefined') return '';
    return `${window.location.origin}/?room=${encodeURIComponent(snapshot.roomId)}`;
  }, [snapshot.roomId]);

  useEffect(() => {
    if (!showQr || !inviteUrl) return;
    void QRCode.toDataURL(inviteUrl, {width: 180, margin: 1})
      .then(setQrUrl)
      .catch(() => setQrUrl(null));
  }, [showQr, inviteUrl]);

  // Desktop Spacebar Push-to-Talk shortcut (ignored while typing)
  useEffect(() => {
    if (!inRoom || handsFreeMode) return;
    let spaceHolding = false;
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
    };
    const releaseIfHolding = () => {
      if (!spaceHolding) return;
      spaceHolding = false;
      const snap = liveRoomClient.getSnapshot();
      const queued = snap.selfPeerId ? snap.pttQueue.includes(snap.selfPeerId) : false;
      if (!queued) {
        liveRoomClient.releaseTalk();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isEditable(e.target)) return;
      e.preventDefault();
      spaceHolding = true;
      void liveRoomClient.requestTalk();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isEditable(e.target)) return;
      e.preventDefault();
      releaseIfHolding();
    };
    const onVisibility = () => {
      if (document.hidden) releaseIfHolding();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseIfHolding);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseIfHolding);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [inRoom, handsFreeMode]);

  const isSelfTalking =
    Boolean(snapshot.selfPeerId) &&
    snapshot.activeSpeakerId === snapshot.selfPeerId;
  const selfQueueIndex = snapshot.selfPeerId
    ? snapshot.pttQueue.indexOf(snapshot.selfPeerId)
    : -1;
  const isSelfQueued = selfQueueIndex >= 0;
  const activeSpeaker = snapshot.peers.find(
    (p) => p.id === snapshot.activeSpeakerId
  );
  const remainingSec =
    snapshot.activeSpeakerId && snapshot.speakerStartedAt
      ? Math.max(
          0,
          Math.ceil(
            (snapshot.speakerStartedAt + snapshot.speakerLeaseMs - nowMs) / 1000
          )
        )
      : 0;
  const isSelfSharingVideo =
    Boolean(videoState.localStream) ||
    snapshot.videoStreams.some((v) => v.ownerPeerId === snapshot.selfPeerId);
  const videoSlotsFull =
    snapshot.videoStreams.length >= snapshot.maxVideoStreams &&
    !isSelfSharingVideo;

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    liveRoomClient.sendChatMessage(trimmed);
    setChatInput('');
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(inviteUrl);
        setCopiedInvite(true);
        window.setTimeout(() => setCopiedInvite(false), 2000);
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = inviteUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (ok) {
        setCopiedInvite(true);
        window.setTimeout(() => setCopiedInvite(false), 2000);
      }
    } catch {
      setCopiedInvite(false);
    }
  };

  if (!inRoom) {
    return (
      <div className="max-w-lg mx-auto space-y-4">
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
          <div className="space-y-1.5 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-900 text-amber-400 flex items-center justify-center mx-auto">
              <Radio className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 pt-1">
              Live Walkie-Talkie Room
            </h1>
            <p className="text-sm text-slate-500">
              Connect local or remote groups in any city or country for push-to-talk audio, synchronized starts, live tracking stats, chat, and up to 4 live camera angles.
            </p>
          </div>

          {snapshot.errorMessage && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900 flex items-center justify-between gap-2">
              <span>{snapshot.errorMessage}</span>
              <button
                type="button"
                onClick={() => liveRoomClient.clearError()}
                aria-label="Dismiss error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              liveRoomClient.setGroupLabel(groupInput);
              liveRoomClient.joinRoom(roomCodeInput, nameInput || 'Explorer');
            }}
            className="space-y-3.5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Your Name
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  maxLength={32}
                  placeholder="e.g. Alex"
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-semibold text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Group / City (Optional)
                </label>
                <input
                  type="text"
                  value={groupInput}
                  onChange={(e) => setGroupInput(e.target.value)}
                  maxLength={32}
                  placeholder="e.g. San Francisco"
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-semibold text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Room Code
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={roomCodeInput}
                  onChange={(e) =>
                    setRoomCodeInput(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24)
                    )
                  }
                  placeholder="26K7M4P9-1"
                  className="flex-1 min-h-[46px] rounded-xl border border-slate-300 bg-slate-50 px-3.5 font-mono text-base font-bold tracking-wider text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setRoomCodeInput(nextRoomCode(false))}
                  className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 shrink-0"
                >
                  Next Room
                </button>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                <span>Unique random prefix numbered 1 to N</span>
                <button
                  type="button"
                  onClick={() => setRoomCodeInput(nextRoomCode(true))}
                  className="font-semibold text-amber-700 hover:underline"
                >
                  New prefix
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={snapshot.connectionStatus === 'connecting'}
              className="w-full min-h-[52px] rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-bold text-sm tracking-wide flex items-center justify-center gap-2 transition-colors"
            >
              <Radio className="w-4 h-4 text-amber-400" />
              {snapshot.connectionStatus === 'connecting'
                ? 'CONNECTING...'
                : 'JOIN ROOM'}
            </button>
          </form>

          {recentRooms.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Recent Rooms (one-tap switch)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recentRooms.map((r) => (
                  <div
                    key={r.roomId}
                    className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setRoomCodeInput(r.roomId);
                        liveRoomClient.setGroupLabel(groupInput);
                        liveRoomClient.joinRoom(r.roomId, nameInput || 'Explorer');
                      }}
                      className="px-2.5 py-1 text-[11px] font-mono font-bold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1"
                    >
                      <span>{r.roomId}</span>
                      {r.label && (
                        <span className="font-sans font-medium text-slate-500">
                          · {r.label}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecentRooms(liveRoomClient.removeRecentRoom(r.roomId))}
                      aria-label={`Remove recent room ${r.roomId}`}
                      className="pr-2 pl-1 py-1 text-slate-400 hover:text-rose-600"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-center text-slate-500">
            Solo GPS tracking works offline as usual. Rooms work globally across cities and time zones over HTTPS.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Room Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
              <Radio className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-bold font-mono tracking-wider text-slate-900">
                  {snapshot.roomId}
                </h1>
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                    snapshot.connectionStatus === 'connected'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                  }`}
                >
                  {snapshot.connectionStatus === 'connected' ? 'LIVE' : 'RECONNECTING'}
                </span>
              </div>
              <div className="text-xs text-slate-500 inline-flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                {snapshot.peers.length} in room · {snapshot.videoStreams.length}/
                {snapshot.maxVideoStreams} cams
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowSwitchRoom((v) => !v);
                setShowQr(false);
              }}
              className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-sky-600" />
              Switch Room
            </button>
            <button
              type="button"
              onClick={handleCopyInvite}
              className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedInvite ? 'Copied Link' : 'Invite Link'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowQr((v) => !v);
                setShowSwitchRoom(false);
              }}
              className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <QrCode className="w-3.5 h-3.5 text-amber-600" />
              QR
            </button>
            <button
              type="button"
              onClick={() => liveRoomClient.leaveRoom()}
              className="min-h-[38px] px-3 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-800 hover:bg-rose-100 inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Leave
            </button>
          </div>
        </div>

        {showSwitchRoom && (
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2.5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = switchCodeInput
                  .trim()
                  .toUpperCase()
                  .replace(/[^A-Z0-9-]/g, '');
                if (clean.length >= 3) {
                  liveRoomClient.joinRoom(clean, nameInput || snapshot.displayName || 'Explorer');
                  setSwitchCodeInput('');
                  setShowSwitchRoom(false);
                }
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={switchCodeInput}
                onChange={(e) =>
                  setSwitchCodeInput(
                    e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24)
                  )
                }
                placeholder="Enter another group's room code..."
                className="flex-1 min-w-[180px] min-h-[36px] rounded-lg border border-sky-200 bg-white px-3 font-mono text-xs font-bold text-slate-900 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={switchCodeInput.trim().length < 3}
                className="min-h-[36px] px-3 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-45 text-white text-xs font-semibold"
              >
                Join Room
              </button>
            </form>
            {recentRooms.filter((r) => r.roomId !== snapshot.roomId).length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-sky-900 mr-1">Recent:</span>
                {recentRooms
                  .filter((r) => r.roomId !== snapshot.roomId)
                  .map((r) => (
                    <button
                      key={r.roomId}
                      type="button"
                      onClick={() => {
                        liveRoomClient.joinRoom(
                          r.roomId,
                          nameInput || snapshot.displayName || 'Explorer'
                        );
                        setShowSwitchRoom(false);
                      }}
                      className="px-2.5 py-1 rounded-full bg-white border border-sky-200 text-[11px] font-mono font-bold text-sky-900 hover:bg-sky-100"
                    >
                      {r.roomId}
                      {r.label ? ` · ${r.label}` : ''}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}

        {showQr && qrUrl && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              <div className="font-bold text-slate-900">Scan to join {snapshot.roomId}</div>
              <div>Anyone opening this link joins the same walkie-talkie, chat, and video room.</div>
            </div>
            <img
              src={qrUrl}
              alt={`Room invite QR code for ${snapshot.roomId}`}
              className="w-28 h-28 rounded-xl border border-slate-200 bg-white p-1"
            />
          </div>
        )}

        {/* Active Participants */}
        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-100">
          {snapshot.peers.map((p) => {
            const talking = p.id === snapshot.activeSpeakerId;
            return (
              <div
                key={p.id}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                  talking
                    ? 'border-rose-300 bg-rose-50 text-rose-900 font-semibold'
                    : 'border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{backgroundColor: p.color}}
                />
                <span>
                  {p.name}
                  {p.id === snapshot.selfPeerId ? ' (You)' : ''}
                </span>
                {talking && <Mic className="w-3 h-3 text-rose-600" />}
                {p.isSharingVideo && <Video className="w-3 h-3 text-sky-600" />}
              </div>
            );
          })}
        </div>
      </section>

      {snapshot.noticeMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-950">
          {snapshot.noticeMessage}
        </div>
      )}
      {snapshot.errorMessage && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-900 flex items-center justify-between gap-2">
          <span>{snapshot.errorMessage}</span>
          <button
            type="button"
            onClick={() => liveRoomClient.clearError()}
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left column: Push-to-Talk Walkie-Talkie + 4-Angle Live Video */}
        <div className="lg:col-span-7 space-y-4">
          {/* Walkie-Talkie Deck */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mic className="w-4 h-4 text-amber-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  Push-to-Talk Walkie-Talkie
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {!snapshot.audioUnlocked && (
                  <button
                    type="button"
                    onClick={() => void liveRoomClient.unlockAudio()}
                    className="min-h-[34px] px-2.5 rounded-lg bg-amber-100 text-amber-900 text-xs font-semibold hover:bg-amber-200"
                  >
                    Enable Sound
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => liveRoomClient.toggleSpeakerMuted()}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 ${
                    snapshot.speakerMuted
                      ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {snapshot.speakerMuted ? (
                    <>
                      <VolumeX className="w-3.5 h-3.5" /> Muted
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" /> Audio On
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Active Speaker Status */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-slate-700">
                {isSelfTalking ? (
                  <span className="font-bold text-rose-700">
                    You have the mic · {remainingSec}s left
                  </span>
                ) : activeSpeaker ? (
                  <span>
                    <strong className="text-slate-900">{activeSpeaker.name}</strong> is talking · {remainingSec}s max
                  </span>
                ) : (
                  <span className="text-emerald-700 font-semibold">
                    Channel open — ready to talk
                  </span>
                )}
              </div>
              <div className="w-24 h-2 rounded-full bg-slate-200 overflow-hidden shrink-0">
                <div
                  className={`h-full transition-all duration-75 ${
                    isSelfTalking ? 'bg-rose-600' : 'bg-emerald-500'
                  }`}
                  style={{
                    width: `${Math.round(
                      (isSelfTalking ? snapshot.micLevel : snapshot.remoteAudioLevel) * 100
                    )}%`,
                  }}
                />
              </div>
            </div>

            {/* Primary PTT Control */}
            <div className="flex flex-col sm:flex-row items-stretch gap-2.5">
              {handsFreeMode ? (
                <button
                  type="button"
                  onClick={() => {
                    if (isSelfTalking) {
                      liveRoomClient.releaseTalk();
                    } else if (isSelfQueued) {
                      liveRoomClient.cancelQueue();
                    } else {
                      void liveRoomClient.requestTalk();
                    }
                  }}
                  className={`flex-1 min-h-[76px] rounded-2xl px-6 py-4 text-base font-bold tracking-wide shadow-sm flex items-center justify-center gap-3 transition-colors select-none ${
                    isSelfTalking
                      ? 'bg-rose-600 hover:bg-rose-700 text-white'
                      : isSelfQueued
                        ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                        : activeSpeaker
                          ? 'bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  {isSelfTalking ? (
                    <>
                      <MicOff className="w-6 h-6" />
                      TAP TO END TALK
                    </>
                  ) : isSelfQueued ? (
                    <>
                      <Mic className="w-6 h-6" />
                      QUEUED #{selfQueueIndex + 1} · TAP TO CANCEL
                    </>
                  ) : activeSpeaker ? (
                    <>
                      <Mic className="w-6 h-6" />
                      TAP TO JOIN QUEUE
                    </>
                  ) : (
                    <>
                      <Mic className="w-6 h-6" />
                      TAP TO TALK
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    if (isSelfQueued) {
                      liveRoomClient.cancelQueue();
                    } else {
                      void liveRoomClient.requestTalk();
                    }
                  }}
                  onPointerUp={() => {
                    const snap = liveRoomClient.getSnapshot();
                    const queued = snap.selfPeerId
                      ? snap.pttQueue.includes(snap.selfPeerId)
                      : false;
                    if (!queued) {
                      liveRoomClient.releaseTalk();
                    }
                  }}
                  onPointerCancel={() => {
                    const snap = liveRoomClient.getSnapshot();
                    const queued = snap.selfPeerId
                      ? snap.pttQueue.includes(snap.selfPeerId)
                      : false;
                    if (!queued) {
                      liveRoomClient.releaseTalk();
                    }
                  }}
                  className={`flex-1 min-h-[76px] rounded-2xl px-6 py-4 text-base font-bold tracking-wide shadow-sm flex items-center justify-center gap-3 transition-colors select-none touch-none ${
                    isSelfTalking
                      ? 'bg-rose-600 text-white scale-[0.99]'
                      : isSelfQueued
                        ? 'bg-amber-500 text-slate-950'
                        : activeSpeaker
                          ? 'bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  {isSelfTalking ? (
                    <>
                      <Mic className="w-6 h-6 animate-pulse" />
                      TALKING — RELEASE TO END
                    </>
                  ) : isSelfQueued ? (
                    <>
                      <Mic className="w-6 h-6" />
                      QUEUED #{selfQueueIndex + 1} — TAP TO CANCEL
                    </>
                  ) : activeSpeaker ? (
                    <>
                      <Mic className="w-6 h-6" />
                      WAIT / TAP TO QUEUE
                    </>
                  ) : (
                    <>
                      <Mic className="w-6 h-6" />
                      HOLD TO TALK
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={handsFreeMode}
                  onChange={(e) => {
                    setHandsFreeMode(e.target.checked);
                    if (isSelfTalking) liveRoomClient.releaseTalk();
                  }}
                />
                Tap-to-talk mode (hands-free)
              </label>
              <span className="hidden sm:inline text-slate-400">
                Tip: Hold <kbd className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 font-mono text-[10px]">Space</kbd> to talk
              </span>
            </div>

            {/* Wait Queue */}
            {snapshot.pttQueue.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                  Talk Queue ({snapshot.pttQueue.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {snapshot.pttQueue.map((peerId, idx) => {
                    const p = snapshot.peers.find((x) => x.id === peerId);
                    return (
                      <span
                        key={peerId}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-amber-200 text-xs font-semibold text-slate-800"
                      >
                        <span className="font-mono text-amber-700">#{idx + 1}</span>
                        {p?.name ?? 'Member'}
                        {peerId === snapshot.selfPeerId && ' (You)'}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Remote Groups Live Tracking & Synchronized Event Start */}
          {(() => {
            const sharingPeers = snapshot.peers
              .filter((p) => Boolean(p.stats))
              .sort((a, b) => (b.stats?.distanceM ?? 0) - (a.stats?.distanceM ?? 0));
            const maxDistanceM = Math.max(
              100,
              ...sharingPeers.map((p) => p.stats?.distanceM ?? 0)
            );
            const combinedDistanceM = sharingPeers.reduce(
              (acc, p) => acc + (p.stats?.distanceM ?? 0),
              0
            );
            const activeCount = sharingPeers.filter(
              (p) => p.stats?.status === 'RECORDING'
            ).length;
            const ev = snapshot.eventStart;
            const serverNowMs = nowMs + snapshot.serverClockOffsetMs;
            const countdownMs = ev ? ev.startAtMs - serverNowMs : 0;
            const countdownSec = Math.max(0, Math.ceil(countdownMs / 1000));
            const isLocalTrackingActive =
              trackingSnapshot?.status === 'RECORDING' ||
              trackingSnapshot?.status === 'PAUSED';

            return (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe2 className="w-4 h-4 text-indigo-600" />
                    <h2 className="text-sm font-bold text-slate-900">
                      Remote Groups Live Progress ({sharingPeers.length})
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        liveRoomClient.setShareStatsEnabled(!snapshot.shareStatsEnabled)
                      }
                      className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold ${
                        snapshot.shareStatsEnabled
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                          : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {snapshot.shareStatsEnabled ? 'Sharing Stats' : 'Share My Stats'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        liveRoomClient.triggerEventStart(
                          5,
                          snapshot.groupLabel
                            ? `${snapshot.groupLabel} Start`
                            : 'Simultaneous Event Start'
                        )
                      }
                      className="min-h-[34px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Flag className="w-3.5 h-3.5" />
                      Start Together (5s)
                    </button>
                  </div>
                </div>

                {ev && (
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold ${
                      countdownMs > 0
                        ? 'border-amber-300 bg-amber-50 text-amber-950'
                        : 'border-emerald-300 bg-emerald-50 text-emerald-950'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Flag className="w-4 h-4" />
                      {countdownMs > 0 ? (
                        <span>
                          {ev.triggeredByName}: starting in{' '}
                          <strong className="font-mono text-sm">{countdownSec}…</strong>
                        </span>
                      ) : (
                        <span>GO! Synchronized event start is live across all groups.</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => liveRoomClient.clearEventStart()}
                      className="text-[11px] underline opacity-80 hover:opacity-100"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <input
                    type="text"
                    value={groupInput}
                    onChange={(e) => {
                      const next = e.target.value;
                      setGroupInput(next);
                      if (groupDebounceRef.current) {
                        window.clearTimeout(groupDebounceRef.current);
                      }
                      groupDebounceRef.current = window.setTimeout(() => {
                        liveRoomClient.setGroupLabel(next);
                        groupDebounceRef.current = null;
                      }, 500);
                    }}
                    onBlur={() => {
                      if (groupDebounceRef.current) {
                        window.clearTimeout(groupDebounceRef.current);
                        groupDebounceRef.current = null;
                      }
                      liveRoomClient.setGroupLabel(groupInput);
                    }}
                    maxLength={32}
                    placeholder="Your city / group label (e.g. Tokyo, SF Bay)"
                    className="flex-1 min-w-[200px] min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-900 focus:bg-white focus:border-indigo-500 focus:outline-none"
                  />
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoStartOnCountdown}
                      onChange={(e) => setAutoStartOnCountdown(e.target.checked)}
                    />
                    Auto-start tracker
                  </label>
                  {trackingSnapshot && isLocalTrackingActive && (
                    <button
                      type="button"
                      onClick={() => {
                        const prefix = snapshot.groupLabel
                          ? `${snapshot.groupLabel}`
                          : nameInput || snapshot.displayName || 'Team';
                        liveRoomClient.sendChatMessage(
                          `🏁 ${prefix} — ${formatDistance(trackingSnapshot.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)} · ${formatSpeed(trackingSnapshot.currentSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)} · +${formatElevation(trackingSnapshot.elevationGainM, speedUnit)} · ${formatElapsedClock(trackingSnapshot.elapsedSec)}`
                        );
                      }}
                      className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                    >
                      <Share2 className="w-3 h-3" />
                      Post to Chat
                    </button>
                  )}
                  {trackingSnapshot && !isLocalTrackingActive && (
                    <button
                      type="button"
                      onClick={() => {
                        const title = snapshot.groupLabel
                          ? `${snapshot.groupLabel} — ${snapshot.roomId ?? 'Live Event'}`
                          : `Live Event (${snapshot.roomId ?? 'Room'})`;
                        void trackingSessionController.startNewSession(title);
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                    >
                      <Play className="w-3 h-3 text-amber-400" />
                      Start My Tracker
                    </button>
                  )}
                </div>

                {sharingPeers.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Works across any city or country with zero GPS privacy exposure—share only live distance, speed, elevation gain, and elapsed time. Start tracking or tap <strong>Start Together (5s)</strong> to compare progress side by side.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-1.5 text-[11px] text-slate-600">
                      <span>
                        Combined distance:{' '}
                        <strong className="font-mono text-slate-900">
                          {formatDistance(combinedDistanceM, speedUnit)}{' '}
                          {distanceUnitLabel(speedUnit)}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono">
                          {activeCount} actively recording
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
                            const dUnit = distanceUnitLabel(speedUnit);
                            const sUnit = speedUnitLabel(speedUnit);
                            const header = `Rank,Name,Group/City,Status,Distance (${dUnit}),Speed (${sUnit}),Avg Speed (${sUnit}),Elevation Gain,Elapsed`;
                            const rows = sharingPeers.map((p, idx) => {
                              const s = p.stats!;
                              return [
                                idx + 1,
                                esc(p.name),
                                esc(s.groupLabel ?? ''),
                                s.status,
                                formatDistance(s.distanceM, speedUnit),
                                formatSpeed(s.speedMps, speedUnit),
                                formatSpeed(s.avgSpeedMps, speedUnit),
                                esc(formatElevation(s.elevationGainM, speedUnit)),
                                formatElapsedClock(s.elapsedSec),
                              ].join(',');
                            });
                            const blob = new Blob([[header, ...rows].join('\n') + '\n'], {
                              type: 'text/csv;charset=utf-8',
                            });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `room-${snapshot.roomId ?? 'event'}-results.csv`;
                            a.click();
                            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                          className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[10px] font-semibold text-slate-700 inline-flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" />
                          Export CSV
                        </button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      {sharingPeers.map((p, idx) => {
                        const s = p.stats!;
                        const pct = Math.min(100, Math.round((s.distanceM / maxDistanceM) * 100));
                        return (
                          <div
                            key={p.id}
                            className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-[11px] font-bold text-slate-400">
                                  #{idx + 1}
                                </span>
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{backgroundColor: p.color}}
                                />
                                <span className="font-bold text-slate-900 truncate">
                                  {p.name}
                                  {p.id === snapshot.selfPeerId ? ' (You)' : ''}
                                </span>
                                {s.groupLabel && (
                                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-semibold">
                                    {s.groupLabel}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                                  s.status === 'RECORDING'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : s.status === 'PAUSED'
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-slate-100 text-slate-500'
                                }`}
                              >
                                {s.status}
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${Math.max(s.distanceM > 0 ? 4 : 0, pct)}%`,
                                  backgroundColor: p.color,
                                }}
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-600">
                              <span>
                                <strong className="text-slate-900">
                                  {formatDistance(s.distanceM, speedUnit)}{' '}
                                  {distanceUnitLabel(speedUnit)}
                                </strong>
                              </span>
                              <span>
                                {formatSpeed(s.speedMps, speedUnit)} {speedUnitLabel(speedUnit)}
                              </span>
                              <span>+{formatElevation(s.elevationGainM, speedUnit)}</span>
                              <span>{formatElapsedClock(s.elapsedSec)}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            );
          })()}

          {/* Multi-Angle Live Video Grid (Up to 4 Concurrent Cameras) */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-sky-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  Live Camera Angles ({snapshot.videoStreams.length}/
                  {snapshot.maxVideoStreams})
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isSelfSharingVideo ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void liveRoomClient.flipLocalVideoCamera()}
                      className="min-h-[36px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                    >
                      <SwitchCamera className="w-3.5 h-3.5" />
                      Flip Cam
                    </button>
                    <button
                      type="button"
                      onClick={() => liveRoomClient.stopLocalVideo()}
                      className="min-h-[36px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <VideoOff className="w-3.5 h-3.5" />
                      Stop Sharing
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={videoSlotsFull}
                    onClick={() => void liveRoomClient.startLocalVideo()}
                    className="min-h-[36px] px-3 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Video className="w-3.5 h-3.5" />
                    {videoSlotsFull ? '4/4 Angles Full' : 'Share My Camera'}
                  </button>
                )}
              </div>
            </div>

            {snapshot.videoStreams.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500 space-y-1">
                <p className="font-semibold text-slate-700">No live cameras yet</p>
                <p>
                  Up to 4 people can share live video at once. Everyone else in the room can view all 4 angles simultaneously.
                </p>
              </div>
            ) : (
              <div
                className={`grid gap-3 ${
                  snapshot.videoStreams.length === 1 || spotlightOwnerId
                    ? 'grid-cols-1'
                    : 'grid-cols-1 sm:grid-cols-2'
                }`}
              >
                {snapshot.videoStreams
                  .filter(
                    (v) =>
                      !spotlightOwnerId || v.ownerPeerId === spotlightOwnerId
                  )
                  .map((v) => {
                    const isSelf = v.ownerPeerId === snapshot.selfPeerId;
                    const stream = isSelf
                      ? videoState.localStream
                      : (videoState.remoteStreams[v.ownerPeerId] ?? null);
                    const status = isSelf
                      ? 'Live'
                      : (videoState.peerStatuses[v.ownerPeerId] ?? 'Connecting...');
                    return (
                      <VideoTile
                        key={v.ownerPeerId}
                        stream={stream}
                        label={v.ownerName}
                        color={v.ownerColor}
                        status={status}
                        isSelf={isSelf}
                        mirror={isSelf && videoState.facingMode === 'user'}
                        spotlight={spotlightOwnerId === v.ownerPeerId}
                        onToggleSpotlight={() =>
                          setSpotlightOwnerId((cur) =>
                            cur === v.ownerPeerId ? null : v.ownerPeerId
                          )
                        }
                      />
                    );
                  })}
              </div>
            )}
            {snapshot.peers.length > 10 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950">
                {snapshot.peers.length} people are in this room. Chat and push-to-talk audio work smoothly up to 100 people, while direct P2P video works best under ~10 viewers (use an SFU/LiveKit/YouTube Live for large video audiences).
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              Live video sends camera only so voice stays on the walkie-talkie floor with zero echo. Uses peer-to-peer WebRTC (some strict corporate/cellular NATs may block direct video).
            </p>
          </section>

          {/* Optional Live Group Location Map (off by default) */}
          {(() => {
            const locatedPeers = snapshot.peers.filter((p) => Boolean(p.location));
            const selfPeer =
              locatedPeers.find((p) => p.id === snapshot.selfPeerId) ?? null;
            const lats = locatedPeers.map((p) => p.location!.lat);
            const lngs = locatedPeers.map((p) => p.location!.lng);
            const minLat = lats.length ? Math.min(...lats) : 0;
            const maxLat = lats.length ? Math.max(...lats) : 0;
            const minLng = lngs.length ? Math.min(...lngs) : 0;
            const maxLng = lngs.length ? Math.max(...lngs) : 0;
            const spanLat = Math.max(0.002, maxLat - minLat);
            const spanLng = Math.max(0.002, maxLng - minLng);

            const maxSpreadM = (() => {
              let best = 0;
              for (let i = 0; i < locatedPeers.length; i++) {
                for (let j = i + 1; j < locatedPeers.length; j++) {
                  const d = haversineMeters(
                    locatedPeers[i].location!.lat,
                    locatedPeers[i].location!.lng,
                    locatedPeers[j].location!.lat,
                    locatedPeers[j].location!.lng
                  );
                  if (d > best) best = d;
                }
              }
              return best;
            })();
            const isRemoteMultiCity = maxSpreadM > 50_000;

            return (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <MapPin className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-900">
                      Live Group Locations ({locatedPeers.length})
                    </h2>
                    {isRemoteMultiCity && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold uppercase tracking-wider">
                        Multi-City / Remote
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      liveRoomClient.setShareLocationEnabled(!snapshot.shareLocationEnabled)
                    }
                    className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                      snapshot.shareLocationEnabled
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    {snapshot.shareLocationEnabled ? 'Sharing Location' : 'Share My Location'}
                  </button>
                </div>

                {locatedPeers.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {snapshot.shareLocationEnabled ? (
                      'Waiting for GPS fix — also updates automatically while recording.'
                    ) : (
                      <>
                        Off by default for privacy. When someone turns on{' '}
                        <strong>Share My Location</strong>, their live pin drops right away and updates automatically while tracking (zero Maps API quota used).
                      </>
                    )}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {snapshot.shareLocationEnabled && !selfPeer && (
                      <p className="text-[11px] text-emerald-700 font-medium">
                        Waiting for your GPS fix — also updates automatically while recording.
                      </p>
                    )}
                    <svg
                      viewBox="0 0 360 160"
                      className="w-full h-40 rounded-xl border border-slate-200 bg-slate-50"
                      role="img"
                      aria-label="Live room participant pins"
                    >
                      <defs>
                        <pattern id="roomGrid" width="30" height="30" patternUnits="userSpaceOnUse">
                          <path d="M 30 0 L 0 0 0 30" fill="none" stroke="#E2E8F0" strokeWidth="1" />
                        </pattern>
                      </defs>
                      <rect width="360" height="160" fill="url(#roomGrid)" />
                      {locatedPeers.map((p) => {
                        const loc = p.location!;
                        const nx =
                          locatedPeers.length === 1 || maxLng - minLng < 1e-6
                            ? 0.5
                            : (loc.lng - minLng) / spanLng;
                        const ny =
                          locatedPeers.length === 1 || maxLat - minLat < 1e-6
                            ? 0.5
                            : 1 - (loc.lat - minLat) / spanLat;
                        const x = 36 + nx * 288;
                        const y = 26 + ny * 108;
                        return (
                          <g key={p.id}>
                            <circle cx={x} cy={y} r="7" fill={p.color} stroke="#FFFFFF" strokeWidth="2" />
                            <text
                              x={x}
                              y={y - 11}
                              textAnchor="middle"
                              className="fill-slate-800 text-[10px] font-semibold"
                            >
                              {p.name}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                    <div className="flex flex-wrap gap-1.5">
                      {locatedPeers.map((p) => {
                        const loc = p.location!;
                        const ageSec = Math.max(0, Math.round((nowMs - loc.updatedAt) / 1000));
                        const ageLabel =
                          ageSec < 60 ? `${ageSec}s ago` : `${Math.round(ageSec / 60)}m ago`;
                        const distanceFromSelf =
                          selfPeer?.location && p.id !== selfPeer.id
                            ? haversineMeters(
                                selfPeer.location.lat,
                                selfPeer.location.lng,
                                loc.lat,
                                loc.lng
                              )
                            : null;
                        return (
                          <span
                            key={p.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200 text-[11px] font-mono text-slate-700"
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{backgroundColor: p.color}}
                            />
                            <span className="font-sans font-semibold">{p.name}</span>
                            <span className="text-slate-400">
                              {distanceFromSelf !== null
                                ? `${formatPeerDistance(distanceFromSelf, speedUnit)} away · `
                                : `${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)} · `}
                              {ageLabel}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            );
          })()}
        </div>

        {/* Right column: Room Text Chat */}
        <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white shadow-sm flex flex-col min-h-[380px] max-h-[640px]">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-amber-600" />
              <h2 className="text-sm font-bold text-slate-900">Room Text Chat</h2>
            </div>
            {snapshot.messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const lines = snapshot.messages.map((m) => {
                    const ts = new Date(m.timestamp).toLocaleString();
                    return `[${ts}] ${m.peerName}: ${m.text}`;
                  });
                  const blob = new Blob(
                    [`Weekend Pulse Room ${snapshot.roomId}\n${'='.repeat(36)}\n\n${lines.join('\n')}\n`],
                    {type: 'text/plain;charset=utf-8'}
                  );
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `room-${snapshot.roomId ?? 'chat'}-log.txt`;
                  a.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
                className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                Export .txt
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
            {snapshot.messages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400 text-center py-8">
                Messages sent to {snapshot.roomId} appear here for everyone in the room.
              </div>
            ) : (
              snapshot.messages.map((m) => {
                const mine = m.peerId === snapshot.selfPeerId;
                const linkedRoomCodes = extractOtherRoomCodes(m.text, snapshot.roomId);
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                  >
                    <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mb-0.5 px-1">
                      {!mine && (
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{backgroundColor: m.peerColor}}
                        />
                      )}
                      <span className="font-semibold text-slate-600">
                        {mine ? 'You' : m.peerName}
                      </span>
                      <span className="font-mono">
                        {new Date(m.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap break-words ${
                        mine
                          ? 'bg-slate-900 text-white rounded-tr-sm'
                          : 'bg-slate-100 text-slate-900 rounded-tl-sm'
                      }`}
                    >
                      {m.text}
                    </div>
                    {linkedRoomCodes.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-1 px-1">
                        {linkedRoomCodes.map((code) => (
                          <button
                            key={code}
                            type="button"
                            onClick={() =>
                              liveRoomClient.joinRoom(
                                code,
                                nameInput || snapshot.displayName || 'Explorer'
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-50 border border-sky-200 hover:bg-sky-100 text-[11px] font-mono font-bold text-sky-900"
                          >
                            <ArrowLeftRight className="w-3 h-3" />
                            Join {code}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={chatEndRef} />
          </div>

          <div className="px-3 pt-2.5 pb-1 border-t border-slate-100 flex flex-wrap gap-1.5">
            {['👍 Ready', '✋ Wait up', '🚴 On my way', '⚠️ Regroup'].map((quick) => (
              <button
                key={quick}
                type="button"
                onClick={() => liveRoomClient.sendChatMessage(quick)}
                className="px-2.5 py-1 rounded-full border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 transition-colors"
              >
                {quick}
              </button>
            ))}
          </div>

          <form
            onSubmit={handleSendChat}
            className="p-3 pt-1.5 flex items-center gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              maxLength={500}
              placeholder="Message room..."
              className="flex-1 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={!chatInput.trim()}
              className="min-h-[42px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
