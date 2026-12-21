import type {
  ActivityType,
  GearItem,
  GpsPointRecord,
  LocalSegment,
  PrivacyZoneConfig,
  SpeedUnit,
  TrackingSession,
  TrainingGoals,
} from '../types/tracking';
import {haversineMeters} from './gpsFilter';

const GEAR_KEY = 'weekend_pulse_gear_v1';
const GOALS_KEY = 'weekend_pulse_goals_v1';
const PRIVACY_ZONES_KEY = 'weekend_pulse_privacy_zones_v1';

export interface ActivityTypeMeta {
  id: ActivityType;
  label: string;
  shortLabel: string;
  isPaceSport: boolean; // show min/mi or min/km instead of mph or km/h
  metBase: number;
}

export const ACTIVITY_TYPES: ActivityTypeMeta[] = [
  {id: 'ride', label: 'Bike Ride', shortLabel: 'Ride', isPaceSport: false, metBase: 7.5},
  {id: 'run', label: 'Run', shortLabel: 'Run', isPaceSport: true, metBase: 9.8},
  {id: 'hike', label: 'Hike', shortLabel: 'Hike', isPaceSport: true, metBase: 6.0},
  {id: 'walk', label: 'Walk', shortLabel: 'Walk', isPaceSport: true, metBase: 3.5},
  {id: 'ebike', label: 'E-Bike', shortLabel: 'E-Bike', isPaceSport: false, metBase: 4.5},
  {id: 'ski', label: 'Ski / Snow', shortLabel: 'Ski', isPaceSport: false, metBase: 7.0},
  {id: 'golf', label: 'Golf', shortLabel: 'Golf', isPaceSport: false, metBase: 3.8},
  {id: 'boat', label: 'Boating / Paddle', shortLabel: 'Boat', isPaceSport: false, metBase: 4.0},
  {id: 'drive', label: 'Scenic Drive', shortLabel: 'Drive', isPaceSport: false, metBase: 1.5},
  {id: 'other', label: 'Other Sport', shortLabel: 'Other', isPaceSport: false, metBase: 5.5},
];

export function getActivityMeta(type?: ActivityType): ActivityTypeMeta {
  return ACTIVITY_TYPES.find((a) => a.id === type) ?? ACTIVITY_TYPES[0];
}

export function inferActivityType(session: TrackingSession): ActivityType {
  if (session.activityType) return session.activityType;
  const title = (session.title || '').toLowerCase();
  if (title.includes('run') || title.includes('jog')) return 'run';
  if (title.includes('hike') || title.includes('trail')) return 'hike';
  if (title.includes('walk') || title.includes('stroll')) return 'walk';
  if (title.includes('e-bike') || title.includes('ebike')) return 'ebike';
  if (title.includes('ski') || title.includes('snow')) return 'ski';
  if (title.includes('golf')) return 'golf';
  if (title.includes('boat') || title.includes('kayak') || title.includes('paddle') || title.includes('sail')) return 'boat';
  if (title.includes('drive') || title.includes('road trip')) return 'drive';
  if (title.includes('ride') || title.includes('bike') || title.includes('cycl')) return 'ride';
  if (session.averageSpeedMps > 0 && session.averageSpeedMps < 1.8) return 'walk';
  if (session.averageSpeedMps >= 1.8 && session.averageSpeedMps < 4.2) return 'run';
  return 'ride';
}

export function formatPace(secPerUnit: number | null | undefined, unit: SpeedUnit): string {
  if (secPerUnit == null || !Number.isFinite(secPerUnit) || secPerUnit <= 0 || secPerUnit > 3600) {
    return '—';
  }
  const totalSec = Math.round(secPerUnit);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')} /${unit === 'mph' ? 'mi' : 'km'}`;
}

export function formatSpeedAsPace(mps: number, unit: SpeedUnit): string {
  if (!Number.isFinite(mps) || mps <= 0.15) return '—';
  const unitMeters = unit === 'mph' ? 1609.344 : 1000;
  return formatPace(unitMeters / mps, unit);
}

