import type {GpsPointRecord} from '../types/tracking';

export const MAX_VALID_ACCURACY_M = 65;
export const MIN_DISPLACEMENT_M = 4.0;
export const MAX_REALISTIC_SPEED_MPS = 58; // ~130 mph ceiling to reject GPS teleport glitches
export const STATIONARY_SPEED_DEADBAND_MPS = 0.45; // ~1.0 mph
export const ELEVATION_HYSTERESIS_M = 1.8; // filter +/- barometric/GPS altitude jitter

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function computeBearingAndDistance(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): {distanceM: number; bearingDeg: number; compassDir: string} {
  const distanceM = haversineMeters(fromLat, fromLng, toLat, toLng);
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const phi1 = toRad(fromLat);
  const phi2 = toRad(toLat);
  const dLambda = toRad(toLng - fromLng);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const bearingDeg = (toDeg(Math.atan2(y, x)) + 360) % 360;
  const compassDir = COMPASS_POINTS[Math.round(bearingDeg / 45) % 8];
  return {distanceM, bearingDeg, compassDir};
}

export function isValidCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  // Reject Null Island (0, 0) false GPS defaults
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return false;
  return true;
}

export interface GpsAcceptanceResult {
  accepted: boolean;
  reason?: string;
  deltaDistanceM: number;
  computedSpeedMps: number;
  smoothedSpeedMps: number;
}

/**
 * Validates incoming GPS fixes against accuracy thresholds, impossible teleport jumps,
 * and stationary drift deadbands before accepting distance or speed updates.
 */
export function evaluateGpsFix(params: {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  reportedSpeedMps: number | null;
  lastAcceptedPoint: GpsPointRecord | null;
  previousSmoothedSpeedMps: number;
}): GpsAcceptanceResult {
  const {
    latitude,
    longitude,
    accuracy,
    timestamp,
    reportedSpeedMps,
    lastAcceptedPoint,
    previousSmoothedSpeedMps,
  } = params;

  if (!isValidCoordinate(latitude, longitude)) {
    return {
      accepted: false,
      reason: 'invalid-coordinates',
      deltaDistanceM: 0,
      computedSpeedMps: 0,
      smoothedSpeedMps: previousSmoothedSpeedMps,
    };
  }

  const safeAcc = Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 999;
  if (safeAcc > MAX_VALID_ACCURACY_M && lastAcceptedPoint !== null) {
    return {
      accepted: false,
      reason: 'poor-accuracy',
      deltaDistanceM: 0,
      computedSpeedMps: 0,
      smoothedSpeedMps: previousSmoothedSpeedMps,
    };
  }

  if (!lastAcceptedPoint) {
    const initialSpeed =
      reportedSpeedMps != null &&
      Number.isFinite(reportedSpeedMps) &&
      reportedSpeedMps >= STATIONARY_SPEED_DEADBAND_MPS &&
      reportedSpeedMps <= MAX_REALISTIC_SPEED_MPS
        ? reportedSpeedMps
        : 0;
    return {
      accepted: true,
      deltaDistanceM: 0,
      computedSpeedMps: initialSpeed,
      smoothedSpeedMps: initialSpeed,
    };
  }

  const dtSec = Math.max(0.25, (timestamp - lastAcceptedPoint.timestamp) / 1000);
  const distM = haversineMeters(
    lastAcceptedPoint.latitude,
    lastAcceptedPoint.longitude,
    latitude,
    longitude
  );

  const segmentSpeedMps = distM / dtSec;
  if (segmentSpeedMps > MAX_REALISTIC_SPEED_MPS) {
    return {
      accepted: false,
      reason: 'speed-spike-rejected',
      deltaDistanceM: 0,
      computedSpeedMps: 0,
      smoothedSpeedMps: previousSmoothedSpeedMps,
    };
  }

  // Require movement beyond both min displacement and ~45% of combined accuracy radius to stop stationary drift inflation
  const driftFloorM = Math.max(MIN_DISPLACEMENT_M, safeAcc * 0.45);
  const effectiveDeltaM = distM >= driftFloorM ? distM : 0;

  let instantSpeedMps = 0;
  if (
    reportedSpeedMps != null &&
    Number.isFinite(reportedSpeedMps) &&
    reportedSpeedMps >= 0 &&
    reportedSpeedMps <= MAX_REALISTIC_SPEED_MPS
  ) {
    instantSpeedMps =
      reportedSpeedMps >= STATIONARY_SPEED_DEADBAND_MPS ? reportedSpeedMps : 0;
  } else if (effectiveDeltaM > 0) {
    instantSpeedMps =
      segmentSpeedMps >= STATIONARY_SPEED_DEADBAND_MPS ? segmentSpeedMps : 0;
  }

  // Exponential smoothing (alpha = 0.42) reduces wild jitter while keeping UI responsive
  const smoothedSpeedMps =
    instantSpeedMps === 0 && effectiveDeltaM === 0
      ? Number((previousSmoothedSpeedMps * 0.4).toFixed(2))
      : Number((previousSmoothedSpeedMps * 0.58 + instantSpeedMps * 0.42).toFixed(2));

  const cleanSmoothed =
    smoothedSpeedMps < STATIONARY_SPEED_DEADBAND_MPS ? 0 : smoothedSpeedMps;

  // Still accept periodic heartbeat fixes (every 20s) even if stationary so UI knows GPS is live
  const elapsedSinceFixSec = (timestamp - lastAcceptedPoint.timestamp) / 1000;
  const shouldStorePoint = effectiveDeltaM > 0 || elapsedSinceFixSec >= 20;

  return {
    accepted: shouldStorePoint,
    reason: shouldStorePoint ? undefined : 'stationary-drift-filtered',
    deltaDistanceM: effectiveDeltaM,
    computedSpeedMps: instantSpeedMps,
    smoothedSpeedMps: cleanSmoothed,
  };
}

