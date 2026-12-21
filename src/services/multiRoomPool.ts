import {liveRoomClient} from './liveRoomClient';
import {analyzeChainSafety, DEFAULT_HOP_RANGE_M} from './meshChainSafety';
import {resolveWsUrl} from './nativeBridge';
import type {
  ClientToServerMessage,
  LiveRoomPeer,
  ServerToClientMessage,
} from '../types/liveRoom';

const JOINED_ROOMS_KEY = 'weekend_pulse_joined_rooms_v1';
const HOP_RANGE_KEY = 'weekend_pulse_hop_range_m_v1';
export const MAX_JOINED_ROOMS = 5;

export interface JoinedRoomRecord {
  roomId: string;
  label?: string;
  joinedAt: number;
}

export interface CompanionRoomStatus {
  roomId: string;
  label?: string;
  joinedAt: number;
  isActive: boolean;
  connectionStatus: 'idle' | 'connecting' | 'connected' | 'reconnecting';
  peerCount: number;
  locatedPeerCount: number;
  unreadCount: number;
  selfIsolated: boolean;
  isolatedCount: number;
  alertSummary: string | null;
  errorMessage: string | null;
}

interface CompanionEntry {
  roomId: string;
  ws: WebSocket | null;
  reconnectTimer: number | null;
  reconnectAttempt: number;
  manualClose: boolean;
  connectionStatus: 'connecting' | 'connected' | 'reconnecting';
  selfPeerId: string | null;
  peers: LiveRoomPeer[];
  unreadCount: number;
  lastLocationSentAt: number;
  errorMessage: string | null;
}

type PoolListener = (rooms: CompanionRoomStatus[]) => void;

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

export function loadSavedHopRangeM(): number {
  if (typeof window === 'undefined') return DEFAULT_HOP_RANGE_M;
  try {
    const val = Number(window.localStorage.getItem(HOP_RANGE_KEY));
    if (val === 50 || val === 100 || val === 200 || val === 500) return val;
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_HOP_RANGE_M;
}

export function saveHopRangeM(meters: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HOP_RANGE_KEY, String(meters));
  } catch {
    // Ignore storage errors
  }
}

function loadJoinedRoomRecords(): JoinedRoomRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(JOINED_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is JoinedRoomRecord =>
          Boolean(x) &&
          typeof x === 'object' &&
          typeof (x as JoinedRoomRecord).roomId === 'string' &&
          normalizeRoomCode((x as JoinedRoomRecord).roomId).length >= 3
      )
      .map((x) => ({
        roomId: normalizeRoomCode(x.roomId),
        ...(typeof x.label === 'string' && x.label.trim()
          ? {label: x.label.trim().slice(0, 32)}
          : {}),
        joinedAt: typeof x.joinedAt === 'number' ? x.joinedAt : Date.now(),
      }))
      .slice(0, MAX_JOINED_ROOMS);
  } catch {
    return [];
  }
}

function saveJoinedRoomRecords(records: JoinedRoomRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      JOINED_ROOMS_KEY,
      JSON.stringify(records.slice(0, MAX_JOINED_ROOMS))
    );
  } catch {
    // Ignore storage errors
  }
}

/**
 * Manages simultaneous membership in multiple Virtual Safe Team rooms (up to 5).
 * The active focused room uses `liveRoomClient` (full PTT audio, WebRTC video, chat, map),
 * while companion rooms maintain real background WebSocket connections to `/ws/live-room`
 * so GPS location sharing, unread badges, and chain-separation alerts stay live across every room.
 */
class MultiRoomPool {
  private records: JoinedRoomRecord[] = loadJoinedRoomRecords();
  private companions = new Map<string, CompanionEntry>();
  private activeRoomId: string | null = null;
  private displayName = 'Explorer';
  private hopRangeM = loadSavedHopRangeM();
  private listeners = new Set<PoolListener>();
  private lastKnownLocation: {lat: number; lng: number; accuracyM?: number | null} | null = null;
  private shareLocationEnabled = false;

  subscribe(listener: PoolListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatuses());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRecords(): JoinedRoomRecord[] {
    return [...this.records];
  }

  getHopRangeM(): number {
    return this.hopRangeM;
  }

  setHopRangeM(meters: number): void {
    if (meters !== 50 && meters !== 100 && meters !== 200 && meters !== 500) return;
    if (this.hopRangeM === meters) return;
    this.hopRangeM = meters;
    saveHopRangeM(meters);
    this.emit();
  }