export function formatCompactDuration(totalSec: number): string {
  const clean = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(clean / 3600);
  const mins = Math.floor((clean % 3600) / 60);
  const secs = clean % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}:${String(secs).padStart(2, '0')}`;
  return `${secs}s`;
}

// === Moving Time & Calories ===

export function computeMovingDurationSec(points: GpsPointRecord[], fallbackSec: number): number {
  if (points.length < 2) return fallbackSec;
  let movingSec = 0;
  for (let i = 1; i < points.length; i++) {
    const dt = (points[i].timestamp - points[i - 1].timestamp) / 1000;
    if (dt <= 0 || dt > 120) continue; // ignore long paused gaps
    const d = haversineMeters(
      points[i - 1].latitude,
      points[i - 1].longitude,
      points[i].latitude,
      points[i].longitude
    );
    const segSpeed = d / dt;
    if (segSpeed >= 0.45 || (points[i].speed != null && (points[i].speed ?? 0) >= 0.45)) {
      movingSec += dt;
    }
  }
  return movingSec > 0 ? Math.round(movingSec) : fallbackSec;
}

export function estimateCalories(
  session: TrackingSession,
  movingSec?: number,
  bodyWeightKg = 72
): number {
  if (session.caloriesEst && session.caloriesEst > 0) return Math.round(session.caloriesEst);
  const meta = getActivityMeta(inferActivityType(session));
  const hrs = (movingSec ?? session.totalDurationSec) / 3600;
  if (hrs <= 0) return 0;
  const speedBonus =
    meta.id === 'ride'
      ? Math.max(0, (session.averageSpeedMps - 5) * 0.6)
      : meta.id === 'run'
        ? Math.max(0, (session.averageSpeedMps - 2.5) * 1.4)
        : 0;
  const elevBonusKcal = Math.max(0, session.elevationGainM) * 0.08 * (bodyWeightKg / 70);
  const met = Math.min(16, meta.metBase + speedBonus);
  return Math.round(met * bodyWeightKg * hrs + elevBonusKcal);
}

// === Splits (per mile or per km) ===

export interface SplitRow {
  index: number; // 1-based
  distanceM: number;
  isPartial: boolean;
  durationSec: number;
  speedMps: number;
  secPerUnit: number;
  elevDeltaM: number;
  avgHrBpm: number | null;
  isFastest: boolean;
}

export function computeSplits(points: GpsPointRecord[], unit: SpeedUnit): SplitRow[] {
  if (points.length < 2) return [];
  const targetM = unit === 'mph' ? 1609.344 : 1000;
  const rows: SplitRow[] = [];

  let splitDistM = 0;
  let splitStartTs = points[0].timestamp;
  let splitStartAlt = points[0].altitude;
  let hrSum = 0;
  let hrCount = 0;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const d = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    const dt = Math.max(0, (curr.timestamp - prev.timestamp) / 1000);
    if (dt > 120) {
      // skip huge paused gap
      splitStartTs += dt * 1000;
      continue;
    }
    if (curr.heartRateBpm && curr.heartRateBpm > 30) {
      hrSum += curr.heartRateBpm;
      hrCount += 1;
    }
    splitDistM += d;

    if (splitDistM >= targetM) {
      const durationSec = Math.max(1, (curr.timestamp - splitStartTs) / 1000);
      const speedMps = splitDistM / durationSec;
      const elevDeltaM =
        splitStartAlt != null && curr.altitude != null
          ? Number((curr.altitude - splitStartAlt).toFixed(1))
          : 0;
      rows.push({
        index: rows.length + 1,
        distanceM: splitDistM,
        isPartial: false,
        durationSec,
        speedMps,
        secPerUnit: targetM / Math.max(0.1, speedMps),
        elevDeltaM,
        avgHrBpm: hrCount > 0 ? Math.round(hrSum / hrCount) : null,
        isFastest: false,
      });
      splitDistM = 0;
      splitStartTs = curr.timestamp;
      splitStartAlt = curr.altitude;
      hrSum = 0;
      hrCount = 0;
    }
  }

  // Trailing partial split if meaningful (>= 80m)
  if (splitDistM >= 80) {
    const last = points[points.length - 1];
    const durationSec = Math.max(1, (last.timestamp - splitStartTs) / 1000);
    const speedMps = splitDistM / durationSec;
    const elevDeltaM =
      splitStartAlt != null && last.altitude != null
        ? Number((last.altitude - splitStartAlt).toFixed(1))
        : 0;
    rows.push({
      index: rows.length + 1,
      distanceM: splitDistM,
      isPartial: true,
      durationSec,
      speedMps,
      secPerUnit: targetM / Math.max(0.1, speedMps),
      elevDeltaM,
      avgHrBpm: hrCount > 0 ? Math.round(hrSum / hrCount) : null,
      isFastest: false,
    });
  }

  const fullRows = rows.filter((r) => !r.isPartial);
  const candidates = fullRows.length > 0 ? fullRows : rows;
  if (candidates.length > 0) {
    let best = candidates[0];
    for (const r of candidates) {
      if (r.speedMps > best.speedMps) best = r;
    }
    best.isFastest = true;
  }

  return rows;
}

// === Best Efforts (1K, 1 mi, 5K, 10K sliding window) ===

export interface BestEffort {
  label: string;
  distanceM: number;
  durationSec: number;
  speedMps: number;
  secPerUnit: number;
}

const EFFORT_TARGETS: Array<{label: string; distanceM: number}> = [
  {label: '1 km', distanceM: 1000},
  {label: '1 mi', distanceM: 1609.344},
  {label: '5 km', distanceM: 5000},
  {label: '10 km', distanceM: 10000},
];

export function computeBestEfforts(points: GpsPointRecord[], unit: SpeedUnit): BestEffort[] {
  if (points.length < 3) return [];
  const cumDist: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cumDist.push(
      cumDist[i - 1] +
        haversineMeters(
          points[i - 1].latitude,
          points[i - 1].longitude,
          points[i].latitude,
          points[i].longitude
        )
    );
  }
  const totalDist = cumDist[cumDist.length - 1];
  const unitMeters = unit === 'mph' ? 1609.344 : 1000;
  const results: BestEffort[] = [];

  for (const target of EFFORT_TARGETS) {
    if (totalDist < target.distanceM) continue;
    let bestSec = Infinity;
    let left = 0;
    for (let right = 1; right < points.length; right++) {
      while (left < right - 1 && cumDist[right] - cumDist[left + 1] >= target.distanceM) {
        left += 1;
      }
      const covered = cumDist[right] - cumDist[left];
      if (covered >= target.distanceM) {
        const dt = (points[right].timestamp - points[left].timestamp) / 1000;
        if (dt > 0) {
          // normalize slightly for exact target distance
          const scaled = dt * (target.distanceM / covered);
          if (scaled < bestSec) bestSec = scaled;
        }
      }
    }
    if (Number.isFinite(bestSec) && bestSec > 0) {
      const speedMps = target.distanceM / bestSec;
      results.push({
        label: target.label,
        distanceM: target.distanceM,
        durationSec: bestSec,
        speedMps,
        secPerUnit: unitMeters / speedMps,
      });
    }
  }
  return results;
}

// === Zones (Heart Rate Z1–Z5 or Speed/Effort Z1–Z5) ===

export interface ZoneBucket {
  zone: string;
  label: string;
  colorClass: string;
  seconds: number;
  percent: number;
}

const ZONE_META = [
  {zone: 'Z1', label: 'Recovery', colorClass: 'bg-sky-400'},
  {zone: 'Z2', label: 'Endurance', colorClass: 'bg-emerald-500'},
  {zone: 'Z3', label: 'Tempo', colorClass: 'bg-amber-400'},
  {zone: 'Z4', label: 'Threshold', colorClass: 'bg-orange-500'},
  {zone: 'Z5', label: 'Peak', colorClass: 'bg-rose-500'},
];

export function computeHeartRateZones(
  points: GpsPointRecord[],
  maxHrBpm: number
): ZoneBucket[] | null {
  const safeMax = Math.max(120, Math.min(220, maxHrBpm || 190));
  const secs = [0, 0, 0, 0, 0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const hr = points[i].heartRateBpm;
    if (!hr || hr < 35) continue;
    const dt = (points[i].timestamp - points[i - 1].timestamp) / 1000;
    if (dt <= 0 || dt > 120) continue;
    const pct = hr / safeMax;
    const idx = pct < 0.6 ? 0 : pct < 0.7 ? 1 : pct < 0.8 ? 2 : pct < 0.9 ? 3 : 4;
    secs[idx] += dt;
    total += dt;
  }
  if (total < 15) return null;
  return ZONE_META.map((m, i) => ({
    ...m,
    seconds: Math.round(secs[i]),
    percent: Math.round((secs[i] / total) * 100),
  }));
}

export function computeSpeedZones(
  points: GpsPointRecord[],
  maxSpeedMps: number
): ZoneBucket[] | null {
  if (points.length < 3 || maxSpeedMps < 1.5) return null;
  const secs = [0, 0, 0, 0, 0];
  let total = 0;
  const refMax = Math.max(maxSpeedMps, 2.5);
  for (let i = 1; i < points.length; i++) {
    const dt = (points[i].timestamp - points[i - 1].timestamp) / 1000;
    if (dt <= 0 || dt > 120) continue;
    const spd = points[i].speed ?? 0;
    if (spd < 0.45) continue;
    const pct = spd / refMax;
    const idx = pct < 0.35 ? 0 : pct < 0.55 ? 1 : pct < 0.72 ? 2 : pct < 0.87 ? 3 : 4;
    secs[idx] += dt;
    total += dt;
  }
  if (total < 15) return null;
  return ZONE_META.map((m, i) => ({
    ...m,
    seconds: Math.round(secs[i]),
    percent: Math.round((secs[i] / total) * 100),
  }));
}

// === Personal Records, Weekly/Monthly Rollups & 12-Week Calendar ===

export interface AllTimeRecords {
  longestDistanceSession: TrackingSession | null;
  biggestClimbSession: TrackingSession | null;
  longestDurationSession: TrackingSession | null;
  fastestSpeedSession: TrackingSession | null;
  recordSessionIds: Set<string>;
}

export function computeAllTimeRecords(sessions: TrackingSession[]): AllTimeRecords {
  let longestDistanceSession: TrackingSession | null = null;
  let biggestClimbSession: TrackingSession | null = null;
  let longestDurationSession: TrackingSession | null = null;
  let fastestSpeedSession: TrackingSession | null = null;

  for (const s of sessions) {
    if (s.totalDistanceM > 0 && (!longestDistanceSession || s.totalDistanceM > longestDistanceSession.totalDistanceM)) {
      longestDistanceSession = s;
    }
    if (s.elevationGainM > 0 && (!biggestClimbSession || s.elevationGainM > biggestClimbSession.elevationGainM)) {
      biggestClimbSession = s;
    }
    if (s.totalDurationSec > 0 && (!longestDurationSession || s.totalDurationSec > longestDurationSession.totalDurationSec)) {
      longestDurationSession = s;
    }
    if (
      s.totalDistanceM >= 500 &&
      s.averageSpeedMps > 0 &&
      (!fastestSpeedSession || s.averageSpeedMps > fastestSpeedSession.averageSpeedMps)
    ) {
      fastestSpeedSession = s;
    }
  }

  const recordSessionIds = new Set<string>();
  if (longestDistanceSession) recordSessionIds.add(longestDistanceSession.id);
  if (biggestClimbSession) recordSessionIds.add(biggestClimbSession.id);
  if (longestDurationSession) recordSessionIds.add(longestDurationSession.id);
  if (fastestSpeedSession) recordSessionIds.add(fastestSpeedSession.id);

  return {
    longestDistanceSession,
    biggestClimbSession,
    longestDurationSession,
    fastestSpeedSession,
    recordSessionIds,
  };
}

function startOfWeekMs(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  // Monday as start of week (Strava default)
  const day = d.getDay();
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  return d.getTime();
}

export interface PeriodRollup {
  distanceM: number;
  durationSec: number;
  elevationGainM: number;
  count: number;
}

export function computePeriodRollups(sessions: TrackingSession[], nowMs = Date.now()): {
  thisWeek: PeriodRollup;
  thisMonth: PeriodRollup;
  thisYear: PeriodRollup;
  weeklyStreak: number;
} {
  const weekStart = startOfWeekMs(nowMs);
  const nowDate = new Date(nowMs);
  const monthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();
  const yearStart = new Date(nowDate.getFullYear(), 0, 1).getTime();

  const empty = (): PeriodRollup => ({distanceM: 0, durationSec: 0, elevationGainM: 0, count: 0});
  const thisWeek = empty();
  const thisMonth = empty();
  const thisYear = empty();
  const activeWeeks = new Set<number>();

  for (const s of sessions) {
    activeWeeks.add(startOfWeekMs(s.startTime));
    if (s.startTime >= weekStart) {
      thisWeek.distanceM += s.totalDistanceM;
      thisWeek.durationSec += s.totalDurationSec;
      thisWeek.elevationGainM += s.elevationGainM;
      thisWeek.count += 1;
    }
    if (s.startTime >= monthStart) {
      thisMonth.distanceM += s.totalDistanceM;
      thisMonth.durationSec += s.totalDurationSec;
      thisMonth.elevationGainM += s.elevationGainM;
      thisMonth.count += 1;
    }
    if (s.startTime >= yearStart) {
      thisYear.distanceM += s.totalDistanceM;
      thisYear.durationSec += s.totalDurationSec;
      thisYear.elevationGainM += s.elevationGainM;
      thisYear.count += 1;
    }
  }

  let weeklyStreak = 0;
  let cursor = activeWeeks.has(weekStart) ? weekStart : weekStart - 7 * 86_400_000;
  while (activeWeeks.has(cursor)) {
    weeklyStreak += 1;
    cursor -= 7 * 86_400_000;
  }

  return {thisWeek, thisMonth, thisYear, weeklyStreak};
}

export interface CalendarDayCell {
  dateKey: string;
  label: string;
  distanceM: number;
  count: number;
  level: 0 | 1 | 2 | 3;
}

export function compute12WeekGrid(
  sessions: TrackingSession[],
  nowMs = Date.now()
): CalendarDayCell[][] {
  const byDay = new Map<string, {distanceM: number; count: number}>();
  const keyOf = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };
  for (const s of sessions) {
    const k = keyOf(s.startTime);
    const prev = byDay.get(k) ?? {distanceM: 0, count: 0};
    prev.distanceM += s.totalDistanceM;
    prev.count += 1;
    byDay.set(k, prev);
  }

  const currentWeekStart = startOfWeekMs(nowMs);
  const firstWeekStart = currentWeekStart - 11 * 7 * 86_400_000;
  const weeks: CalendarDayCell[][] = [];

  for (let w = 0; w < 12; w++) {
    const col: CalendarDayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const ts = firstWeekStart + (w * 7 + d) * 86_400_000;
      const dateObj = new Date(ts);
      const dateKey = keyOf(ts);
      const entry = byDay.get(dateKey) ?? {distanceM: 0, count: 0};
      const level: 0 | 1 | 2 | 3 =
        entry.count === 0
          ? 0
          : entry.distanceM >= 25_000
            ? 3
            : entry.distanceM >= 8_000
              ? 2
              : 1;
      col.push({
        dateKey,
        label: dateObj.toLocaleDateString([], {month: 'short', day: 'numeric'}),
        distanceM: entry.distanceM,
        count: entry.count,
        level,
      });
    }
    weeks.push(col);
  }
  return weeks;
}

// === Privacy Zones (start/end trim for shared exports) ===

export function filterPointsByPrivacyZones(
  points: GpsPointRecord[],
  zones: PrivacyZoneConfig[]
): {points: GpsPointRecord[]; trimmedCount: number} {
  const active = zones.filter((z) => z.enabled && z.radiusM > 0);
  if (active.length === 0 || points.length < 3) {
    return {points, trimmedCount: 0};
  }
  const inside = (p: GpsPointRecord) =>
    active.some((z) => haversineMeters(p.latitude, p.longitude, z.latitude, z.longitude) <= z.radiusM);

  let start = 0;
  while (start < points.length && inside(points[start])) start += 1;
  let end = points.length - 1;
  while (end >= start && inside(points[end])) end -= 1;

  if (start > end) {
    return {points: [], trimmedCount: points.length};
  }
  const trimmed = points.slice(start, end + 1);
  return {points: trimmed, trimmedCount: points.length - trimmed.length};
}

// === TCX (Strava/Garmin compatible) & CSV Exporters ===

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function csvCell(val: string | number | null | undefined): string {
  const str = val == null ? '' : String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildTcxXml(
  session: TrackingSession,
  rawPoints: GpsPointRecord[],
  privacyZones: PrivacyZoneConfig[] = []
): {xml: string; trimmedCount: number} {
  const {points, trimmedCount} = filterPointsByPrivacyZones(rawPoints, privacyZones);
  const meta = getActivityMeta(inferActivityType(session));
  const sportAttr = meta.id === 'run' ? 'Running' : meta.id === 'ride' || meta.id === 'ebike' ? 'Biking' : 'Other';
  const startIso = new Date(points[0]?.timestamp ?? session.startTime).toISOString();
  const cal = estimateCalories(session);

  let cumDist = 0;
  const trackpoints = points
    .map((p, idx) => {
      if (idx > 0) {
        cumDist += haversineMeters(
          points[idx - 1].latitude,
          points[idx - 1].longitude,
          p.latitude,
          p.longitude
        );
      }
      const altXml =
        p.altitude != null && Number.isFinite(p.altitude)
          ? `<AltitudeMeters>${p.altitude.toFixed(1)}</AltitudeMeters>`
          : '';
      const hrXml =
        p.heartRateBpm != null && p.heartRateBpm > 30
          ? `<HeartRateBpm><Value>${Math.round(p.heartRateBpm)}</Value></HeartRateBpm>`
          : '';
      return `          <Trackpoint>
            <Time>${new Date(p.timestamp).toISOString()}</Time>
            <Position>
              <LatitudeDegrees>${p.latitude.toFixed(6)}</LatitudeDegrees>
              <LongitudeDegrees>${p.longitude.toFixed(6)}</LongitudeDegrees>
            </Position>
            ${altXml}
            <DistanceMeters>${cumDist.toFixed(1)}</DistanceMeters>
            ${hrXml}
          </Trackpoint>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="${sportAttr}">
      <Id>${startIso}</Id>
      <Lap StartTime="${startIso}">
        <TotalTimeSeconds>${Math.max(0, Math.round(session.totalDurationSec))}</TotalTimeSeconds>
        <DistanceMeters>${cumDist.toFixed(1)}</DistanceMeters>
        <Calories>${cal}</Calories>
        <Intensity>Active</Intensity>
        <TriggerMethod>Manual</TriggerMethod>
        <Track>
${trackpoints}
        </Track>
      </Lap>
      <Notes>${escapeXml(session.notes || session.title || 'Weekend Pulse Activity')}</Notes>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;
  return {xml, trimmedCount};
}

export function buildSplitsCsv(
  session: TrackingSession,
  splits: SplitRow[],
  unit: SpeedUnit
): string {
  const unitDist = unit === 'mph' ? 'mi' : 'km';
  const unitSpd = unit === 'mph' ? 'mph' : 'km/h';
  const unitElev = unit === 'mph' ? 'ft' : 'm';
  const headers = [
    'Split',
    `Distance (${unitDist})`,
    'Duration (sec)',
    `Speed (${unitSpd})`,
    `Pace (/${unitDist})`,
    `Elev Delta (${unitElev})`,
    'Avg HR (bpm)',
  ];
  const rows = splits.map((r) => {
    const dist = unit === 'mph' ? r.distanceM / 1609.344 : r.distanceM / 1000;
    const spd = unit === 'mph' ? r.speedMps * 2.23694 : r.speedMps * 3.6;
    const elev = unit === 'mph' ? r.elevDeltaM * 3.28084 : r.elevDeltaM;
    return [
      r.isPartial ? `${r.index}*` : r.index,
      dist.toFixed(2),
      Math.round(r.durationSec),
      spd.toFixed(2),
      formatPace(r.secPerUnit, unit).replace(` /${unitDist}`, ''),
      Math.round(elev),
      r.avgHrBpm ?? '',
    ]
      .map(csvCell)
      .join(',');
  });
  return [
    `# ${csvCell(session.title)} (${new Date(session.startTime).toISOString()})`,
    headers.map(csvCell).join(','),
    ...rows,
  ].join('\n');
}

