export type BayAreaRegion =
  | 'Marin'
  | 'Peninsula'
  | 'East Bay'
  | 'San Francisco'
  | 'South Bay';

export type PaceGroup =
  | 'A-Peloton (18+ mph)'
  | 'B-Tempo (15-17 mph)'
  | 'C-Social (12-14 mph)';

export type ActivityType =
  | 'Cycling'
  | 'Hiking'
  | 'Golf'
  | 'Driving'
  | 'Boating'
  | 'Skiing'
  | 'Running'
  | 'Other Sport';

export interface LatLngPoint {
  lat: number;
  lng: number;
  elevationM?: number;
  timestamp?: number;
  speedMps?: number;
  accuracyM?: number;
  heartRateBpm?: number;
  systolicMmHg?: number;
  diastolicMmHg?: number;
}

export interface ElevationSample {
  distanceMi: number;
  elevationFt: number;
  lat: number;
  lng: number;
  gradePct?: number;
  heartRateBpm?: number;
}

export interface BiometricSample {
  timestamp: string;
  lat: number;
  lng: number;
  elevationFt: number;
  distanceMi?: number;
  heartRateBpm?: number;
  systolicMmHg?: number;
  diastolicMmHg?: number;
  source?: string;
  note?: string;
}

export interface RouteWaypoint {
  label: string;
  lat: number;
  lng: number;
}

export interface CyclingRoute {
  id: string;
  name: string;
  activityType?: ActivityType;
  region: BayAreaRegion;
  meetupSpot: string;
  distanceMi: number;
  elevationGainFt: number;
  estimatedDurationMin: number;
  difficulty: 'Steady Tempo' | 'Climbing Loop' | 'Coastal Roll';
  description: string;
  coverImage?: string;
  waypoints: RouteWaypoint[];
  path: Array<{lat: number; lng: number}>;
  elevationProfile: ElevationSample[];
  createdAt: string;
  createdBy: string;
}

export interface EventTopClimber {
  riderId: string;
  name: string;
  elevationFt: number;
  avgMph: number;
}

export interface WellnessCheckIn {
  stressReset: number;
  joyScore: number;
  mondayReadiness: number;
  note?: string;
}

export interface MeetPoint {
  id: string;
  name: string;
  arrivalTime: string;
  stopDurationMin: number;
  delayOffsetMin?: number;
  checkedInAt?: string;
  lat?: number;
  lng?: number;
  notes?: string;
}

export type PhotoLinkProvider =
  | 'Google Photos'
  | 'Apple iCloud'
  | 'Google Drive'
  | 'Dropbox'
  | 'Instagram'
  | 'Other Link';

export interface ExternalPhotoLink {
  id: string;
  url: string;
  title: string;
  submittedBy: string;
  provider?: PhotoLinkProvider;
  angleTag?: string;
  meetPointId?: string;
  meetPointName?: string;
  status: 'approved' | 'pending';
  createdAt: string;
  approvedAt?: string;
}

export interface EventPhoto {
  id: string;
  dataUrl: string;
  caption?: string;
  uploadedBy?: string;
  takenAt?: string;
  photoType?: 'meetpoint' | 'enroute';
  meetPointId?: string;
  meetPointName?: string;
  lat?: number;
  lng?: number;
  gpsSource?: 'exif-gps' | 'timeline' | 'live-gps' | 'meetpoint';
}

export interface MeetupRsvp {
  id: string;
  meetupKey: string;
  name: string;
  activityType: ActivityType;
  meetPointId?: string;
  meetPointName?: string;
  note?: string;
  confirmedAt?: string;
  checkedInAt?: string;
  createdAt: string;
}

export interface AiSessionDebrief {
  headline: string;
  targetHrZone: string;
  effortZoneAssessment: string;
  biometricNotes: string;
  recoveryGuidance: string;
  nextWeekendSuggestion: string;
  generatedAt: string;
}

export type CoachPlanGoal =
  | 'Cardio Endurance'
  | 'Active Recovery & Stress Reset'
  | 'Climbing & Strength'
  | 'Social Crew Fun';