  /**
   * Synchronizes the currently focused room and display name from `liveRoomClient`.
   * Automatically registers the active room and opens background sockets for all other joined rooms.
   */
  syncActiveRoom(params: {
    activeRoomId: string | null;
    displayName: string;
    shareLocationEnabled: boolean;
  }): void {
    const nextActive = params.activeRoomId ? normalizeRoomCode(params.activeRoomId) : null;
    this.displayName = params.displayName.trim().slice(0, 32) || 'Explorer';
    this.shareLocationEnabled = params.shareLocationEnabled;

    const activeChanged = nextActive !== this.activeRoomId;
    this.activeRoomId = nextActive;

    if (nextActive) {
      this.upsertRecord(nextActive);
      // Close companion socket if this room just became the active liveRoomClient room
      this.closeCompanion(nextActive);
    }

    // Ensure every other joined room has an open companion WebSocket (only when user is inside a session)
    if (nextActive || this.companions.size > 0) {
      for (const rec of this.records) {
        if (rec.roomId === nextActive) continue;
        if (!this.companions.has(rec.roomId)) {
          this.openCompanion(rec.roomId);
        }
      }
    }

    if (!params.shareLocationEnabled) {
      for (const entry of this.companions.values()) {
        if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
          this.sendJson(entry.ws, {type: 'location:clear'});
        }
      }
    } else if (this.lastKnownLocation) {
      this.broadcastLocation(
        this.lastKnownLocation.lat,
        this.lastKnownLocation.lng,
        this.lastKnownLocation.accuracyM
      );
    }

