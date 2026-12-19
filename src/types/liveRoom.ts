export interface PeerLocation {
  lat: number;
  lng: number;
  updatedAt: number;
  accuracyM?: number;
}

export interface LiveRoomPeer {
  id: string;
  name: string;
  color: string;
  joinedAt: number;
  isSharingVideo: boolean;
  location?: PeerLocation | null;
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

export interface LiveRoomStateSnapshot {
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  roomId: string | null;
  selfPeerId: string | null;
  displayName: string;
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
      type: 'rtc:signal';
      fromPeerId: string;
      streamOwnerId: string;
      kind: RtcSignalKind;
      payload: RtcSignalPayload;
    }
  | {type: 'room:error'; message: string};