export function computeGainLossMeters(altitudesM: Array<number | null>): {
  gainM: number;
  lossM: number;
} {
  let lastRef: number | null = null;
  let gainM = 0;
  let lossM = 0;

  for (const raw of altitudesM) {
    if (raw === null || !Number.isFinite(raw)) continue;
    if (lastRef === null) {
      lastRef = raw;
      continue;
    }
    const diff = raw - lastRef;
    if (diff >= ELEVATION_HYSTERESIS_M) {
      gainM += diff;
      lastRef = raw;
    } else if (diff <= -ELEVATION_HYSTERESIS_M) {
      lossM += Math.abs(diff);
      lastRef = raw;
    }
  }

  return {
    gainM: Number(gainM.toFixed(1)),
    lossM: Number(lossM.toFixed(1)),
  };
}

export function formatSpeed(mps: number, unit: 'mph' | 'kmh'): string {
  const safe = Number.isFinite(mps) && mps > 0 ? mps : 0;
  const val = unit === 'mph' ? safe * 2.23694 : safe * 3.6;
  return val.toFixed(1);
}

export function speedUnitLabel(unit: 'mph' | 'kmh'): string {
  return unit === 'mph' ? 'mph' : 'km/h';
}

export function formatDistance(meters: number, unit: 'mph' | 'kmh'): string {
  const safe = Number.isFinite(meters) && meters > 0 ? meters : 0;
  const val = unit === 'mph' ? safe / 1609.344 : safe / 1000;
  return val.toFixed(2);
}

export function distanceUnitLabel(unit: 'mph' | 'kmh'): string {
  return unit === 'mph' ? 'mi' : 'km';
}

export function formatElevation(meters: number | null, unit: 'mph' | 'kmh'): string {
  if (meters === null || !Number.isFinite(meters)) {
    return 'Elevation unavailable';
  }
  const val = unit === 'mph' ? meters * 3.28084 : meters;
  return `${Math.round(val).toLocaleString()} ${unit === 'mph' ? 'ft' : 'm'}`;
}

export function formatElapsedClock(totalSec: number): string {
  const clean = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(clean / 3600);
  const mins = Math.floor((clean % 3600) / 60);
  const secs = clean % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