    if (activeChanged) {
      this.emit();
    }
  }

  /**
   * Joins an additional Virtual Safe Team room without leaving currently joined rooms.
   * Returns `{ ok, error }` for crisp UI feedback.
   */
  joinAdditionalRoom(
    rawRoomId: string,
    displayName: string,
    label?: string
  ): {ok: boolean; roomId?: string; error?: string} {
    const roomId = normalizeRoomCode(rawRoomId);
    if (roomId.length < 3 || roomId.length > 24) {
      return {ok: false, error: 'Room code must be 3–24 letters, numbers, or dashes.'};
    }
    this.displayName = displayName.trim().slice(0, 32) || this.displayName;

    const alreadyJoined = this.records.some((r) => r.roomId === roomId);
    if (!alreadyJoined && this.records.length >= MAX_JOINED_ROOMS) {
      return {
        ok: false,
        error: `You can join up to ${MAX_JOINED_ROOMS} virtual safe team rooms at once. Leave one first.`,
      };
    }

    this.upsertRecord(roomId, label);
    if (roomId !== this.activeRoomId) {
      this.openCompanion(roomId);
    }
    this.emit();
    return {ok: true, roomId};
  }

  /**
   * Leaves a single room by ID and tears down its companion WebSocket.
   */
  leaveCompanionOrRemoveRecord(rawRoomId: string): void {
    const roomId = normalizeRoomCode(rawRoomId);
    this.closeCompanion(roomId, true);
    this.records = this.records.filter((r) => r.roomId !== roomId);
    saveJoinedRoomRecords(this.records);
    this.emit();
  }

  /**
   * Prepares to promote `targetRoomId` to the active `liveRoomClient` room,
   * while moving the previous active room into the background companion pool.
   */
  prepareSwitch(targetRoomId: string, displayName: string): void {
    const nextRoomId = normalizeRoomCode(targetRoomId);
    if (nextRoomId.length < 3) return;
    this.displayName = displayName.trim().slice(0, 32) || this.displayName;
    const prevActive = this.activeRoomId;

    this.upsertRecord(nextRoomId);
    // Detach target companion socket BEFORE liveRoomClient joins so there is no duplicate socket replacement race
    this.closeCompanion(nextRoomId);
    this.activeRoomId = nextRoomId;

    if (prevActive && prevActive !== nextRoomId && this.records.some((r) => r.roomId === prevActive)) {
      this.openCompanion(prevActive);
    }
    this.emit();
  }

  /**
   * Connects companion sockets for all saved joined rooms (used when returning to Live Room).
   */
  connectBackgroundRooms(displayName: string): void {
    this.displayName = displayName.trim().slice(0, 32) || this.displayName;
    for (const rec of this.records) {
      if (rec.roomId === this.activeRoomId) continue;
      if (!this.companions.has(rec.roomId)) {
        this.openCompanion(rec.roomId);
      }
    }
    this.emit();
  }

  /**
   * Disconnects all companion WebSockets (e.g. leaving every room cleanly).
   */
  disconnectAllBackground(): void {
    for (const roomId of Array.from(this.companions.keys())) {
      this.closeCompanion(roomId, false);
    }
    this.emit();
  }

  /**
   * Forwards live GPS coordinates to every connected companion room when location sharing is enabled.
   */
  broadcastLocation(lat: number, lng: number, accuracyM?: number | null): void {
    this.lastKnownLocation = {lat, lng, accuracyM};
    if (!this.shareLocationEnabled) return;
    const now = Date.now();
    for (const entry of this.companions.values()) {
      if (entry.connectionStatus !== 'connected' || !entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (now - entry.lastLocationSentAt < 10_000) continue;
      entry.lastLocationSentAt = now;
      this.sendJson(entry.ws, {
        type: 'location:update',
        lat,
        lng,
        ...(accuracyM != null && Number.isFinite(accuracyM) ? {accuracyM} : {}),
      });
    }
  }

  updateRoomLabel(rawRoomId: string, label: string): void {
    const roomId = normalizeRoomCode(rawRoomId);
    const clean = label.trim().slice(0, 32);
    let changed = false;
    this.records = this.records.map((r) => {
      if (r.roomId !== roomId) return r;
      if ((r.label ?? '') === clean) return r;
      changed = true;
      return {
        roomId: r.roomId,
        joinedAt: r.joinedAt,
        ...(clean ? {label: clean} : {}),
      };
    });
    if (changed) {
      saveJoinedRoomRecords(this.records);
      this.emit();
    }
  }

  getStatuses(): CompanionRoomStatus[] {
    const activeSnap = liveRoomClient.getSnapshot();
    return this.records.map((rec) => {
      const isActive = rec.roomId === this.activeRoomId && activeSnap.roomId === rec.roomId;
      if (isActive) {
        const analysis = analyzeChainSafety(
          activeSnap.peers,
          activeSnap.selfPeerId,
          this.hopRangeM
        );
        return {
          roomId: rec.roomId,
          label: rec.label,
          joinedAt: rec.joinedAt,
          isActive: true,
          connectionStatus:
            activeSnap.connectionStatus === 'disconnected'
              ? 'idle'
              : activeSnap.connectionStatus,
          peerCount: activeSnap.peers.length,
          locatedPeerCount: analysis.locatedPeerCount,
          unreadCount: 0,
          selfIsolated: analysis.selfIsolated,
          isolatedCount: analysis.isolatedPeers.length,
          alertSummary: analysis.selfAlert
            ? `Separated (${Math.round(analysis.selfAlert.distanceToMainM ?? 0)} m ${analysis.selfAlert.compassDir ?? ''})`
            : analysis.isolatedPeers.length > 0
              ? `${analysis.isolatedPeers.length} teammate${analysis.isolatedPeers.length === 1 ? '' : 's'} out of range`
              : null,
          errorMessage: null,
        };
      }

      const comp = this.companions.get(rec.roomId);
      if (!comp) {
        return {
          roomId: rec.roomId,
          label: rec.label,
          joinedAt: rec.joinedAt,
          isActive: false,
          connectionStatus: 'idle',
          peerCount: 0,
          locatedPeerCount: 0,
          unreadCount: 0,
          selfIsolated: false,
          isolatedCount: 0,
          alertSummary: null,
          errorMessage: null,
        };
      }

      const analysis = analyzeChainSafety(comp.peers, comp.selfPeerId, this.hopRangeM);
      return {
        roomId: rec.roomId,
        label: rec.label,
        joinedAt: rec.joinedAt,
        isActive: false,
        connectionStatus: comp.connectionStatus,
        peerCount: comp.peers.length,
        locatedPeerCount: analysis.locatedPeerCount,
        unreadCount: comp.unreadCount,
        selfIsolated: analysis.selfIsolated,
        isolatedCount: analysis.isolatedPeers.length,
        alertSummary: analysis.selfAlert
          ? `Separated (${Math.round(analysis.selfAlert.distanceToMainM ?? 0)} m ${analysis.selfAlert.compassDir ?? ''})`
          : analysis.isolatedPeers.length > 0
            ? `${analysis.isolatedPeers.length} out of range`
            : null,
        errorMessage: comp.errorMessage,
      };
    });
  }

  private upsertRecord(roomId: string, label?: string): void {
    const existing = this.records.find((r) => r.roomId === roomId);
    const cleanLabel = label?.trim().slice(0, 32);
    if (existing) {
      if (cleanLabel && cleanLabel !== existing.label) {
        this.records = this.records.map((r) =>
          r.roomId === roomId ? {...r, label: cleanLabel} : r
        );
        saveJoinedRoomRecords(this.records);
      }
      return;
    }
    if (this.records.length >= MAX_JOINED_ROOMS) {
      // Keep the active room and drop the oldest non-active entry
      const dropIdx = this.records.findIndex((r) => r.roomId !== this.activeRoomId);
      if (dropIdx >= 0) {
        const dropped = this.records[dropIdx];
        this.closeCompanion(dropped.roomId, true);
        this.records = this.records.filter((_, idx) => idx !== dropIdx);
      }
    }
    this.records = [
      ...this.records,
      {
        roomId,
        ...(cleanLabel ? {label: cleanLabel} : {}),
        joinedAt: Date.now(),
      },
    ];
    saveJoinedRoomRecords(this.records);
  }

  private openCompanion(roomId: string): void {
    if (typeof window === 'undefined') return;
    this.closeCompanion(roomId, false);

    const entry: CompanionEntry = {
      roomId,
      ws: null,
      reconnectTimer: null,
      reconnectAttempt: 0,
      manualClose: false,
      connectionStatus: 'connecting',
      selfPeerId: null,
      peers: [],
      unreadCount: 0,
      lastLocationSentAt: 0,
      errorMessage: null,
    };
    this.companions.set(roomId, entry);
    this.connectSocket(entry);
  }

  private connectSocket(entry: CompanionEntry): void {
    if (entry.manualClose) return;
    if (entry.reconnectTimer) {
      window.clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }

    const url = resolveWsUrl('/ws/live-room');
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      entry.errorMessage = 'Could not connect to room relay.';
      this.scheduleReconnect(entry);
      this.emit();
      return;
    }

    entry.ws = ws;
    entry.connectionStatus = entry.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
    this.emit();

    ws.onopen = () => {
      if (entry.manualClose || this.companions.get(entry.roomId) !== entry) {
        ws.close(1000, 'Stale companion');
        return;
      }
      entry.reconnectAttempt = 0;
      entry.errorMessage = null;
      this.sendJson(ws, {
        type: 'room:join',
        roomId: entry.roomId,
        displayName: this.displayName,
        clientId: liveRoomClient.getClientId(),
      });
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(event.data) as ServerToClientMessage;
      } catch {
        return;
      }
      if (msg.type === 'room:state') {
        entry.connectionStatus = 'connected';
        entry.selfPeerId = msg.selfPeerId;
        entry.peers = msg.peers;
        entry.errorMessage = null;
        if (this.shareLocationEnabled && this.lastKnownLocation) {
          entry.lastLocationSentAt = Date.now();
          this.sendJson(ws, {
            type: 'location:update',
            lat: this.lastKnownLocation.lat,
            lng: this.lastKnownLocation.lng,
            ...(this.lastKnownLocation.accuracyM != null &&
            Number.isFinite(this.lastKnownLocation.accuracyM)
              ? {accuracyM: this.lastKnownLocation.accuracyM}
              : {}),
          });
        }
        this.emit();
      } else if (msg.type === 'room:presence') {
        entry.peers = msg.peers;
        this.emit();
      } else if (msg.type === 'chat:message') {
        if (msg.message.peerId !== entry.selfPeerId) {
          entry.unreadCount = Math.min(99, entry.unreadCount + 1);
          this.emit();
        }
      } else if (msg.type === 'room:error') {
        entry.errorMessage = msg.message;
        this.emit();
      }
    };

    ws.onclose = () => {
      if (entry.manualClose || this.companions.get(entry.roomId) !== entry) return;
      entry.connectionStatus = 'reconnecting';
      entry.ws = null;
      this.scheduleReconnect(entry);
      this.emit();
    };

    ws.onerror = () => {
      // onclose handles reconnect cleanly
    };
  }

  private scheduleReconnect(entry: CompanionEntry): void {
    if (entry.manualClose) return;
    entry.reconnectAttempt = Math.min(6, entry.reconnectAttempt + 1);
    const delayMs = Math.min(15_000, 1000 * Math.pow(1.6, entry.reconnectAttempt));
    entry.reconnectTimer = window.setTimeout(() => {
      if (!entry.manualClose && this.companions.get(entry.roomId) === entry) {
        this.connectSocket(entry);
      }
    }, delayMs);
  }

  private closeCompanion(roomId: string, sendLeave = false): void {
    const entry = this.companions.get(roomId);
    if (!entry) return;
    entry.manualClose = true;
    if (entry.reconnectTimer) {
      window.clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
    this.companions.delete(roomId);
    if (entry.ws) {
      entry.ws.onclose = null;
      if (sendLeave && entry.ws.readyState === WebSocket.OPEN) {
        this.sendJson(entry.ws, {type: 'room:leave'});
      }
      entry.ws.close(1000, 'Companion closed');
      entry.ws = null;
    }
  }

  private sendJson(ws: WebSocket, msg: ClientToServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private emit(): void {
    const snapshot = this.getStatuses();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export const multiRoomPool = new MultiRoomPool();
