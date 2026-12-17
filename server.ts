import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import dotenv from 'dotenv';
import {createServer as createViteServer} from 'vite';
import {
  buildMultiSportSeedEvents,
  buildMultiSportSeedRoutes,
  buildSeedEvents,
  buildSeedRiders,
  buildSeedRoutes,
  inferSeedFavoriteSport,
} from './server/seedData.ts';
import {
  assertSafeFederationTarget,
  claimOwnerPasscode,
  createOwnerGuard,
  extractBearerToken,
  getOwnerAuthMode,
  issueOwnerToken,
  normalizePublicWebUrl,
  sanitizePublicShareUrl,
  verifyOwnerPasscode,
  verifyOwnerToken,
} from './server/security.ts';
import {
  askPulseCoach,
  formatGeminiError,
  generateSessionDebrief,
  generateWeekendCoachPlan,
} from './server/aiCoach.ts';
import type {
  ActivityType,
  AiCoachChatMessage,
  AiSessionDebrief,
  BayAreaRegion,
  BiometricSample,
  ClubSummary,
  CoachPlanGoal,
  CyclingRoute,
  ElevationSample,
  EventPhoto,
  ExternalPhotoLink,
  MeetPoint,
  MeetupRsvp,
  NextSaturdayRide,
  OwnerAuthStatus,
  OwnerProfile,
  PaceGroup,
  PhotoLinkProvider,
  RideEvent,
  RiderMember,
  TeamFeedPayload,
  TeammateEventPreview,
  TeammateNode,
  TeammateRoutePreview,
  WellnessCheckIn,
} from './src/types/cycling.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const EVENTS_DIR = path.resolve(DATA_DIR, 'events');
const ROUTES_DIR = path.resolve(DATA_DIR, 'routes');
const RIDERS_FILE = path.resolve(DATA_DIR, 'riders.json');
const OWNER_AUTH_FILE = path.resolve(DATA_DIR, 'owner-auth.json');
const OWNER_PROFILE_FILE = path.resolve(DATA_DIR, 'owner-profile.json');
const TEAMMATES_FILE = path.resolve(DATA_DIR, 'teammates.json');
const RSVPS_FILE = path.resolve(DATA_DIR, 'rsvps.json');
const SYNC_RELAY_DIR = path.resolve(DATA_DIR, 'sync-relay');
const MULTISPORT_SEED_FLAG = path.resolve(DATA_DIR, '.multisport-seeded-v2.flag');

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;

function isSafeId(id: string): boolean {
  return SAFE_ID_REGEX.test(id);
}

function resolveInside(baseDir: string, fileName: string): string | null {
  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function isValidYouTubeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be'
    );
  } catch {
    return false;
  }
}

const ALLOWED_ACTIVITY_TYPES = new Set<ActivityType>([
  'Cycling',
  'Hiking',
  'Golf',
  'Driving',
  'Boating',
  'Skiing',
  'Running',
  'Other Sport',
]);

function sanitizeActivityType(raw: unknown): ActivityType {
  if (typeof raw === 'string' && ALLOWED_ACTIVITY_TYPES.has(raw as ActivityType)) {
    return raw as ActivityType;
  }
  return 'Cycling';
}

function sanitizeOptionalNumber(
  raw: unknown,
  min: number,
  max: number
): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(Math.max(min, Math.min(max, n)));
}

function sanitizeOptionalCoord(
  raw: unknown,
  min: number,
  max: number
): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Number(Math.max(min, Math.min(max, n)).toFixed(5));
}

function sanitizeElevationProfile(raw: unknown): ElevationSample[] {
  if (!Array.isArray(raw)) return [];
  const out: ElevationSample[] = [];
  for (const s of raw.slice(0, 512)) {
    if (!s || typeof s !== 'object') continue;
    const item = s as Partial<ElevationSample>;
    if (
      !Number.isFinite(Number(item.distanceMi)) ||
      !Number.isFinite(Number(item.elevationFt)) ||
      !Number.isFinite(Number(item.lat)) ||
      !Number.isFinite(Number(item.lng))
    ) {
      continue;
    }
    const hr = sanitizeOptionalNumber(item.heartRateBpm, 30, 240);
    const grade =
      item.gradePct != null && Number.isFinite(Number(item.gradePct))
        ? Number(Math.max(-35, Math.min(35, Number(item.gradePct))).toFixed(1))
        : undefined;
    out.push({
      distanceMi: Number(Number(item.distanceMi).toFixed(2)),
      elevationFt: Math.round(Number(item.elevationFt)),
      lat: Number(item.lat),
      lng: Number(item.lng),
      ...(grade !== undefined ? {gradePct: grade} : {}),
      ...(hr !== undefined ? {heartRateBpm: hr} : {}),
    });
  }
  return out;
}