export function buildTripsCsv(sessions: TrackingSession[], unit: SpeedUnit): string {
  const distU = unit === 'mph' ? 'mi' : 'km';
  const spdU = unit === 'mph' ? 'mph' : 'km/h';
  const elevU = unit === 'mph' ? 'ft' : 'm';
  const headers = [
    'Date',
    'Title',
    'Sport',
    `Distance (${distU})`,
    'Duration (sec)',
    `Avg Speed (${spdU})`,
    `Elev Gain (${elevU})`,
    'Avg HR',
    'Est Calories',
    'Effort (1-10)',
  ];
  const rows = sessions.map((s) => {
    const dist = unit === 'mph' ? s.totalDistanceM / 1609.344 : s.totalDistanceM / 1000;
    const spd = unit === 'mph' ? s.averageSpeedMps * 2.23694 : s.averageSpeedMps * 3.6;
    const elev = unit === 'mph' ? s.elevationGainM * 3.28084 : s.elevationGainM;
    return [
      new Date(s.startTime).toISOString(),
      s.title,
      getActivityMeta(inferActivityType(s)).shortLabel,
      dist.toFixed(2),
      Math.round(s.totalDurationSec),
      spd.toFixed(2),
      Math.round(elev),
      s.avgHeartRateBpm ?? '',
      estimateCalories(s),
      s.effortLevel ?? '',
    ]
      .map(csvCell)
      .join(',');
  });
  return [headers.map(csvCell).join(','), ...rows].join('\n');
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], {type: mimeType});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// === LocalStorage Persistence for Gear, Goals & Privacy Zones ===

export const DEFAULT_GOALS: TrainingGoals = {
  weeklyDistanceKm: 40,
  weeklyActivities: 3,
  weeklyHours: 4,
  maxHeartRateBpm: 190,
  riderWeightKg: 72,
  bikeWeightKg: 10,
};

export function loadTrainingGoals(): TrainingGoals {
  if (typeof window === 'undefined') return DEFAULT_GOALS;
  try {
    const raw = window.localStorage.getItem(GOALS_KEY);
    if (!raw) return DEFAULT_GOALS;
    const parsed = JSON.parse(raw) as Partial<TrainingGoals>;
    return {
      weeklyDistanceKm:
        typeof parsed.weeklyDistanceKm === 'number' && parsed.weeklyDistanceKm > 0
          ? parsed.weeklyDistanceKm
          : DEFAULT_GOALS.weeklyDistanceKm,
      weeklyActivities:
        typeof parsed.weeklyActivities === 'number' && parsed.weeklyActivities > 0
          ? Math.round(parsed.weeklyActivities)
          : DEFAULT_GOALS.weeklyActivities,
      weeklyHours:
        typeof parsed.weeklyHours === 'number' && parsed.weeklyHours > 0
          ? parsed.weeklyHours
          : DEFAULT_GOALS.weeklyHours,
      maxHeartRateBpm:
        typeof parsed.maxHeartRateBpm === 'number' &&
        parsed.maxHeartRateBpm >= 120 &&
        parsed.maxHeartRateBpm <= 220
          ? Math.round(parsed.maxHeartRateBpm)
          : DEFAULT_GOALS.maxHeartRateBpm,
      riderWeightKg:
        typeof parsed.riderWeightKg === 'number' &&
        parsed.riderWeightKg >= 30 &&
        parsed.riderWeightKg <= 220
          ? Number(parsed.riderWeightKg.toFixed(1))
          : DEFAULT_GOALS.riderWeightKg,
      bikeWeightKg:
        typeof parsed.bikeWeightKg === 'number' &&
        parsed.bikeWeightKg >= 3 &&
        parsed.bikeWeightKg <= 45
          ? Number(parsed.bikeWeightKg.toFixed(1))
          : DEFAULT_GOALS.bikeWeightKg,
    };
  } catch {
    return DEFAULT_GOALS;
  }
}

export function saveTrainingGoals(goals: TrainingGoals): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GOALS_KEY, JSON.stringify(goals));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadGearList(): GearItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GEAR_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as GearItem[]) : [];
  } catch {
    return [];
  }
}

export function saveGearList(list: GearItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GEAR_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPrivacyZones(): PrivacyZoneConfig[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PRIVACY_ZONES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PrivacyZoneConfig[]) : [];
  } catch {
    return [];
  }
}

export function savePrivacyZones(zones: PrivacyZoneConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PRIVACY_ZONES_KEY, JSON.stringify(zones));
  } catch {
    // Ignore storage quota errors
  }
}

// === Wave 2 Strava-Parity Analytics: Climbs, GAP, Relative Effort, Est. Power & Local Segments ===

export interface DetectedClimb {
  id: string;
  startDistM: number;
  endDistM: number;
  distanceM: number;
  elevGainM: number;
  avgGradePct: number;
  maxGradePct: number;
  durationSec: number;
  vamMph: number; // vertical ascent meters per hour
  category: 'HC' | 'Cat 1' | 'Cat 2' | 'Cat 3' | 'Cat 4' | 'Notable';
  score: number;
  startIdx: number;
  endIdx: number;
}

function classifyClimb(distanceM: number, avgGradePct: number): {
  category: DetectedClimb['category'];
  score: number;
} {
  // Strava-style climb score ~= distance(m) * grade(%)
  const score = Math.round(distanceM * Math.max(0, avgGradePct));
  if (score >= 80000) return {category: 'HC', score};
  if (score >= 64000) return {category: 'Cat 1', score};
  if (score >= 32000) return {category: 'Cat 2', score};
  if (score >= 16000) return {category: 'Cat 3', score};
  if (score >= 8000) return {category: 'Cat 4', score};
  return {category: 'Notable', score};
}

export function detectClimbs(points: GpsPointRecord[]): DetectedClimb[] {
  const withAlt: Array<{pt: GpsPointRecord; distM: number; altM: number; idx: number}> = [];
  let accDist = 0;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) {
      accDist += haversineMeters(
        points[i - 1].latitude,
        points[i - 1].longitude,
        points[i].latitude,
        points[i].longitude
      );
    }
    const alt = points[i].altitude;
    if (alt != null && Number.isFinite(alt)) {
      withAlt.push({pt: points[i], distM: accDist, altM: alt, idx: i});
    }
  }
  if (withAlt.length < 4) return [];

  // Lightly smooth altitude with a 3-point moving window to avoid GPS noise spikes
  const smoothedAlt = withAlt.map((item, i) => {
    const a = withAlt[Math.max(0, i - 1)].altM;
    const b = item.altM;
    const c = withAlt[Math.min(withAlt.length - 1, i + 1)].altM;
    return (a + b + c) / 3;
  });

  const climbs: DetectedClimb[] = [];
  let inClimb = false;
  let startK = 0;
  let lastUpK = 0;
  let descentSinceUpM = 0;
  let peakAlt = smoothedAlt[0];

  const finalizeClimb = (endK: number) => {
    const distM = withAlt[endK].distM - withAlt[startK].distM;
    const gainM = smoothedAlt[endK] - smoothedAlt[startK];
    if (distM < 250 || gainM < 18) return;
    const avgGradePct = (gainM / distM) * 100;
    if (avgGradePct < 2.8) return;

    let maxGradePct = avgGradePct;
    for (let k = startK + 1; k <= endK; k++) {
      const segD = withAlt[k].distM - withAlt[k - 1].distM;
      if (segD < 25) continue;
      const g = ((smoothedAlt[k] - smoothedAlt[k - 1]) / segD) * 100;
      if (g > maxGradePct && g <= 35) maxGradePct = g;
    }

    const durationSec = Math.max(
      1,
      Math.round((withAlt[endK].pt.timestamp - withAlt[startK].pt.timestamp) / 1000)
    );
    const {category, score} = classifyClimb(distM, avgGradePct);
    climbs.push({
      id: `climb-${withAlt[startK].idx}-${withAlt[endK].idx}`,
      startDistM: Math.round(withAlt[startK].distM),
      endDistM: Math.round(withAlt[endK].distM),
      distanceM: Math.round(distM),
      elevGainM: Math.round(gainM),
      avgGradePct: Number(avgGradePct.toFixed(1)),
      maxGradePct: Number(maxGradePct.toFixed(1)),
      durationSec,
      vamMph: Math.round((gainM / Math.max(1, durationSec)) * 3600),
      category,
      score,
      startIdx: withAlt[startK].idx,
      endIdx: withAlt[endK].idx,
    });
  };

  for (let k = 1; k < withAlt.length; k++) {
    const dd = withAlt[k].distM - withAlt[k - 1].distM;
    if (dd < 5) continue;
    const grade = ((smoothedAlt[k] - smoothedAlt[k - 1]) / dd) * 100;

    if (!inClimb) {
      if (grade >= 2.2) {
        inClimb = true;
        startK = k - 1;
        lastUpK = k;
        peakAlt = smoothedAlt[k];
        descentSinceUpM = 0;
      }
    } else {
      if (smoothedAlt[k] >= peakAlt) {
        peakAlt = smoothedAlt[k];
        lastUpK = k;
        descentSinceUpM = 0;
      } else {
        descentSinceUpM += smoothedAlt[k - 1] - smoothedAlt[k];
        const distSinceUp = withAlt[k].distM - withAlt[lastUpK].distM;
        if (descentSinceUpM > 14 || distSinceUp > 200) {
          finalizeClimb(lastUpK);
          inClimb = false;
        }
      }
    }
  }
  if (inClimb) {
    finalizeClimb(lastUpK);
  }
  return climbs.sort((a, b) => b.score - a.score);
}

/**
 * Minetti-inspired metabolic cost ratio converting graded running/hiking speed
 * into flat-ground Grade-Adjusted Pace (GAP) equivalent speed in m/s.
 */
function minettiCostRatio(gradeFrac: number): number {
  const i = Math.max(-0.3, Math.min(0.3, gradeFrac));
  // C(i) = 155.4 i^5 - 30.4 i^4 - 43.3 i^3 + 46.3 i^2 + 19.5 i + 3.6
  const cost =
    155.4 * i ** 5 -
    30.4 * i ** 4 -
    43.3 * i ** 3 +
    46.3 * i ** 2 +
    19.5 * i +
    3.6;
  const flatCost = 3.6;
  return Math.max(0.65, Math.min(3.5, cost / flatCost));
}

export function computeGradeAdjustedSpeedMps(
  points: GpsPointRecord[],
  fallbackAvgMps: number
): number | null {
  if (points.length < 4) return null;
  let weightedSpeedSum = 0;
  let totalMovingSec = 0;
  let hasElev = false;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = (curr.timestamp - prev.timestamp) / 1000;
    if (dt <= 0 || dt > 120) continue;
    const d = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    if (d < 1) continue;
    const spd = d / dt;
    if (spd < 0.45 || spd > 12) continue;

    let ratio = 1;
    if (prev.altitude != null && curr.altitude != null && d >= 10) {
      hasElev = true;
      ratio = minettiCostRatio((curr.altitude - prev.altitude) / d);
    }
    weightedSpeedSum += spd * ratio * dt;
    totalMovingSec += dt;
  }

  if (!hasElev || totalMovingSec < 20) return null;
  const gapSpeed = weightedSpeedSum / totalMovingSec;
  if (!Number.isFinite(gapSpeed) || gapSpeed <= 0.2) return fallbackAvgMps || null;
  return Number(gapSpeed.toFixed(2));
}

