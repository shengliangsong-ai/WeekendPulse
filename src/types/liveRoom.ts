export interface PeerLocation {
  lat: number;
  lng: number;
  updatedAt: number;
  accuracyM?: number;
}

export type LiveTrackingState = 'IDLE' | 'RECORDING' | 'PAUSED';

export interface PeerLiveStats {
  distanceM: number;
  speedMps: number;
  avgSpeedMps: number;
  elevationGainM: number;
  elapsedSec: number;
  status: LiveTrackingState;
  groupLabel?: string;
  updatedAt: number;
}

export interface LiveEventStartSignal {
  startAtMs: number;
  triggeredByPeerId: string;
  triggeredByName: string;
  label: string;
}

export interface LiveRoomPeer {
  id: string;
  name: string;
  color: string;
  joinedAt: number;
  isSharingVideo: boolean;
  location?: PeerLocation | null;
  stats?: PeerLiveStats | null;
}

export interface LiveChatMessage {
  id: string;
  peerId: string;
  peerName: string;
  peerColor: string;
  text: string;
  timestamp: number;
}

export interface LiveVideoStreamInfo {
  ownerPeerId: string;
  ownerName: string;
  ownerColor: string;
  startedAt: number;
}

export interface RecentRoomEntry {
  roomId: string;
  label?: string;
  lastJoinedAt: number;
}

export interface LiveRoomStateSnapshot {
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  roomId: string | null;
  selfPeerId: string | null;
  displayName: string;
  groupLabel: string;
  peers: LiveRoomPeer[];
  activeSpeakerId: string | null;
  speakerStartedAt: number | null;
  speakerLeaseMs: number;
  pttQueue: string[];
  videoStreams: LiveVideoStreamInfo[];
  maxVideoStreams: number;
  messages: LiveChatMessage[];
  errorMessage: string | null;
  noticeMessage: string | null;
  speakerMuted: boolean;
  audioUnlocked: boolean;
  isTransmitting: boolean;
  micLevel: number; // 0..1 visual meter while talking
  remoteAudioLevel: number; // 0..1 visual meter while listening
  unreadCount: number;
  shareLocationEnabled: boolean;
  shareStatsEnabled: boolean;
  serverClockOffsetMs: number;
  eventStart: LiveEventStartSignal | null;
}

export type RtcSignalKind = 'offer' | 'answer' | 'ice';

export interface RtcSignalPayload {
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export type ClientToServerMessage =
  | {type: 'room:join'; roomId: string; displayName: string; clientId: string}
  | {type: 'room:leave'}
  | {type: 'ptt:request'}
  | {type: 'ptt:release'}
  | {type: 'ptt:cancel-queue'}
  | {type: 'chat:send'; id: string; text: string}
  | {type: 'video:start'}
  | {type: 'video:stop'}
  | {type: 'location:update'; lat: number; lng: number; accuracyM?: number}
  | {type: 'location:clear'}
  | {
      type: 'stats:update';
      distanceM: number;
      speedMps: number;
      avgSpeedMps: number;
      elevationGainM: number;
      elapsedSec: number;
      status: LiveTrackingState;
      groupLabel?: string;
    }
  | {type: 'stats:clear'}
  | {type: 'event:start'; countdownSec?: number; label?: string}
  | {
      type: 'rtc:signal';
      targetPeerId: string;
      streamOwnerId: string;
      kind: RtcSignalKind;
      payload: RtcSignalPayload;
    };

export type ServerToClientMessage =
  | {
      type: 'room:state';
      roomId: string;
      selfPeerId: string;
      peers: LiveRoomPeer[];
      activeSpeakerId: string | null;
      speakerStartedAt: number | null;
      speakerLeaseMs: number;
      pttQueue: string[];
      videoStreams: LiveVideoStreamInfo[];
      maxVideoStreams: number;
      messages: LiveChatMessage[];
      serverNowMs?: number;
      eventStart?: LiveEventStartSignal | null;
    }
  | {type: 'room:presence'; peers: LiveRoomPeer[]}
  | {
      type: 'ptt:state';
      activeSpeakerId: string | null;
      speakerStartedAt: number | null;
      speakerLeaseMs: number;
      pttQueue: string[];
    }
  | {type: 'ptt:denied'; reason: string}
  | {type: 'chat:message'; message: LiveChatMessage}
  | {type: 'video:streams'; videoStreams: LiveVideoStreamInfo[]}
  | {type: 'video:error'; message: string}
  | {
      type: 'event:start';
      eventStart: LiveEventStartSignal;
      serverNowMs: number;
    }
  | {
      type: 'rtc:signal';
      fromPeerId: string;
      streamOwnerId: string;
      kind: RtcSignalKind;
      payload: RtcSignalPayload;
    }
  | {type: 'room:error'; message: string};
