export type TrackingStatus =
  | 'IDLE'
  | 'RECORDING'
  | 'PAUSED'
  | 'INTERRUPTED'
  | 'COMPLETED';

export type SpeedUnit = 'mph' | 'kmh';

export type ActivityType =
  | 'ride'
  | 'run'
  | 'walk'
  | 'hike'
  | 'ebike'
  | 'golf'
  | 'drive'
  | 'boat'
  | 'ski'
  | 'other';

export type ElevationSource =
  | 'gps-altitude'
  | 'barometer'
  | 'offline-dem'
  | 'cached-profile'
  | 'google-elevation-api'
  | 'unavailable';

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface TrackingSession {
  id: string;
  title: string;
  status: TrackingStatus;
  startTime: number; // epoch ms
  endTime?: number; // epoch ms
  pausedTotalMs: number;
  pauseStartedAt?: number;
  lastUpdated: number; // epoch ms
  totalDurationSec: number;
  totalDistanceM: number;
  averageSpeedMps: number;
  maximumSpeedMps: number;
  elevationGainM: number;
  elevationLossM: number;
  currentElevationM: number | null;
  elevationSource: ElevationSource;
  startCoordinates: Coordinates | null;
  endCoordinates: Coordinates | null;
  startAddress?: string;
  endAddress?: string;
  maxDurationReached?: boolean;
  avgHeartRateBpm?: number | null;
  maxHeartRateBpm?: number | null;
  youtubeUrl?: string;
  youtubeVideoId?: string;
  youtubeTitle?: string;
  youtubeDescription?: string;
  youtubeTags?: string[];
  notes?: string;
  activityType?: ActivityType;
  gearId?: string;
  effortLevel?: number; // 1–10 perceived effort (RPE)
  caloriesEst?: number;
  movingDurationSec?: number;
  avgCadenceRpm?: number;
  avgPowerWatts?: number;
  maxPowerWatts?: number;
  normalizedPowerWatts?: number;
  lapMarkers?: Array<{timestamp: number; label?: string}>;
  wellness?: WellnessCheckIn;
  systolicMmHg?: number;
  diastolicMmHg?: number;
  schemaVersion: 3;
}

export interface WellnessCheckIn {
  stressReset: number; // 1–5
  joyScore: number; // 1–5
  mondayReadiness: number; // 1–5
}

export interface CrewRoutePreview {
  id: string;
  name: string;
  activityType?: string;
  region?: string;
  distanceMi?: number;
  elevationGainFt?: number;
}

export interface CrewMemberLink {
  id: string;
  name: string;
  url: string;
  addedAt: number;
  lastSyncedAt?: number;
  totalDistanceMi?: number;
  totalElevationFt?: number;
  totalCompletedEvents?: number;
  routes?: CrewRoutePreview[];
}

export interface GearComponent {
  id: string;
  name: string;
  installedAtDistanceM: number; // parent gear total distanceM when installed/reset
  maxDistanceM?: number; // optional replacement alert threshold
  installedAt: number;
}

export interface GearItem {
  id: string;
  name: string;
  kind: 'bike' | 'shoes' | 'other';
  brandModel?: string;
  initialDistanceM?: number;
  maxDistanceM?: number; // optional service/replacement alert threshold
  retired?: boolean;
  components?: GearComponent[];
  createdAt: number;
}

export interface TrainingGoals {
  weeklyDistanceKm: number;
  weeklyActivities: number;
  weeklyHours: number;
  maxHeartRateBpm: number;
  riderWeightKg?: number;
  bikeWeightKg?: number;
}

export interface PrivacyZoneConfig {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusM: number;
  enabled: boolean;
}

export interface GpsPointRecord {
  id: string;
  trackingId: string;
  timestamp: number; // epoch ms
  latitude: number;
  longitude: number;
  altitude: number | null; // meters
  accuracy: number; // meters
  altitudeAccuracy: number | null; // meters
  speed: number | null; // m/s smoothed
  heading: number | null;
  elevationSource?: ElevationSource;
  heartRateBpm?: number | null;
  cadenceRpm?: number | null;
  powerWatts?: number | null;
}

export type MediaType = 'photo' | 'video';

export interface MediaRecord {
  id: string;
  trackingId: string;
  timestamp: number; // epoch ms
  mediaType: MediaType;
  blob: Blob;
  mimeType: string;
  durationSec?: number;
  latitude: number | null;
  longitude: number | null;
  accuracy?: number | null;
  audioEnabled?: boolean;
  caption?: string;
  youtubeUrl?: string;
  youtubeVideoId?: string;
  youtubeTitle?: string;
  metadata?: {
    width?: number;
    height?: number;
    source?: 'camera' | 'import' | 'exif';
    fileName?: string;
  };
}