/**
 * Strava-style Relative Effort score (TRIMP-inspired).
 * Uses HR zones Z1–Z5 when HR data exists; falls back to speed-zone / RPE estimate.
 */
export function computeRelativeEffort(
  session: TrackingSession,
  points: GpsPointRecord[] = [],
  maxHrBpm = 190
): {score: number; source: 'hr' | 'rpe' | 'speed'} {
  const hrZones = points.length >= 2 ? computeHeartRateZones(points, maxHrBpm) : null;
  const weights = [0.6, 1.3, 2.2, 3.6, 5.2];
  if (hrZones) {
    const raw = hrZones.reduce((acc, z, i) => acc + (z.seconds / 60) * weights[i], 0);
    return {score: Math.max(1, Math.round(raw)), source: 'hr'};
  }

  const mins = Math.max(1, (session.movingDurationSec ?? session.totalDurationSec) / 60);
  if (session.effortLevel && session.effortLevel >= 1 && session.effortLevel <= 10) {
    const factor = 0.5 + session.effortLevel * 0.35;
    return {score: Math.max(1, Math.round(mins * factor * 0.55)), source: 'rpe'};
  }

  const speedZones =
    points.length >= 3 ? computeSpeedZones(points, session.maximumSpeedMps) : null;
  if (speedZones) {
    const raw = speedZones.reduce((acc, z, i) => acc + (z.seconds / 60) * weights[i] * 0.5, 0);
    return {score: Math.max(1, Math.round(raw)), source: 'speed'};
  }

  // Lightweight rollup fallback when points aren't loaded (e.g., trip list / 12-week trend)
  const meta = getActivityMeta(inferActivityType(session));
  const elevBoost = Math.min(40, Math.max(0, session.elevationGainM) * 0.04);
  const intensity = Math.max(0.6, Math.min(2.6, meta.metBase / 6.5));
  return {score: Math.max(1, Math.round(mins * intensity * 0.75 + elevBoost)), source: 'speed'};
}

export interface WeeklyEffortBucket {
  label: string;
  weekStartMs: number;
  effort: number;
  distanceM: number;
  count: number;
}

export function compute12WeekEffortTrend(
  sessions: TrackingSession[],
  maxHrBpm = 190,
  nowMs = Date.now()
): WeeklyEffortBucket[] {
  const currentWeekStart = startOfWeekMs(nowMs);
  const buckets: WeeklyEffortBucket[] = [];
  for (let w = 11; w >= 0; w--) {
    const ws = currentWeekStart - w * 7 * 86_400_000;
    const d = new Date(ws);
    buckets.push({
      label: d.toLocaleDateString([], {month: 'short', day: 'numeric'}),
      weekStartMs: ws,
      effort: 0,
      distanceM: 0,
      count: 0,
    });
  }
  const byWeek = new Map(buckets.map((b) => [b.weekStartMs, b]));
  for (const s of sessions) {
    const ws = startOfWeekMs(s.startTime);
    const b = byWeek.get(ws);
    if (!b) continue;
    b.effort += computeRelativeEffort(s, [], maxHrBpm).score;
    b.distanceM += s.totalDistanceM;
    b.count += 1;
  }
  return buckets;
}

/**
 * Physics-based cycling power estimate (gravity + rolling resistance + aerodynamic drag).
 * Returns average watts (moving segments) and estimated peak 30s-ish power.
 */
export function estimateCyclingPowerWatts(
  points: GpsPointRecord[],
  session: TrackingSession,
  totalMassKg = 82
): {avgWatts: number; maxWatts: number} | null {
  const type = inferActivityType(session);
  if (type !== 'ride' && type !== 'ebike') return null;

  const g = 9.80665;
  const crr = 0.005;
  const rho = 1.225;
  const cda = 0.35;

  if (points.length < 3) {
    const v = Math.max(0, session.averageSpeedMps);
    if (v < 1) return null;
    const aero = 0.5 * rho * cda * v ** 3;
    const roll = totalMassKg * g * crr * v;
    const avg = Math.round(aero + roll);
    return {avgWatts: avg, maxWatts: Math.round(avg * 1.45)};
  }

  let powerSum = 0;
  let totalSec = 0;
  let maxWatts = 0;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = (curr.timestamp - prev.timestamp) / 1000;
    if (dt <= 0 || dt > 60) continue;
    const d = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    const v = d / dt;
    if (v < 0.8 || v > 28) continue;

    let grade = 0;
    if (prev.altitude != null && curr.altitude != null && d >= 10) {
      grade = Math.max(-0.2, Math.min(0.25, (curr.altitude - prev.altitude) / d));
    }
    const fGravity = totalMassKg * g * grade;
    const fRoll = totalMassKg * g * crr;
    const fAero = 0.5 * rho * cda * v * v;
    const p = Math.max(0, Math.min(1200, (fGravity + fRoll + fAero) * v));
    powerSum += p * dt;
    totalSec += dt;
    if (p > maxWatts) maxWatts = p;
  }

  if (totalSec < 15) return null;
  // Slightly damp e-bike motor contribution label
  const scale = type === 'ebike' ? 0.55 : 1;
  return {
    avgWatts: Math.round((powerSum / totalSec) * scale),
    maxWatts: Math.round(maxWatts * scale),
  };
}

// === Local Personal Segments (Private Cross-Trip Leaderboards) ===

const SEGMENTS_KEY = 'weekend_pulse_segments_v1';

export function loadLocalSegments(): LocalSegment[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SEGMENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalSegment[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalSegments(segments: LocalSegment[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SEGMENTS_KEY, JSON.stringify(segments));
  } catch {
    // Ignore storage quota errors
  }
}

export function createLocalSegmentFromPoints(params: {
  name: string;
  session: TrackingSession;
  points: GpsPointRecord[];
  startIdx: number;
  endIdx: number;
  radiusM?: number;
}): LocalSegment | null {
  const {points, session, name} = params;
  const startIdx = Math.max(0, Math.min(points.length - 2, params.startIdx));
  const endIdx = Math.max(startIdx + 1, Math.min(points.length - 1, params.endIdx));
  if (points.length < 2 || startIdx >= endIdx) return null;

  let distM = 0;
  let gainM = 0;
  for (let i = startIdx + 1; i <= endIdx; i++) {
    distM += haversineMeters(
      points[i - 1].latitude,
      points[i - 1].longitude,
      points[i].latitude,
      points[i].longitude
    );
    const a0 = points[i - 1].altitude;
    const a1 = points[i].altitude;
    if (a0 != null && a1 != null && a1 > a0) {
      gainM += a1 - a0;
    }
  }
  if (distM < 100) return null;

  return {
    id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim().slice(0, 60) || 'Personal Segment',
    createdAt: Date.now(),
    sourceSessionId: session.id,
    activityType: inferActivityType(session),
    startLat: points[startIdx].latitude,
    startLng: points[startIdx].longitude,
    endLat: points[endIdx].latitude,
    endLng: points[endIdx].longitude,
    distanceM: Math.round(distM),
    elevationGainM: Math.round(gainM),
    radiusM: params.radiusM ?? 85,
  };
}

export interface SegmentEffort {
  segmentId: string;
  sessionId: string;
  sessionTitle: string;
  startTime: number;
  durationSec: number;
  distanceM: number;
  avgSpeedMps: number;
  avgHrBpm: number | null;
  rank: number;
  deltaFromPrSec: number;
  isPr: boolean;
}

export function matchSegmentInPoints(
  segment: LocalSegment,
  session: TrackingSession,
  points: GpsPointRecord[]
): Omit<SegmentEffort, 'rank' | 'deltaFromPrSec' | 'isPr'> | null {
  if (points.length < 2) return null;
  const r = Math.max(40, Math.min(250, segment.radiusM || 85));

  // Precompute cumulative distance for fast corridor length checks
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(
      cum[i - 1] +
        haversineMeters(
          points[i - 1].latitude,
          points[i - 1].longitude,
          points[i].latitude,
          points[i].longitude
        )
    );
  }

  let bestStartIdx = -1;
  let bestStartDist = Infinity;
  let bestEffort: {startIdx: number; endIdx: number; durationSec: number; distM: number} | null =
    null;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const dStart = haversineMeters(p.latitude, p.longitude, segment.startLat, segment.startLng);
    if (dStart <= r) {
      if (dStart < bestStartDist) {
        bestStartDist = dStart;
        bestStartIdx = i;
      }
    } else if (bestStartIdx !== -1 && dStart > r * 1.8) {
      // Leaving start circle; now look ahead for closest point inside finish circle
      const dEndCheck = haversineMeters(p.latitude, p.longitude, segment.endLat, segment.endLng);
      if (dEndCheck <= r) {
        const distCovered = cum[i] - cum[bestStartIdx];
        if (
          distCovered >= segment.distanceM * 0.65 &&
          distCovered <= segment.distanceM * 1.5
        ) {
          const durationSec = Math.max(
            1,
            Math.round((points[i].timestamp - points[bestStartIdx].timestamp) / 1000)
          );
          if (!bestEffort || durationSec < bestEffort.durationSec) {
            bestEffort = {
              startIdx: bestStartIdx,
              endIdx: i,
              durationSec,
              distM: distCovered,
            };
          }
          bestStartIdx = -1;
          bestStartDist = Infinity;
        }
      }
    }

    // Handle loop/short segments where finish is reached directly from inside start scan
    if (bestStartIdx !== -1 && i > bestStartIdx) {
      const dEnd = haversineMeters(p.latitude, p.longitude, segment.endLat, segment.endLng);
      if (dEnd <= r) {
        const distCovered = cum[i] - cum[bestStartIdx];
        if (
          distCovered >= segment.distanceM * 0.65 &&
          distCovered <= segment.distanceM * 1.5
        ) {
          const durationSec = Math.max(
            1,
            Math.round((points[i].timestamp - points[bestStartIdx].timestamp) / 1000)
          );
          if (!bestEffort || durationSec < bestEffort.durationSec) {
            bestEffort = {
              startIdx: bestStartIdx,
              endIdx: i,
              durationSec,
              distM: distCovered,
            };
          }
          bestStartIdx = -1;
          bestStartDist = Infinity;
        }
      }
    }
  }

  if (!bestEffort) return null;
  let hrSum = 0;
  let hrCount = 0;
  for (let i = bestEffort.startIdx; i <= bestEffort.endIdx; i++) {
    const hr = points[i].heartRateBpm;
    if (hr && hr > 30) {
      hrSum += hr;
      hrCount += 1;
    }
  }
  return {
    segmentId: segment.id,
    sessionId: session.id,
    sessionTitle: session.title,
    startTime: session.startTime,
    durationSec: bestEffort.durationSec,
    distanceM: Math.round(bestEffort.distM),
    avgSpeedMps: Number((bestEffort.distM / bestEffort.durationSec).toFixed(2)),
    avgHrBpm: hrCount > 0 ? Math.round(hrSum / hrCount) : null,
  };
}

export function rankSegmentEfforts(
  rawEfforts: Array<Omit<SegmentEffort, 'rank' | 'deltaFromPrSec' | 'isPr'>>
): SegmentEffort[] {
  if (rawEfforts.length === 0) return [];
  const sorted = [...rawEfforts].sort((a, b) => a.durationSec - b.durationSec);
  const prSec = sorted[0].durationSec;
  return sorted.map((e, idx) => ({
    ...e,
    rank: idx + 1,
    deltaFromPrSec: e.durationSec - prSec,
    isPr: idx === 0,
  }));
}

// === Wave 3 Strava-Parity Analytics: Power Curve + Est. FTP, Fitness/Fatigue/Form (CTL/ATL/TSB) & Matched Trips ===

export interface PowerCurvePoint {
  label: string;
  seconds: number;
  watts: number;
}

