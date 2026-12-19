export type SafetyRole = 'child' | 'parent';

export interface SafetyBreadcrumb {
  lat: number;
  lng: number;
  accuracyM?: number;
  timestamp: number;
}

export interface SafetyAudioClip {
  id: string;
  mimeType: string;
  dataBase64: string;
  durationSec: number;
  sizeBytes: number;
  createdAt: number;
}

export interface SafetyRoomState {
  code: string;
  active: boolean;
  triggeredAt: number | null;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  childName: string;
  batteryPct: number | null;
  audioRecordingActive: boolean;
  latestLocation: SafetyBreadcrumb | null;
  breadcrumbs: SafetyBreadcrumb[];
  audioClips: SafetyAudioClip[];
  audioClipCount?: number;
  note: string | null;
}

export interface SafetyContactConfig {
  childName: string;
  parentName: string;
  parentPhone: string;
  childPhone?: string;
  optionsPin?: string;
  safetyCode: string;
  silentMode: boolean;
  recordAudio: boolean;
}

export interface SafetyClientSnapshot {
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  role: SafetyRole | null;
  code: string | null;
  isMonitoring: boolean;
  audioSupported: boolean;
  audioRecording: boolean;
  audioError: string | null;
  roomState: SafetyRoomState | null;
  parentCount: number;
  errorMessage: string | null;
  noticeMessage: string | null;
  soundAlertsEnabled: boolean;
  browserNotificationPermission: NotificationPermission | 'unsupported';
}