export interface AiWeekendPlan {
  pulseSummary: string;
  readinessScore: number;
  readinessLabel: string;
  recommendedRouteId: string;
  recommendedRouteName: string;
  recommendedActivity: ActivityType;
  whyThisRoute: string;
  targetPacing: string;
  biometricTip: string;
  weekendSchedule: Array<{
    phase: string;
    title: string;
    detail: string;
  }>;
  generatedAt: string;
}

export interface AiCoachChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface RideEvent {
  id: string;
  title: string;
  activityType?: ActivityType;
  date: string;
  startTime: string;
  region: BayAreaRegion;
  routeId: string;
  routeName: string;
  distanceMi: number;
  elevationGainFt: number;
  durationMin: number;
  avgSpeedMph: number;
  riderCount: number;
  attendeeIds: string[];
  topClimbers: EventTopClimber[];
  notes: string;
  youtubeUrl?: string;
  youtubeVideoId?: string;
  youtubeTitle?: string;
  path: Array<{lat: number; lng: number}>;
  elevationProfile: ElevationSample[];
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  avgSystolicMmHg?: number;
  avgDiastolicMmHg?: number;
  biometricSamples?: BiometricSample[];
  wellnessCheckIn?: WellnessCheckIn;
  aiDebrief?: AiSessionDebrief;
  meetPoints?: MeetPoint[];
  photos?: EventPhoto[];
  externalPhotoLinks?: ExternalPhotoLink[];
  coverImage?: string;
  status: 'upcoming' | 'completed';
  recordedBy?: string;
}

export interface RiderMember {
  id: string;
  name: string;
  initials: string;
  city: string;
  paceGroup: PaceGroup;
  favoriteSport?: ActivityType;
  bike: string;
  totalDistanceMi: number;
  totalElevationFt: number;
  ridesAttended: number;
  bestAvgMph: number;
  saturdayStreak: number;
  joinedYear: number;
}

export interface ClubSummary {
  totalClubDistanceMi: number;
  totalClubElevationFt: number;
  totalCompletedEvents: number;
  totalRiders: number;
  avgSaturdayDistanceMi: number;
  avgSaturdayElevationFt: number;
  recentWeeklyStats: Array<{
    date: string;
    label: string;
    distanceMi: number;
    elevationFt: number;
    riders: number;
  }>;
}

export interface NextSaturdayRide {
  routeId: string;
  date: string;
  startTime: string;
  meetupSpot: string;
  notes?: string;
  meetPoints?: MeetPoint[];
}

export interface OwnerProfile {
  siteTitle: string;
  ownerName: string;
  city: string;
  paceGroup: PaceGroup;
  bike: string;
  publicAppUrl: string;
  githubRepoUrl?: string;
  groupName: string;
  bio: string;
  nextRide?: NextSaturdayRide;
  updatedAt: string;
}

export interface TeammateEventPreview {
  id: string;
  title: string;
  activityType?: ActivityType;
  date: string;
  region: BayAreaRegion;
  distanceMi: number;
  elevationGainFt: number;
  youtubeUrl?: string;
}

export interface TeammateRoutePreview {
  id: string;
  name: string;
  activityType?: ActivityType;
  region: BayAreaRegion;
  meetupSpot: string;
  distanceMi: number;
  elevationGainFt: number;
  estimatedDurationMin: number;
  difficulty: CyclingRoute['difficulty'];
}

export interface TeammateNode {
  id: string;
  riderName: string;
  siteTitle: string;
  appUrl: string;
  city: string;
  paceGroup: PaceGroup;
  bike: string;
  notes?: string;
  addedAt: string;
  lastSyncedAt?: string;
  syncStatus?: 'pending' | 'synced' | 'unreachable';
  syncError?: string;
  stats?: {
    totalDistanceMi: number;
    totalElevationFt: number;
    totalCompletedEvents: number;
  };
  recentEvents?: TeammateEventPreview[];
  routes?: TeammateRoutePreview[];
}

export interface TeamFeedPayload {
  schema: 'bay-peloton-feed-v1';
  owner: OwnerProfile;
  summary: {
    totalDistanceMi: number;
    totalElevationFt: number;
    totalCompletedEvents: number;
    totalRiders: number;
  };
  recentEvents: TeammateEventPreview[];
  routes?: TeammateRoutePreview[];
  generatedAt: string;
}

export interface OwnerAuthStatus {
  mode: 'env' | 'claimed' | 'unclaimed';
  authenticated: boolean;
}