export function computePowerCurve(
  points: GpsPointRecord[],
  session: TrackingSession,
  totalMassKg = 82
): {curve: PowerCurvePoint[]; estFtpWatts: number | null} | null {
  const type = inferActivityType(session);
  if ((type !== 'ride' && type !== 'ebike') || points.length < 4) return null;

  const g = 9.80665;
  const crr = 0.005;
  const rho = 1.225;
  const cda = 0.35;
  const scale = type === 'ebike' ? 0.55 : 1;

  // Build piecewise (tSec, watts, dt) samples
  const samples: Array<{tSec: number; dt: number; watts: number}> = [];
  const t0 = points[0].timestamp;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = (curr.timestamp - prev.timestamp) / 1000;
    if (dt <= 0 || dt > 60) continue;
    const d = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
    const v = d / dt;
    if (v > 28) continue;
    let grade = 0;
    if (prev.altitude != null && curr.altitude != null && d >= 10) {
      grade = Math.max(-0.2, Math.min(0.25, (curr.altitude - prev.altitude) / d));
    }
    const fTotal =
      v < 0.8 ? 0 : totalMassKg * g * grade + totalMassKg * g * crr + 0.5 * rho * cda * v * v;
    const watts = Math.max(0, Math.min(1400, fTotal * v)) * scale;
    samples.push({tSec: (curr.timestamp - t0) / 1000, dt, watts});
  }
  if (samples.length < 3) return null;

  const targets: Array<{label: string; seconds: number}> = [
    {label: '5s', seconds: 5},
    {label: '30s', seconds: 30},
    {label: '1m', seconds: 60},
    {label: '5m', seconds: 300},
    {label: '20m', seconds: 1200},
  ];
  const curve: PowerCurvePoint[] = [];

  for (const target of targets) {
    let bestAvg = 0;
    let left = 0;
    let winDt = 0;
    let winEnergy = 0;
    for (let right = 0; right < samples.length; right++) {
      winDt += samples[right].dt;
      winEnergy += samples[right].watts * samples[right].dt;
      while (left < right && winDt - samples[left].dt >= target.seconds) {
        winDt -= samples[left].dt;
        winEnergy -= samples[left].watts * samples[left].dt;
        left += 1;
      }
      if (winDt >= target.seconds * 0.9) {
        const avg = winEnergy / winDt;
        if (avg > bestAvg) bestAvg = avg;
      }
    }
    if (bestAvg >= 10) {
      curve.push({label: target.label, seconds: target.seconds, watts: Math.round(bestAvg)});
    }
  }

  if (curve.length === 0) return null;
  const best20 = curve.find((c) => c.seconds === 1200);
  const best5 = curve.find((c) => c.seconds === 300);
  const estFtpWatts = best20
    ? Math.round(best20.watts * 0.95)
    : best5
      ? Math.round(best5.watts * 0.85)
      : null;

  return {curve, estFtpWatts};
}

export interface FitnessDayPoint {
  dateKey: string;
  label: string;
  dailyEffort: number;
  ctl: number; // 42-day Fitness EWMA
  atl: number; // 7-day Fatigue EWMA
  tsb: number; // Form = CTL - ATL
}

export function computeFitnessFreshness(
  sessions: TrackingSession[],
  maxHrBpm = 190,
  days = 84,
  nowMs = Date.now()
): {
  series: FitnessDayPoint[];
  current: FitnessDayPoint;
  statusLabel: 'Fresh / Race Ready' | 'Optimal' | 'Productive' | 'Overreaching';
} {
  const keyOf = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };
  const dailyMap = new Map<string, number>();
  for (const s of sessions) {
    const k = keyOf(s.startTime);
    dailyMap.set(k, (dailyMap.get(k) ?? 0) + computeRelativeEffort(s, [], maxHrBpm).score);
  }

  const endDay = new Date(nowMs);
  endDay.setHours(0, 0, 0, 0);
  const startMs = endDay.getTime() - (days - 1) * 86_400_000;

  let ctl = 0;
  let atl = 0;
  const kCtl = 1 / 42;
  const kAtl = 1 / 7;
  const series: FitnessDayPoint[] = [];

  for (let i = 0; i < days; i++) {
    const ts = startMs + i * 86_400_000;
    const dateKey = keyOf(ts);
    const load = dailyMap.get(dateKey) ?? 0;
    ctl = ctl + (load - ctl) * kCtl;
    atl = atl + (load - atl) * kAtl;
    const tsb = ctl - atl;
    series.push({
      dateKey,
      label: new Date(ts).toLocaleDateString([], {month: 'short', day: 'numeric'}),
      dailyEffort: Math.round(load),
      ctl: Number(ctl.toFixed(1)),
      atl: Number(atl.toFixed(1)),
      tsb: Number(tsb.toFixed(1)),
    });
  }

  const current = series[series.length - 1] ?? {
    dateKey: keyOf(nowMs),
    label: 'Today',
    dailyEffort: 0,
    ctl: 0,
    atl: 0,
    tsb: 0,
  };
  const statusLabel: 'Fresh / Race Ready' | 'Optimal' | 'Productive' | 'Overreaching' =
    current.tsb >= 10
      ? 'Fresh / Race Ready'
      : current.tsb >= -10
        ? 'Optimal'
        : current.tsb >= -25
          ? 'Productive'
          : 'Overreaching';

  return {series, current, statusLabel};
}

export interface MatchedTripEntry {
  session: TrackingSession;
  rank: number;
  deltaFromPrSec: number;
  isPr: boolean;
}

export function findMatchedTrips(
  target: TrackingSession,
  allSessions: TrackingSession[]
): MatchedTripEntry[] {
  if (!target.startCoordinates || target.totalDistanceM < 300) return [];
  const tType = inferActivityType(target);
  const matches = allSessions.filter((s) => {
    if (!s.startCoordinates || s.totalDistanceM < 300) return false;
    if (inferActivityType(s) !== tType) return false;
    const startGapM = haversineMeters(
      target.startCoordinates!.latitude,
      target.startCoordinates!.longitude,
      s.startCoordinates.latitude,
      s.startCoordinates.longitude
    );
    if (startGapM > 450) return false;
    const distRatio = s.totalDistanceM / target.totalDistanceM;
    return distRatio >= 0.78 && distRatio <= 1.28;
  });

  if (matches.length < 2) return [];
  const sorted = [...matches].sort((a, b) => a.totalDurationSec - b.totalDurationSec);
  const bestSec = sorted[0].totalDurationSec;
  return sorted.map((session, idx) => ({
    session,
    rank: idx + 1,
    deltaFromPrSec: session.totalDurationSec - bestSec,
    isPr: idx === 0,
  }));
}

// === Wave 4 Strava-Parity Analytics: Real Power NP/IF/TSS, Manual Laps, Active Course + Ghost Pacer, Streaks & All-Time PR Matrix ===

export function computeRealPowerMetrics(
  points: GpsPointRecord[],
  session: TrackingSession,
  estFtpWatts: number | null
): {
  avgWatts: number;
  maxWatts: number;
  normalizedPowerWatts: number;
  intensityFactor: number | null;
  tss: number | null;
  avgCadenceRpm: number | null;
} | null {
  const powerPts = points.filter((p) => p.powerWatts != null && p.powerWatts >= 0);
  if (powerPts.length < 5 && !session.avgPowerWatts) return null;

  let avgWatts = session.avgPowerWatts ?? 0;
  let maxWatts = session.maxPowerWatts ?? 0;
  let normalizedPowerWatts = session.normalizedPowerWatts ?? 0;

  if (powerPts.length >= 5) {
    let sum = 0;
    let mx = 0;
    for (const p of powerPts) {
      const w = p.powerWatts ?? 0;
      sum += w;
      if (w > mx) mx = w;
    }
    if (!avgWatts) avgWatts = Math.round(sum / powerPts.length);
    if (!maxWatts) maxWatts = Math.round(mx);

    if (!normalizedPowerWatts) {
      let winSum = 0;
      let winStart = 0;
      let pow4Sum = 0;
      let pow4Count = 0;
      for (let i = 0; i < powerPts.length; i++) {
        winSum += powerPts[i].powerWatts ?? 0;
        while (
          winStart < i &&
          (powerPts[i].timestamp - powerPts[winStart].timestamp) / 1000 > 30
        ) {
          winSum -= powerPts[winStart].powerWatts ?? 0;
          winStart += 1;
        }
        const winAvg = winSum / (i - winStart + 1);
        pow4Sum += winAvg ** 4;
        pow4Count += 1;
      }
      normalizedPowerWatts =
        pow4Count > 0 ? Math.round((pow4Sum / pow4Count) ** 0.25) : avgWatts;
    }
  } else if (!normalizedPowerWatts) {
    normalizedPowerWatts = avgWatts;
  }

  let avgCadenceRpm: number | null = session.avgCadenceRpm ?? null;
  if (avgCadenceRpm == null) {
    const cadPts = points.filter((p) => p.cadenceRpm != null && (p.cadenceRpm ?? 0) > 0);
    if (cadPts.length >= 3) {
      avgCadenceRpm = Math.round(
        cadPts.reduce((acc, p) => acc + (p.cadenceRpm ?? 0), 0) / cadPts.length
      );
    }
  }

  const ftp = estFtpWatts && estFtpWatts > 40 ? estFtpWatts : null;
  const intensityFactor = ftp ? Number((normalizedPowerWatts / ftp).toFixed(2)) : null;
  const durSec = Math.max(1, session.movingDurationSec ?? session.totalDurationSec);
  const tss =
    ftp && intensityFactor != null
      ? Math.round(((durSec * normalizedPowerWatts * intensityFactor) / (ftp * 3600)) * 100)
      : null;

  return {
    avgWatts,
    maxWatts,
    normalizedPowerWatts,
    intensityFactor,
    tss,
    avgCadenceRpm,
  };
}

export function computeRealPowerCurve(
  points: GpsPointRecord[]
): {curve: PowerCurvePoint[]; estFtpWatts: number | null} | null {
  const valid = points.filter((p) => p.powerWatts != null && (p.powerWatts ?? 0) >= 0);
  if (valid.length < 5) return null;

  const targets: Array<{label: string; seconds: number}> = [
    {label: '5s', seconds: 5},
    {label: '30s', seconds: 30},
    {label: '1m', seconds: 60},
    {label: '5m', seconds: 300},
    {label: '20m', seconds: 1200},
  ];
  const curve: PowerCurvePoint[] = [];

  for (const target of targets) {
    let bestAvg = 0;
    let left = 0;
    let winDt = 0;
    let winEnergy = 0;
    for (let right = 1; right < valid.length; right++) {
      const dt = (valid[right].timestamp - valid[right - 1].timestamp) / 1000;
      if (dt <= 0 || dt > 60) continue;
      winDt += dt;
      winEnergy += (valid[right].powerWatts ?? 0) * dt;
      while (left < right - 1) {
        const ldt = (valid[left + 1].timestamp - valid[left].timestamp) / 1000;
        if (ldt <= 0 || ldt > 60 || winDt - ldt >= target.seconds) {
          if (ldt > 0 && ldt <= 60) {
            winDt -= ldt;
            winEnergy -= (valid[left + 1].powerWatts ?? 0) * ldt;
          }
          left += 1;
        } else {
          break;
        }
      }
      if (winDt >= target.seconds * 0.9) {
        const avg = winEnergy / winDt;
        if (avg > bestAvg) bestAvg = avg;
      }
    }
    if (bestAvg >= 10) {
      curve.push({label: target.label, seconds: target.seconds, watts: Math.round(bestAvg)});
    }
  }

  if (curve.length === 0) return null;
  const best20 = curve.find((c) => c.seconds === 1200);
  const best5 = curve.find((c) => c.seconds === 300);
  const estFtpWatts = best20
    ? Math.round(best20.watts * 0.95)
    : best5
      ? Math.round(best5.watts * 0.85)
      : null;
  return {curve, estFtpWatts};
}

export interface ManualLapRow {
  index: number;
  label: string;
  distanceM: number;
  durationSec: number;
  speedMps: number;
  secPerUnit: number;
  elevDeltaM: number;
  avgHrBpm: number | null;
  avgPowerWatts: number | null;
}

