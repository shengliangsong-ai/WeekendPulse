import {resolveWsUrl} from './nativeBridge';
import type {
  ClientToServerMessage,
  LiveChatMessage,
  LiveRoomPeer,
  LiveRoomStateSnapshot,
  LiveTrackingState,
  LiveVideoStreamInfo,
  RecentRoomEntry,
  RtcSignalPayload,
  ServerToClientMessage,
} from '../types/liveRoom';

const CLIENT_ID_KEY = 'weekend_pulse_live_client_id';
const DISPLAY_NAME_KEY = 'weekend_pulse_live_display_name';
const GROUP_LABEL_KEY = 'weekend_pulse_live_group_label';
const RECENT_ROOMS_KEY = 'weekend_pulse_recent_rooms';
const MAX_RECENT_ROOMS = 6;
const TARGET_SAMPLE_RATE = 16_000;
const PCM_FRAME_SAMPLES = 2048; // ~128 ms per frame at 16 kHz (4096 bytes + 1 header byte)
const ICE_SERVERS: RTCIceServer[] = [
  {urls: 'stun:stun.l.google.com:19302'},
  {urls: 'stun:stun1.l.google.com:19302'},
];

function getOrCreateClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_KEY);
    if (existing && existing.length >= 6) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/[^A-Za-z0-9_-]/g, '')
        : `wp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return `wp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function getSavedDisplayName(): string {
  try {
    return window.localStorage.getItem(DISPLAY_NAME_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

function saveDisplayName(name: string): void {
  try {
    window.localStorage.setItem(DISPLAY_NAME_KEY, name.trim().slice(0, 32));
  } catch {
    // Ignore storage quota errors
  }
}

function getSavedGroupLabel(): string {
  try {
    return window.localStorage.getItem(GROUP_LABEL_KEY)?.trim().slice(0, 32) || '';
  } catch {
    return '';
  }
}

function saveGroupLabel(label: string): void {
  try {
    const clean = label.trim().slice(0, 32);
    if (clean) {
      window.localStorage.setItem(GROUP_LABEL_KEY, clean);
    } else {
      window.localStorage.removeItem(GROUP_LABEL_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

function loadRecentRooms(): RecentRoomEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENT_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is RecentRoomEntry =>
          Boolean(x) &&
          typeof x === 'object' &&
          typeof (x as RecentRoomEntry).roomId === 'string' &&
          (x as RecentRoomEntry).roomId.length >= 3
      )
      .slice(0, MAX_RECENT_ROOMS);
  } catch {
    return [];
  }
}

function recordRecentRoom(roomId: string, label?: string): void {
  try {
    const cleanId = roomId.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    if (cleanId.length < 3) return;
    const existing = loadRecentRooms();
    const prev = existing.find((r) => r.roomId === cleanId);
    const cleanLabel = label?.trim().slice(0, 32) || prev?.label;
    const next: RecentRoomEntry[] = [
      {
        roomId: cleanId,
        ...(cleanLabel ? {label: cleanLabel} : {}),
        lastJoinedAt: Date.now(),
      },
      ...existing.filter((r) => r.roomId !== cleanId),
    ].slice(0, MAX_RECENT_ROOMS);
    window.localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function downsampleToInt16(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Int16Array {
  if (outputRate === inputRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / outputRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    result[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

type StateListener = (snap: LiveRoomStateSnapshot) => void;
type VideoListener = (streams: {
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  peerStatuses: Record<string, string>;
  facingMode: 'environment' | 'user';
}) => void;

class LiveRoomClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private manualDisconnect = false;
  private desiredRoomId: string | null = null;
  private clientId = typeof window !== 'undefined' ? getOrCreateClientId() : 'server';

  private stateListeners = new Set<StateListener>();
  private videoListeners = new Set<VideoListener>();

  // Audio playback & capture state
  private audioCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micProcessor: ScriptProcessorNode | null = null;
  private micSink: GainNode | null = null;
  private pcmRemainder: number[] = [];
  private remoteLevelDecayTimer: number | null = null;
  private micWanted = false;

  // WebRTC state (publisher -> viewer connections)
  private localVideoStream: MediaStream | null = null;
  private localVideoFacing: 'environment' | 'user' = 'environment';
  private outgoingPeers = new Map<string, RTCPeerConnection>(); // key = viewerPeerId
  private incomingPeers = new Map<string, RTCPeerConnection>(); // key = streamOwnerId
  private remoteStreams = new Map<string, MediaStream>(); // key = streamOwnerId
  private peerStatuses = new Map<string, string>(); // key = streamOwnerId
  private pendingLocalVideoStart = false;
  private isChatVisible = false;
  private lastLocationSentAt = 0;
  private lastStatsSentAt = 0;
  private lastStatsStatus: LiveTrackingState | null = null;
  private geoWatchId: number | null = null;
  private locationListeners = new Set<(lat: number, lng: number, accuracyM?: number | null) => void>();

  private snapshot: LiveRoomStateSnapshot = {
    connectionStatus: 'disconnected',
    roomId: null,
    selfPeerId: null,
    displayName: typeof window !== 'undefined' ? getSavedDisplayName() : '',
    groupLabel: typeof window !== 'undefined' ? getSavedGroupLabel() : '',
    peers: [],
    activeSpeakerId: null,
    speakerStartedAt: null,
    speakerLeaseMs: 60_000,
    pttQueue: [],
    videoStreams: [],
    maxVideoStreams: 4,
    messages: [],
    errorMessage: null,
    noticeMessage: null,
    speakerMuted: false,
    audioUnlocked: false,
    isTransmitting: false,
    micLevel: 0,
    remoteAudioLevel: 0,
    unreadCount: 0,
    shareLocationEnabled: false,
    shareStatsEnabled: true,
    serverClockOffsetMs: 0,
    eventStart: null,
  };

  subscribe(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeVideo(listener: VideoListener): () => void {
    this.videoListeners.add(listener);
    listener(this.getVideoSnapshot());
    return () => {
      this.videoListeners.delete(listener);
    };
  }

  getSnapshot(): LiveRoomStateSnapshot {
    return this.snapshot;
  }

  getClientId(): string {
    return this.clientId;
  }

  subscribeLocation(
    listener: (lat: number, lng: number, accuracyM?: number | null) => void
  ): () => void {
    this.locationListeners.add(listener);
    return () => {
      this.locationListeners.delete(listener);
    };
  }

  getVideoSnapshot() {
    return {
      localStream: this.localVideoStream,
      remoteStreams: Object.fromEntries(this.remoteStreams.entries()),
      peerStatuses: Object.fromEntries(this.peerStatuses.entries()),
      facingMode: this.localVideoFacing,
    };
  }

  private emit() {
    const snap = {...this.snapshot};
    for (const fn of this.stateListeners) fn(snap);
  }

  private emitVideo() {
    const vs = this.getVideoSnapshot();
    for (const fn of this.videoListeners) fn(vs);
  }

  private setNotice(msg: string | null) {
    this.snapshot = {...this.snapshot, noticeMessage: msg};
    this.emit();
    if (msg) {
      window.setTimeout(() => {
        if (this.snapshot.noticeMessage === msg) {
          this.snapshot = {...this.snapshot, noticeMessage: null};
          this.emit();
        }
      }, 3500);
    }
  }

  private setError(msg: string | null) {
    this.snapshot = {...this.snapshot, errorMessage: msg};
    this.emit();
  }

  clearError() {
    if (this.snapshot.errorMessage) {
      this.setError(null);
    }
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext})
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.audioCtx) {
      this.audioCtx = new AudioCtx();
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().then(() => {
        if (this.audioCtx?.state === 'running' && !this.snapshot.audioUnlocked) {
          this.snapshot = {...this.snapshot, audioUnlocked: true};
          this.emit();
        }
      }).catch(() => {});
    } else if (!this.snapshot.audioUnlocked) {
      this.snapshot = {...this.snapshot, audioUnlocked: true};
      this.emit();
    }
    return this.audioCtx;
  }

  async unlockAudio(): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    this.snapshot = {...this.snapshot, audioUnlocked: ctx.state === 'running'};
    this.emit();
  }

  toggleSpeakerMuted() {
    this.snapshot = {...this.snapshot, speakerMuted: !this.snapshot.speakerMuted};
    this.emit();
  }

  private playChirp(kind: 'grant' | 'release' | 'queued') {
    if (this.snapshot.speakerMuted) return;
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running') return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      if (kind === 'grant') {
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.setValueAtTime(880, now + 0.06);
      } else if (kind === 'queued') {
        osc.frequency.setValueAtTime(520, now);
      } else {
        osc.frequency.setValueAtTime(600, now);
        osc.frequency.setValueAtTime(420, now + 0.05);
      }
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } catch {
      // Ignore tone errors
    }
  }

  private playIncomingPcm(buffer: ArrayBuffer) {
    if (this.snapshot.speakerMuted) return;
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 3 || bytes[0] !== 1) return;
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running') return;

    const pcmBytes = bytes.subarray(1);
    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    if (sampleCount <= 0) return;

    const view = new DataView(
      pcmBytes.buffer,
      pcmBytes.byteOffset,
      sampleCount * 2
    );
    const floats = new Float32Array(sampleCount);
    let peak = 0;
    for (let i = 0; i < sampleCount; i++) {
      const val = view.getInt16(i * 2, true) / 32768;
      floats[i] = val;
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
    }

    const audioBuffer = ctx.createBuffer(1, sampleCount, TARGET_SAMPLE_RATE);
    audioBuffer.copyToChannel(floats, 0);

    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime > now + 0.6) {
      this.nextPlayTime = now + 0.05;
    }
    src.start(this.nextPlayTime);
    this.nextPlayTime += audioBuffer.duration;

    this.snapshot = {...this.snapshot, remoteAudioLevel: Math.min(1, peak * 2.2)};
    this.emit();
    if (this.remoteLevelDecayTimer) window.clearTimeout(this.remoteLevelDecayTimer);
    this.remoteLevelDecayTimer = window.setTimeout(() => {
      if (this.snapshot.remoteAudioLevel > 0) {
        this.snapshot = {...this.snapshot, remoteAudioLevel: 0};
        this.emit();
      }
    }, 220);
  }

  private send(msg: ClientToServerMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  joinRoom(rawRoomId: string, rawDisplayName: string): void {
    const roomId = rawRoomId.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (roomId.length < 3 || roomId.length > 24) {
      this.setError('Room code must be 3–24 letters, numbers, or dashes.');
      return;
    }
    const displayName = rawDisplayName.trim().slice(0, 32) || 'Explorer';
    saveDisplayName(displayName);
    void this.unlockAudio();

    if (this.snapshot.roomId && this.snapshot.roomId !== roomId) {
      this.micWanted = false;
      this.stopMicCapture();
      this.stopLocalVideoInternal(false);
      this.closeAllVideoConnections();
      this.lastLocationSentAt = 0;
      this.lastStatsSentAt = 0;
      this.lastStatsStatus = null;
    }

    this.manualDisconnect = false;
    this.desiredRoomId = roomId;
    this.snapshot = {
      ...this.snapshot,
      displayName,
      errorMessage: null,
      connectionStatus: 'connecting',
      eventStart: null,
    };
    this.emit();

    this.openSocket();
  }

  getRecentRooms(): RecentRoomEntry[] {
    if (typeof window === 'undefined') return [];
    return loadRecentRooms();
  }

  removeRecentRoom(roomId: string): RecentRoomEntry[] {
    if (typeof window === 'undefined') return [];
    const next = loadRecentRooms().filter((r) => r.roomId !== roomId);
    try {
      window.localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
    return next;
  }

  leaveRoom(): void {
    this.manualDisconnect = true;
    this.desiredRoomId = null;
    this.micWanted = false;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopMicCapture();
    this.stopLocationWatch();
    this.stopLocalVideoInternal(false);
    this.closeAllVideoConnections();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({type: 'room:leave'});
    }
    this.ws?.close(1000, 'Left room');
    this.ws = null;
    this.snapshot = {
      ...this.snapshot,
      connectionStatus: 'disconnected',
      roomId: null,
      selfPeerId: null,
      peers: [],
      activeSpeakerId: null,
      speakerStartedAt: null,
      pttQueue: [],
      videoStreams: [],
      messages: [],
      isTransmitting: false,
      micLevel: 0,
      remoteAudioLevel: 0,
      unreadCount: 0,
      shareLocationEnabled: false,
      eventStart: null,
      errorMessage: null,
    };
    this.lastLocationSentAt = 0;
    this.lastStatsSentAt = 0;
    this.lastStatsStatus = null;
    this.emit();
    this.emitVideo();
  }

  private openSocket(): void {
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }

    const url = resolveWsUrl('/ws/live-room');
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempt = 0;
      if (!this.desiredRoomId) {
        ws.close();
        return;
      }
      this.send({
        type: 'room:join',
        roomId: this.desiredRoomId,
        displayName: this.snapshot.displayName || 'Explorer',
        clientId: this.clientId,
      });
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.playIncomingPcm(event.data);
        return;
      }
      if (typeof event.data !== 'string') return;
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(event.data) as ServerToClientMessage;
      } catch {
        return;
      }
      this.handleServerMessage(msg);
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.micWanted = false;
      this.stopMicCapture();
      this.closeAllVideoConnections();
      if (this.manualDisconnect || !this.desiredRoomId) {
        this.snapshot = {
          ...this.snapshot,
          connectionStatus: 'disconnected',
          isTransmitting: false,
        };
        this.emit();
        return;
      }
      this.snapshot = {
        ...this.snapshot,
        connectionStatus: 'reconnecting',
        isTransmitting: false,
      };
      this.emit();
      const delay = Math.min(10_000, 1000 * Math.pow(1.6, this.reconnectAttempt));
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
    };

    ws.onerror = () => {
      // onclose will drive reconnect
    };
  }

  private handleServerMessage(msg: ServerToClientMessage) {
    if (msg.type === 'room:state') {
      const prevSelf = this.snapshot.selfPeerId;
      const serverClockOffsetMs =
        typeof msg.serverNowMs === 'number' && Number.isFinite(msg.serverNowMs)
          ? msg.serverNowMs - Date.now()
          : this.snapshot.serverClockOffsetMs;
      recordRecentRoom(msg.roomId, this.snapshot.groupLabel || undefined);
      this.lastStatsSentAt = 0;
      this.lastStatsStatus = null;
      this.snapshot = {
        ...this.snapshot,
        connectionStatus: 'connected',
        roomId: msg.roomId,
        selfPeerId: msg.selfPeerId,
        peers: msg.peers,
        activeSpeakerId: msg.activeSpeakerId,
        speakerStartedAt: msg.speakerStartedAt,
        speakerLeaseMs: msg.speakerLeaseMs,
        pttQueue: msg.pttQueue,
        videoStreams: msg.videoStreams,
        maxVideoStreams: msg.maxVideoStreams,
        messages: msg.messages,
        serverClockOffsetMs,
        eventStart: msg.eventStart ?? null,
        errorMessage: null,
      };
      this.emit();
      if (prevSelf !== msg.selfPeerId) {
        this.setNotice(`Joined room ${msg.roomId}.`);
      }
      // Re-claim local camera if still open after reconnect
      if (this.localVideoStream) {
        this.send({type: 'video:start'});
      }
      this.syncVideoPeerConnections();
      return;
    }

    if (msg.type === 'event:start') {
      const serverClockOffsetMs =
        typeof msg.serverNowMs === 'number' && Number.isFinite(msg.serverNowMs)
          ? msg.serverNowMs - Date.now()
          : this.snapshot.serverClockOffsetMs;
      this.snapshot = {
        ...this.snapshot,
        serverClockOffsetMs,
        eventStart: msg.eventStart,
      };
      this.emit();
      this.setNotice(`${msg.eventStart.triggeredByName} started a synchronized event countdown!`);
      return;
    }

    if (msg.type === 'room:presence') {
      this.snapshot = {...this.snapshot, peers: msg.peers};
      this.emit();
      this.syncVideoPeerConnections();
      return;
    }

    if (msg.type === 'ptt:state') {
      const wasSpeaker = this.snapshot.activeSpeakerId === this.snapshot.selfPeerId;
      const isNowSpeaker =
        Boolean(this.snapshot.selfPeerId) &&
        msg.activeSpeakerId === this.snapshot.selfPeerId;
      const wasQueued = this.snapshot.selfPeerId
        ? this.snapshot.pttQueue.includes(this.snapshot.selfPeerId)
        : false;
      const isNowQueued = this.snapshot.selfPeerId
        ? msg.pttQueue.includes(this.snapshot.selfPeerId)
        : false;

      this.snapshot = {
        ...this.snapshot,
        activeSpeakerId: msg.activeSpeakerId,
        speakerStartedAt: msg.speakerStartedAt,
        speakerLeaseMs: msg.speakerLeaseMs,
        pttQueue: msg.pttQueue,
      };
      this.emit();

      if (isNowSpeaker && !wasSpeaker) {
        if (!this.micWanted) {
          // User already released hold-to-talk before the server grant arrived
          this.send({type: 'ptt:release'});
          return;
        }
        this.playChirp('grant');
        void this.startMicCapture();
        if (wasQueued) {
          this.setNotice("It's your turn to talk — mic is live!");
        }
      } else if (!isNowSpeaker && wasSpeaker) {
        this.micWanted = false;
        this.playChirp('release');
        this.stopMicCapture();
      } else if (isNowQueued && !wasQueued) {
        this.playChirp('queued');
      }
      return;
    }

    if (msg.type === 'ptt:denied') {
      this.setNotice(msg.reason);
      return;
    }

    if (msg.type === 'chat:message') {
      // Idempotent dedupe by message id
      if (this.snapshot.messages.some((m) => m.id === msg.message.id)) return;
      const next = [...this.snapshot.messages, msg.message].slice(-100);
      const isMine = msg.message.peerId === this.snapshot.selfPeerId;
      const nextUnread =
        this.isChatVisible || isMine
          ? this.snapshot.unreadCount
          : this.snapshot.unreadCount + 1;
      this.snapshot = {...this.snapshot, messages: next, unreadCount: nextUnread};
      this.emit();
      return;
    }

    if (msg.type === 'video:streams') {
      this.snapshot = {...this.snapshot, videoStreams: msg.videoStreams};
      this.emit();

      if (this.pendingLocalVideoStart) {
        const claimed = msg.videoStreams.some(
          (v) => v.ownerPeerId === this.snapshot.selfPeerId
        );
        if (claimed) {
          this.pendingLocalVideoStart = false;
        }
      }
      this.syncVideoPeerConnections();
      return;
    }

    if (msg.type === 'video:error') {
      this.pendingLocalVideoStart = false;
      this.stopLocalVideoInternal(false);
      this.setError(msg.message);
      return;
    }

    if (msg.type === 'rtc:signal') {
      void this.handleRtcSignal(
        msg.fromPeerId,
        msg.streamOwnerId,
        msg.kind,
        msg.payload
      );
      return;
    }

    if (msg.type === 'room:error') {
      this.setError(msg.message);
    }
  }

  // === Push-to-Talk Actions ===
  async requestTalk(): Promise<void> {
    if (this.snapshot.connectionStatus !== 'connected') {
      this.setError('Join a room first to talk.');
      return;
    }
    await this.unlockAudio();
    this.micWanted = true;
    // Request mic permission promptly on user gesture if possible
    this.send({type: 'ptt:request'});
  }

  releaseTalk(): void {
    this.micWanted = false;
    this.stopMicCapture();
    if (this.snapshot.connectionStatus === 'connected') {
      this.send({type: 'ptt:release'});
    }
  }

  cancelQueue(): void {
    this.micWanted = false;
    if (this.snapshot.connectionStatus === 'connected') {
      this.send({type: 'ptt:cancel-queue'});
    }
  }

  private async startMicCapture(): Promise<void> {
    if (
      !this.micWanted ||
      this.micStream ||
      this.snapshot.activeSpeakerId !== this.snapshot.selfPeerId
    ) {
      return;
    }
    try {
      const ctx = this.ensureAudioContext();
      if (!ctx) throw new Error('Audio is unavailable in this browser.');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      // Floor may have changed or user released while permission prompt was open
      if (!this.micWanted || this.snapshot.activeSpeakerId !== this.snapshot.selfPeerId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.micStream = stream;
      this.pcmRemainder = [];
      const src = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const sink = ctx.createGain();
      sink.gain.value = 0;

      processor.onaudioprocess = (event) => {
        if (this.snapshot.activeSpeakerId !== this.snapshot.selfPeerId) return;
        const input = event.inputBuffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < input.length; i++) {
          const a = Math.abs(input[i]);
          if (a > peak) peak = a;
        }
        const level = Math.min(1, peak * 2.5);
        if (Math.abs(level - this.snapshot.micLevel) > 0.05) {
          this.snapshot = {...this.snapshot, micLevel: level};
          this.emit();
        }

        const pcm = downsampleToInt16(input, ctx.sampleRate, TARGET_SAMPLE_RATE);
        for (let i = 0; i < pcm.length; i++) {
          this.pcmRemainder.push(pcm[i]);
        }

        while (this.pcmRemainder.length >= PCM_FRAME_SAMPLES) {
          const chunk = this.pcmRemainder.splice(0, PCM_FRAME_SAMPLES);
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            const packet = new Uint8Array(1 + chunk.length * 2);
            packet[0] = 1; // protocol version byte
            const view = new DataView(packet.buffer);
            for (let i = 0; i < chunk.length; i++) {
              view.setInt16(1 + i * 2, chunk[i], true);
            }
            this.ws.send(packet);
          }
        }
      };

      src.connect(processor);
      processor.connect(sink);
      sink.connect(ctx.destination);

      this.micSource = src;
      this.micProcessor = processor;
      this.micSink = sink;
      this.snapshot = {...this.snapshot, isTransmitting: true};
      this.emit();
    } catch (err) {
      const shouldRelease =
        this.micWanted && this.snapshot.activeSpeakerId === this.snapshot.selfPeerId;
      this.micWanted = false;
      this.setError(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : 'Microphone permission denied.'
      );
      if (shouldRelease) {
        this.send({type: 'ptt:release'});
      }
    }
  }

  private stopMicCapture(): void {
    if (this.micProcessor) {
      this.micProcessor.onaudioprocess = null;
      this.micProcessor.disconnect();
      this.micProcessor = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micSink) {
      this.micSink.disconnect();
      this.micSink = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.pcmRemainder = [];
    if (this.snapshot.isTransmitting || this.snapshot.micLevel > 0) {
      this.snapshot = {...this.snapshot, isTransmitting: false, micLevel: 0};
      this.emit();
    }
  }

  // === Room Text Chat ===
  sendChatMessage(rawText: string): void {
    const text = rawText.trim().slice(0, 500);
    if (!text) return;
    if (this.snapshot.connectionStatus !== 'connected') {
      this.setError('Join a room to send messages.');
      return;
    }
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.send({type: 'chat:send', id, text});
  }

  setChatViewed(viewed: boolean): void {
    this.isChatVisible = viewed;
    if (viewed && this.snapshot.unreadCount > 0) {
      this.snapshot = {...this.snapshot, unreadCount: 0};
      this.emit();
    }
  }

  setShareLocationEnabled(enabled: boolean): void {
    this.snapshot = {...this.snapshot, shareLocationEnabled: enabled};
    this.emit();
    if (!enabled) {
      this.lastLocationSentAt = 0;
      this.stopLocationWatch();
      if (this.snapshot.connectionStatus === 'connected') {
        this.send({type: 'location:clear'});
      }
      return;
    }
    this.startLocationWatch();
  }

  private startLocationWatch(): void {
    if (
      typeof navigator === 'undefined' ||
      !navigator.geolocation ||
      this.geoWatchId !== null
    ) {
      return;
    }
    if (typeof navigator.geolocation.getCurrentPosition === 'function') {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (
            !this.snapshot.shareLocationEnabled ||
            this.snapshot.connectionStatus !== 'connected'
          ) {
            return;
          }
          this.syncLocation(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy
          );
        },
        (err) => {
          if (!this.snapshot.shareLocationEnabled) return;
          if (err && err.code === 1) {
            this.setError(
              'Location permission denied. Allow location access in your browser to share a live pin.'
            );
          }
        },
        {enableHighAccuracy: true, timeout: 10_000, maximumAge: 10_000}
      );
    }
    if (typeof navigator.geolocation.watchPosition === 'function') {
      try {
        this.geoWatchId = navigator.geolocation.watchPosition(
          (pos) => {
            if (
              !this.snapshot.shareLocationEnabled ||
              this.snapshot.connectionStatus !== 'connected'
            ) {
              return;
            }
            this.syncLocation(
              pos.coords.latitude,
              pos.coords.longitude,
              pos.coords.accuracy
            );
          },
          () => {
            // Keep silent on transient watch misses; manual toggle surfaces permission denials
          },
          {enableHighAccuracy: true, timeout: 15_000, maximumAge: 8_000}
        );
      } catch {
        this.geoWatchId = null;
      }
    }
  }

  private stopLocationWatch(): void {
    if (this.geoWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(this.geoWatchId);
      } catch {
        // Ignore clearWatch errors
      }
      this.geoWatchId = null;
    }
  }

  syncLocation(lat: number, lng: number, accuracyM?: number | null): void {
    if (
      !this.snapshot.shareLocationEnabled ||
      this.snapshot.connectionStatus !== 'connected'
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastLocationSentAt < 10_000) return;
    this.lastLocationSentAt = now;
    this.send({
      type: 'location:update',
      lat,
      lng,
      ...(accuracyM != null && Number.isFinite(accuracyM) ? {accuracyM} : {}),
    });
    for (const listener of this.locationListeners) {
      listener(lat, lng, accuracyM);
    }
  }

  setGroupLabel(rawLabel: string): void {
    const clean = rawLabel.trim().slice(0, 32);
    saveGroupLabel(clean);
    this.snapshot = {...this.snapshot, groupLabel: clean};
    this.lastStatsSentAt = 0; // push updated group label immediately on next sync
    if (this.snapshot.roomId) {
      recordRecentRoom(this.snapshot.roomId, clean || undefined);
    }
    this.emit();
  }

  setShareStatsEnabled(enabled: boolean): void {
    this.snapshot = {...this.snapshot, shareStatsEnabled: enabled};
    this.lastStatsSentAt = 0;
    this.lastStatsStatus = null;
    this.emit();
    if (!enabled && this.snapshot.connectionStatus === 'connected') {
      this.send({type: 'stats:clear'});
    }
  }

  syncLiveStats(params: {
    distanceM: number;
    speedMps: number;
    avgSpeedMps: number;
    elevationGainM: number;
    elapsedSec: number;
    status: LiveTrackingState;
    force?: boolean;
  }): void {
    if (
      !this.snapshot.shareStatsEnabled ||
      this.snapshot.connectionStatus !== 'connected'
    ) {
      return;
    }
    const now = Date.now();
    const statusChanged = params.status !== this.lastStatsStatus;
    if (!params.force && !statusChanged && now - this.lastStatsSentAt < 4_000) {
      return;
    }
    this.lastStatsSentAt = now;
    this.lastStatsStatus = params.status;
    this.send({
      type: 'stats:update',
      distanceM: Math.max(0, params.distanceM),
      speedMps: Math.max(0, params.speedMps),
      avgSpeedMps: Math.max(0, params.avgSpeedMps),
      elevationGainM: Math.max(0, params.elevationGainM),
      elapsedSec: Math.max(0, params.elapsedSec),
      status: params.status,
      ...(this.snapshot.groupLabel ? {groupLabel: this.snapshot.groupLabel} : {}),
    });
  }

  triggerEventStart(countdownSec = 5, label?: string): void {
    if (this.snapshot.connectionStatus !== 'connected') {
      this.setError('Join a room first to start a group countdown.');
      return;
    }
    this.send({
      type: 'event:start',
      countdownSec,
      label: label?.trim().slice(0, 48) || undefined,
    });
  }

  clearEventStart(): void {
    if (this.snapshot.eventStart) {
      this.snapshot = {...this.snapshot, eventStart: null};
      this.emit();
    }
  }

  // === Multi-Angle Live Video (Up to 4 Concurrent Streams via WebRTC) ===
  async startLocalVideo(facing: 'environment' | 'user' = this.localVideoFacing): Promise<void> {
    if (this.snapshot.connectionStatus !== 'connected') {
      this.setError('Join a room before sharing live video.');
      return;
    }
    if (
      this.snapshot.videoStreams.length >= this.snapshot.maxVideoStreams &&
      !this.snapshot.videoStreams.some((v) => v.ownerPeerId === this.snapshot.selfPeerId)
    ) {
      this.setError(
        `All ${this.snapshot.maxVideoStreams} live camera angles are currently active.`
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facing,
          width: {ideal: 640},
          height: {ideal: 480},
          frameRate: {ideal: 20, max: 30},
        },
        audio: false, // Walkie-talkie floor owns voice to prevent multi-cam echo
      });
      this.stopLocalVideoInternal(false);
      this.localVideoStream = stream;
      this.localVideoFacing = facing;
      this.pendingLocalVideoStart = true;
      this.emitVideo();
      this.send({type: 'video:start'});
    } catch (err) {
      this.setError(
        err instanceof Error
          ? `Camera error: ${err.message}`
          : 'Camera permission denied or unavailable.'
      );
    }
  }

  async flipLocalVideoCamera(): Promise<void> {
    if (!this.localVideoStream) return;
    const nextFacing =
      this.localVideoFacing === 'environment' ? 'user' : 'environment';
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: nextFacing,
          width: {ideal: 640},
          height: {ideal: 480},
          frameRate: {ideal: 20, max: 30},
        },
        audio: false,
      });
      const nextTrack = nextStream.getVideoTracks()[0];
      if (!nextTrack) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Replace track seamlessly across all active viewer peer connections
      for (const pc of this.outgoingPeers.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(nextTrack).catch(() => {});
        }
      }
      this.localVideoStream.getTracks().forEach((t) => t.stop());
      this.localVideoStream = nextStream;
      this.localVideoFacing = nextFacing;
      this.emitVideo();
    } catch (err) {
      this.setError(
        err instanceof Error ? `Could not switch camera: ${err.message}` : 'Camera switch failed.'
      );
    }
  }

  stopLocalVideo(): void {
    this.stopLocalVideoInternal(true);
  }

  private stopLocalVideoInternal(notifyServer: boolean): void {
    this.pendingLocalVideoStart = false;
    if (this.localVideoStream) {
      this.localVideoStream.getTracks().forEach((t) => t.stop());
      this.localVideoStream = null;
    }
    for (const pc of this.outgoingPeers.values()) {
      pc.close();
    }
    this.outgoingPeers.clear();
    if (notifyServer && this.snapshot.connectionStatus === 'connected') {
      this.send({type: 'video:stop'});
    }
    this.emitVideo();
  }

  private closeAllVideoConnections(): void {
    for (const pc of this.outgoingPeers.values()) pc.close();
    this.outgoingPeers.clear();
    for (const pc of this.incomingPeers.values()) pc.close();
    this.incomingPeers.clear();
    this.remoteStreams.clear();
    this.peerStatuses.clear();
    this.emitVideo();
  }

  private syncVideoPeerConnections(): void {
    const selfId = this.snapshot.selfPeerId;
    if (!selfId) return;

    const activeOwnerIds = new Set(
      this.snapshot.videoStreams.map((v) => v.ownerPeerId)
    );
    const activePeerIds = new Set(this.snapshot.peers.map((p) => p.id));

    // Clean up incoming viewer connections for ended streams
    let videoChanged = false;
    for (const [ownerId, pc] of this.incomingPeers.entries()) {
      if (!activeOwnerIds.has(ownerId)) {
        pc.close();
        this.incomingPeers.delete(ownerId);
        this.remoteStreams.delete(ownerId);
        this.peerStatuses.delete(ownerId);
        videoChanged = true;
      }
    }

    // If I'm sharing video and claimed a slot, keep outgoing offers synced to every other peer
    if (this.localVideoStream && activeOwnerIds.has(selfId)) {
      for (const [viewerId, pc] of this.outgoingPeers.entries()) {
        if (!activePeerIds.has(viewerId)) {
          pc.close();
          this.outgoingPeers.delete(viewerId);
        }
      }
      for (const peer of this.snapshot.peers) {
        if (peer.id === selfId || this.outgoingPeers.has(peer.id)) continue;
        void this.createOutgoingOffer(peer.id);
      }
    }

    if (videoChanged) this.emitVideo();
  }

  private async createOutgoingOffer(viewerPeerId: string): Promise<void> {
    const selfId = this.snapshot.selfPeerId;
    const stream = this.localVideoStream;
    if (!selfId || !stream) return;

    const pc = new RTCPeerConnection({iceServers: ICE_SERVERS});
    this.outgoingPeers.set(viewerPeerId, pc);

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && this.snapshot.selfPeerId) {
        this.send({
          type: 'rtc:signal',
          targetPeerId: viewerPeerId,
          streamOwnerId: this.snapshot.selfPeerId,
          kind: 'ice',
          payload: {candidate: e.candidate.toJSON()},
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed'
      ) {
        if (this.outgoingPeers.get(viewerPeerId) === pc) {
          this.outgoingPeers.delete(viewerPeerId);
        }
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.send({
        type: 'rtc:signal',
        targetPeerId: viewerPeerId,
        streamOwnerId: selfId,
        kind: 'offer',
        payload: {sdp: pc.localDescription ?? offer},
      });
    } catch {
      pc.close();
      this.outgoingPeers.delete(viewerPeerId);
    }
  }

  private async handleRtcSignal(
    fromPeerId: string,
    streamOwnerId: string,
    kind: 'offer' | 'answer' | 'ice',
    payload: RtcSignalPayload
  ): Promise<void> {
    const selfId = this.snapshot.selfPeerId;
    if (!selfId) return;

    if (kind === 'offer' && payload.sdp && streamOwnerId !== selfId) {
      // I am a viewer receiving a broadcaster's offer
      const prev = this.incomingPeers.get(streamOwnerId);
      if (prev) prev.close();

      const pc = new RTCPeerConnection({iceServers: ICE_SERVERS});
      this.incomingPeers.set(streamOwnerId, pc);
      this.peerStatuses.set(streamOwnerId, 'Connecting...');
      this.emitVideo();

      pc.ontrack = (e) => {
        const [stream] = e.streams;
        if (stream) {
          this.remoteStreams.set(streamOwnerId, stream);
          this.peerStatuses.set(streamOwnerId, 'Live');
          this.emitVideo();
        }
      };

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this.send({
            type: 'rtc:signal',
            targetPeerId: fromPeerId,
            streamOwnerId,
            kind: 'ice',
            payload: {candidate: e.candidate.toJSON()},
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          this.peerStatuses.set(streamOwnerId, 'Live');
        } else if (pc.connectionState === 'failed') {
          this.peerStatuses.set(streamOwnerId, 'Connection failed (NAT)');
        } else if (pc.connectionState === 'disconnected') {
          this.peerStatuses.set(streamOwnerId, 'Reconnecting...');
        }
        this.emitVideo();
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.send({
          type: 'rtc:signal',
          targetPeerId: fromPeerId,
          streamOwnerId,
          kind: 'answer',
          payload: {sdp: pc.localDescription ?? answer},
        });
      } catch {
        this.peerStatuses.set(streamOwnerId, 'Offer error');
        this.emitVideo();
      }
      return;
    }

    if (kind === 'answer' && payload.sdp && streamOwnerId === selfId) {
      // I am the broadcaster receiving a viewer's answer
      const pc = this.outgoingPeers.get(fromPeerId);
      if (pc && pc.signalingState !== 'stable') {
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp)).catch(() => {});
      }
      return;
    }

    if (kind === 'ice' && payload.candidate) {
      const pc =
        streamOwnerId === selfId
          ? this.outgoingPeers.get(fromPeerId)
          : this.incomingPeers.get(streamOwnerId);
      if (pc) {
        await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
      }
    }
  }
}

export const liveRoomClient = new LiveRoomClient();
