import type {
  SafetyAudioClip,
  SafetyClientSnapshot,
  SafetyContactConfig,
  SafetyRole,
  SafetyRoomState,
} from '../types/safety';

const CONFIG_KEY = 'weekend_pulse_safety_config';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const AUDIO_CHUNK_MS = 15_000;
const MAX_AUDIO_BYTES = 370_000; // fits comfortably inside server 520 KB base64 limit

export function generateSafetyCode(): string {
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
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `SAFE-${year}${suffix}`;
}

export function loadSafetyConfig(): SafetyContactConfig {
  const fallback: SafetyContactConfig = {
    childName: '',
    parentName: '',
    parentPhone: '',
    childPhone: '',
    optionsPin: '',
    safetyCode: generateSafetyCode(),
    silentMode: true,
    recordAudio: true,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(CONFIG_KEY);
    if (!raw) {
      window.localStorage.setItem(CONFIG_KEY, JSON.stringify(fallback));
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<SafetyContactConfig>;
    const cleanCode =
      typeof parsed.safetyCode === 'string' && parsed.safetyCode.trim().length >= 4
        ? parsed.safetyCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24)
        : generateSafetyCode();
    const cleanPin =
      typeof parsed.optionsPin === 'string'
        ? parsed.optionsPin.replace(/\D/g, '').slice(0, 4)
        : '';
    return {
      childName: typeof parsed.childName === 'string' ? parsed.childName.slice(0, 32) : '',
      parentName: typeof parsed.parentName === 'string' ? parsed.parentName.slice(0, 32) : '',
      parentPhone: typeof parsed.parentPhone === 'string' ? parsed.parentPhone.slice(0, 24) : '',
      childPhone: typeof parsed.childPhone === 'string' ? parsed.childPhone.slice(0, 24) : '',
      optionsPin: cleanPin,
      safetyCode: cleanCode,
      silentMode: typeof parsed.silentMode === 'boolean' ? parsed.silentMode : true,
      recordAudio: typeof parsed.recordAudio === 'boolean' ? parsed.recordAudio : true,
    };
  } catch {
    return fallback;
  }
}

export function saveSafetyConfig(cfg: SafetyContactConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota errors
  }
}

function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

function pickAudioMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(c)) {
      return c;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio clip.'));
    reader.readAsDataURL(blob);
  });
}

async function readBatteryPct(): Promise<number | null> {
  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{level: number}>;
    };
    if (typeof nav.getBattery !== 'function') return null;
    const bat = await nav.getBattery();
    if (!bat || !Number.isFinite(bat.level)) return null;
    return Math.round(bat.level * 100);
  } catch {
    return null;
  }
}

type Listener = (snap: SafetyClientSnapshot) => void;

class SafetyClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private manualClose = false;
  private desiredCode: string | null = null;
  private desiredRole: SafetyRole | null = null;
  private desiredName = '';
  private lastLocationSentAt = 0;
  private pendingTriggerPayload: Record<string, unknown> | null = null;
  private childSilentMode = true;
  private lastNotifiedTriggeredAt: number | null = null;
  private activeChildAlert: {note: string} | null = null;
  private lastKnownLoc: {
    lat: number;
    lng: number;
    accuracyM?: number;
  } | null = null;
  private onlineBound = false;

  private audioStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioLoopTimer: number | null = null;
  private audioMimeType = '';
  private audioWanted = false;
  private clipSeq = 0;

  private listeners = new Set<Listener>();

  private snapshot: SafetyClientSnapshot = {
    connectionStatus: 'disconnected',
    role: null,
    code: null,
    isMonitoring: false,
    audioSupported:
      typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== 'undefined',
    audioRecording: false,
    audioError: null,
    roomState: null,
    parentCount: 0,
    errorMessage: null,
    noticeMessage: null,
    soundAlertsEnabled: true,
    browserNotificationPermission: getNotificationPermission(),
  };

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getSnapshot(): SafetyClientSnapshot {
    return this.snapshot;
  }

  private emit() {
    const snap = {...this.snapshot};
    for (const fn of this.listeners) fn(snap);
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
      }, 4500);
    }
  }

  private send(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  clearError() {
    if (this.snapshot.errorMessage) {
      this.snapshot = {...this.snapshot, errorMessage: null};
      this.emit();
    }
  }

  setSoundAlertsEnabled(enabled: boolean) {
    this.snapshot = {...this.snapshot, soundAlertsEnabled: enabled};
    this.emit();
  }

  setChildSilentMode(silent: boolean) {
    this.childSilentMode = silent;
  }

  async requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    try {
      const perm = await Notification.requestPermission();
      this.snapshot = {...this.snapshot, browserNotificationPermission: perm};
      this.emit();
      return perm;
    } catch {
      return getNotificationPermission();
    }
  }

  private playAlertTone(kind: 'alert' | 'confirm' | 'ack') {
    if (!this.snapshot.soundAlertsEnabled && kind === 'alert') return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'alert' ? 'triangle' : 'sine';
      if (kind === 'alert') {
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(660, now + 0.16);
        osc.frequency.setValueAtTime(880, now + 0.32);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.55);
      } else if (kind === 'ack') {
        osc.frequency.setValueAtTime(523, now);
        osc.frequency.setValueAtTime(659, now + 0.08);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.28);
      } else {
        osc.frequency.setValueAtTime(480, now);
        gain.gain.setValueAtTime(0.04, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.12);
      }
      window.setTimeout(() => void ctx.close().catch(() => {}), 800);
    } catch {
      // Ignore audio autoplay blocks
    }
  }

  private vibratePattern(pattern: number[]) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Ignore vibration failures
    }
  }

  private showBrowserNotification(title: string, body: string) {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }
    try {
      new Notification(title, {
        body,
        tag: 'weekend-pulse-safety',
        requireInteraction: true,
      });
    } catch {
      // Ignore notification failures in restricted contexts
    }
  }

  connect(code: string, role: SafetyRole, name: string): void {
    const clean = code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
    if (clean.length < 4) {
      this.snapshot = {
        ...this.snapshot,
        errorMessage: 'Safety code must be at least 4 characters.',
      };
      this.emit();
      return;
    }
    this.manualClose = false;
    this.desiredCode = clean;
    this.desiredRole = role;
    this.desiredName = name.trim().slice(0, 32) || (role === 'child' ? 'Child' : 'Parent');
    this.snapshot = {
      ...this.snapshot,
      code: clean,
      role,
      isMonitoring: role === 'parent',
      connectionStatus: 'connecting',
      errorMessage: null,
    };
    this.emit();
    this.openSocket();
  }

  disconnect(): void {
    this.manualClose = true;
    this.desiredCode = null;
    this.desiredRole = null;
    this.pendingTriggerPayload = null;
    this.activeChildAlert = null;
    this.lastKnownLoc = null;
    this.stopAudioRecording();
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close(1000, 'Disconnected');
      this.ws = null;
    }
    this.snapshot = {
      ...this.snapshot,
      connectionStatus: 'disconnected',
      role: null,
      code: null,
      isMonitoring: false,
      roomState: null,
      parentCount: 0,
      errorMessage: null,
    };
    this.emit();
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
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (!this.onlineBound) {
      this.onlineBound = true;
      window.addEventListener('online', () => {
        if (!this.manualClose && this.desiredCode && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
          this.reconnectAttempt = 0;
          this.openSocket();
        }
      });
    }
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/safety`);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempt = 0;
      if (!this.desiredCode || !this.desiredRole) {
        ws.close();
        return;
      }
      this.send({
        type: 'safety:join',
        code: this.desiredCode,
        role: this.desiredRole,
        name: this.desiredName,
      });
      if (this.pendingTriggerPayload) {
        this.send(this.pendingTriggerPayload);
        this.pendingTriggerPayload = null;
      } else if (this.desiredRole === 'child' && this.activeChildAlert) {
        // Reassert active alert seamlessly after a dead zone or server restart,
        // including the freshest GPS fix captured while offline.
        this.send({
          type: 'safety:trigger',
          reassert: true,
          note: this.activeChildAlert.note,
          audioRecordingActive: this.snapshot.audioRecording,
          ...(this.lastKnownLoc
            ? {
                lat: this.lastKnownLoc.lat,
                lng: this.lastKnownLoc.lng,
                accuracyM: this.lastKnownLoc.accuracyM,
              }
            : {}),
        });
      }
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = msg.type;
      if (type === 'safety:state') {
        const incoming = msg.state as Partial<SafetyRoomState> & SafetyRoomState;
        const parentCount = Number(msg.parentCount ?? 0);
        const prevClips =
          this.snapshot.roomState && this.snapshot.roomState.code === incoming.code
            ? this.snapshot.roomState.audioClips
            : [];
        const mergedClips = Array.isArray(incoming.audioClips)
          ? incoming.audioClips
          : incoming.audioClipCount === 0
            ? []
            : prevClips;
        const nextState: SafetyRoomState = {
          ...incoming,
          audioClips: mergedClips,
          audioClipCount:
            typeof incoming.audioClipCount === 'number'
              ? incoming.audioClipCount
              : mergedClips.length,
        };
        const prevActive = Boolean(this.snapshot.roomState?.active);
        this.snapshot = {
          ...this.snapshot,
          connectionStatus: 'connected',
          roomState: nextState,
          parentCount,
          errorMessage: null,
        };
        this.emit();

        // If parent cleared the alert remotely, immediately stop the child's microphone
        if (this.snapshot.role === 'child' && prevActive && !nextState.active) {
          this.activeChildAlert = null;
          if (this.snapshot.audioRecording) {
            this.stopAudioRecording();
          }
        }

        // Notify late-joining parents once per active alert trigger timestamp
        if (
          this.snapshot.role === 'parent' &&
          nextState.active &&
          nextState.triggeredAt &&
          this.lastNotifiedTriggeredAt !== nextState.triggeredAt
        ) {
          this.lastNotifiedTriggeredAt = nextState.triggeredAt;
          this.playAlertTone('alert');
          this.vibratePattern([250, 100, 250, 100, 400]);
          this.showBrowserNotification(
            `Active Safety Alert: ${nextState.childName || 'Child'}`,
            `${nextState.note || 'Safety check-in active'} — monitoring live GPS & audio.`
          );
        }
        return;
      }
      if (type === 'safety:alert') {
        const childName = String(msg.childName ?? 'Child');
        const note = String(msg.note ?? 'Safety check-in triggered');
        const triggeredAt = typeof msg.triggeredAt === 'number' ? msg.triggeredAt : null;
        if (triggeredAt) this.lastNotifiedTriggeredAt = triggeredAt;
        this.playAlertTone('alert');
        this.vibratePattern([250, 100, 250, 100, 400]);
        this.showBrowserNotification(
          `Safety Alert: ${childName}`,
          `${note} — open Weekend Pulse to monitor live GPS and audio.`
        );
        this.setNotice(`Safety alert received from ${childName}!`);
        return;
      }
      if (type === 'safety:ack') {
        const by = String(msg.acknowledgedBy ?? 'Parent');
        this.vibratePattern([80, 50, 80]);
        if (!this.childSilentMode) {
          this.playAlertTone('ack');
        }
        this.setNotice(`${by} acknowledged your alert and is monitoring.`);
        return;
      }
      if (type === 'safety:audio-clip') {
        const clip = msg.clip as SafetyAudioClip | undefined;
        if (clip && this.snapshot.roomState) {
          const exists = this.snapshot.roomState.audioClips.some((c) => c.id === clip.id);
          if (!exists) {
            const nextClips = [...this.snapshot.roomState.audioClips, clip].slice(-12);
            this.snapshot = {
              ...this.snapshot,
              roomState: {
                ...this.snapshot.roomState,
                audioClips: nextClips,
              },
            };
            this.emit();
          }
        }
        return;
      }
      if (type === 'safety:error') {
        this.snapshot = {
          ...this.snapshot,
          errorMessage: String(msg.message ?? 'Safety connection error.'),
        };
        this.emit();
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.manualClose || !this.desiredCode) {
        this.snapshot = {...this.snapshot, connectionStatus: 'disconnected'};
        this.emit();
        return;
      }
      this.snapshot = {...this.snapshot, connectionStatus: 'reconnecting'};
      this.emit();
      const delay = Math.min(10_000, 1000 * Math.pow(1.6, this.reconnectAttempt));
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
    };
  }

  async triggerSafetyAlert(params: {
    code: string;
    childName: string;
    silentMode: boolean;
    recordAudio: boolean;
    note?: string;
    lat?: number | null;
    lng?: number | null;
    accuracyM?: number | null;
  }): Promise<void> {
    // Tactile eyes-free confirmation (keep audio completely silent in Silent Mode)
    this.childSilentMode = params.silentMode;
    this.vibratePattern([120, 60, 120, 60, 320]);
    if (!params.silentMode) {
      this.playAlertTone('confirm');
    }

    const batteryPct = await readBatteryPct();
    let audioActive = false;
    if (params.recordAudio) {
      audioActive = await this.startAudioRecording();
    }

    const note = params.note?.trim().slice(0, 200) || 'Safety check-in triggered';
    this.activeChildAlert = {note};

    const payload: Record<string, unknown> = {
      type: 'safety:trigger',
      note,
      batteryPct,
      audioRecordingActive: audioActive,
      ...(params.lat != null && params.lng != null
        ? {lat: params.lat, lng: params.lng, accuracyM: params.accuracyM ?? undefined}
        : {}),
    };

    if (
      this.snapshot.connectionStatus === 'connected' &&
      this.snapshot.role === 'child' &&
      this.snapshot.code === params.code
    ) {
      this.send(payload);
    } else {
      this.pendingTriggerPayload = payload;
      this.connect(params.code, 'child', params.childName || 'Child');
    }

    // Grab an immediate one-shot GPS fix even if watchPosition is still warming up
    if (
      typeof navigator !== 'undefined' &&
      navigator.geolocation &&
      typeof navigator.geolocation.getCurrentPosition === 'function'
    ) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          void this.syncChildLocation(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy
          );
        },
        () => {},
        {enableHighAccuracy: true, timeout: 10_000, maximumAge: 10_000}
      );
    }
  }

  async syncChildLocation(
    lat: number,
    lng: number,
    accuracyM?: number | null
  ): Promise<void> {
    if (
      this.snapshot.role === 'child' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
    ) {
      this.lastKnownLoc = {
        lat,
        lng,
        accuracyM: accuracyM ?? undefined,
      };
    }
    if (
      this.snapshot.role !== 'child' ||
      this.snapshot.connectionStatus !== 'connected'
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastLocationSentAt < 4_000) return;
    this.lastLocationSentAt = now;
    const batteryPct = await readBatteryPct();
    this.send({
      type: 'safety:location',
      lat,
      lng,
      accuracyM: accuracyM ?? undefined,
      batteryPct,
      audioRecordingActive: this.snapshot.audioRecording,
    });
  }

  acknowledgeAlert(parentName: string): void {
    this.send({
      type: 'safety:ack',
      parentName: parentName.trim().slice(0, 32) || 'Parent',
    });
  }

  clearAlert(): void {
    this.activeChildAlert = null;
    this.lastKnownLoc = null;
    this.stopAudioRecording();
    this.send({type: 'safety:clear'});
  }

  async testPermissions(): Promise<{
    gpsOk: boolean;
    gpsMessage: string;
    micOk: boolean;
    micMessage: string;
  }> {
    const gpsPromise = new Promise<{ok: boolean; msg: string}>((resolve) => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.geolocation ||
        typeof navigator.geolocation.getCurrentPosition !== 'function'
      ) {
        resolve({ok: false, msg: 'GPS not supported in this browser.'});
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            ok: true,
            msg: `GPS ready (±${Math.round(pos.coords.accuracy)} m)`,
          });
        },
        (err) => {
          resolve({
            ok: false,
            msg: err.message || 'Location permission denied.',
          });
        },
        {enableHighAccuracy: true, timeout: 10_000, maximumAge: 15_000}
      );
    });

    const micPromise = (async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === 'undefined'
      ) {
        return {ok: false, msg: 'Microphone recording not supported.'};
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
        stream.getTracks().forEach((t) => t.stop());
        return {ok: true, msg: 'Microphone ready'};
      } catch (err) {
        return {
          ok: false,
          msg: err instanceof Error ? err.message : 'Microphone permission denied.',
        };
      }
    })();

    const [gps, mic] = await Promise.all([gpsPromise, micPromise]);
    return {
      gpsOk: gps.ok,
      gpsMessage: gps.msg,
      micOk: mic.ok,
      micMessage: mic.msg,
    };
  }

  // === Best-Effort Rolling 15-Second Audio Capture ===
  async startAudioRecording(): Promise<boolean> {
    if (this.snapshot.audioRecording && this.audioStream) return true;
    const mime = pickAudioMimeType();
    if (mime === null || !navigator.mediaDevices?.getUserMedia) {
      this.snapshot = {
        ...this.snapshot,
        audioError: 'Audio recording is not supported in this browser.',
        audioRecording: false,
      };
      this.emit();
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          if (this.audioStream === stream && this.audioWanted) {
            this.stopAudioRecording();
            this.snapshot = {
              ...this.snapshot,
              audioError: 'Microphone was interrupted (e.g. phone call or lock). GPS continues.',
            };
            this.emit();
          }
        };
      });
      this.audioStream = stream;
      this.audioMimeType = mime;
      this.audioWanted = true;
      this.snapshot = {
        ...this.snapshot,
        audioRecording: true,
        audioError: null,
      };
      this.emit();
      this.send({type: 'safety:audio-status', audioRecordingActive: true});
      this.startNextAudioSegment();
      return true;
    } catch (err) {
      this.audioWanted = false;
      this.snapshot = {
        ...this.snapshot,
        audioRecording: false,
        audioError:
          err instanceof Error
            ? `Mic unavailable: ${err.message}`
            : 'Microphone permission denied. GPS tracking continues.',
      };
      this.emit();
      return false;
    }
  }

  private startNextAudioSegment(): void {
    if (!this.audioWanted || !this.audioStream) return;
    try {
      const options: MediaRecorderOptions = {audioBitsPerSecond: 24_000};
      if (this.audioMimeType) {
        options.mimeType = this.audioMimeType;
      }
      const rec = new MediaRecorder(this.audioStream, options);
      const chunks: Blob[] = [];
      const startedAt = Date.now();
      this.recorder = rec;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = () => {
        const blobType = (rec.mimeType || this.audioMimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, {type: blobType});
        const durSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        if (blob.size > 200 && blob.size <= MAX_AUDIO_BYTES) {
          this.clipSeq += 1;
          const id = `clip_${Date.now()}_${this.clipSeq}`;
          void blobToBase64(blob)
            .then((dataBase64) => {
              if (this.snapshot.connectionStatus === 'connected' && this.snapshot.role === 'child') {
                this.send({
                  type: 'safety:audio-chunk',
                  id,
                  mimeType: blobType,
                  dataBase64,
                  durationSec: durSec,
                });
              }
            })
            .catch(() => {});
        }
        if (this.audioWanted && this.audioStream) {
          this.startNextAudioSegment();
        }
      };

      rec.start();
      if (this.audioLoopTimer) window.clearTimeout(this.audioLoopTimer);
      this.audioLoopTimer = window.setTimeout(() => {
        if (rec.state === 'recording') {
          try {
            rec.stop();
          } catch {
            // Ignore stop errors
          }
        }
      }, AUDIO_CHUNK_MS);
    } catch (err) {
      this.stopAudioRecording();
      this.snapshot = {
        ...this.snapshot,
        audioError:
          err instanceof Error ? `Audio recorder stopped: ${err.message}` : 'Audio recorder stopped.',
      };
      this.emit();
    }
  }

  stopAudioRecording(): void {
    this.audioWanted = false;
    if (this.audioLoopTimer) {
      window.clearTimeout(this.audioLoopTimer);
      this.audioLoopTimer = null;
    }
    if (this.recorder && this.recorder.state === 'recording') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop errors
      }
    }
    this.recorder = null;
    if (this.audioStream) {
      this.audioStream.getTracks().forEach((t) => t.stop());
      this.audioStream = null;
    }
    if (this.snapshot.audioRecording) {
      this.snapshot = {...this.snapshot, audioRecording: false};
      this.emit();
      if (this.snapshot.connectionStatus === 'connected' && this.snapshot.role === 'child') {
        this.send({type: 'safety:audio-status', audioRecordingActive: false});
      }
    }
  }
}

export const safetyClient = new SafetyClient();