export function computeManualLaps(
  points: GpsPointRecord[],
  lapMarkers: Array<{timestamp: number; label?: string}> | undefined,
  unit: SpeedUnit
): ManualLapRow[] {
  if (!lapMarkers || lapMarkers.length === 0 || points.length < 2) return [];
  const sortedMarks = [...lapMarkers].sort((a, b) => a.timestamp - b.timestamp);
  const unitMeters = unit === 'mph' ? 1609.344 : 1000;

  const boundaries = [points[0].timestamp, ...sortedMarks.map((m) => m.timestamp)];
  const lastTs = points[points.length - 1].timestamp;
  if (lastTs > boundaries[boundaries.length - 1] + 5000) {
    boundaries.push(lastTs);
  }

  const rows: ManualLapRow[] = [];
  for (let b = 1; b < boundaries.length; b++) {
    const tStart = boundaries[b - 1];
    const tEnd = boundaries[b];
    const segPts = points.filter((p) => p.timestamp >= tStart && p.timestamp <= tEnd);
    if (segPts.length < 2) continue;

    let distM = 0;
    let hrSum = 0;
    let hrCnt = 0;
    let pSum = 0;
    let pCnt = 0;
    for (let i = 1; i < segPts.length; i++) {
      distM += haversineMeters(
        segPts[i - 1].latitude,
        segPts[i - 1].longitude,
        segPts[i].latitude,
        segPts[i].longitude
      );
      if (segPts[i].heartRateBpm && (segPts[i].heartRateBpm ?? 0) > 30) {
        hrSum += segPts[i].heartRateBpm!;
        hrCnt += 1;
      }
      if (segPts[i].powerWatts != null && (segPts[i].powerWatts ?? 0) >= 0) {
        pSum += segPts[i].powerWatts!;
        pCnt += 1;
      }
    }
    const durationSec = Math.max(1, (tEnd - tStart) / 1000);
    const speedMps = distM / durationSec;
    const alt0 = segPts[0].altitude;
    const alt1 = segPts[segPts.length - 1].altitude;
    const elevDeltaM = alt0 != null && alt1 != null ? Number((alt1 - alt0).toFixed(1)) : 0;

    rows.push({
      index: rows.length + 1,
      label: sortedMarks[b - 1]?.label || `Lap ${rows.length + 1}`,
      distanceM: Math.round(distM),
      durationSec,
      speedMps,
      secPerUnit: unitMeters / Math.max(0.1, speedMps),
      elevDeltaM,
      avgHrBpm: hrCnt > 0 ? Math.round(hrSum / hrCnt) : null,
      avgPowerWatts: pCnt > 0 ? Math.round(pSum / pCnt) : null,
    });
  }
  return rows;
}

const ACTIVE_COURSE_KEY = 'weekend_pulse_active_course_v1';

export function buildCourseFromSession(
  session: TrackingSession,
  points: GpsPointRecord[],
  reversed = false
): import('../types/tracking').ActiveCourse | null {
  if (points.length < 2) return null;
  const ordered = reversed ? [...points].reverse() : points;
  const maxSamples = 180;
  const stride = Math.max(1, Math.floor(ordered.length / maxSamples));

  const sampled: import('../types/tracking').CoursePoint[] = [];
  let cumDist = 0;
  const totalTimeSec = Math.max(1, session.totalDurationSec);

  for (let i = 0; i < ordered.length; i++) {
    if (i > 0) {
      cumDist += haversineMeters(
        ordered[i - 1].latitude,
        ordered[i - 1].longitude,
        ordered[i].latitude,
        ordered[i].longitude
      );
    }
    if (i === 0 || i === ordered.length - 1 || i % stride === 0) {
      const elapsedSec = reversed
        ? Math.round((cumDist / Math.max(1, session.totalDistanceM)) * totalTimeSec)
        : Math.max(0, Math.round((ordered[i].timestamp - ordered[0].timestamp) / 1000));
      sampled.push({
        lat: Number(ordered[i].latitude.toFixed(6)),
        lng: Number(ordered[i].longitude.toFixed(6)),
        distM: Math.round(cumDist),
        elapsedSec,
        elevM: ordered[i].altitude != null ? Number(ordered[i].altitude!.toFixed(1)) : null,
      });
    }
  }

  return {
    id: `course-${session.id}${reversed ? '-rev' : ''}`,
    sourceSessionId: session.id,
    name: `${session.title}${reversed ? ' (Reverse)' : ''}`,
    reversed,
    distanceM: Math.round(cumDist),
    durationSec: totalTimeSec,
    elevGainM: Math.round(reversed ? session.elevationLossM : session.elevationGainM),
    points: sampled,
  };
}

export function loadActiveCourse(): import('../types/tracking').ActiveCourse | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_COURSE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as import('../types/tracking').ActiveCourse;
    if (!parsed || !Array.isArray(parsed.points) || parsed.points.length < 2) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveCourse(
  course: import('../types/tracking').ActiveCourse | null
): void {
  if (typeof window === 'undefined') return;
  try {
    if (!course) window.localStorage.removeItem(ACTIVE_COURSE_KEY);
    else window.localStorage.setItem(ACTIVE_COURSE_KEY, JSON.stringify(course));
  } catch {
    // Ignore quota errors
  }
}

export function evaluateGhostPacerProgress(
  course: import('../types/tracking').ActiveCourse,
  currentLat: number,
  currentLng: number,
  currentElapsedSec: number
): {
  offCourseM: number;
  remainingM: number;
  progressPct: number;
  ghostDeltaSec: number;
} {
  let bestIdx = 0;
  let bestDistM = Infinity;
  for (let i = 0; i < course.points.length; i++) {
    const d = haversineMeters(currentLat, currentLng, course.points[i].lat, course.points[i].lng);
    if (d < bestDistM) {
      bestDistM = d;
      bestIdx = i;
    }
  }
  const matched = course.points[bestIdx];
  const remainingM = Math.max(0, course.distanceM - matched.distM);
  const progressPct = Math.min(100, Math.round((matched.distM / Math.max(1, course.distanceM)) * 100));
  const ghostDeltaSec = Math.round(currentElapsedSec - matched.elapsedSec);
  return {
    offCourseM: Math.round(bestDistM),
    remainingM,
    progressPct,
    ghostDeltaSec,
  };
}

export function computeExtendedTrainingStats(sessions: TrackingSession[]): {
  allTimeDistanceM: number;
  allTimeElevM: number;
  allTimeDurationSec: number;
  longestWeeklyStreak: number;
  biggestWeekDistanceM: number;
  biggestWeekLabel: string | null;
} {
  let allTimeDistanceM = 0;
  let allTimeElevM = 0;
  let allTimeDurationSec = 0;
  const weekTotals = new Map<number, number>();

  for (const s of sessions) {
    allTimeDistanceM += s.totalDistanceM;
    allTimeElevM += s.elevationGainM;
    allTimeDurationSec += s.totalDurationSec;
    const ws = startOfWeekMs(s.startTime);
    weekTotals.set(ws, (weekTotals.get(ws) ?? 0) + s.totalDistanceM);
  }

  let biggestWeekDistanceM = 0;
  let biggestWeekStart: number | null = null;
  for (const [ws, dist] of weekTotals.entries()) {
    if (dist > biggestWeekDistanceM) {
      biggestWeekDistanceM = dist;
      biggestWeekStart = ws;
    }
  }

  const sortedWeeks = Array.from(weekTotals.keys()).sort((a, b) => a - b);
  let longestWeeklyStreak = 0;
  let run = 0;
  for (let i = 0; i < sortedWeeks.length; i++) {
    if (i > 0 && sortedWeeks[i] - sortedWeeks[i - 1] <= 8 * 86_400_000) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestWeeklyStreak) longestWeeklyStreak = run;
  }

  return {
    allTimeDistanceM,
    allTimeElevM,
    allTimeDurationSec,
    longestWeeklyStreak,
    biggestWeekDistanceM,
    biggestWeekLabel: biggestWeekStart
      ? new Date(biggestWeekStart).toLocaleDateString([], {month: 'short', day: 'numeric'})
      : null,
  };
}

export interface AllTimeBestEffortEntry {
  category: 'pace' | 'ride';
  label: string;
  distanceM: number;
  durationSec: number;
  speedMps: number;
  sessionId: string;
  sessionTitle: string;
  startTime: number;
}

export function computeBestEffortForDistance(
  points: GpsPointRecord[],
  targetM: number
): number | null {
  if (points.length < 3) return null;
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(
      cum[i - 1] +
        haversineMeters(
          points[i - 1].latitude,
          points[i - 1].longitude,
          points[i].latitude,
          points[i].longitude
        )
    );
  }
  if (cum[cum.length - 1] < targetM) return null;

  let bestSec = Infinity;
  let left = 0;
  for (let right = 1; right < points.length; right++) {
    while (left < right - 1 && cum[right] - cum[left + 1] >= targetM) left += 1;
    const covered = cum[right] - cum[left];
    if (covered >= targetM) {
      const dt = (points[right].timestamp - points[left].timestamp) / 1000;
      if (dt > 0) {
        const scaled = dt * (targetM / covered);
        if (scaled < bestSec) bestSec = scaled;
      }
    }
  }
  return Number.isFinite(bestSec) && bestSec > 0 ? bestSec : null;
}

// === Wave 5 Analytics: Coggan Power Zones (Z1–Z7), 12-Week Sport Breakdown & Course GPX Export ===

const POWER_ZONE_META = [
  {zone: 'Z1', label: 'Active Recovery', colorClass: 'bg-slate-400', maxPct: 0.55},
  {zone: 'Z2', label: 'Endurance', colorClass: 'bg-sky-500', maxPct: 0.75},
  {zone: 'Z3', label: 'Tempo', colorClass: 'bg-emerald-500', maxPct: 0.9},
  {zone: 'Z4', label: 'Threshold', colorClass: 'bg-amber-400', maxPct: 1.05},
  {zone: 'Z5', label: 'VO2 Max', colorClass: 'bg-orange-500', maxPct: 1.2},
  {zone: 'Z6', label: 'Anaerobic', colorClass: 'bg-rose-500', maxPct: 1.5},
  {zone: 'Z7', label: 'Neuromuscular', colorClass: 'bg-fuchsia-600', maxPct: Infinity},
];

export function computePowerZones(
  points: GpsPointRecord[],
  session: TrackingSession,
  ftpWatts: number | null,
  totalMassKg = 82
): {zones: ZoneBucket[]; isMeasured: boolean; ftpUsed: number} | null {
  const realPts = points.filter((p) => p.powerWatts != null && (p.powerWatts ?? 0) >= 0);
  const type = inferActivityType(session);
  const isMeasured = realPts.length >= 5;
  if (!isMeasured && type !== 'ride' && type !== 'ebike') return null;

  const ftpUsed = Math.max(80, Math.round(ftpWatts ?? 200));
  const secs = [0, 0, 0, 0, 0, 0, 0];
  let total = 0;

  if (isMeasured) {
    for (let i = 1; i < realPts.length; i++) {
      const dt = (realPts[i].timestamp - realPts[i - 1].timestamp) / 1000;
      if (dt <= 0 || dt > 60) continue;
      const pct = (realPts[i].powerWatts ?? 0) / ftpUsed;
      const idx = POWER_ZONE_META.findIndex((z) => pct < z.maxPct);
      secs[idx === -1 ? 6 : idx] += dt;
      total += dt;
    }
  } else if (points.length >= 4) {
    const g = 9.80665;
    const crr = 0.005;
    const rho = 1.225;
    const cda = 0.35;
    const scale = type === 'ebike' ? 0.55 : 1;
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const dt = (curr.timestamp - prev.timestamp) / 1000;
      if (dt <= 0 || dt > 60) continue;
      const d = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
      const v = d / dt;
      if (v < 0.8 || v > 28) continue;
      let grade = 0;
      if (prev.altitude != null && curr.altitude != null && d >= 10) {
        grade = Math.max(-0.2, Math.min(0.25, (curr.altitude - prev.altitude) / d));
      }
      const p = Math.max(0, Math.min(1400, (totalMassKg * g * (grade + crr) + 0.5 * rho * cda * v * v) * v)) * scale;
      const pct = p / ftpUsed;
      const idx = POWER_ZONE_META.findIndex((z) => pct < z.maxPct);
      secs[idx === -1 ? 6 : idx] += dt;
      total += dt;
    }
  }

  if (total < 15) return null;
  return {
    isMeasured,
    ftpUsed,
    zones: POWER_ZONE_META.map((m, i) => ({
      zone: m.zone,
      label: m.label,
      colorClass: m.colorClass,
      seconds: Math.round(secs[i]),
      percent: Math.round((secs[i] / total) * 100),
    })),
  };
}

