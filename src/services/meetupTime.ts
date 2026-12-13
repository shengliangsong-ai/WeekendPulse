import type {CyclingRoute, MeetPoint, NextSaturdayRide} from '../types/cycling';

export function parseTimeToMinutes(timeStr: string): number | null {
  const cleaned = timeStr.trim().toUpperCase();
  const amPmMatch = cleaned.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (amPmMatch) {
    let hours = Number(amPmMatch[1]);
    const mins = Number(amPmMatch[2]);
    const period = amPmMatch[3];
    if (hours < 1 || hours > 12 || mins < 0 || mins > 59) return null;
    if (period === 'AM' && hours === 12) hours = 0;
    if (period === 'PM' && hours !== 12) hours += 12;
    return hours * 60 + mins;
  }
  const h24Match = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (h24Match) {
    const hours = Number(h24Match[1]);
    const mins = Number(h24Match[2]);
    if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
    return hours * 60 + mins;
  }
  return null;
}

export function formatMinutesAsClock(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hours24 = Math.floor(normalized / 60);
  const mins = normalized % 60;
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${String(hours12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${period}`;
}

export function parseMeetupDateTime(
  dateIso: string,
  timeStr: string,
  delayOffsetMin = 0
): Date | null {
  const dateMatch = dateIso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const baseMins = parseTimeToMinutes(timeStr);
  if (!dateMatch || baseMins === null) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]) - 1;
  const day = Number(dateMatch[3]);
  const d = new Date(year, month, day, 0, 0, 0, 0);
  d.setMinutes(baseMins + Math.round(delayOffsetMin));
  return d;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) {
    return `${days}d ${hours}h ${mins}m`;
  }
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export interface MeetPointWindowState {
  status: 'upcoming' | 'open' | 'closed';
  startClock: string;
  endClock: string;
  windowLabel: string;
  countdownText: string;
  remainingSec: number;
  delayOffsetMin: number;
}

export function getMeetPointWindowState(
  dateIso: string,
  mp: MeetPoint,
  nowMs: number
): MeetPointWindowState {
  const delayOffsetMin = Math.round(Number(mp.delayOffsetMin ?? 0) || 0);
  const stopMin = Math.max(5, Math.min(120, Math.round(Number(mp.stopDurationMin ?? 15) || 15)));
  const startBaseMins = parseTimeToMinutes(mp.arrivalTime) ?? 450; // 7:30 AM fallback
  const adjustedStartMins = startBaseMins + delayOffsetMin;
  const adjustedEndMins = adjustedStartMins + stopMin;

  const startClock = formatMinutesAsClock(adjustedStartMins);
  const endClock = formatMinutesAsClock(adjustedEndMins);
  const windowLabel = `${startClock} – ${endClock} (${stopMin}m stop)`;

  const startDate = parseMeetupDateTime(dateIso, mp.arrivalTime, delayOffsetMin);
  if (!startDate) {
    return {
      status: 'upcoming',
      startClock,
      endClock,
      windowLabel,
      countdownText: 'Scheduled stop window',
      remainingSec: 0,
      delayOffsetMin,
    };
  }

  const startMs = startDate.getTime();
  const endMs = startMs + stopMin * 60_000;

  if (nowMs < startMs) {
    return {
      status: 'upcoming',
      startClock,
      endClock,
      windowLabel,
      countdownText: `Opens in ${formatCountdown(startMs - nowMs)}`,
      remainingSec: Math.floor((startMs - nowMs) / 1000),
      delayOffsetMin,
    };
  }

  if (nowMs <= endMs) {
    const remMs = endMs - nowMs;
    return {
      status: 'open',
      startClock,
      endClock,
      windowLabel,
      countdownText: `Window open · ${formatCountdown(remMs)} left`,
      remainingSec: Math.floor(remMs / 1000),
      delayOffsetMin,
    };
  }

  return {
    status: 'closed',
    startClock,
    endClock,
    windowLabel,
    countdownText: `Departed ${formatCountdown(nowMs - endMs)} ago`,
    remainingSec: 0,
    delayOffsetMin,
  };
}

export function buildDefaultMeetPointsForRoute(
  route: CyclingRoute | undefined,
  startTime: string,
  meetupSpot: string
): MeetPoint[] {
  const baseMins = parseTimeToMinutes(startTime) ?? 450;
  const startPoint = route?.path?.[0];
  const points: MeetPoint[] = [
    {
      id: 'mp-1',
      name: meetupSpot || route?.meetupSpot || 'Main Rollout Spot',
      arrivalTime: formatMinutesAsClock(baseMins),
      stopDurationMin: 15,
      lat: startPoint?.lat,
      lng: startPoint?.lng,
      notes: 'Primary meetup & roll call',
    },
  ];

  const waypoints = route?.waypoints ?? [];
  const totalEst = Math.max(45, route?.estimatedDurationMin ?? 120);

  if (waypoints.length >= 2) {
    const midIdx = Math.floor(waypoints.length / 2);
    const midWp = waypoints[midIdx];
    if (midWp && midWp.label !== points[0].name) {
      points.push({
        id: 'mp-2',
        name: midWp.label,
        arrivalTime: formatMinutesAsClock(baseMins + Math.round(totalEst * 0.4)),
        stopDurationMin: 10,
        lat: midWp.lat,
        lng: midWp.lng,
        notes: 'Mid-route regroup & join point',
      });
    }
    const lastWp = waypoints[waypoints.length - 1];
    if (
      lastWp &&
      lastWp.label !== points[0].name &&
      lastWp.label !== points[1]?.name
    ) {
      points.push({
        id: `mp-${points.length + 1}`,
        name: lastWp.label,
        arrivalTime: formatMinutesAsClock(baseMins + Math.round(totalEst * 0.78)),
        stopDurationMin: 15,
        lat: lastWp.lat,
        lng: lastWp.lng,
        notes: 'Coffee / summit regroup & photo stop',
      });
    }
  } else if (route?.path && route.path.length > 4) {
    const midPt = route.path[Math.floor(route.path.length / 2)];
    points.push({
      id: 'mp-2',
      name: `${route.region} Midpoint Regroup`,
      arrivalTime: formatMinutesAsClock(baseMins + Math.round(totalEst * 0.45)),
      stopDurationMin: 10,
      lat: midPt.lat,
      lng: midPt.lng,
      notes: 'Second join & water stop',
    });
  }

  return points;
}

export function resolveMeetPoints(
  nextRide: NextSaturdayRide | undefined,
  route: CyclingRoute | undefined,
  fallbackStartTime = '07:30 AM',
  fallbackMeetupSpot = 'Bay Area Trailhead'
): MeetPoint[] {
  if (nextRide?.meetPoints && nextRide.meetPoints.length > 0) {
    return nextRide.meetPoints;
  }
  return buildDefaultMeetPointsForRoute(
    route,
    nextRide?.startTime || fallbackStartTime,
    nextRide?.meetupSpot || route?.meetupSpot || fallbackMeetupSpot
  );
}