function sanitizeBiometricSamples(raw: unknown): BiometricSample[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: BiometricSample[] = [];
  for (const item of raw.slice(0, 250)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<BiometricSample>;
    const lat = Number(s.lat);
    const lng = Number(s.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      continue;
    }
    const hr = sanitizeOptionalNumber(s.heartRateBpm, 30, 240);
    const sys = sanitizeOptionalNumber(s.systolicMmHg, 60, 260);
    const dia = sanitizeOptionalNumber(s.diastolicMmHg, 35, 160);
    if (hr === undefined && sys === undefined && dia === undefined) {
      continue;
    }
    const elev = Number.isFinite(Number(s.elevationFt))
      ? Math.round(Number(s.elevationFt))
      : 0;
    const dist =
      s.distanceMi != null && Number.isFinite(Number(s.distanceMi))
        ? Number(Number(s.distanceMi).toFixed(2))
        : undefined;
    out.push({
      timestamp: String(s.timestamp ?? new Date().toISOString()).slice(0, 40),
      lat,
      lng,
      elevationFt: elev,
      ...(dist !== undefined ? {distanceMi: dist} : {}),
      ...(hr !== undefined ? {heartRateBpm: hr} : {}),
      ...(sys !== undefined ? {systolicMmHg: sys} : {}),
      ...(dia !== undefined ? {diastolicMmHg: dia} : {}),
      ...(s.source ? {source: String(s.source).slice(0, 50)} : {}),
      ...(s.note ? {note: String(s.note).slice(0, 120)} : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeWellnessCheckIn(raw: unknown): WellnessCheckIn | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<WellnessCheckIn>;
  const stressReset = sanitizeOptionalNumber(obj.stressReset, 1, 5);
  const joyScore = sanitizeOptionalNumber(obj.joyScore, 1, 5);
  const mondayReadiness = sanitizeOptionalNumber(obj.mondayReadiness, 1, 5);
  if (
    stressReset === undefined &&
    joyScore === undefined &&
    mondayReadiness === undefined
  ) {
    return undefined;
  }
  const note = obj.note ? String(obj.note).trim().slice(0, 240) : undefined;
  return {
    stressReset: stressReset ?? 4,
    joyScore: joyScore ?? 4,
    mondayReadiness: mondayReadiness ?? 4,
    ...(note ? {note} : {}),
  };
}

const SAFE_PHOTO_DATA_URL_REGEX =
  /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;

function sanitizeEventPhotos(raw: unknown): EventPhoto[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: EventPhoto[] = [];
  for (let i = 0; i < Math.min(16, raw.length); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<EventPhoto>;
    const dataUrl = typeof p.dataUrl === 'string' ? p.dataUrl.trim() : '';
    if (
      !dataUrl ||
      dataUrl.length > 500_000 ||
      !SAFE_PHOTO_DATA_URL_REGEX.test(dataUrl)
    ) {
      continue;
    }
    const rawId = typeof p.id === 'string' ? p.id.trim() : '';
    const id = isSafeId(rawId) ? rawId : `photo-${Date.now()}-${i}`;
    const caption = p.caption ? String(p.caption).trim().slice(0, 120) : undefined;
    const uploadedBy = p.uploadedBy
      ? String(p.uploadedBy).trim().slice(0, 50)
      : undefined;
    const takenAt = p.takenAt ? String(p.takenAt).trim().slice(0, 40) : undefined;
    const photoType =
      p.photoType === 'meetpoint' || p.photoType === 'enroute'
        ? p.photoType
        : undefined;
    const meetPointId =
      typeof p.meetPointId === 'string' && isSafeId(p.meetPointId.trim())
        ? p.meetPointId.trim()
        : undefined;
    const meetPointName = p.meetPointName
      ? String(p.meetPointName).trim().slice(0, 100)
      : undefined;
    const lat = sanitizeOptionalCoord(p.lat, -90, 90);
    const lng = sanitizeOptionalCoord(p.lng, -180, 180);
    const gpsSource =
      p.gpsSource === 'exif-gps' ||
      p.gpsSource === 'timeline' ||
      p.gpsSource === 'live-gps' ||
      p.gpsSource === 'meetpoint'
        ? p.gpsSource
        : undefined;
    out.push({
      id,
      dataUrl,
      ...(caption ? {caption} : {}),
      ...(uploadedBy ? {uploadedBy} : {}),
      ...(takenAt ? {takenAt} : {}),
      ...(photoType ? {photoType} : {}),
      ...(meetPointId ? {meetPointId} : {}),
      ...(meetPointName ? {meetPointName} : {}),
      ...(lat !== undefined ? {lat} : {}),
      ...(lng !== undefined ? {lng} : {}),
      ...(gpsSource ? {gpsSource} : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function inferPhotoProvider(url: string): PhotoLinkProvider {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      host === 'photos.app.goo.gl' ||
      host === 'photos.google.com' ||
      host.endsWith('.photos.google.com')
    ) {
      return 'Google Photos';
    }
    if (host === 'icloud.com' || host.endsWith('.icloud.com')) {
      return 'Apple iCloud';
    }
    if (
      host === 'drive.google.com' ||
      host === 'docs.google.com'
    ) {
      return 'Google Drive';
    }
    if (
      host === 'dropbox.com' ||
      host.endsWith('.dropbox.com') ||
      host === 'db.tt'
    ) {
      return 'Dropbox';
    }
    if (
      host === 'instagram.com' ||
      host.endsWith('.instagram.com') ||
      host === 'instagr.am'
    ) {
      return 'Instagram';
    }
    return 'Other Link';
  } catch {
    return 'Other Link';
  }
}

function sanitizeExternalPhotoLinks(raw: unknown): ExternalPhotoLink[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ExternalPhotoLink[] = [];
  const seenUrls = new Set<string>();
  for (let i = 0; i < Math.min(30, raw.length); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const link = item as Partial<ExternalPhotoLink>;
    const cleanUrl = typeof link.url === 'string' ? sanitizePublicShareUrl(link.url) : null;
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    const title = typeof link.title === 'string' ? link.title.trim().slice(0, 100) : '';
    const submittedBy =
      typeof link.submittedBy === 'string' ? link.submittedBy.trim().slice(0, 50) : '';
    if (title.length < 2 || submittedBy.length < 2) continue;

    seenUrls.add(cleanUrl);
    const rawId = typeof link.id === 'string' ? link.id.trim() : '';
    const id = isSafeId(rawId) ? rawId : `plink-${Date.now()}-${i}`;
    const angleTag =
      typeof link.angleTag === 'string' && link.angleTag.trim()
        ? link.angleTag.trim().slice(0, 60)
        : undefined;
    const meetPointId =
      typeof link.meetPointId === 'string' && isSafeId(link.meetPointId.trim())
        ? link.meetPointId.trim()
        : undefined;
    const meetPointName =
      typeof link.meetPointName === 'string' && link.meetPointName.trim()
        ? link.meetPointName.trim().slice(0, 100)
        : undefined;
    const status: 'approved' | 'pending' =
      link.status === 'approved' ? 'approved' : 'pending';
    const createdAt =
      typeof link.createdAt === 'string' && link.createdAt.trim()
        ? link.createdAt.trim().slice(0, 40)
        : new Date().toISOString();
    const approvedAt =
      status === 'approved' && typeof link.approvedAt === 'string' && link.approvedAt.trim()
        ? link.approvedAt.trim().slice(0, 40)
        : undefined;

    out.push({
      id,
      url: cleanUrl,
      title,
      submittedBy,
      provider: inferPhotoProvider(cleanUrl),
      ...(angleTag ? {angleTag} : {}),
      ...(meetPointId ? {meetPointId} : {}),
      ...(meetPointName ? {meetPointName} : {}),
      status,
      createdAt,
      ...(approvedAt ? {approvedAt} : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeMeetPoints(raw: unknown): MeetPoint[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: MeetPoint[] = [];
  for (let i = 0; i < Math.min(8, raw.length); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const mp = item as Partial<MeetPoint>;
    const name = typeof mp.name === 'string' ? mp.name.trim().slice(0, 100) : '';
    const arrivalTime =
      typeof mp.arrivalTime === 'string' ? mp.arrivalTime.trim().slice(0, 20) : '';
    if (!name || !arrivalTime) continue;
    const rawId = typeof mp.id === 'string' ? mp.id.trim() : '';
    const id = isSafeId(rawId) ? rawId : `mp-${i + 1}`;
    const stopDurationMin =
      sanitizeOptionalNumber(mp.stopDurationMin, 5, 120) ?? 15;
    const delayOffsetMin = sanitizeOptionalNumber(mp.delayOffsetMin, -60, 240);
    const lat = sanitizeOptionalCoord(mp.lat, -90, 90);
    const lng = sanitizeOptionalCoord(mp.lng, -180, 180);
    const checkedInAt =
      typeof mp.checkedInAt === 'string' && mp.checkedInAt.trim()
        ? mp.checkedInAt.trim().slice(0, 40)
        : undefined;
    const notes = mp.notes ? String(mp.notes).trim().slice(0, 140) : undefined;
    out.push({
      id,
      name,
      arrivalTime,
      stopDurationMin: Math.round(stopDurationMin),
      ...(delayOffsetMin !== undefined ? {delayOffsetMin: Math.round(delayOffsetMin)} : {}),
      ...(checkedInAt ? {checkedInAt} : {}),
      ...(lat !== undefined ? {lat} : {}),
      ...(lng !== undefined ? {lng} : {}),
      ...(notes ? {notes} : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeAiDebrief(raw: unknown): AiSessionDebrief | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<AiSessionDebrief>;
  const headline = typeof obj.headline === 'string' ? obj.headline.trim().slice(0, 180) : '';
  const targetHrZone = typeof obj.targetHrZone === 'string' ? obj.targetHrZone.trim().slice(0, 100) : '';
  const effortZoneAssessment =
    typeof obj.effortZoneAssessment === 'string' ? obj.effortZoneAssessment.trim().slice(0, 600) : '';
  const biometricNotes =
    typeof obj.biometricNotes === 'string' ? obj.biometricNotes.trim().slice(0, 500) : '';
  const recoveryGuidance =
    typeof obj.recoveryGuidance === 'string' ? obj.recoveryGuidance.trim().slice(0, 500) : '';
  const nextWeekendSuggestion =
    typeof obj.nextWeekendSuggestion === 'string' ? obj.nextWeekendSuggestion.trim().slice(0, 500) : '';
  if (!headline || !effortZoneAssessment) return undefined;
  return {
    headline,
    targetHrZone: targetHrZone || 'Balanced Aerobic Effort',
    effortZoneAssessment,
    biometricNotes,
    recoveryGuidance,
    nextWeekendSuggestion,
    generatedAt:
      typeof obj.generatedAt === 'string' && obj.generatedAt.trim()
        ? obj.generatedAt.trim().slice(0, 40)
        : new Date().toISOString(),
  };
}

function extractYouTubeId(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'youtu.be') {
      return parsed.pathname.slice(1).split('/')[0] || undefined;
    }
    return parsed.searchParams.get('v') || undefined;
  } catch {
    return undefined;
  }
}

function ensureSeededStorage() {
  fs.mkdirSync(EVENTS_DIR, {recursive: true});
  fs.mkdirSync(ROUTES_DIR, {recursive: true});

  let riders: RiderMember[];
  if (!fs.existsSync(RIDERS_FILE)) {
    riders = buildSeedRiders();
    fs.writeFileSync(RIDERS_FILE, JSON.stringify(riders, null, 2), 'utf8');
  } else {
    riders = JSON.parse(fs.readFileSync(RIDERS_FILE, 'utf8')) as RiderMember[];
    let ridersChanged = false;
    riders = riders.map((r, idx) => {
      if (!r.favoriteSport) {
        ridersChanged = true;
        return {...r, favoriteSport: inferSeedFavoriteSport(idx)};
      }
      return r;
    });
    if (ridersChanged) {
      fs.writeFileSync(RIDERS_FILE, JSON.stringify(riders, null, 2), 'utf8');
    }
  }

  const existingRouteFiles = fs
    .readdirSync(ROUTES_DIR)
    .filter((f) => f.endsWith('.json'));
  let routes: CyclingRoute[];
  if (existingRouteFiles.length === 0) {
    routes = buildSeedRoutes();
    for (const route of routes) {
      const target = resolveInside(ROUTES_DIR, `${route.id}.json`);
      if (target) {
        fs.writeFileSync(target, JSON.stringify(route, null, 2), 'utf8');
      }
    }
  } else {
    routes = existingRouteFiles.map(
      (f) =>
        JSON.parse(
          fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8')
        ) as CyclingRoute
    );
  }

  const existingEventFiles = fs
    .readdirSync(EVENTS_DIR)
    .filter((f) => f.endsWith('.json'));
  if (existingEventFiles.length === 0) {
    const events = buildSeedEvents(routes, riders);
    for (const ev of events) {
      const target = resolveInside(EVENTS_DIR, `${ev.id}.json`);
      if (target) {
        fs.writeFileSync(target, JSON.stringify(ev, null, 2), 'utf8');
      }
    }
    fs.writeFileSync(MULTISPORT_SEED_FLAG, new Date().toISOString(), 'utf8');
  } else if (!fs.existsSync(MULTISPORT_SEED_FLAG)) {
    // One-time upgrade: seed starter routes & completed sessions across Hiking, Golf, Driving, Boating, Skiing, Running
    const starterRoutes = buildMultiSportSeedRoutes();
    for (const sr of starterRoutes) {
      const target = resolveInside(ROUTES_DIR, `${sr.id}.json`);
      if (target && !fs.existsSync(target)) {
        fs.writeFileSync(target, JSON.stringify(sr, null, 2), 'utf8');
        routes.push(sr);
      }
    }
    const starterEvents = buildMultiSportSeedEvents(routes, riders);
    for (const sev of starterEvents) {
      const target = resolveInside(EVENTS_DIR, `${sev.id}.json`);
      if (target && !fs.existsSync(target)) {
        fs.writeFileSync(target, JSON.stringify(sev, null, 2), 'utf8');
      }
    }
    fs.writeFileSync(MULTISPORT_SEED_FLAG, new Date().toISOString(), 'utf8');
  }

  if (!fs.existsSync(OWNER_PROFILE_FILE)) {
    const defaultProfile: OwnerProfile = {
      siteTitle: 'Weekend Pulse — Personal Crew Node',
      ownerName: 'Weekend Crew Explorer',
      city: 'San Francisco',
      paceGroup: 'B-Tempo (15-17 mph)',
      bike: 'Multi-Sport Gear',
      publicAppUrl: process.env.APP_URL?.trim() || '',
      githubRepoUrl: process.env.GITHUB_REPO_URL?.trim() || '',
      groupName: 'Weekend Pulse Social Crew',
      bio: 'Recharging every weekend through outdoor team sports, elevation climbs, and wearable heart-rate & blood-pressure balance.',
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      OWNER_PROFILE_FILE,
      JSON.stringify(defaultProfile, null, 2),
      'utf8'
    );
  }

  if (!fs.existsSync(TEAMMATES_FILE)) {
    fs.writeFileSync(TEAMMATES_FILE, JSON.stringify([], null, 2), 'utf8');
  }

  if (!fs.existsSync(RSVPS_FILE)) {
    const starterRsvps: MeetupRsvp[] = [
      {
        id: 'rsvp-seed-1',
        meetupKey: '2026-12-19-marin-headlands-hawk-hill',
        name: 'Marcus Chen',
        activityType: 'Cycling',
        note: 'Leading B-Tempo group + espresso stop in Mill Valley.',
        createdAt: '2026-12-12T16:10:00.000Z',
      },
      {
        id: 'rsvp-seed-2',
        meetupKey: '2026-12-19-marin-headlands-hawk-hill',
        name: 'Maya Lin',
        activityType: 'Hiking',
        note: 'Joining at Sausalito overlook for morning warm-up.',
        createdAt: '2026-12-12T17:25:00.000Z',
      },
    ];
    fs.writeFileSync(RSVPS_FILE, JSON.stringify(starterRsvps, null, 2), 'utf8');
  }
}

function readAllRoutes(): CyclingRoute[] {
  const files = fs
    .readdirSync(ROUTES_DIR)
    .filter((f) => f.endsWith('.json'));
  return files
    .map(
      (f) =>
        JSON.parse(
          fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8')
        ) as CyclingRoute
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

function readAllEvents(): RideEvent[] {
  const files = fs
    .readdirSync(EVENTS_DIR)
    .filter((f) => f.endsWith('.json'));
  return files
    .map(
      (f) =>
        JSON.parse(
          fs.readFileSync(path.join(EVENTS_DIR, f), 'utf8')
        ) as RideEvent
    )
    .sort((a, b) => b.date.localeCompare(a.date));
}

function readAllRiders(): RiderMember[] {
  return JSON.parse(fs.readFileSync(RIDERS_FILE, 'utf8')) as RiderMember[];
}

function writeRiders(riders: RiderMember[]) {
  fs.writeFileSync(RIDERS_FILE, JSON.stringify(riders, null, 2), 'utf8');
}

function readOwnerProfile(): OwnerProfile {
  const parsed = JSON.parse(
    fs.readFileSync(OWNER_PROFILE_FILE, 'utf8')
  ) as OwnerProfile;
  return {
    ...parsed,
    githubRepoUrl: parsed.githubRepoUrl || process.env.GITHUB_REPO_URL?.trim() || '',
  };
}

function writeOwnerProfile(profile: OwnerProfile) {
  fs.writeFileSync(OWNER_PROFILE_FILE, JSON.stringify(profile, null, 2), 'utf8');
}

function readTeammates(): TeammateNode[] {
  return JSON.parse(fs.readFileSync(TEAMMATES_FILE, 'utf8')) as TeammateNode[];
}

function writeTeammates(teammates: TeammateNode[]) {
  fs.writeFileSync(TEAMMATES_FILE, JSON.stringify(teammates, null, 2), 'utf8');
}

interface StoredRsvp extends MeetupRsvp {
  cancelTokenHash?: string;
}

function hashCancelToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function verifyCancelToken(token: string, expectedHash?: string): boolean {
  if (!token || !expectedHash || typeof token !== 'string') return false;
  const actualBuf = Buffer.from(hashCancelToken(token), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length || actualBuf.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function publicRsvp(stored: StoredRsvp): MeetupRsvp {
  const {cancelTokenHash: _ignored, ...rest} = stored;
  return rest;
}

function readRsvps(): StoredRsvp[] {
  if (!fs.existsSync(RSVPS_FILE)) return [];
  return (JSON.parse(fs.readFileSync(RSVPS_FILE, 'utf8')) as StoredRsvp[]).sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt)
  );
}

function writeRsvps(rsvps: StoredRsvp[]) {
  fs.writeFileSync(RSVPS_FILE, JSON.stringify(rsvps, null, 2), 'utf8');
}

const rsvpIpHits = new Map<string, number[]>();
const photoIpHits = new Map<string, number[]>();

function isRsvpRateLimited(ipKey: string): boolean {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const recent = (rsvpIpHits.get(ipKey) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 20) {
    rsvpIpHits.set(ipKey, recent);
    return true;
  }
  recent.push(now);
  rsvpIpHits.set(ipKey, recent);
  return false;
}

function isPhotoUploadRateLimited(ipKey: string): boolean {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const recent = (photoIpHits.get(ipKey) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 12) {
    photoIpHits.set(ipKey, recent);
    return true;
  }
  recent.push(now);
  photoIpHits.set(ipKey, recent);
  return false;
}

async function startServer() {
  ensureSeededStorage();

  const app = express();
  app.use(express.json({limit: '10mb'}));
  const requireOwner = createOwnerGuard();

  app.get('/api/health', (_req, res) => {
    res.json({ok: true, storage: 'structured-json'});
  });

  // Owner authentication & first-run claim endpoints
  app.get('/api/owner/status', (req, res) => {
    const mode = getOwnerAuthMode(OWNER_AUTH_FILE);
    const token = extractBearerToken(req);
    const status: OwnerAuthStatus = {
      mode,
      authenticated: verifyOwnerToken(token),
    };
    res.json(status);
  });

  app.post('/api/owner/claim', (req, res) => {
    const passcode = String((req.body as {passcode?: string})?.passcode ?? '');
    const result = claimOwnerPasscode(passcode, OWNER_AUTH_FILE);
    if (!result.ok) {
      res.status(400).json({error: result.error});
      return;
    }
    const {token} = issueOwnerToken();
    res.status(201).json({
      token,
      mode: 'claimed',
      authenticated: true,
    });
  });

  app.post('/api/owner/login', (req, res) => {
    const mode = getOwnerAuthMode(OWNER_AUTH_FILE);
    if (mode === 'unclaimed') {
      res.status(400).json({
        error: 'No owner passcode has been set yet. Claim owner access first.',
      });
      return;
    }
    const passcode = String((req.body as {passcode?: string})?.passcode ?? '');
    if (!verifyOwnerPasscode(passcode, OWNER_AUTH_FILE)) {
      res.status(401).json({error: 'Incorrect owner passcode.'});
      return;
    }
    const {token} = issueOwnerToken();
    res.json({
      token,
      mode,
      authenticated: true,
    });
  });

  // Public owner profile & federated team feed
  app.get('/api/owner/profile', (_req, res) => {
    res.json(readOwnerProfile());
  });

  app.patch('/api/owner/profile', requireOwner, (req, res) => {
    const current = readOwnerProfile();
    const body = req.body as Partial<OwnerProfile> & {nextRide?: NextSaturdayRide | null};
    let publicAppUrl = current.publicAppUrl;
    if (typeof body.publicAppUrl === 'string') {
      const trimmed = body.publicAppUrl.trim();
      if (!trimmed) {
        publicAppUrl = '';
      } else {
        const normalized = normalizePublicWebUrl(trimmed);
        if (!normalized) {
          res.status(400).json({
            error: 'Public App URL must be a valid public https:// or http:// URL.',
          });
          return;
        }
        publicAppUrl = normalized;
      }
    }

    let githubRepoUrl = current.githubRepoUrl ?? '';
    if (typeof body.githubRepoUrl === 'string') {
      const trimmedGit = body.githubRepoUrl.trim();
      if (!trimmedGit) {
        githubRepoUrl = '';
      } else {
        const normalizedGit = normalizePublicWebUrl(trimmedGit);
        if (!normalizedGit) {
          res.status(400).json({
            error: 'GitHub Repo URL must be a valid public https:// URL.',
          });
          return;
        }
        githubRepoUrl = normalizedGit;
      }
    }

    let nextRide = current.nextRide;
    if (body.nextRide === null) {
      nextRide = undefined;
    } else if (body.nextRide && typeof body.nextRide === 'object') {
      const nr = body.nextRide;
      const routeId = String(nr.routeId ?? '').trim();
      const dateStr = String(nr.date ?? '').trim();
      if (!isSafeId(routeId) || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        res.status(400).json({
          error: 'Next ride requires a valid routeId and YYYY-MM-DD date.',
        });
        return;
      }
      const meetPoints = sanitizeMeetPoints(nr.meetPoints);
      nextRide = {
        routeId,
        date: dateStr,
        startTime: String(nr.startTime ?? '07:30 AM').trim().slice(0, 20) || '07:30 AM',
        meetupSpot: String(nr.meetupSpot ?? 'Bay Area Trailhead').trim().slice(0, 120) || 'Bay Area Trailhead',
        notes: nr.notes ? String(nr.notes).trim().slice(0, 280) : undefined,
        ...(meetPoints ? {meetPoints} : {}),
      };
    }

    const updated: OwnerProfile = {
      siteTitle: String(body.siteTitle ?? current.siteTitle).trim().slice(0, 100) || current.siteTitle,
      ownerName: String(body.ownerName ?? current.ownerName).trim().slice(0, 80) || current.ownerName,
      city: String(body.city ?? current.city).trim().slice(0, 60) || current.city,
      paceGroup: (body.paceGroup ?? current.paceGroup) as PaceGroup,
      bike: String(body.bike ?? current.bike).trim().slice(0, 80) || current.bike,
      publicAppUrl,
      githubRepoUrl,
      groupName: String(body.groupName ?? current.groupName).trim().slice(0, 80) || current.groupName,
      bio: String(body.bio ?? current.bio).trim().slice(0, 280),
      nextRide,
      updatedAt: new Date().toISOString(),
    };
    writeOwnerProfile(updated);
    res.json(updated);
  });

  app.patch('/api/owner/next-ride/meet-points/:id', requireOwner, (req, res) => {
    const mpId = req.params.id;
    if (!isSafeId(mpId)) {
      res.status(400).json({error: 'Invalid meet point ID.'});
      return;
    }
    const current = readOwnerProfile();
    if (!current.nextRide) {
      res.status(404).json({error: 'No pinned weekend meetup found.'});
      return;
    }
    const body = req.body as {
      delayOffsetMin?: number;
      checkedInAt?: string | null;
      meetPointsSeed?: MeetPoint[];
    };
    const baseMeetPoints =
      current.nextRide.meetPoints && current.nextRide.meetPoints.length > 0
        ? current.nextRide.meetPoints
        : sanitizeMeetPoints(body.meetPointsSeed) ?? [];
    const idx = baseMeetPoints.findIndex((m) => m.id === mpId);
    if (idx === -1) {
      res.status(404).json({error: 'Meet point not found on pinned meetup.'});
      return;
    }
    const existingMp = baseMeetPoints[idx];
    const nextDelay =
      body.delayOffsetMin !== undefined
        ? Math.max(-60, Math.min(240, Math.round(Number(body.delayOffsetMin) || 0)))
        : existingMp.delayOffsetMin;
    const nextCheckedIn =
      body.checkedInAt === null
        ? undefined
        : body.checkedInAt !== undefined
          ? String(body.checkedInAt).trim().slice(0, 40)
          : existingMp.checkedInAt;

    const updatedMeetPoints = baseMeetPoints.map((mp, i) =>
      i === idx
        ? {
            ...mp,
            ...(nextDelay !== undefined ? {delayOffsetMin: nextDelay} : {}),
            ...(nextCheckedIn !== undefined ? {checkedInAt: nextCheckedIn} : {}),
          }
        : mp
    );

    const updatedProfile: OwnerProfile = {
      ...current,
      nextRide: {
        ...current.nextRide,
        meetPoints: updatedMeetPoints,
      },
      updatedAt: new Date().toISOString(),
    };
    writeOwnerProfile(updatedProfile);
    res.json(updatedProfile);
  });

  app.get('/api/team/feed', (_req, res) => {
    const owner = readOwnerProfile();
    const riders = readAllRiders();
    const events = readAllEvents().filter((e) => e.status === 'completed');

    const totalDistanceMi = Number(
      events.reduce((acc, e) => acc + e.distanceMi, 0).toFixed(1)
    );
    const totalElevationFt = Math.round(
      events.reduce((acc, e) => acc + e.elevationGainFt, 0)
    );

    const recentEvents: TeammateEventPreview[] = events.slice(0, 12).map((e) => ({
      id: e.id,
      title: e.title,
      activityType: sanitizeActivityType(e.activityType),
      date: e.date,
      region: e.region,
      distanceMi: e.distanceMi,
      elevationGainFt: e.elevationGainFt,
      youtubeUrl: e.youtubeUrl,
    }));

    const routes: TeammateRoutePreview[] = readAllRoutes()
      .slice(0, 12)
      .map((r) => ({
        id: r.id,
        name: r.name,
        activityType: sanitizeActivityType(r.activityType),
        region: r.region,
        meetupSpot: r.meetupSpot,
        distanceMi: r.distanceMi,
        elevationGainFt: r.elevationGainFt,
        estimatedDurationMin: r.estimatedDurationMin,
        difficulty: r.difficulty,
      }));

    const payload: TeamFeedPayload = {
      schema: 'bay-peloton-feed-v1',
      owner,
      summary: {
        totalDistanceMi,
        totalElevationFt,
        totalCompletedEvents: events.length,
        totalRiders: riders.length,
      },
      recentEvents,
      routes,
      generatedAt: new Date().toISOString(),
    };

    res.json(payload);
  });

  app.get('/api/rsvps', (req, res) => {
    const meetupKey = String(req.query.meetupKey ?? '').trim();
    let list = readRsvps();
    if (meetupKey) {
      list = list.filter((r) => r.meetupKey === meetupKey);
    }
    res.json(list.map(publicRsvp));
  });

  app.post('/api/rsvps', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRsvpRateLimited(ipKey)) {
      res.status(429).json({
        error: 'Too many RSVP submissions. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body as Partial<MeetupRsvp> & {replaceExisting?: boolean};
    const meetupKey = String(body.meetupKey ?? '').trim();
    const name = String(body.name ?? '').trim().slice(0, 50);
    const activityType = sanitizeActivityType(body.activityType);
    const meetPointId =
      typeof body.meetPointId === 'string' && isSafeId(body.meetPointId.trim())
        ? body.meetPointId.trim()
        : undefined;
    const meetPointName = body.meetPointName
      ? String(body.meetPointName).trim().slice(0, 100)
      : undefined;
    const note = body.note ? String(body.note).trim().slice(0, 140) : undefined;
    const confirmedAt = new Date().toISOString();

    if (!isSafeId(meetupKey)) {
      res.status(400).json({error: 'Invalid meetup identifier.'});
      return;
    }
    if (name.length < 2) {
      res.status(400).json({error: 'Please enter your name (at least 2 characters).'});
      return;
    }

    const rsvps = readRsvps();
    const sameMeetup = rsvps.filter((r) => r.meetupKey === meetupKey);
    const existingMatch = sameMeetup.find(
      (r) => r.name.toLowerCase() === name.toLowerCase()
    );

    if (existingMatch) {
      if (!body.replaceExisting) {
        res.status(409).json({error: `${name} has already confirmed for this meetup.`});
        return;
      }
      const cancelToken = crypto.randomBytes(18).toString('hex');
      const updatedRsvp: StoredRsvp = {
        ...existingMatch,
        activityType,
        ...(meetPointId ? {meetPointId} : {meetPointId: undefined}),
        ...(meetPointName ? {meetPointName} : {meetPointName: undefined}),
        ...(note ? {note} : {}),
        confirmedAt,
        cancelTokenHash: hashCancelToken(cancelToken),
      };
      const next = rsvps.map((r) => (r.id === existingMatch.id ? updatedRsvp : r));
      writeRsvps(next);
      res.json({...publicRsvp(updatedRsvp), cancelToken});
      return;
    }

    if (sameMeetup.length >= 120) {
      res.status(400).json({error: 'This meetup RSVP list has reached capacity.'});
      return;
    }

    const cancelToken = crypto.randomBytes(18).toString('hex');
    const created: StoredRsvp = {
      id: `rsvp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      meetupKey,
      name,
      activityType,
      ...(meetPointId ? {meetPointId} : {}),
      ...(meetPointName ? {meetPointName} : {}),
      ...(note ? {note} : {}),
      confirmedAt,
      createdAt: confirmedAt,
      cancelTokenHash: hashCancelToken(cancelToken),
    };

    const next = [created, ...rsvps].slice(0, 500);
    writeRsvps(next);
    res.status(201).json({...publicRsvp(created), cancelToken});
  });

  app.post('/api/rsvps/:id/withdraw', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRsvpRateLimited(ipKey)) {
      res.status(429).json({
        error: 'Too many requests. Please wait a few minutes and try again.',
      });
      return;
    }
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid RSVP ID'});
      return;
    }
    const cancelToken = String(
      (req.body as {cancelToken?: string} | undefined)?.cancelToken ?? ''
    ).trim();
    const rsvps = readRsvps();
    const target = rsvps.find((r) => r.id === id);
    if (!target) {
      res.status(404).json({error: 'RSVP not found'});
      return;
    }
    if (!verifyCancelToken(cancelToken, target.cancelTokenHash)) {
      res.status(403).json({
        error: 'This confirmation can only be withdrawn from the browser that created it or by the organizer.',
      });
      return;
    }
    writeRsvps(rsvps.filter((r) => r.id !== id));
    res.json({withdrawn: true, id});
  });

  app.patch('/api/rsvps/:id/checkin', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid RSVP ID'});
      return;
    }
    const rsvps = readRsvps();
    const target = rsvps.find((r) => r.id === id);
    if (!target) {
      res.status(404).json({error: 'RSVP not found'});
      return;
    }
    const body = (req.body ?? {}) as {checkedIn?: boolean};
    const shouldCheckIn =
      typeof body.checkedIn === 'boolean' ? body.checkedIn : !target.checkedInAt;
    const updated: StoredRsvp = {
      ...target,
      ...(shouldCheckIn
        ? {checkedInAt: new Date().toISOString()}
        : {checkedInAt: undefined}),
    };
    writeRsvps(rsvps.map((r) => (r.id === id ? updated : r)));
    res.json(publicRsvp(updated));
  });

  app.delete('/api/rsvps/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid RSVP ID'});
      return;
    }
    const rsvps = readRsvps();
    const next = rsvps.filter((r) => r.id !== id);
    if (next.length === rsvps.length) {
      res.status(404).json({error: 'RSVP not found'});
      return;
    }
    writeRsvps(next);
    res.json({deleted: true, id});
  });

  app.get('/api/backup', requireOwner, (_req, res) => {
    const backup = {
      schema: 'bay-peloton-backup-v1',
      exportedAt: new Date().toISOString(),
      ownerProfile: readOwnerProfile(),
      routes: readAllRoutes(),
      events: readAllEvents(),
      riders: readAllRiders(),
      teammates: readTeammates(),
      rsvps: readRsvps().map(publicRsvp),
    };
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="bay-peloton-backup-${dateStamp}.json"`
    );
    res.json(backup);
  });

  app.post('/api/backup/restore', requireOwner, (req, res) => {
    const body = req.body as {
      schema?: string;
      ownerProfile?: Partial<OwnerProfile>;
      routes?: CyclingRoute[];
      events?: RideEvent[];
      riders?: RiderMember[];
      teammates?: TeammateNode[];
      rsvps?: MeetupRsvp[];
    };

    if (!body || body.schema !== 'bay-peloton-backup-v1') {
      res.status(400).json({
        error: 'Invalid backup file. Expected schema "bay-peloton-backup-v1".',
      });
      return;
    }

    let restoredRoutes = 0;
    if (Array.isArray(body.routes)) {
      for (const r of body.routes.slice(0, 100)) {
        if (!r || !isSafeId(String(r.id ?? '')) || !r.name || !Array.isArray(r.path) || r.path.length < 2) {
          continue;
        }
        const target = resolveInside(ROUTES_DIR, `${r.id}.json`);
        if (!target) continue;
        const cleanRoute: CyclingRoute = {
          id: r.id,
          name: String(r.name).slice(0, 100),
          activityType: sanitizeActivityType(r.activityType),
          region: (r.region ?? 'Marin') as BayAreaRegion,
          meetupSpot: String(r.meetupSpot ?? 'Bay Area Trailhead').slice(0, 100),
          distanceMi: Number(r.distanceMi ?? 25),
          elevationGainFt: Math.round(Number(r.elevationGainFt ?? 1500)),
          estimatedDurationMin: Math.round(Number(r.estimatedDurationMin ?? 150)),
          difficulty: r.difficulty ?? 'Steady Tempo',
          description: String(r.description ?? '').slice(0, 400),
          coverImage: r.coverImage ?? '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
          waypoints: Array.isArray(r.waypoints) ? r.waypoints.slice(0, 12) : [],
          path: r.path.slice(0, 2000),
          elevationProfile: sanitizeElevationProfile(r.elevationProfile),
          createdAt: String(r.createdAt ?? new Date().toISOString()),
          createdBy: String(r.createdBy ?? 'Club Member').slice(0, 60),
        };
        fs.writeFileSync(target, JSON.stringify(cleanRoute, null, 2), 'utf8');
        restoredRoutes += 1;
      }
    }

    let restoredEvents = 0;
    if (Array.isArray(body.events)) {
      for (const ev of body.events.slice(0, 300)) {
        if (!ev || !isSafeId(String(ev.id ?? '')) || !ev.title || !ev.date) {
          continue;
        }
        const target = resolveInside(EVENTS_DIR, `${ev.id}.json`);
        if (!target) continue;
        const youtubeUrl =
          ev.youtubeUrl && isValidYouTubeUrl(ev.youtubeUrl) ? ev.youtubeUrl : undefined;
        const avgHeartRateBpm = sanitizeOptionalNumber(ev.avgHeartRateBpm, 30, 240);
        const maxHeartRateBpm = sanitizeOptionalNumber(ev.maxHeartRateBpm, 30, 240);
        const avgSystolicMmHg = sanitizeOptionalNumber(ev.avgSystolicMmHg, 60, 260);
        const avgDiastolicMmHg = sanitizeOptionalNumber(ev.avgDiastolicMmHg, 35, 160);
        const biometricSamples = sanitizeBiometricSamples(ev.biometricSamples);
        const wellnessCheckIn = sanitizeWellnessCheckIn(ev.wellnessCheckIn);
        const photos = sanitizeEventPhotos(ev.photos);
        const externalPhotoLinks = sanitizeExternalPhotoLinks(ev.externalPhotoLinks);
        const cleanEvent: RideEvent = {
          id: ev.id,
          title: String(ev.title).slice(0, 120),
          activityType: sanitizeActivityType(ev.activityType),
          date: String(ev.date).slice(0, 10),
          startTime: String(ev.startTime ?? '07:30 AM').slice(0, 20),
          region: (ev.region ?? 'Marin') as BayAreaRegion,
          routeId: String(ev.routeId ?? 'restored-route').slice(0, 80),
          routeName: String(ev.routeName ?? ev.title).slice(0, 100),
          distanceMi: Number(ev.distanceMi ?? 25),
          elevationGainFt: Math.round(Number(ev.elevationGainFt ?? 1500)),
          durationMin: Math.round(Number(ev.durationMin ?? 150)),
          avgSpeedMph: Number(ev.avgSpeedMph ?? 15),
          riderCount: Math.max(1, Math.round(Number(ev.riderCount ?? 1))),
          attendeeIds: Array.isArray(ev.attendeeIds) ? ev.attendeeIds.slice(0, 150) : [],
          topClimbers: Array.isArray(ev.topClimbers) ? ev.topClimbers.slice(0, 10) : [],
          notes: String(ev.notes ?? '').slice(0, 500),
          youtubeUrl,
          youtubeVideoId: youtubeUrl ? extractYouTubeId(youtubeUrl) : undefined,
          youtubeTitle: ev.youtubeTitle ? String(ev.youtubeTitle).slice(0, 120) : undefined,
          path: Array.isArray(ev.path) ? ev.path.slice(0, 3000) : [],
          elevationProfile: sanitizeElevationProfile(ev.elevationProfile),
          ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
          ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
          ...(avgSystolicMmHg !== undefined ? {avgSystolicMmHg} : {}),
          ...(avgDiastolicMmHg !== undefined ? {avgDiastolicMmHg} : {}),
          ...(biometricSamples ? {biometricSamples} : {}),
          ...(wellnessCheckIn ? {wellnessCheckIn} : {}),
          ...(photos ? {photos} : {}),
          ...(externalPhotoLinks ? {externalPhotoLinks} : {}),
          coverImage: ev.coverImage ?? '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
          status: ev.status === 'upcoming' ? 'upcoming' : 'completed',
          recordedBy: ev.recordedBy ? String(ev.recordedBy).slice(0, 60) : undefined,
        };
        fs.writeFileSync(target, JSON.stringify(cleanEvent, null, 2), 'utf8');
        restoredEvents += 1;
      }
    }

    let restoredRiders = 0;
    if (Array.isArray(body.riders) && body.riders.length > 0) {
      const cleanRiders: RiderMember[] = [];
      for (const r of body.riders.slice(0, 300)) {
        if (!r || !isSafeId(String(r.id ?? '')) || !r.name) continue;
        cleanRiders.push({
          id: r.id,
          name: String(r.name).slice(0, 80),
          initials: String(r.initials ?? 'BP').slice(0, 4),
          city: String(r.city ?? 'San Francisco').slice(0, 60),
          paceGroup: (r.paceGroup ?? 'B-Tempo (15-17 mph)') as PaceGroup,
          favoriteSport: r.favoriteSport ? sanitizeActivityType(r.favoriteSport) : 'Cycling',
          bike: String(r.bike ?? 'Road Bike').slice(0, 80),
          totalDistanceMi: Number(r.totalDistanceMi ?? 0),
          totalElevationFt: Math.round(Number(r.totalElevationFt ?? 0)),
          ridesAttended: Math.round(Number(r.ridesAttended ?? 0)),
          bestAvgMph: Number(r.bestAvgMph ?? 0),
          saturdayStreak: Math.round(Number(r.saturdayStreak ?? 0)),
          joinedYear: Math.round(Number(r.joinedYear ?? new Date().getFullYear())),
        });
      }
      if (cleanRiders.length > 0) {
        writeRiders(cleanRiders);
        restoredRiders = cleanRiders.length;
      }
    }

    let restoredTeammates = 0;
    if (Array.isArray(body.teammates)) {
      const cleanMates: TeammateNode[] = [];
      for (const t of body.teammates.slice(0, 100)) {
        const normalizedUrl = t?.appUrl ? normalizePublicWebUrl(String(t.appUrl)) : null;
        if (!t || !isSafeId(String(t.id ?? '')) || !t.riderName || !normalizedUrl) continue;
        cleanMates.push({
          ...t,
          appUrl: normalizedUrl,
          riderName: String(t.riderName).slice(0, 80),
          siteTitle: String(t.siteTitle ?? `${t.riderName}'s Peloton`).slice(0, 100),
          city: String(t.city ?? 'Bay Area').slice(0, 60),
          bike: String(t.bike ?? 'Road Bike').slice(0, 80),
        });
      }
      writeTeammates(cleanMates);
      restoredTeammates = cleanMates.length;
    }

    if (body.ownerProfile && typeof body.ownerProfile === 'object') {
      const cur = readOwnerProfile();
      const op = body.ownerProfile;
      const validPub = op.publicAppUrl ? normalizePublicWebUrl(String(op.publicAppUrl)) : '';
      const validGit = op.githubRepoUrl ? normalizePublicWebUrl(String(op.githubRepoUrl)) : '';
      writeOwnerProfile({
        ...cur,
        siteTitle: String(op.siteTitle ?? cur.siteTitle).slice(0, 100),
        ownerName: String(op.ownerName ?? cur.ownerName).slice(0, 80),
        city: String(op.city ?? cur.city).slice(0, 60),
        paceGroup: (op.paceGroup ?? cur.paceGroup) as PaceGroup,
        bike: String(op.bike ?? cur.bike).slice(0, 80),
        publicAppUrl: validPub || cur.publicAppUrl,
        githubRepoUrl: validGit || cur.githubRepoUrl,
        groupName: String(op.groupName ?? cur.groupName).slice(0, 80),
        bio: String(op.bio ?? cur.bio).slice(0, 280),
        nextRide:
          op.nextRide &&
          isSafeId(String(op.nextRide.routeId ?? '')) &&
          /^\d{4}-\d{2}-\d{2}$/.test(String(op.nextRide.date ?? ''))
            ? op.nextRide
            : cur.nextRide,
        updatedAt: new Date().toISOString(),
      });
    }

    res.json({
      restoredRoutes,
      restoredEvents,
      restoredRiders,
      restoredTeammates,
    });
  });

  // Teammate website links directory
  app.get('/api/teammates', (_req, res) => {
    res.json(readTeammates());
  });

  app.post('/api/teammates', requireOwner, (req, res) => {
    const body = req.body as Partial<TeammateNode>;
    const riderName = String(body.riderName ?? '').trim().slice(0, 80);
    const rawUrl = String(body.appUrl ?? '').trim();
    const normalizedUrl = normalizePublicWebUrl(rawUrl);

    if (!riderName || riderName.length < 2) {
      res.status(400).json({error: 'Teammate name must be at least 2 characters.'});
      return;
    }
    if (!normalizedUrl) {
      res.status(400).json({
        error: 'Please enter a valid public https:// website URL for this teammate.',
      });
      return;
    }

    const teammates = readTeammates();
    if (teammates.some((t) => t.appUrl.toLowerCase() === normalizedUrl.toLowerCase())) {
      res.status(409).json({error: 'This teammate website URL is already linked.'});
      return;
    }

    const slug = riderName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    const id = `mate-${slug || 'rider'}-${Date.now().toString().slice(-4)}`;

    const created: TeammateNode = {
      id,
      riderName,
      siteTitle: String(body.siteTitle ?? `${riderName}'s Bay Peloton`).trim().slice(0, 100),
      appUrl: normalizedUrl,
      city: String(body.city ?? 'San Francisco').trim().slice(0, 60),
      paceGroup: (body.paceGroup ?? 'B-Tempo (15-17 mph)') as PaceGroup,
      bike: String(body.bike ?? 'Road Bike').trim().slice(0, 80),
      notes: body.notes ? String(body.notes).trim().slice(0, 200) : undefined,
      addedAt: new Date().toISOString(),
      syncStatus: 'pending',
    };

    teammates.unshift(created);
    writeTeammates(teammates);
    res.status(201).json(created);
  });

  app.post('/api/teammates/import', requireOwner, (req, res) => {
    const list = (req.body as {teammates?: unknown})?.teammates;
    if (!Array.isArray(list)) {
      res.status(400).json({error: 'Payload must contain a teammates array.'});
      return;
    }
    const existing = readTeammates();
    const existingUrls = new Set(existing.map((t) => t.appUrl.toLowerCase()));
    let addedCount = 0;

    for (const raw of list.slice(0, 120)) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Partial<TeammateNode>;
      const riderName = String(item.riderName ?? '').trim().slice(0, 80);
      const normalizedUrl = normalizePublicWebUrl(String(item.appUrl ?? ''));
      if (!riderName || !normalizedUrl || existingUrls.has(normalizedUrl.toLowerCase())) {
        continue;
      }
      existingUrls.add(normalizedUrl.toLowerCase());
      existing.push({
        id: `mate-${Date.now().toString().slice(-5)}-${addedCount}`,
        riderName,
        siteTitle: String(item.siteTitle ?? `${riderName}'s Bay Peloton`).slice(0, 100),
        appUrl: normalizedUrl,
        city: String(item.city ?? 'Bay Area').slice(0, 60),
        paceGroup: (item.paceGroup ?? 'B-Tempo (15-17 mph)') as PaceGroup,
        bike: String(item.bike ?? 'Road Bike').slice(0, 80),
        notes: item.notes ? String(item.notes).slice(0, 200) : undefined,
        addedAt: new Date().toISOString(),
        syncStatus: 'pending',
      });
      addedCount += 1;
    }

    writeTeammates(existing);
    res.status(201).json({addedCount, teammates: existing});
  });

  app.delete('/api/teammates/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid teammate ID'});
      return;
    }
    const current = readTeammates();
    const next = current.filter((t) => t.id !== id);
    if (next.length === current.length) {
      res.status(404).json({error: 'Teammate link not found'});
      return;
    }
    writeTeammates(next);
    res.json({ok: true});
  });

  app.post('/api/teammates/:id/sync', requireOwner, async (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid teammate ID'});
      return;
    }
    const teammates = readTeammates();
    const idx = teammates.findIndex((t) => t.id === id);
    if (idx === -1) {
      res.status(404).json({error: 'Teammate link not found'});
      return;
    }

    const mate = teammates[idx];
    try {
      const targetBase = await assertSafeFederationTarget(mate.appUrl);
      const feedUrl = new URL('/api/team/feed', targetBase.origin);
      const upstream = await fetch(feedUrl.toString(), {
        method: 'GET',
        headers: {Accept: 'application/json'},
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
      });

      if (!upstream.ok) {
        throw new Error(`Teammate site responded with HTTP ${upstream.status}`);
      }

      const data = (await upstream.json()) as Partial<TeamFeedPayload>;
      if (data.schema !== 'bay-peloton-feed-v1' || !data.summary) {
        throw new Error('Site did not return a compatible Bay Peloton team feed.');
      }

      const safeEvents: TeammateEventPreview[] = Array.isArray(data.recentEvents)
        ? data.recentEvents.slice(0, 8).map((ev, eIdx) => ({
            id: String(ev.id ?? `ev-${eIdx}`).slice(0, 80),
            title: String(ev.title ?? 'Saturday Ride').slice(0, 120),
            activityType: sanitizeActivityType(ev.activityType),
            date: String(ev.date ?? '').slice(0, 10),
            region: (ev.region ?? 'Marin') as BayAreaRegion,
            distanceMi: Number(ev.distanceMi ?? 0),
            elevationGainFt: Math.round(Number(ev.elevationGainFt ?? 0)),
            youtubeUrl:
              ev.youtubeUrl && isValidYouTubeUrl(ev.youtubeUrl)
                ? ev.youtubeUrl
                : undefined,
          }))
        : [];

      const safeRoutes: TeammateRoutePreview[] = Array.isArray(data.routes)
        ? data.routes.slice(0, 12).map((rt, rIdx) => ({
            id: String(rt.id ?? `rt-${rIdx}`).slice(0, 100),
            name: String(rt.name ?? 'Bay Area Route').slice(0, 100),
            activityType: sanitizeActivityType(rt.activityType),
            region: (rt.region ?? 'Marin') as BayAreaRegion,
            meetupSpot: String(rt.meetupSpot ?? 'Bay Area').slice(0, 100),
            distanceMi: Number(rt.distanceMi ?? 25),
            elevationGainFt: Math.round(Number(rt.elevationGainFt ?? 1500)),
            estimatedDurationMin: Math.round(Number(rt.estimatedDurationMin ?? 150)),
            difficulty: (rt.difficulty ?? 'Steady Tempo') as CyclingRoute['difficulty'],
          }))
        : [];

      const updated: TeammateNode = {
        ...mate,
        siteTitle: data.owner?.siteTitle
          ? String(data.owner.siteTitle).slice(0, 100)
          : mate.siteTitle,
        riderName: data.owner?.ownerName
          ? String(data.owner.ownerName).slice(0, 80)
          : mate.riderName,
        city: data.owner?.city ? String(data.owner.city).slice(0, 60) : mate.city,
        paceGroup: (data.owner?.paceGroup ?? mate.paceGroup) as PaceGroup,
        bike: data.owner?.bike ? String(data.owner.bike).slice(0, 80) : mate.bike,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: 'synced',
        syncError: undefined,
        stats: {
          totalDistanceMi: Number(data.summary.totalDistanceMi ?? 0),
          totalElevationFt: Math.round(Number(data.summary.totalElevationFt ?? 0)),
          totalCompletedEvents: Math.round(Number(data.summary.totalCompletedEvents ?? 0)),
        },
        recentEvents: safeEvents,
        routes: safeRoutes,
      };

      teammates[idx] = updated;
      writeTeammates(teammates);
      res.json(updated);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to reach teammate site feed.';
      const failed: TeammateNode = {
        ...mate,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: 'unreachable',
        syncError: msg,
      };
      teammates[idx] = failed;
      writeTeammates(teammates);
      res.status(200).json(failed);
    }
  });

  app.post('/api/teammates/:id/clone-route', requireOwner, async (req, res) => {
    const id = req.params.id;
    const routeId = String((req.body as {routeId?: string})?.routeId ?? '').trim();
    if (!isSafeId(id) || !isSafeId(routeId)) {
      res.status(400).json({error: 'Invalid teammate or route ID'});
      return;
    }

    const teammates = readTeammates();
    const mate = teammates.find((t) => t.id === id);
    if (!mate) {
      res.status(404).json({error: 'Teammate link not found'});
      return;
    }

    try {
      const targetBase = await assertSafeFederationTarget(mate.appUrl);
      const routeUrl = new URL(
        `/api/routes/${encodeURIComponent(routeId)}`,
        targetBase.origin
      );
      const upstream = await fetch(routeUrl.toString(), {
        method: 'GET',
        headers: {Accept: 'application/json'},
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });

      if (!upstream.ok) {
        throw new Error(`Teammate route endpoint returned HTTP ${upstream.status}`);
      }

      const remote = (await upstream.json()) as Partial<CyclingRoute>;
      if (!remote.name || !Array.isArray(remote.path) || remote.path.length < 2) {
        throw new Error('Remote route did not contain valid coordinates.');
      }

      const safePath = remote.path
        .slice(0, 2000)
        .filter(
          (p) =>
            p &&
            typeof p.lat === 'number' &&
            typeof p.lng === 'number' &&
            Number.isFinite(p.lat) &&
            Number.isFinite(p.lng) &&
            p.lat >= -90 &&
            p.lat <= 90 &&
            p.lng >= -180 &&
            p.lng <= 180
        )
        .map((p) => ({lat: p.lat, lng: p.lng}));

      if (safePath.length < 2) {
        throw new Error('Remote route had insufficient valid GPS points.');
      }

      const slug = String(remote.name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48);
      const newId = `${slug || 'cloned-route'}-${Date.now().toString().slice(-4)}`;

      const cloned: CyclingRoute = {
        id: newId,
        name: String(remote.name).trim().slice(0, 100),
        activityType: sanitizeActivityType(remote.activityType),
        region: (remote.region ?? 'Marin') as BayAreaRegion,
        meetupSpot: String(remote.meetupSpot ?? 'Bay Area Trailhead').slice(0, 100),
        distanceMi: Number(remote.distanceMi ?? 25),
        elevationGainFt: Math.round(Number(remote.elevationGainFt ?? 1500)),
        estimatedDurationMin: Math.round(Number(remote.estimatedDurationMin ?? 150)),
        difficulty: (remote.difficulty ?? 'Steady Tempo') as CyclingRoute['difficulty'],
        description: String(
          remote.description ?? `Cloned from ${mate.riderName}'s Bay Peloton site.`
        ).slice(0, 400),
        coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
        waypoints: Array.isArray(remote.waypoints)
          ? remote.waypoints
              .slice(0, 12)
              .filter(
                (w) =>
                  w &&
                  typeof w.lat === 'number' &&
                  typeof w.lng === 'number' &&
                  Number.isFinite(w.lat) &&
                  Number.isFinite(w.lng)
              )
              .map((w) => ({
                label: String(w.label ?? 'Waypoint').slice(0, 80),
                lat: w.lat,
                lng: w.lng,
              }))
          : [],
        path: safePath,
        elevationProfile: sanitizeElevationProfile(remote.elevationProfile),
        createdAt: new Date().toISOString(),
        createdBy: `Cloned from ${mate.riderName}`.slice(0, 60),
      };

      const target = resolveInside(ROUTES_DIR, `${newId}.json`);
      if (!target) {
        res.status(400).json({error: 'Invalid cloned route path'});
        return;
      }

      fs.writeFileSync(target, JSON.stringify(cloned, null, 2), 'utf8');
      res.status(201).json(cloned);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to clone route from teammate site.',
      });
    }
  });

  app.get('/api/summary', (_req, res) => {
    const riders = readAllRiders();
    const events = readAllEvents();
    const completed = events.filter((e) => e.status === 'completed');

    const totalClubDistanceMi = Number(
      riders.reduce((acc, r) => acc + r.totalDistanceMi, 0).toFixed(1)
    );
    const totalClubElevationFt = Math.round(
      riders.reduce((acc, r) => acc + r.totalElevationFt, 0)
    );

    const avgSaturdayDistanceMi =
      completed.length > 0
        ? Number(
            (
              completed.reduce((acc, e) => acc + e.distanceMi, 0) /
              completed.length
            ).toFixed(1)
          )
        : 0;
    const avgSaturdayElevationFt =
      completed.length > 0
        ? Math.round(
            completed.reduce((acc, e) => acc + e.elevationGainFt, 0) /
              completed.length
          )
        : 0;

    const recentWeeklyStats = completed
      .slice(0, 8)
      .reverse()
      .map((e) => ({
        date: e.date,
        label: e.date.slice(5),
        distanceMi: e.distanceMi,
        elevationFt: e.elevationGainFt,
        riders: e.riderCount,
      }));

    const summary: ClubSummary = {
      totalClubDistanceMi,
      totalClubElevationFt,
      totalCompletedEvents: completed.length,
      totalRiders: riders.length,
      avgSaturdayDistanceMi,
      avgSaturdayElevationFt,
      recentWeeklyStats,
    };

    res.json(summary);
  });

  app.get('/api/riders', (req, res) => {
    const q = String(req.query.q ?? '')
      .trim()
      .toLowerCase();
    const group = String(req.query.group ?? 'all');
    const sport = String(req.query.sport ?? 'all');
    const sort = String(req.query.sort ?? 'distance');

    let riders = readAllRiders();

    if (q) {
      riders = riders.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.city.toLowerCase().includes(q) ||
          r.bike.toLowerCase().includes(q) ||
          (r.favoriteSport ?? 'Cycling').toLowerCase().includes(q)
      );
    }

    if (group !== 'all') {
      riders = riders.filter((r) => r.paceGroup.startsWith(group));
    }

    if (sport !== 'all') {
      riders = riders.filter((r) => (r.favoriteSport ?? 'Cycling') === sport);
    }

    riders.sort((a, b) => {
      if (sort === 'elevation') return b.totalElevationFt - a.totalElevationFt;
      if (sort === 'rides') return b.ridesAttended - a.ridesAttended;
      if (sort === 'speed') return b.bestAvgMph - a.bestAvgMph;
      return b.totalDistanceMi - a.totalDistanceMi;
    });

    res.json(riders);
  });

  app.post('/api/riders', requireOwner, (req, res) => {
    const body = req.body as Partial<RiderMember>;
    const name = String(body.name ?? '').trim().slice(0, 80);
    const city = String(body.city ?? 'San Francisco').trim().slice(0, 60);
    const bike = String(body.bike ?? 'Multi-Sport Gear').trim().slice(0, 80);
    const paceGroup = (body.paceGroup ?? 'B-Tempo (15-17 mph)') as PaceGroup;
    const favoriteSport = sanitizeActivityType(body.favoriteSport);

    if (name.length < 2) {
      res.status(400).json({error: 'Rider name must be at least 2 characters.'});
      return;
    }

    const riders = readAllRiders();
    const parts = name.split(/\s+/);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : name.slice(0, 2).toUpperCase();

    const newRider: RiderMember = {
      id: `rider-${Date.now()}`,
      name,
      initials,
      city,
      paceGroup,
      favoriteSport,
      bike,
      totalDistanceMi: 0,
      totalElevationFt: 0,
      ridesAttended: 0,
      bestAvgMph: 0,
      saturdayStreak: 0,
      joinedYear: new Date().getFullYear(),
    };

    riders.push(newRider);
    writeRiders(riders);
    res.status(201).json(newRider);
  });

  const ALLOWED_PACE_GROUPS = new Set<PaceGroup>([
    'A-Peloton (18+ mph)',
    'B-Tempo (15-17 mph)',
    'C-Social (12-14 mph)',
  ]);

  app.patch('/api/riders/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid rider ID'});
      return;
    }

    const riders = readAllRiders();
    const idx = riders.findIndex((r) => r.id === id);
    if (idx === -1) {
      res.status(404).json({error: 'Rider not found'});
      return;
    }

    const existing = riders[idx];
    const body = req.body as Partial<RiderMember>;

    const nextName =
      body.name !== undefined
        ? String(body.name).trim().slice(0, 80)
        : existing.name;
    if (nextName.length < 2) {
      res.status(400).json({error: 'Rider name must be at least 2 characters.'});
      return;
    }

    const nextCity =
      body.city !== undefined
        ? String(body.city).trim().slice(0, 60) || existing.city
        : existing.city;
    const nextBike =
      body.bike !== undefined
        ? String(body.bike).trim().slice(0, 80) || existing.bike
        : existing.bike;
    const nextSport =
      body.favoriteSport !== undefined
        ? sanitizeActivityType(body.favoriteSport)
        : existing.favoriteSport ?? 'Cycling';

    let nextPace = existing.paceGroup;
    if (body.paceGroup !== undefined) {
      if (!ALLOWED_PACE_GROUPS.has(body.paceGroup as PaceGroup)) {
        res.status(400).json({error: 'Invalid pace group.'});
        return;
      }
      nextPace = body.paceGroup as PaceGroup;
    }

    const parts = nextName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : nextName.slice(0, 2).toUpperCase();

    const updated: RiderMember = {
      ...existing,
      name: nextName,
      initials,
      city: nextCity,
      bike: nextBike,
      favoriteSport: nextSport,
      paceGroup: nextPace,
    };

    riders[idx] = updated;
    writeRiders(riders);
    res.json(updated);
  });

  app.delete('/api/riders/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid rider ID'});
      return;
    }

    const riders = readAllRiders();
    const next = riders.filter((r) => r.id !== id);
    if (next.length === riders.length) {
      res.status(404).json({error: 'Rider not found'});
      return;
    }

    writeRiders(next);
    res.json({deleted: true, id});
  });

  app.get('/api/routes', (_req, res) => {
    res.json(readAllRoutes());
  });

  app.get('/api/routes/:id', (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid route ID'});
      return;
    }
    const target = resolveInside(ROUTES_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Route not found'});
      return;
    }
    res.json(JSON.parse(fs.readFileSync(target, 'utf8')));
  });

  app.post('/api/routes', requireOwner, (req, res) => {
    const body = req.body as Partial<CyclingRoute>;
    const name = String(body.name ?? '').trim().slice(0, 100);
    if (!name || !Array.isArray(body.path) || body.path.length < 2) {
      res.status(400).json({error: 'Route name and valid path are required.'});
      return;
    }

    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);
    const id = `${slug || 'bay-route'}-${Date.now().toString().slice(-4)}`;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Unable to create valid route ID.'});
      return;
    }

    const route: CyclingRoute = {
      id,
      name,
      activityType: sanitizeActivityType(body.activityType),
      region: (body.region ?? 'Marin') as BayAreaRegion,
      meetupSpot: String(body.meetupSpot ?? 'Bay Area Trailhead').slice(0, 100),
      distanceMi: Number(body.distanceMi ?? 26.0),
      elevationGainFt: Math.round(Number(body.elevationGainFt ?? 1800)),
      estimatedDurationMin: Math.round(Number(body.estimatedDurationMin ?? 160)),
      difficulty: body.difficulty ?? 'Steady Tempo',
      description: String(body.description ?? 'Shared multi-sport route.').slice(0, 400),
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      waypoints: Array.isArray(body.waypoints) ? body.waypoints.slice(0, 12) : [],
      path: body.path.slice(0, 2000),
      elevationProfile: sanitizeElevationProfile(body.elevationProfile),
      createdAt: new Date().toISOString(),
      createdBy: String(body.createdBy ?? 'Club Member').slice(0, 60),
    };

    const target = resolveInside(ROUTES_DIR, `${id}.json`);
    if (!target) {
      res.status(400).json({error: 'Invalid route path'});
      return;
    }

    fs.writeFileSync(target, JSON.stringify(route, null, 2), 'utf8');
    res.status(201).json(route);
  });

  app.patch('/api/routes/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid route ID'});
      return;
    }
    const target = resolveInside(ROUTES_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Route not found'});
      return;
    }
    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as CyclingRoute;
    const body = req.body as Partial<CyclingRoute>;
    const nextName = String(body.name ?? existing.name).trim().slice(0, 100);
    if (!nextName) {
      res.status(400).json({error: 'Route name cannot be empty.'});
      return;
    }
    const updated: CyclingRoute = {
      ...existing,
      name: nextName,
      activityType: body.activityType
        ? sanitizeActivityType(body.activityType)
        : sanitizeActivityType(existing.activityType),
      region: (body.region ?? existing.region) as BayAreaRegion,
      meetupSpot: String(body.meetupSpot ?? existing.meetupSpot).trim().slice(0, 100) || existing.meetupSpot,
      difficulty: body.difficulty ?? existing.difficulty,
      description: String(body.description ?? existing.description).trim().slice(0, 400),
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.json(updated);
  });

  app.delete('/api/routes/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid route ID'});
      return;
    }
    const target = resolveInside(ROUTES_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Route not found'});
      return;
    }
    fs.unlinkSync(target);
    res.json({deleted: true, id});
  });

  app.get('/api/events', (req, res) => {
    const q = String(req.query.q ?? '')
      .trim()
      .toLowerCase();
    const region = String(req.query.region ?? 'all');
    const activity = String(req.query.activity ?? 'all');
    const hasVideo = String(req.query.hasVideo ?? 'all');

    let events = readAllEvents();

    if (q) {
      events = events.filter(
        (ev) =>
          ev.title.toLowerCase().includes(q) ||
          ev.routeName.toLowerCase().includes(q) ||
          ev.region.toLowerCase().includes(q) ||
          sanitizeActivityType(ev.activityType).toLowerCase().includes(q) ||
          ev.notes.toLowerCase().includes(q) ||
          ev.date.includes(q) ||
          (ev.recordedBy ?? '').toLowerCase().includes(q)
      );
    }

    if (region !== 'all') {
      events = events.filter((ev) => ev.region === region);
    }

    if (activity !== 'all') {
      events = events.filter(
        (ev) => sanitizeActivityType(ev.activityType) === activity
      );
    }

    if (hasVideo === 'with-video') {
      events = events.filter((ev) => Boolean(ev.youtubeUrl));
    } else if (hasVideo === 'needs-video') {
      events = events.filter((ev) => !ev.youtubeUrl);
    }

    res.json(events);
  });

  app.get('/api/events/:id', (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }
    const data = fs.readFileSync(target, 'utf8');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${id}.json"`
      );
    }
    res.setHeader('Content-Type', 'application/json');
    res.send(data);
  });

  app.post('/api/events', requireOwner, (req, res) => {
    const body = req.body as Partial<RideEvent>;
    const title = String(body.title ?? '').trim().slice(0, 120);
    const date = String(body.date ?? new Date().toISOString().slice(0, 10)).slice(
      0,
      10
    );

    if (!title) {
      res.status(400).json({error: 'Event title is required.'});
      return;
    }

    const safeSlug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    const id = `${date}-${safeSlug || 'ride'}-${Date.now().toString().slice(-4)}`;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event identifier'});
      return;
    }

    const distanceMi = Number(body.distanceMi ?? 0);
    const elevationGainFt = Math.round(Number(body.elevationGainFt ?? 0));
    const durationMin = Math.max(1, Math.round(Number(body.durationMin ?? 150)));
    const avgSpeedMph =
      body.avgSpeedMph && body.avgSpeedMph > 0
        ? Number(body.avgSpeedMph.toFixed(1))
        : Number((distanceMi / (durationMin / 60)).toFixed(1));

    const youtubeUrl =
      body.youtubeUrl && isValidYouTubeUrl(body.youtubeUrl)
        ? body.youtubeUrl
        : undefined;

    const avgHeartRateBpm = sanitizeOptionalNumber(body.avgHeartRateBpm, 30, 240);
    const maxHeartRateBpm = sanitizeOptionalNumber(body.maxHeartRateBpm, 30, 240);
    const avgSystolicMmHg = sanitizeOptionalNumber(body.avgSystolicMmHg, 60, 260);
    const avgDiastolicMmHg = sanitizeOptionalNumber(body.avgDiastolicMmHg, 35, 160);
    const biometricSamples = sanitizeBiometricSamples(body.biometricSamples);
    const wellnessCheckIn = sanitizeWellnessCheckIn(body.wellnessCheckIn);
    const meetPoints = sanitizeMeetPoints(body.meetPoints);
    const photos = sanitizeEventPhotos(body.photos);

    const event: RideEvent = {
      id,
      title,
      activityType: sanitizeActivityType(body.activityType),
      date,
      startTime: String(body.startTime ?? '07:30 AM').slice(0, 20),
      region: (body.region ?? 'Marin') as BayAreaRegion,
      routeId: String(body.routeId ?? 'custom-gps-track').slice(0, 80),
      routeName: String(body.routeName ?? title).slice(0, 100),
      distanceMi,
      elevationGainFt,
      durationMin,
      avgSpeedMph,
      riderCount: Math.max(1, Math.round(Number(body.riderCount ?? 1))),
      attendeeIds: Array.isArray(body.attendeeIds)
        ? body.attendeeIds.slice(0, 150)
        : [],
      topClimbers: Array.isArray(body.topClimbers)
        ? body.topClimbers.slice(0, 10)
        : [],
      notes: String(body.notes ?? '').slice(0, 500),
      youtubeUrl,
      youtubeVideoId: youtubeUrl ? extractYouTubeId(youtubeUrl) : undefined,
      youtubeTitle: body.youtubeTitle
        ? String(body.youtubeTitle).slice(0, 120)
        : undefined,
      path: Array.isArray(body.path) ? body.path.slice(0, 3000) : [],
      elevationProfile: sanitizeElevationProfile(body.elevationProfile),
      ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
      ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
      ...(avgSystolicMmHg !== undefined ? {avgSystolicMmHg} : {}),
      ...(avgDiastolicMmHg !== undefined ? {avgDiastolicMmHg} : {}),
      ...(biometricSamples ? {biometricSamples} : {}),
      ...(wellnessCheckIn ? {wellnessCheckIn} : {}),
      ...(meetPoints ? {meetPoints} : {}),
      ...(photos ? {photos} : {}),
      coverImage:
        body.coverImage ?? '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      status: body.status ?? 'completed',
      recordedBy: String(body.recordedBy ?? 'Club Member').slice(0, 60),
    };

    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target) {
      res.status(400).json({error: 'Invalid event path'});
      return;
    }

    fs.writeFileSync(target, JSON.stringify(event, null, 2), 'utf8');

    // Update rider leaderboard stats if attendees or recordedBy match
    if (event.status === 'completed') {
      const riders = readAllRiders();
      const attendeeSet = new Set(event.attendeeIds);
      let updated = false;
      for (const r of riders) {
        if (
          attendeeSet.has(r.id) ||
          (event.recordedBy && r.name === event.recordedBy)
        ) {
          r.totalDistanceMi = Number(
            (r.totalDistanceMi + event.distanceMi).toFixed(1)
          );
          r.totalElevationFt = Math.round(
            r.totalElevationFt + event.elevationGainFt
          );
          r.ridesAttended += 1;
          r.saturdayStreak += 1;
          if (event.avgSpeedMph > r.bestAvgMph) {
            r.bestAvgMph = event.avgSpeedMph;
          }
          updated = true;
        }
      }
      if (updated) {
        writeRiders(riders);
      }
    }

    res.status(201).json(event);
  });

  app.post('/api/events/import', requireOwner, (req, res) => {
    const raw = req.body as Partial<RideEvent>;
    if (!raw || !raw.title || !raw.date) {
      res.status(400).json({error: 'Imported JSON must include title and date.'});
      return;
    }
    const cleanId =
      raw.id && isSafeId(raw.id)
        ? raw.id
        : `${String(raw.date).slice(0, 10)}-imported-${Date.now().toString().slice(-4)}`;

    const target = resolveInside(EVENTS_DIR, `${cleanId}.json`);
    if (!target) {
      res.status(400).json({error: 'Invalid event ID in imported JSON.'});
      return;
    }

    const youtubeUrl =
      raw.youtubeUrl && isValidYouTubeUrl(raw.youtubeUrl)
        ? raw.youtubeUrl
        : undefined;

    const avgHeartRateBpm = sanitizeOptionalNumber(raw.avgHeartRateBpm, 30, 240);
    const maxHeartRateBpm = sanitizeOptionalNumber(raw.maxHeartRateBpm, 30, 240);
    const avgSystolicMmHg = sanitizeOptionalNumber(raw.avgSystolicMmHg, 60, 260);
    const avgDiastolicMmHg = sanitizeOptionalNumber(raw.avgDiastolicMmHg, 35, 160);
    const biometricSamples = sanitizeBiometricSamples(raw.biometricSamples);
    const wellnessCheckIn = sanitizeWellnessCheckIn(raw.wellnessCheckIn);
    const meetPoints = sanitizeMeetPoints(raw.meetPoints);
    const photos = sanitizeEventPhotos(raw.photos);

    const importedEvent: RideEvent = {
      id: cleanId,
      title: String(raw.title).slice(0, 120),
      activityType: sanitizeActivityType(raw.activityType),
      date: String(raw.date).slice(0, 10),
      startTime: String(raw.startTime ?? '07:30 AM').slice(0, 20),
      region: (raw.region ?? 'Marin') as BayAreaRegion,
      routeId: String(raw.routeId ?? 'imported-route').slice(0, 80),
      routeName: String(raw.routeName ?? raw.title).slice(0, 100),
      distanceMi: Number(raw.distanceMi ?? 25),
      elevationGainFt: Math.round(Number(raw.elevationGainFt ?? 1500)),
      durationMin: Math.round(Number(raw.durationMin ?? 150)),
      avgSpeedMph: Number(raw.avgSpeedMph ?? 15.0),
      riderCount: Math.round(Number(raw.riderCount ?? 1)),
      attendeeIds: Array.isArray(raw.attendeeIds) ? raw.attendeeIds.slice(0, 150) : [],
      topClimbers: Array.isArray(raw.topClimbers) ? raw.topClimbers.slice(0, 10) : [],
      notes: String(raw.notes ?? '').slice(0, 500),
      youtubeUrl,
      youtubeVideoId: youtubeUrl ? extractYouTubeId(youtubeUrl) : undefined,
      youtubeTitle: raw.youtubeTitle ? String(raw.youtubeTitle).slice(0, 120) : undefined,
      path: Array.isArray(raw.path) ? raw.path.slice(0, 3000) : [],
      elevationProfile: sanitizeElevationProfile(raw.elevationProfile),
      ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
      ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
      ...(avgSystolicMmHg !== undefined ? {avgSystolicMmHg} : {}),
      ...(avgDiastolicMmHg !== undefined ? {avgDiastolicMmHg} : {}),
      ...(biometricSamples ? {biometricSamples} : {}),
      ...(wellnessCheckIn ? {wellnessCheckIn} : {}),
      ...(meetPoints ? {meetPoints} : {}),
      ...(photos ? {photos} : {}),
      coverImage: '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      status: raw.status === 'upcoming' ? 'upcoming' : 'completed',
      recordedBy: String(raw.recordedBy ?? 'Imported Trip JSON').slice(0, 60),
    };

    fs.writeFileSync(target, JSON.stringify(importedEvent, null, 2), 'utf8');
    res.status(201).json(importedEvent);
  });

  app.patch('/api/events/:id/video', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }

    const {youtubeUrl, youtubeTitle} = req.body as {
      youtubeUrl?: string;
      youtubeTitle?: string;
    };

    if (!youtubeUrl || !isValidYouTubeUrl(youtubeUrl)) {
      res.status(400).json({
        error: 'Please provide a valid https://www.youtube.com or https://youtu.be URL.',
      });
      return;
    }

    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const updated: RideEvent = {
      ...existing,
      youtubeUrl,
      youtubeVideoId: extractYouTubeId(youtubeUrl),
      youtubeTitle: youtubeTitle ? String(youtubeTitle).slice(0, 120) : existing.title,
    };

    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.json(updated);
  });

  app.patch('/api/events/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }
    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const body = req.body as Partial<RideEvent> & {
      wellnessCheckIn?: WellnessCheckIn | null;
    };
    const nextTitle = String(body.title ?? existing.title).trim().slice(0, 120);
    if (!nextTitle) {
      res.status(400).json({error: 'Event title cannot be empty.'});
      return;
    }
    const nextDate =
      body.date && /^\d{4}-\d{2}-\d{2}$/.test(String(body.date).trim())
        ? String(body.date).trim()
        : existing.date;

    const nextWellness =
      body.wellnessCheckIn === null
        ? undefined
        : body.wellnessCheckIn !== undefined
          ? sanitizeWellnessCheckIn(body.wellnessCheckIn)
          : existing.wellnessCheckIn;

    const nextPhotos =
      body.photos !== undefined
        ? sanitizeEventPhotos(body.photos)
        : existing.photos;

    const nextBioSamples =
      body.biometricSamples !== undefined
        ? sanitizeBiometricSamples(body.biometricSamples)
        : existing.biometricSamples;

    const nextElevationProfile =
      body.elevationProfile !== undefined
        ? sanitizeElevationProfile(body.elevationProfile)
        : existing.elevationProfile;

    const nextAvgHr =
      body.avgHeartRateBpm !== undefined
        ? sanitizeOptionalNumber(body.avgHeartRateBpm, 30, 240)
        : existing.avgHeartRateBpm;
    const nextMaxHr =
      body.maxHeartRateBpm !== undefined
        ? sanitizeOptionalNumber(body.maxHeartRateBpm, 30, 240)
        : existing.maxHeartRateBpm;
    const nextAvgSys =
      body.avgSystolicMmHg !== undefined
        ? sanitizeOptionalNumber(body.avgSystolicMmHg, 60, 260)
        : existing.avgSystolicMmHg;
    const nextAvgDia =
      body.avgDiastolicMmHg !== undefined
        ? sanitizeOptionalNumber(body.avgDiastolicMmHg, 35, 160)
        : existing.avgDiastolicMmHg;

    const updated: RideEvent = {
      ...existing,
      title: nextTitle,
      activityType: body.activityType
        ? sanitizeActivityType(body.activityType)
        : sanitizeActivityType(existing.activityType),
      routeName: String(body.routeName ?? existing.routeName).trim().slice(0, 100) || nextTitle,
      date: nextDate,
      startTime: String(body.startTime ?? existing.startTime).trim().slice(0, 20) || existing.startTime,
      region: (body.region ?? existing.region) as BayAreaRegion,
      riderCount: Math.max(1, Math.round(Number(body.riderCount ?? existing.riderCount))),
      notes: String(body.notes ?? existing.notes).trim().slice(0, 500),
      elevationProfile: nextElevationProfile,
      avgHeartRateBpm: nextAvgHr,
      maxHeartRateBpm: nextMaxHr,
      avgSystolicMmHg: nextAvgSys,
      avgDiastolicMmHg: nextAvgDia,
      biometricSamples: nextBioSamples,
      wellnessCheckIn: nextWellness,
      meetPoints:
        body.meetPoints !== undefined
          ? sanitizeMeetPoints(body.meetPoints)
          : existing.meetPoints,
      aiDebrief:
        body.aiDebrief === null
          ? undefined
          : body.aiDebrief !== undefined
            ? sanitizeAiDebrief(body.aiDebrief)
            : existing.aiDebrief,
      photos: nextPhotos,
      externalPhotoLinks:
        body.externalPhotoLinks !== undefined
          ? sanitizeExternalPhotoLinks(body.externalPhotoLinks)
          : existing.externalPhotoLinks,
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.json(updated);
  });

  app.post('/api/events/:id/photos', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isPhotoUploadRateLimited(ipKey)) {
      res.status(429).json({
        error: 'Too many photo uploads from this device. Please wait a few minutes and try again.',
      });
      return;
    }
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }
    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const currentPhotos = existing.photos ?? [];
    if (currentPhotos.length >= 16) {
      res.status(400).json({error: 'This event already has the maximum 16 photos.'});
      return;
    }

    const sanitized = sanitizeEventPhotos([req.body]);
    if (!sanitized || sanitized.length === 0) {
      res.status(400).json({error: 'Please upload a valid JPEG, PNG, or WebP photo.'});
      return;
    }

    const updated: RideEvent = {
      ...existing,
      photos: [...currentPhotos, sanitized[0]].slice(0, 16),
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.status(201).json(updated);
  });

  app.post('/api/events/:id/photo-links', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isPhotoUploadRateLimited(ipKey)) {
      res.status(429).json({
        error: 'Too many submissions from this device. Please wait a few minutes and try again.',
      });
      return;
    }
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }

    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const currentLinks = existing.externalPhotoLinks ?? [];
    if (currentLinks.length >= 30) {
      res.status(400).json({
        error: 'This event already has the maximum 30 shared photo album links.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      url?: string;
      title?: string;
      submittedBy?: string;
      angleTag?: string;
      meetPointId?: string;
      meetPointName?: string;
    };

    const cleanUrl = sanitizePublicShareUrl(String(body.url ?? ''));
    if (!cleanUrl) {
      res.status(400).json({
        error:
          'Please enter a valid public https:// or http:// share URL (Google Photos, iCloud, Google Drive, Dropbox, Instagram, etc.).',
      });
      return;
    }

    const title = String(body.title ?? '').trim().slice(0, 100);
    if (title.length < 2) {
      res.status(400).json({
        error: 'Please enter a short album or angle title (at least 2 characters).',
      });
      return;
    }

    const submittedBy = String(body.submittedBy ?? '').trim().slice(0, 50);
    if (submittedBy.length < 2) {
      res.status(400).json({
        error: 'Please enter your name so members know who shared this view.',
      });
      return;
    }

    if (currentLinks.some((l) => l.url === cleanUrl)) {
      res.status(409).json({
        error: 'This public share link has already been submitted for this event.',
      });
      return;
    }

    const angleTag = String(body.angleTag ?? '').trim().slice(0, 60) || undefined;
    const rawMpId = typeof body.meetPointId === 'string' ? body.meetPointId.trim() : '';
    const matchedMp =
      rawMpId && isSafeId(rawMpId)
        ? (existing.meetPoints ?? []).find((mp) => mp.id === rawMpId)
        : undefined;
    const meetPointId = matchedMp ? matchedMp.id : undefined;
    const meetPointName = matchedMp
      ? matchedMp.name
      : typeof body.meetPointName === 'string' && body.meetPointName.trim()
        ? body.meetPointName.trim().slice(0, 100)
        : undefined;

    const ownerToken = extractBearerToken(req);
    const isOwnerRequest = verifyOwnerToken(ownerToken);
    const nowIso = new Date().toISOString();

    const newLink: ExternalPhotoLink = {
      id: `plink-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      url: cleanUrl,
      title,
      submittedBy,
      provider: inferPhotoProvider(cleanUrl),
      ...(angleTag ? {angleTag} : {}),
      ...(meetPointId ? {meetPointId} : {}),
      ...(meetPointName ? {meetPointName} : {}),
      status: isOwnerRequest ? 'approved' : 'pending',
      createdAt: nowIso,
      ...(isOwnerRequest ? {approvedAt: nowIso} : {}),
    };

    const updated: RideEvent = {
      ...existing,
      externalPhotoLinks: [...currentLinks, newLink],
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.status(201).json(updated);
  });

  app.patch('/api/events/:id/photo-links/:linkId', requireOwner, (req, res) => {
    const {id, linkId} = req.params;
    if (!isSafeId(id) || !isSafeId(linkId)) {
      res.status(400).json({error: 'Invalid event or link ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }

    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const currentLinks = existing.externalPhotoLinks ?? [];
    const idx = currentLinks.findIndex((l) => l.id === linkId);
    if (idx === -1) {
      res.status(404).json({error: 'Shared photo link request not found'});
      return;
    }

    const body = (req.body ?? {}) as {
      status?: 'approved' | 'pending';
      title?: string;
      angleTag?: string;
    };
    const prev = currentLinks[idx];
    const nextStatus: 'approved' | 'pending' =
      body.status === 'pending' ? 'pending' : 'approved';
    const nextTitle =
      typeof body.title === 'string' && body.title.trim().length >= 2
        ? body.title.trim().slice(0, 100)
        : prev.title;
    const nextAngleTag =
      body.angleTag !== undefined
        ? body.angleTag.trim().slice(0, 60) || undefined
        : prev.angleTag;

    const updatedLink: ExternalPhotoLink = {
      ...prev,
      title: nextTitle,
      ...(nextAngleTag ? {angleTag: nextAngleTag} : {angleTag: undefined}),
      status: nextStatus,
      ...(nextStatus === 'approved'
        ? {approvedAt: prev.approvedAt ?? new Date().toISOString()}
        : {approvedAt: undefined}),
    };

    const nextLinks = currentLinks.map((l, i) => (i === idx ? updatedLink : l));
    const updated: RideEvent = {
      ...existing,
      externalPhotoLinks: nextLinks,
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.json(updated);
  });

  app.delete('/api/events/:id/photo-links/:linkId', requireOwner, (req, res) => {
    const {id, linkId} = req.params;
    if (!isSafeId(id) || !isSafeId(linkId)) {
      res.status(400).json({error: 'Invalid event or link ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }

    const existing = JSON.parse(fs.readFileSync(target, 'utf8')) as RideEvent;
    const currentLinks = existing.externalPhotoLinks ?? [];
    const nextLinks = currentLinks.filter((l) => l.id !== linkId);
    if (nextLinks.length === currentLinks.length) {
      res.status(404).json({error: 'Shared photo link not found'});
      return;
    }

    const updated: RideEvent = {
      ...existing,
      externalPhotoLinks: nextLinks.length > 0 ? nextLinks : undefined,
    };
    fs.writeFileSync(target, JSON.stringify(updated, null, 2), 'utf8');
    res.json(updated);
  });

  app.delete('/api/events/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!isSafeId(id)) {
      res.status(400).json({error: 'Invalid event ID'});
      return;
    }
    const target = resolveInside(EVENTS_DIR, `${id}.json`);
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({error: 'Event not found'});
      return;
    }
    fs.unlinkSync(target);
    res.json({deleted: true, id});
  });

  // AI Pulse Coach endpoints (Gemini server-side)
  app.post('/api/coach/debrief', async (req, res) => {
    try {
      const {eventId, event: inlineEvent, saveToEvent} = req.body as {
        eventId?: string;
        event?: RideEvent;
        saveToEvent?: boolean;
      };

      let targetEvent: RideEvent | null = null;
      let targetPath: string | null = null;

      if (eventId && isSafeId(eventId)) {
        const candidate = resolveInside(EVENTS_DIR, `${eventId}.json`);
        if (candidate && fs.existsSync(candidate)) {
          targetPath = candidate;
          targetEvent = JSON.parse(fs.readFileSync(candidate, 'utf8')) as RideEvent;
        }
      }

      if (!targetEvent && inlineEvent && typeof inlineEvent === 'object') {
        targetEvent = {
          id: isSafeId(String(inlineEvent.id ?? '')) ? String(inlineEvent.id) : 'inline-session',
          title: String(inlineEvent.title ?? 'Weekend Session').trim().slice(0, 120),
          activityType: sanitizeActivityType(inlineEvent.activityType),
          date: String(inlineEvent.date ?? new Date().toISOString().slice(0, 10)).slice(0, 10),
          startTime: String(inlineEvent.startTime ?? '08:00 AM').slice(0, 20),
          region: (inlineEvent.region ?? 'Marin') as BayAreaRegion,
          routeId: String(inlineEvent.routeId ?? 'custom').slice(0, 80),
          routeName: String(inlineEvent.routeName ?? inlineEvent.title ?? 'Weekend Route').trim().slice(0, 100),
          distanceMi: Math.max(0, Math.min(500, Number(inlineEvent.distanceMi ?? 0) || 0)),
          elevationGainFt: Math.max(0, Math.min(50000, Math.round(Number(inlineEvent.elevationGainFt ?? 0) || 0))),
          durationMin: Math.max(1, Math.min(1440, Math.round(Number(inlineEvent.durationMin ?? 60) || 60))),
          avgSpeedMph: Math.max(0, Math.min(120, Number(inlineEvent.avgSpeedMph ?? 0) || 0)),
          riderCount: Math.max(1, Math.min(500, Math.round(Number(inlineEvent.riderCount ?? 1) || 1))),
          attendeeIds: [],
          topClimbers: [],
          notes: String(inlineEvent.notes ?? '').trim().slice(0, 500),
          path: [],
          elevationProfile: sanitizeElevationProfile(inlineEvent.elevationProfile),
          avgHeartRateBpm: sanitizeOptionalNumber(inlineEvent.avgHeartRateBpm, 30, 240),
          maxHeartRateBpm: sanitizeOptionalNumber(inlineEvent.maxHeartRateBpm, 30, 240),
          avgSystolicMmHg: sanitizeOptionalNumber(inlineEvent.avgSystolicMmHg, 60, 260),
          avgDiastolicMmHg: sanitizeOptionalNumber(inlineEvent.avgDiastolicMmHg, 35, 160),
          wellnessCheckIn: sanitizeWellnessCheckIn(inlineEvent.wellnessCheckIn),
          status: 'completed',
        };
      }

      if (!targetEvent) {
        res.status(404).json({error: 'Session not found for AI debrief.'});
        return;
      }

      const debrief: AiSessionDebrief = await generateSessionDebrief(targetEvent);

      let saved = false;
      let updatedEvent: RideEvent | undefined;
      if (saveToEvent && targetPath && verifyOwnerToken(extractBearerToken(req))) {
        updatedEvent = {
          ...targetEvent,
          aiDebrief: debrief,
        };
        fs.writeFileSync(targetPath, JSON.stringify(updatedEvent, null, 2), 'utf8');
        saved = true;
      }

      res.json({debrief, saved, ...(updatedEvent ? {updatedEvent} : {})});
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({error: formatted.message});
    }
  });

  app.post('/api/coach/plan', async (req, res) => {
    try {
      const body = req.body as {
        goal?: CoachPlanGoal;
        preferredSport?: 'Any' | ActivityType;
        availableTimeMin?: number;
        currentFeeling?: string;
      };
      const goal: CoachPlanGoal = body.goal ?? 'Cardio Endurance';
      const preferredSport: 'Any' | ActivityType =
        body.preferredSport && body.preferredSport !== 'Any'
          ? sanitizeActivityType(body.preferredSport)
          : 'Any';
      const availableTimeMin = Math.max(
        30,
        Math.min(480, Math.round(Number(body.availableTimeMin ?? 120)))
      );
      const currentFeeling = String(body.currentFeeling ?? '')
        .trim()
        .slice(0, 240);

      const plan = await generateWeekendCoachPlan({
        goal,
        preferredSport,
        availableTimeMin,
        currentFeeling,
        events: readAllEvents(),
        routes: readAllRoutes(),
        ownerProfile: readOwnerProfile(),
      });

      res.json(plan);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({error: formatted.message});
    }
  });

  app.post('/api/coach/ask', async (req, res) => {
    try {
      const body = req.body as {
        question?: string;
        history?: AiCoachChatMessage[];
      };
      const question = String(body.question ?? '').trim().slice(0, 600);
      if (!question) {
        res.status(400).json({error: 'Please enter a coaching question.'});
        return;
      }
      const history = Array.isArray(body.history)
        ? body.history
            .filter(
              (m) =>
                m &&
                (m.role === 'user' || m.role === 'assistant') &&
                typeof m.text === 'string'
            )
            .slice(-8)
        : [];

      const answer = await askPulseCoach({
        question,
        history,
        events: readAllEvents(),
        routes: readAllRoutes(),
        ownerProfile: readOwnerProfile(),
      });

      res.json({answer});
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({error: formatted.message});
    }
  });

  // Cached, rate-friendly Google Elevation API proxy & diagnostic endpoint
  const elevationProxyCache = new Map<
    string,
    {elevationM: number; resolutionM?: number; expiresAt: number}
  >();

  app.get('/api/elevation', async (req, res) => {
    const isDiagnostic = req.query.diagnostic === '1';
    const rawLat = req.query.lat !== undefined ? Number(req.query.lat) : isDiagnostic ? 37.8267 : NaN;
    const rawLng = req.query.lng !== undefined ? Number(req.query.lng) : isDiagnostic ? -122.4994 : NaN;

    if (
      !Number.isFinite(rawLat) ||
      !Number.isFinite(rawLng) ||
      rawLat < -90 ||
      rawLat > 90 ||
      rawLng < -180 ||
      rawLng > 180
    ) {
      res.status(400).json({
        ok: false,
        status: 'INVALID_REQUEST',
        error: 'Valid lat and lng query parameters are required.',
      });
      return;
    }

    const cacheKey = `${rawLat.toFixed(3)},${rawLng.toFixed(3)}`;
    const now = Date.now();
    const cached = elevationProxyCache.get(cacheKey);
    if (!isDiagnostic && cached && cached.expiresAt > now) {
      res.json({
        ok: true,
        status: 'OK',
        cached: true,
        elevationM: cached.elevationM,
        resolutionM: cached.resolutionM,
      });
      return;
    }

    const apiKey = (
      process.env.GOOGLE_MAPS_API_KEY ||
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();

    if (!apiKey) {
      res.json({
        ok: false,
        status: 'MISSING_KEY',
        error:
          'No GOOGLE_MAPS_API_KEY or VITE_GOOGLE_MAPS_API_KEY is configured in environment variables.',
      });
      return;
    }

    try {
      const endpoint =
        `https://maps.googleapis.com/maps/api/elevation/json?locations=${encodeURIComponent(
          `${rawLat.toFixed(5)},${rawLng.toFixed(5)}`
        )}&key=${encodeURIComponent(apiKey)}&solution_id=gmp_git_agentskills_v1`;

      const apiRes = await fetch(endpoint, {
        headers: {
          'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
        },
      });

      const data = (await apiRes.json()) as {
        status?: string;
        error_message?: string;
        results?: Array<{elevation?: number; resolution?: number}>;
      };

      if (data.status === 'OK' && typeof data.results?.[0]?.elevation === 'number') {
        const elevationM = Number(data.results[0].elevation.toFixed(1));
        const resolutionM =
          typeof data.results[0].resolution === 'number'
            ? Number(data.results[0].resolution.toFixed(1))
            : undefined;
        elevationProxyCache.set(cacheKey, {
          elevationM,
          resolutionM,
          expiresAt: now + 15 * 60 * 1000,
        });
        res.json({
          ok: true,
          status: 'OK',
          cached: false,
          elevationM,
          resolutionM,
        });
        return;
      }

      res.json({
        ok: false,
        status: data.status || 'REQUEST_DENIED',
        error:
          data.error_message ||
          'Google Elevation API denied or returned no elevation results. Check API enablement, billing, or key restrictions.',
      });
    } catch (err) {
      res.json({
        ok: false,
        status: 'NETWORK_ERROR',
        error: err instanceof Error ? err.message : 'Failed to reach Google Elevation API.',
      });
    }
  });

  // Phone -> Computer 6-digit Transfer Relay (temporary 30-min verified ZIP storage)
  const RELAY_TTL_MS = 30 * 60 * 1000;
  const MAX_RELAY_SLOTS = 15;
  const relayUploadHits = new Map<string, number[]>();

  function pruneExpiredRelays() {
    fs.mkdirSync(SYNC_RELAY_DIR, {recursive: true});
    const now = Date.now();
    const metaFiles = fs
      .readdirSync(SYNC_RELAY_DIR)
      .filter((f) => f.endsWith('.json'));
    const active: Array<{code: string; createdAt: number}> = [];

    for (const mf of metaFiles) {
      const code = mf.replace(/\.json$/, '');
      const metaPath = resolveInside(SYNC_RELAY_DIR, mf);
      const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
      if (!metaPath || !zipPath) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
          expiresAt?: number;
          createdAt?: number;
        };
        if (!meta.expiresAt || meta.expiresAt <= now || !fs.existsSync(zipPath)) {
          fs.rmSync(metaPath, {force: true});
          fs.rmSync(zipPath, {force: true});
        } else {
          active.push({code, createdAt: meta.createdAt ?? 0});
        }
      } catch {
        fs.rmSync(metaPath, {force: true});
        fs.rmSync(zipPath, {force: true});
      }
    }

    if (active.length > MAX_RELAY_SLOTS) {
      active.sort((a, b) => a.createdAt - b.createdAt);
      for (const stale of active.slice(0, active.length - MAX_RELAY_SLOTS)) {
        const m = resolveInside(SYNC_RELAY_DIR, `${stale.code}.json`);
        const z = resolveInside(SYNC_RELAY_DIR, `${stale.code}.zip`);
        if (m) fs.rmSync(m, {force: true});
        if (z) fs.rmSync(z, {force: true});
      }
    }
  }

  app.post(
    '/api/sync-relay',
    express.raw({type: ['application/zip', 'application/octet-stream'], limit: '60mb'}),
    (req, res) => {
      const ipKey = req.ip || req.socket.remoteAddress || 'local';
      const now = Date.now();
      const recent = (relayUploadHits.get(ipKey) ?? []).filter(
        (t) => now - t < 15 * 60 * 1000
      );
      if (recent.length >= 20) {
        res.status(429).json({
          error: 'Too many transfer uploads. Please wait a few minutes and try again.',
        });
        return;
      }
      recent.push(now);
      relayUploadHits.set(ipKey, recent);

      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length < 30) {
        res.status(400).json({error: 'Valid trip ZIP archive binary is required.'});
        return;
      }
      // Verify standard ZIP local file header magic bytes ('PK\x03\x04')
      if (buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
        res.status(400).json({error: 'Uploaded payload is not a valid ZIP archive.'});
        return;
      }

      pruneExpiredRelays();

      let code = '';
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = String(crypto.randomInt(100_000, 999_999));
        const metaCheck = resolveInside(SYNC_RELAY_DIR, `${candidate}.json`);
        if (metaCheck && !fs.existsSync(metaCheck)) {
          code = candidate;
          break;
        }
      }
      if (!code) {
        res.status(503).json({error: 'Transfer relay busy. Please retry.'});
        return;
      }

      const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
      const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
      if (!zipPath || !metaPath) {
        res.status(500).json({error: 'Invalid transfer relay path.'});
        return;
      }

      const expiresAt = now + RELAY_TTL_MS;
      fs.writeFileSync(zipPath, buf);
      fs.writeFileSync(
        metaPath,
        JSON.stringify({code, createdAt: now, expiresAt, bytes: buf.length}),
        'utf8'
      );

      res.status(201).json({
        code,
        expiresAt,
        bytes: buf.length,
      });
    }
  );

  app.get('/api/sync-relay/:code', (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({error: 'Transfer code must be 6 digits.'});
      return;
    }

    pruneExpiredRelays();

    const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!zipPath || !metaPath || !fs.existsSync(zipPath) || !fs.existsSync(metaPath)) {
      res.status(404).json({
        error: 'Transfer code not found or expired. Generate a new code on your phone.',
      });
      return;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="weekend-pulse-sync-${code}.zip"`
    );
    res.sendFile(zipPath);
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : {server: httpServer},
        ws: {server: httpServer},
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT ?? 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Bay Peloton server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