export interface SportVolumeShare {
  activityType: ActivityType;
  label: string;
  distanceM: number;
  count: number;
  pct: number;
  colorClass: string;
}

const SPORT_COLOR_MAP: Record<ActivityType, string> = {
  ride: 'bg-amber-500',
  run: 'bg-emerald-500',
  hike: 'bg-teal-600',
  walk: 'bg-sky-500',
  ebike: 'bg-orange-500',
  ski: 'bg-indigo-500',
  golf: 'bg-lime-600',
  boat: 'bg-cyan-500',
  drive: 'bg-violet-500',
  other: 'bg-slate-400',
};

export function compute12WeekSportBreakdown(
  sessions: TrackingSession[],
  nowMs = Date.now()
): SportVolumeShare[] {
  const cutoff = startOfWeekMs(nowMs) - 11 * 7 * 86_400_000;
  const map = new Map<ActivityType, {distanceM: number; count: number}>();
  let totalDist = 0;

  for (const s of sessions) {
    if (s.startTime < cutoff) continue;
    const t = inferActivityType(s);
    const prev = map.get(t) ?? {distanceM: 0, count: 0};
    prev.distanceM += s.totalDistanceM;
    prev.count += 1;
    map.set(t, prev);
    totalDist += s.totalDistanceM;
  }

  if (totalDist <= 0) return [];
  return Array.from(map.entries())
    .map(([activityType, val]) => ({
      activityType,
      label: getActivityMeta(activityType).shortLabel,
      distanceM: val.distanceM,
      count: val.count,
      pct: Math.max(1, Math.round((val.distanceM / totalDist) * 100)),
      colorClass: SPORT_COLOR_MAP[activityType],
    }))
    .sort((a, b) => b.distanceM - a.distanceM);
}

export function buildCourseGpxXml(
  session: TrackingSession,
  points: GpsPointRecord[],
  reversed = false
): string {
  const ordered = reversed ? [...points].reverse() : points;
  const title = `${session.title}${reversed ? ' (Reverse Course)' : ' (Course)'}`;
  const trkpts = ordered
    .map((p) => {
      const ele = p.altitude != null ? `<ele>${p.altitude.toFixed(1)}</ele>` : '';
      return `      <trkpt lat="${p.latitude.toFixed(6)}" lon="${p.longitude.toFixed(6)}">${ele}</trkpt>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(title)}</name></metadata>
  <trk>
    <name>${escapeXml(title)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
}

// === Wave 6 Analytics: Auto-Laps & Course Turn-Cue GPX Export ===

/**
 * Computes automatic distance laps (e.g., every 1 km, 1 mi, 5 km, or 5 mi)
 * using the same ManualLapRow shape so Laps UI renders both seamlessly.
 */
export function computeAutoLaps(
  points: GpsPointRecord[],
  intervalMeters: number,
  unit: SpeedUnit
): ManualLapRow[] {
  if (points.length < 2 || intervalMeters < 100) return [];
  const unitMeters = unit === 'mph' ? 1609.344 : 1000;
  const rows: ManualLapRow[] = [];

  let lapStartIdx = 0;
  let cumDistM = 0;
  let lapStartDistM = 0;
  let nextBoundaryM = intervalMeters;

  const pushLap = (endIdx: number, lapIndex: number) => {
    const segPts = points.slice(lapStartIdx, endIdx + 1);
    if (segPts.length < 2) return;
    let distM = 0;
    for (let i = 1; i < segPts.length; i++) {
      distM += haversineMeters(
        segPts[i - 1].latitude,
        segPts[i - 1].longitude,
        segPts[i].latitude,
        segPts[i].longitude
      );
    }
    if (distM < 15) return;
    const durationSec = Math.max(
      1,
      Math.round((segPts[segPts.length - 1].timestamp - segPts[0].timestamp) / 1000)
    );
    const speedMps = distM / durationSec;
    const secPerUnit = speedMps > 0.1 ? unitMeters / speedMps : 0;
    const startAlt = segPts[0].altitude;
    const endAlt = segPts[segPts.length - 1].altitude;
    const elevDeltaM =
      startAlt != null && endAlt != null ? Math.round(endAlt - startAlt) : 0;
    const hrPts = segPts.filter((p) => p.heartRateBpm != null && (p.heartRateBpm ?? 0) > 0);
    const avgHrBpm =
      hrPts.length > 0
        ? Math.round(hrPts.reduce((acc, p) => acc + (p.heartRateBpm ?? 0), 0) / hrPts.length)
        : null;
    const pwPts = segPts.filter((p) => p.powerWatts != null && (p.powerWatts ?? 0) >= 0);
    const avgPowerWatts =
      pwPts.length > 0
        ? Math.round(pwPts.reduce((acc, p) => acc + (p.powerWatts ?? 0), 0) / pwPts.length)
        : null;

    rows.push({
      index: lapIndex,
      label: `Auto Lap ${lapIndex}`,
      distanceM: distM,
      durationSec,
      speedMps,
      secPerUnit,
      elevDeltaM,
      avgHrBpm,
      avgPowerWatts,
    });
  };

  for (let i = 1; i < points.length; i++) {
    cumDistM += haversineMeters(
      points[i - 1].latitude,
      points[i - 1].longitude,
      points[i].latitude,
      points[i].longitude
    );
    if (cumDistM >= nextBoundaryM) {
      pushLap(i, rows.length + 1);
      lapStartIdx = i;
      lapStartDistM = cumDistM;
      while (nextBoundaryM <= cumDistM) {
        nextBoundaryM += intervalMeters;
      }
    }
  }

  if (lapStartIdx < points.length - 1 && cumDistM - lapStartDistM >= 50) {
    pushLap(points.length - 1, rows.length + 1);
  }
  return rows;
}

function bearingDeg(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = Math.PI / 180;
  const dLng = (lng2 - lng1) * toRad;
  const y = Math.sin(dLng) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Generates a Garmin/Wahoo-compatible Course GPX file with auto-detected
 * turn-cue waypoints (<wpt>) for significant heading changes (>= 50 deg).
 */
export function buildTurnCueCourseGpxXml(
  session: TrackingSession,
  points: GpsPointRecord[],
  reversed = false
): {xml: string; cueCount: number} {
  const ordered = reversed ? [...points].reverse() : points;
  const title = `${session.title}${reversed ? ' (Reverse Course)' : ' (Course w/ Turn Cues)'}`;
  const cues: Array<{lat: number; lng: number; name: string; type: string; desc: string}> = [];

  if (ordered.length >= 2) {
    cues.push({
      lat: ordered[0].latitude,
      lng: ordered[0].longitude,
      name: 'Start',
      type: 'Generic',
      desc: `Start of ${title}`,
    });

    // Subsample roughly every ~80 m for stable bearing comparison
    const anchors: Array<{pt: GpsPointRecord; distM: number}> = [{pt: ordered[0], distM: 0}];
    let cum = 0;
    for (let i = 1; i < ordered.length; i++) {
      cum += haversineMeters(
        ordered[i - 1].latitude,
        ordered[i - 1].longitude,
        ordered[i].latitude,
        ordered[i].longitude
      );
      const prevAnchor = anchors[anchors.length - 1];
      if (cum - prevAnchor.distM >= 80) {
        anchors.push({pt: ordered[i], distM: cum});
      }
    }

    let lastCueDist = -200;
    for (let i = 1; i < anchors.length - 1; i++) {
      const a = anchors[i - 1];
      const b = anchors[i];
      const c = anchors[i + 1];
      if (b.distM - lastCueDist < 160) continue;

      const b1 = bearingDeg(a.pt.latitude, a.pt.longitude, b.pt.latitude, b.pt.longitude);
      const b2 = bearingDeg(b.pt.latitude, b.pt.longitude, c.pt.latitude, c.pt.longitude);
      let delta = b2 - b1;
      while (delta > 180) delta -= 360;
      while (delta < -180) delta += 360;

      const absDelta = Math.abs(delta);
      if (absDelta >= 50) {
        const isRight = delta > 0;
        const label =
          absDelta >= 135
            ? 'U-Turn'
            : absDelta >= 100
              ? isRight
                ? 'Sharp Right'
                : 'Sharp Left'
              : isRight
                ? 'Turn Right'
                : 'Turn Left';
        cues.push({
          lat: b.pt.latitude,
          lng: b.pt.longitude,
          name: label,
          type: absDelta >= 135 ? 'Danger' : isRight ? 'Right' : 'Left',
          desc: `${label} at ${(b.distM / 1000).toFixed(2)} km`,
        });
        lastCueDist = b.distM;
      }
    }

    const lastPt = ordered[ordered.length - 1];
    cues.push({
      lat: lastPt.latitude,
      lng: lastPt.longitude,
      name: 'Finish',
      type: 'Flag',
      desc: `Finish (${(cum / 1000).toFixed(2)} km)`,
    });
  }

  const wptsXml = cues
    .map(
      (c) => `  <wpt lat="${c.lat.toFixed(6)}" lon="${c.lng.toFixed(6)}">
    <name>${escapeXml(c.name)}</name>
    <desc>${escapeXml(c.desc)}</desc>
    <type>${escapeXml(c.type)}</type>
  </wpt>`
    )
    .join('\n');

  const trkptsXml = ordered
    .map((p) => {
      const ele = p.altitude != null ? `<ele>${p.altitude.toFixed(1)}</ele>` : '';
      return `      <trkpt lat="${p.latitude.toFixed(6)}" lon="${p.longitude.toFixed(6)}">${ele}</trkpt>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(title)}</name></metadata>
${wptsXml}
  <trk>
    <name>${escapeXml(title)}</name>
    <trkseg>
${trkptsXml}
    </trkseg>
  </trk>
</gpx>`;

  return {xml, cueCount: Math.max(0, cues.length - 2)};
}

// === Wave 7: Automatic Session PR & Milestone Detection ===

export interface SessionMilestone {
  id: string;
  label: string;
  detail: string;
  tone: 'amber' | 'emerald' | 'sky';
}

export function computeSessionMilestones(
  session: TrackingSession,
  allSessions: TrackingSession[],
  unit: SpeedUnit
): SessionMilestone[] {
  if (allSessions.length < 2) return [];
  const sport = inferActivityType(session);
  const meta = getActivityMeta(sport);
  const sameSportOthers = allSessions.filter(
    (s) => s.id !== session.id && inferActivityType(s) === sport
  );
  if (sameSportOthers.length === 0) return [];

  const milestones: SessionMilestone[] = [];
  const unitFactor = unit === 'mph' ? 1 / 1609.344 : 1 / 1000;
  const distUnit = unit === 'mph' ? 'mi' : 'km';
  const elevFactor = unit === 'mph' ? 3.28084 : 1;
  const elevUnit = unit === 'mph' ? 'ft' : 'm';

  const prevBestDist = Math.max(...sameSportOthers.map((s) => s.totalDistanceM), 0);
  if (session.totalDistanceM >= 500 && session.totalDistanceM > prevBestDist) {
    milestones.push({
      id: 'longest-dist',
      label: `Longest ${meta.shortLabel}`,
      detail: `${(session.totalDistanceM * unitFactor).toFixed(2)} ${distUnit}`,
      tone: 'amber',
    });
  }

  const prevBestElev = Math.max(...sameSportOthers.map((s) => s.elevationGainM), 0);
  if (session.elevationGainM >= 30 && session.elevationGainM > prevBestElev) {
    milestones.push({
      id: 'biggest-climb',
      label: `Biggest Climb (${meta.shortLabel})`,
      detail: `+${Math.round(session.elevationGainM * elevFactor)} ${elevUnit}`,
      tone: 'emerald',
    });
  }

  const prevBestAvgSpd = Math.max(
    ...sameSportOthers.filter((s) => s.totalDistanceM >= 1000).map((s) => s.averageSpeedMps),
    0
  );
  if (session.totalDistanceM >= 1000 && session.averageSpeedMps > prevBestAvgSpd && prevBestAvgSpd > 0) {
    milestones.push({
      id: 'fastest-avg',
      label: meta.isPaceSport ? `Fastest ${meta.shortLabel} Pace` : `Fastest Avg ${meta.shortLabel}`,
      detail: meta.isPaceSport
        ? formatSpeedAsPace(session.averageSpeedMps, unit)
        : `${(session.averageSpeedMps * (unit === 'mph' ? 2.23694 : 3.6)).toFixed(1)} ${unit === 'mph' ? 'mph' : 'km/h'}`,
      tone: 'sky',
    });
  }

  const prevBestPower = Math.max(...sameSportOthers.map((s) => s.avgPowerWatts ?? 0), 0);
  if (session.avgPowerWatts && session.avgPowerWatts > prevBestPower && prevBestPower > 0) {
    milestones.push({
      id: 'peak-avg-power',
      label: 'Highest Avg Power',
      detail: `${session.avgPowerWatts} W`,
      tone: 'amber',
    });
  }

  const matches = findMatchedTrips(session, allSessions);
  if (matches.length >= 2 && matches[0].session.id === session.id) {
    milestones.push({
      id: 'matched-pr',
      label: 'Matched Route PR',
      detail: `#1 of ${matches.length}`,
      tone: 'amber',
    });
  }

  return milestones;
}