export interface OfflineGeoFeature {
  name: string;
  kind: 'road' | 'trail' | 'water' | 'landmark' | 'boundary';
  coordinates: Array<[number, number]>; // [lng, lat]
}

export interface OfflineDemTile {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  rows: number;
  cols: number;
  elevationsM: number[]; // row-major south->north, west->east
}

export interface MapAssetPayload {
  id: string;
  region: string;
  version: string;
  license: string;
  bbox: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  };
  features: OfflineGeoFeature[];
  dem?: OfflineDemTile;
}

export interface MapAssetRecord {
  id: string;
  region: string;
  format: 'geojson' | 'dem-json' | 'pmtiles' | 'pack-json';
  blob: Blob;
  license: string;
  version: string;
  downloadedAt: number;
  sizeBytes: number;
}

export interface SyncJobRecord {
  id: string;
  trackingId: string;
  direction: 'export' | 'import';
  status: 'completed' | 'failed';
  lastSyncTime: number;
  checksum: string;
  fileCount: number;
  error?: string;
}

export interface UserPreferences {
  unit: SpeedUnit;
  enableOptionalGoogleElevation: boolean;
  enableOptionalReverseGeocode: boolean;
  preferMp4Video: boolean;
  keepScreenAwake: boolean;
  autoPause: boolean;
  maxDurationHours?: 3 | 6 | 12 | 0; // 0 = unlimited
}

export interface StorageQuotaInfo {
  usageBytes: number;
  quotaBytes: number;
  percentUsed: number;
  persisted?: boolean;
}

export type SoundtrackMood =
  | 'warm-ambient'
  | 'upbeat-pulse'
  | 'acoustic-calm'
  | 'trail-cinema';

export interface VideoExportConfig {
  pacingMode: 'time-scale' | 'fixed';
  timeScale: number; // Fast-forward multiplier (default 100x)
  durationSec: 12 | 20 | 30 | 45;
  aspectRatio: '16:9' | '9:16';
  mapStyle: 'dark-topo' | 'midnight-slate' | 'light-trail';
  showStatsOverlay: boolean;
  showDateTitleOverlay: boolean;
  photoHoldSec: 2 | 3 | 4;
  includeSoundtrack: boolean;
  includeClipAudio?: boolean;
  soundtrackMood?: SoundtrackMood;
  musicVolume?: number; // 0.0 to 1.0 (default 0.35)
  clipAudioVolume?: number; // 0.0 to 1.0 (default 0.85)
  audioFile?: File | null;
  preferMp4: boolean;
  maxFileSizeMb?: number | null;
  routeColorMode?: 'accent' | 'speed' | 'elevation';
}

export interface LiveTrackingSnapshot {
  status: TrackingStatus;
  session: TrackingSession | null;
  pointsCount: number;
  lastPoint: GpsPointRecord | null;
  currentSpeedMps: number;
  averageSpeedMps: number;
  maximumSpeedMps: number;
  totalDistanceM: number;
  elapsedSec: number;
  currentElevationM: number | null;
  elevationGainM: number;
  elevationLossM: number;
  elevationSource: ElevationSource;
  gpsAccuracyM: number | null;
  gpsStatus: 'waiting' | 'locked' | 'weak' | 'stale' | 'denied' | 'unsupported';
  lastFixAgeSec: number | null;
  isStale: boolean;
  isAutoPaused: boolean;
  heartRateBpm: number | null;
  hrDeviceName: string | null;
  powerWatts?: number | null;
  powerDeviceName?: string | null;
  cadenceRpm?: number | null;
  cadenceDeviceName?: string | null;
  gpsProvider?: 'native-background' | 'web-geolocation';
  wakeLockActive: boolean;
  visibilityState: 'visible' | 'hidden';
  recoverableSession: TrackingSession | null;
  interruptedSession: TrackingSession | null;
  maxDurationBanner: string | null;
  maxDurationWarning?: string | null;
  backgroundGapWarning: string | null;
  errorMessage: string | null;
}

export interface LocalSegment {
  id: string;
  name: string;
  createdAt: number;
  sourceSessionId: string;
  activityType: ActivityType;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  distanceM: number;
  elevationGainM: number;
  radiusM: number; // matching corridor tolerance (default 80m)
}

export interface CoursePoint {
  lat: number;
  lng: number;
  distM: number;
  elapsedSec: number;
  elevM: number | null;
}

export interface ActiveCourse {
  id: string;
  sourceSessionId: string;
  name: string;
  reversed: boolean;
  distanceM: number;
  durationSec: number;
  elevGainM: number;
  points: CoursePoint[];
}