// === Wave 8: Merge Two Activities & Sketched Route Course Builder ===

export function buildMergedSessionAndPoints(
  sessionA: TrackingSession,
  pointsA: GpsPointRecord[],
  sessionB: TrackingSession,
  pointsB: GpsPointRecord[]
): {
  primarySession: TrackingSession;
  secondarySessionId: string;
  mergedPoints: GpsPointRecord[];
} {
  // Always keep the earlier session as primary so chronological order feels natural
  const [first, firstPts, second, secondPts] =
    sessionA.startTime <= sessionB.startTime
      ? [sessionA, pointsA, sessionB, pointsB]
      : [sessionB, pointsB, sessionA, pointsA];

  const primaryId = first.id;

  // Merge GPS points chronologically & dedupe identical timestamps
  const rawCombined = [...firstPts, ...secondPts].sort((a, b) => a.timestamp - b.timestamp);
  const deduped: GpsPointRecord[] = [];
  for (const pt of rawCombined) {
    if (deduped.length > 0 && deduped[deduped.length - 1].timestamp === pt.timestamp) {
      continue;
    }
    deduped.push({
      ...pt,
      trackingId: primaryId,
    });
  }

  let totalDistanceM = 0;
  let elevGainM = 0;
  let elevLossM = 0;
  let maxSpeedMps = Math.max(first.maximumSpeedMps || 0, second.maximumSpeedMps || 0);
  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let pwrSum = 0;
  let pwrCount = 0;
  let maxPwr = 0;
  let cadSum = 0;
  let cadCount = 0;

  if (deduped.length >= 2) {
    for (let i = 0; i < deduped.length; i++) {
      const p = deduped[i];
      if (p.heartRateBpm != null && p.heartRateBpm > 30) {
        hrSum += p.heartRateBpm;
        hrCount += 1;
        if (p.heartRateBpm > maxHr) maxHr = p.heartRateBpm;
      }
      if (p.powerWatts != null && p.powerWatts >= 0) {
        pwrSum += p.powerWatts;
        pwrCount += 1;
        if (p.powerWatts > maxPwr) maxPwr = p.powerWatts;
      }
      if (p.cadenceRpm != null && p.cadenceRpm > 0) {
        cadSum += p.cadenceRpm;
        cadCount += 1;
      }
      if (i > 0) {
        const prev = deduped[i - 1];
        const dt = (p.timestamp - prev.timestamp) / 1000;
        const d = haversineMeters(prev.latitude, prev.longitude, p.latitude, p.longitude);
        // Only count realistic step jumps (ignore huge pause/gap jumps between sessions)
        if (dt > 0 && dt <= 600 && d / dt <= 55) {
          totalDistanceM += d;
          const v = d / dt;
          if (v > maxSpeedMps && v < 40) maxSpeedMps = v;
        }
        if (prev.altitude != null && p.altitude != null) {
          const de = p.altitude - prev.altitude;
          if (Math.abs(de) <= 80 && de >= 1.5) elevGainM += de;
          else if (Math.abs(de) <= 80 && de <= -1.5) elevLossM += Math.abs(de);
        }
      }
    }
  } else {
    totalDistanceM = (first.totalDistanceM || 0) + (second.totalDistanceM || 0);
    elevGainM = (first.elevationGainM || 0) + (second.elevationGainM || 0);
    elevLossM = (first.elevationLossM || 0) + (second.elevationLossM || 0);
  }

  const totalDurationSec = Math.max(
    1,
    Math.round((first.totalDurationSec || 0) + (second.totalDurationSec || 0))
  );
  const movingDurationSec =
    deduped.length >= 2
      ? computeMovingDurationSec(deduped, totalDurationSec)
      : Math.max(
          1,
          Math.round(
            (first.movingDurationSec ?? first.totalDurationSec ?? 0) +
              (second.movingDurationSec ?? second.totalDurationSec ?? 0)
          )
        );
  const averageSpeedMps =
    movingDurationSec > 0 ? totalDistanceM / movingDurationSec : totalDistanceM / totalDurationSec;

  const combinedNotes = [first.notes?.trim(), second.notes?.trim()].filter(Boolean).join('\n\n');
  const combinedLaps = [
    ...(first.lapMarkers ?? []),
    ...(second.lapMarkers ?? []),
  ].sort((a, b) => a.timestamp - b.timestamp);

  const startTime =
    deduped.length > 0 ? Math.min(first.startTime, deduped[0].timestamp) : first.startTime;
  const endTime =
    deduped.length > 0
      ? Math.max(second.endTime ?? second.lastUpdated, deduped[deduped.length - 1].timestamp)
      : Math.max(first.endTime ?? first.lastUpdated, second.endTime ?? second.lastUpdated);

  const caloriesEst =
    first.caloriesEst != null || second.caloriesEst != null
      ? (first.caloriesEst ?? 0) + (second.caloriesEst ?? 0)
      : estimateCalories(
          {
            ...first,
            totalDistanceM,
            totalDurationSec,
            elevationGainM: elevGainM,
          },
          72
        );

  const mergedTitle =
    first.title === second.title ? first.title : `${first.title} + ${second.title}`.slice(0, 90);

  const primarySession: TrackingSession = {
    ...first,
    title: mergedTitle,
    status: 'COMPLETED',
    startTime,
    endTime,
    lastUpdated: Date.now(),
    totalDurationSec,
    movingDurationSec,
    totalDistanceM: Math.round(totalDistanceM),
    averageSpeedMps: Number(averageSpeedMps.toFixed(2)),
    maximumSpeedMps: Number(maxSpeedMps.toFixed(2)),
    elevationGainM: Math.round(elevGainM),
    elevationLossM: Math.round(elevLossM),
    startCoordinates:
      deduped.length > 0
        ? {latitude: deduped[0].latitude, longitude: deduped[0].longitude}
        : first.startCoordinates,
    endCoordinates:
      deduped.length > 0
        ? {
            latitude: deduped[deduped.length - 1].latitude,
            longitude: deduped[deduped.length - 1].longitude,
          }
        : second.endCoordinates ?? first.endCoordinates,
    ...(second.endAddress ? {endAddress: second.endAddress} : {}),
    ...(combinedNotes ? {notes: combinedNotes} : {}),
    ...(combinedLaps.length > 0 ? {lapMarkers: combinedLaps} : {}),
    ...(caloriesEst > 0 ? {caloriesEst: Math.round(caloriesEst)} : {}),
    ...(hrCount > 0
      ? {
          avgHeartRateBpm: Math.round(hrSum / hrCount),
          maxHeartRateBpm: maxHr,
        }
      : first.avgHeartRateBpm != null || second.avgHeartRateBpm != null
        ? {
            avgHeartRateBpm: Math.round(
              ((first.avgHeartRateBpm ?? second.avgHeartRateBpm ?? 0) +
                (second.avgHeartRateBpm ?? first.avgHeartRateBpm ?? 0)) /
                2
            ),
            maxHeartRateBpm: Math.max(first.maxHeartRateBpm ?? 0, second.maxHeartRateBpm ?? 0),
          }
        : {}),
    ...(pwrCount > 0
      ? {
          avgPowerWatts: Math.round(pwrSum / pwrCount),
          maxPowerWatts: maxPwr,
        }
      : {}),
    ...(cadCount > 0 ? {avgCadenceRpm: Math.round(cadSum / cadCount)} : {}),
    schemaVersion: 3,
  };

  return {
    primarySession,
    secondarySessionId: second.id,
    mergedPoints: deduped,
  };
}

export function buildCourseFromWaypoints(
  name: string,
  waypoints: Array<{lat: number; lng: number}>,
  targetSpeedMps = 5.5
): import('../types/tracking').ActiveCourse | null {
  if (waypoints.length < 2) return null;
  let cumDist = 0;
  const speed = Math.max(0.8, targetSpeedMps);
  const points: import('../types/tracking').CoursePoint[] = waypoints.map((wp, idx) => {
    if (idx > 0) {
      cumDist += haversineMeters(
        waypoints[idx - 1].lat,
        waypoints[idx - 1].lng,
        wp.lat,
        wp.lng
      );
    }
    return {
      lat: Number(wp.lat.toFixed(6)),
      lng: Number(wp.lng.toFixed(6)),
      distM: Math.round(cumDist),
      elapsedSec: Math.round(cumDist / speed),
      elevM: null,
    };
  });

  return {
    id: `sketched-${Date.now()}`,
    sourceSessionId: 'sketched',
    name: name.trim().slice(0, 60) || 'Planned Route',
    reversed: false,
    distanceM: Math.round(cumDist),
    durationSec: Math.max(1, Math.round(cumDist / speed)),
    elevGainM: 0,
    points,
  };
}

export function computeWellnessSummary(sessions: TrackingSession[]): {
  count: number;
  avgStressReset: number;
  avgJoyScore: number;
  avgMondayReadiness: number;
  latestBp: {systolic: number; diastolic: number; title: string} | null;
} {
  let count = 0;
  let stressSum = 0;
  let joySum = 0;
  let readySum = 0;
  let latestBp: {systolic: number; diastolic: number; title: string} | null = null;
  for (const s of sessions) {
    if (s.wellness) {
      count += 1;
      stressSum += s.wellness.stressReset;
      joySum += s.wellness.joyScore;
      readySum += s.wellness.mondayReadiness;
    }
    if (!latestBp && s.systolicMmHg && s.diastolicMmHg) {
      latestBp = {systolic: s.systolicMmHg, diastolic: s.diastolicMmHg, title: s.title};
    }
  }
  return {
    count,
    avgStressReset: count > 0 ? Number((stressSum / count).toFixed(1)) : 0,
    avgJoyScore: count > 0 ? Number((joySum / count).toFixed(1)) : 0,
    avgMondayReadiness: count > 0 ? Number((readySum / count).toFixed(1)) : 0,
    latestBp,
  };
}




