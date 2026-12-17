import type {
  ActivityType,
  BiometricSample,
  ElevationSample,
  LatLngPoint,
  RideEvent,
} from '../types/cycling';
import {
  buildElevationSamplesFromPoints,
  computeElevationGainFt,
  computeTrackDistanceMi,
  downsamplePath,
  metersToFeet,
  parseGpxText,
} from './geoUtils';

export interface StructuredTripPoint {
  timestamp: string;
  elapsedSec: number;
  lat: number;
  lng: number;
  elevationFt?: number;
  heartRateBpm?: number;
  speedMph?: number;
  systolicMmHg?: number;
  diastolicMmHg?: number;
}

export interface StructuredTripRecording {
  schema: 'weekend-pulse-recording-v1';
  activityType: ActivityType;
  routeId?: string;
  routeName?: string;
  startedAt: string;
  endedAt: string;
  distanceMi: number;
  elevationGainFt: number;
  durationMin: number;
  avgSpeedMph: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  points: StructuredTripPoint[];
  biometricSamples?: BiometricSample[];
}

export interface ParsedStructuredTrip {
  name: string;
  date: string;
  activityType?: ActivityType;
  points: LatLngPoint[];
  elevationProfile: ElevationSample[];
  biometricSamples: BiometricSample[];
  distanceMi: number;
  elevationGainFt: number;
  durationMin: number;
  avgSpeedMph: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  sourceFormat: 'json-recording' | 'json-event' | 'gpx' | 'csv-gps';
}

export function buildStructuredTripRecording(params: {
  activityType: ActivityType;
  routeId?: string;
  routeName?: string;
  points: LatLngPoint[];
  biometricSamples: BiometricSample[];
  elapsedSec: number;
}): StructuredTripRecording {
  const {
    activityType,
    routeId,
    routeName,
    points,
    biometricSamples,
    elapsedSec,
  } = params;

  const firstTs =
    points[0]?.timestamp ??
    (biometricSamples[0]?.timestamp
      ? Date.parse(biometricSamples[0].timestamp)
      : Date.now());
  const safeStartMs = Number.isFinite(firstTs) ? firstTs : Date.now();
  const safeDurationSec = Math.max(
    elapsedSec,
    points.length >= 2 &&
      points[points.length - 1].timestamp &&
      points[0].timestamp
      ? Math.round((points[points.length - 1].timestamp! - points[0].timestamp!) / 1000)
      : 0
  );

  // Merge nearest biometric HR/BP onto each GPS point if the point lacks HR
  const timedBios = biometricSamples
    .map((b) => ({
      ...b,
      ms: Date.parse(b.timestamp),
    }))
    .filter((b) => Number.isFinite(b.ms));

  const structuredPoints: StructuredTripPoint[] = points.map((pt, idx) => {
    const ptMs = pt.timestamp ?? safeStartMs + idx * 3000;
    let hr = pt.heartRateBpm;
    let sys = pt.systolicMmHg;
    let dia = pt.diastolicMmHg;

    if ((hr === undefined || sys === undefined) && timedBios.length > 0) {
      let bestDiff = 20_000; // within 20 seconds
      for (const b of timedBios) {
        const diff = Math.abs(b.ms - ptMs);
        if (diff <= bestDiff) {
          bestDiff = diff;
          if (hr === undefined && b.heartRateBpm !== undefined) {
            hr = b.heartRateBpm;
          }
          if (sys === undefined && b.systolicMmHg !== undefined) {
            sys = b.systolicMmHg;
          }
          if (dia === undefined && b.diastolicMmHg !== undefined) {
            dia = b.diastolicMmHg;
          }
        }
      }
    }

    return {
      timestamp: new Date(ptMs).toISOString(),
      elapsedSec: Math.max(0, Math.round((ptMs - safeStartMs) / 1000)),
      lat: Number(pt.lat.toFixed(6)),
      lng: Number(pt.lng.toFixed(6)),
      ...(pt.elevationM != null
        ? {elevationFt: Math.round(metersToFeet(pt.elevationM))}
        : {}),
      ...(hr !== undefined ? {heartRateBpm: Math.round(hr)} : {}),
      ...(pt.speedMps != null && pt.speedMps >= 0
        ? {speedMph: Number((pt.speedMps * 2.23694).toFixed(1))}
        : {}),
      ...(sys !== undefined ? {systolicMmHg: Math.round(sys)} : {}),
      ...(dia !== undefined ? {diastolicMmHg: Math.round(dia)} : {}),
    };
  });

  const elevationSamples = buildElevationSamplesFromPoints(points);
  const distanceMi = computeTrackDistanceMi(points);
  const elevationGainFt = computeElevationGainFt(elevationSamples);
  const durationMin = Math.max(1, Math.round(safeDurationSec / 60));
  const avgSpeedMph =
    durationMin > 0 && distanceMi > 0
      ? Number(((distanceMi / durationMin) * 60).toFixed(1))
      : 0;

  const hrValues = [
    ...structuredPoints
      .map((p) => p.heartRateBpm)
      .filter((v): v is number => v !== undefined),
    ...biometricSamples
      .map((b) => b.heartRateBpm)
      .filter((v): v is number => v !== undefined),
  ];

  const avgHeartRateBpm =
    hrValues.length > 0
      ? Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length)
      : undefined;
  const maxHeartRateBpm =
    hrValues.length > 0 ? Math.max(...hrValues) : undefined;

  return {
    schema: 'weekend-pulse-recording-v1',
    activityType,
    ...(routeId ? {routeId} : {}),
    ...(routeName ? {routeName} : {}),
    startedAt: new Date(safeStartMs).toISOString(),
    endedAt: new Date(safeStartMs + safeDurationSec * 1000).toISOString(),
    distanceMi,
    elevationGainFt,
    durationMin,
    avgSpeedMph,
    ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
    ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
    points: structuredPoints,
    ...(biometricSamples.length > 0 ? {biometricSamples} : {}),
  };
}

export function downloadStructuredTripRecording(
  recording: StructuredTripRecording,
  baseSlug?: string
) {
  const safeName = (baseSlug || recording.routeName || 'moving-mode-trip')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  const blob = new Blob([JSON.stringify(recording, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName || 'trip'}-recording.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function coerceTimestampMs(raw: unknown, fallbackMs: number): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1_000_000_000_000 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function normalizeLatLngPoint(
  raw: Record<string, unknown>,
  fallbackTs: number
): LatLngPoint | null {
  const lat = Number(raw.lat ?? raw.latitude);
  const lng = Number(raw.lng ?? raw.lon ?? raw.longitude);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }

  let elevationM: number | undefined;
  const rawEleM = Number(raw.elevationM ?? raw.ele ?? raw.altitudeM);
  const rawEleFt = Number(raw.elevationFt ?? raw.elevation_ft ?? raw.altitudeFt);
  if (Number.isFinite(rawEleM)) {
    elevationM = rawEleM;
  } else if (Number.isFinite(rawEleFt)) {
    elevationM = rawEleFt / 3.28084;
  }

  const ts = coerceTimestampMs(
    raw.timestamp ?? raw.time ?? raw.recordedAt ?? raw.date,
    fallbackTs
  );

  const rawHr = Number(
    raw.heartRateBpm ?? raw.heartRate ?? raw.hr ?? raw.bpm ?? raw.pulse
  );
  const heartRateBpm =
    Number.isFinite(rawHr) && rawHr >= 30 && rawHr <= 240
      ? Math.round(rawHr)
      : undefined;

  const rawSpeedMps = Number(raw.speedMps);
  const rawSpeedMph = Number(raw.speedMph ?? raw.speed);
  const speedMps = Number.isFinite(rawSpeedMps)
    ? rawSpeedMps
    : Number.isFinite(rawSpeedMph) && rawSpeedMph >= 0
      ? rawSpeedMph / 2.23694
      : undefined;

  const rawSys = Number(raw.systolicMmHg ?? raw.systolic);
  const rawDia = Number(raw.diastolicMmHg ?? raw.diastolic);

  return {
    lat,
    lng,
    ...(elevationM !== undefined ? {elevationM} : {}),
    ...(ts !== undefined ? {timestamp: ts} : {}),
    ...(speedMps !== undefined ? {speedMps} : {}),
    ...(heartRateBpm !== undefined ? {heartRateBpm} : {}),
    ...(Number.isFinite(rawSys) && rawSys >= 60 && rawSys <= 260
      ? {systolicMmHg: Math.round(rawSys)}
      : {}),
    ...(Number.isFinite(rawDia) && rawDia >= 35 && rawDia <= 160
      ? {diastolicMmHg: Math.round(rawDia)}
      : {}),
  };
}

function buildParsedFromPoints(params: {
  name: string;
  date?: string;
  activityType?: ActivityType;
  allPoints: LatLngPoint[];
  explicitBios?: BiometricSample[];
  durationMinHint?: number;
  sourceFormat: ParsedStructuredTrip['sourceFormat'];
}): ParsedStructuredTrip {
  const points = downsamplePath(params.allPoints, 1200);
  const distanceMi = computeTrackDistanceMi(points);
  const fullElev = buildElevationSamplesFromPoints(points);
  const elevationProfile = downsamplePath(fullElev, 96);
  const elevationGainFt = computeElevationGainFt(elevationProfile);

  const firstTs = points.find((p) => p.timestamp != null)?.timestamp;
  const lastTs = [...points].reverse().find((p) => p.timestamp != null)?.timestamp;
  const durationMin =
    params.durationMinHint && params.durationMinHint > 0
      ? params.durationMinHint
      : firstTs && lastTs && lastTs > firstTs
        ? Math.max(1, Math.round((lastTs - firstTs) / 60000))
        : Math.max(5, Math.round((distanceMi / 14) * 60));

  const avgSpeedMph =
    durationMin > 0 && distanceMi > 0
      ? Number(((distanceMi / durationMin) * 60).toFixed(1))
      : 0;

  let biometricSamples: BiometricSample[] = params.explicitBios
    ? [...params.explicitBios]
    : [];

  if (biometricSamples.length === 0) {
    let runningDist = 0;
    const sampledPoints = downsamplePath(points, 120);
    for (let i = 0; i < sampledPoints.length; i++) {
      const p = sampledPoints[i];
      if (i > 0) runningDist += computeTrackDistanceMi([sampledPoints[i - 1], p]);
      if (
        p.heartRateBpm !== undefined ||
        p.systolicMmHg !== undefined ||
        p.diastolicMmHg !== undefined
      ) {
        biometricSamples.push({
          timestamp: p.timestamp
            ? new Date(p.timestamp).toISOString()
            : new Date().toISOString(),
          lat: p.lat,
          lng: p.lng,
          elevationFt:
            p.elevationM != null ? Math.round(metersToFeet(p.elevationM)) : 0,
          distanceMi: Number(runningDist.toFixed(2)),
          ...(p.heartRateBpm !== undefined ? {heartRateBpm: p.heartRateBpm} : {}),
          ...(p.systolicMmHg !== undefined ? {systolicMmHg: p.systolicMmHg} : {}),
          ...(p.diastolicMmHg !== undefined ? {diastolicMmHg: p.diastolicMmHg} : {}),
          source: 'Uploaded Structured Track',
        });
      }
    }
  }

  const hrList = [
    ...points
      .map((p) => p.heartRateBpm)
      .filter((v): v is number => v !== undefined),
    ...biometricSamples
      .map((b) => b.heartRateBpm)
      .filter((v): v is number => v !== undefined),
  ];
  const avgHeartRateBpm =
    hrList.length > 0
      ? Math.round(hrList.reduce((a, b) => a + b, 0) / hrList.length)
      : undefined;
  const maxHeartRateBpm = hrList.length > 0 ? Math.max(...hrList) : undefined;

  const date =
    params.date ||
    (firstTs
      ? new Date(firstTs).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10));

  return {
    name: params.name,
    date,
    ...(params.activityType ? {activityType: params.activityType} : {}),
    points,
    elevationProfile,
    biometricSamples: biometricSamples.slice(0, 160),
    distanceMi,
    elevationGainFt,
    durationMin,
    avgSpeedMph,
    ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
    ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
    sourceFormat: params.sourceFormat,
  };
}

function parseGpsCsvText(csvText: string, fileName: string): ParsedStructuredTrip {
  const clean = csvText.replace(/^\uFEFF/, '').trim();
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 3) {
    throw new Error('CSV needs a header row and at least 2 GPS coordinate rows.');
  }
  const delimiter = lines[0].includes('\t')
    ? '\t'
    : lines[0].includes(';')
      ? ';'
      : ',';
  const headers = lines[0]
    .split(delimiter)
    .map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());

  const findCol = (rxs: RegExp[]) =>
    headers.findIndex((h) => rxs.some((rx) => rx.test(h)));
  const latCol = findCol([/^lat$/, /latitude/]);
  const lngCol = findCol([/^lng$/, /^lon$/, /longitude/]);
  const timeCol = findCol([/timestamp/, /datetime/, /^time$/, /recorded/]);
  const eleFtCol = findCol([/elev.*ft/, /elevation_ft/, /alt.*ft/]);
  const eleMCol = findCol([/^ele$/, /elev/, /altitude/]);
  const hrCol = findCol([/heart/, /^hr$/, /bpm/, /pulse/]);
  const speedMphCol = findCol([/speed.*mph/, /^mph$/, /^speed$/]);

  if (latCol === -1 || lngCol === -1) {
    throw new Error(
      'CSV does not contain lat/lng columns. Export structured JSON or GPX with GPS points.'
    );
  }

  const baseMs = Date.now() - lines.length * 4000;
  const parsedPoints: LatLngPoint[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(delimiter).map((c) => c.replace(/^"|"$/g, '').trim());
    const lat = Number(cells[latCol]);
    const lng = Number(cells[lngCol]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    let elevationM: number | undefined;
    if (eleFtCol >= 0 && cells[eleFtCol]) {
      const ft = Number(cells[eleFtCol]);
      if (Number.isFinite(ft)) elevationM = ft / 3.28084;
    } else if (eleMCol >= 0 && cells[eleMCol]) {
      const m = Number(cells[eleMCol]);
      if (Number.isFinite(m)) elevationM = m;
    }

    const rawTime = timeCol >= 0 ? cells[timeCol] : '';
    const parsedTime = rawTime ? Date.parse(rawTime) : NaN;
    const timestamp = Number.isFinite(parsedTime) ? parsedTime : baseMs + i * 4000;

    const hrRaw = hrCol >= 0 ? Number(cells[hrCol]) : NaN;
    const heartRateBpm =
      Number.isFinite(hrRaw) && hrRaw >= 30 && hrRaw <= 240
        ? Math.round(hrRaw)
        : undefined;

    const speedMph = speedMphCol >= 0 ? Number(cells[speedMphCol]) : NaN;
    const speedMps =
      Number.isFinite(speedMph) && speedMph >= 0 ? speedMph / 2.23694 : undefined;

    parsedPoints.push({
      lat,
      lng,
      elevationM,
      timestamp,
      ...(heartRateBpm !== undefined ? {heartRateBpm} : {}),
      ...(speedMps !== undefined ? {speedMps} : {}),
    });
  }

  if (parsedPoints.length < 2) {
    throw new Error('CSV had fewer than 2 valid GPS rows.');
  }

  return buildParsedFromPoints({
    name: fileName.replace(/\.[^.]+$/, '') || 'Uploaded CSV Track',
    allPoints: parsedPoints,
    sourceFormat: 'csv-gps',
  });
}

/**
 * Parses uploaded Moving Mode structured JSON, archived RideEvent JSON,
 * wearable GPX, or GPS+HR CSV telemetry for Google Map overlay & video generation.
 */
export function parseUploadedStructuredTrip(
  fileText: string,
  fileName: string
): ParsedStructuredTrip {
  const lower = fileName.toLowerCase();
  const trimmed = fileText.trim();

  if (lower.endsWith('.gpx') || trimmed.startsWith('<')) {
    const gpx = parseGpxText(trimmed);
    const totalPts = gpx.points.length;
    const ptsWithHr = gpx.points.map((p, idx) => {
      if (p.heartRateBpm !== undefined || gpx.elevationProfile.length === 0) {
        return p;
      }
      const profIdx = Math.min(
        gpx.elevationProfile.length - 1,
        Math.round((idx / Math.max(1, totalPts - 1)) * (gpx.elevationProfile.length - 1))
      );
      const hr = gpx.elevationProfile[profIdx]?.heartRateBpm;
      return hr !== undefined ? {...p, heartRateBpm: hr} : p;
    });
    return {
      name: gpx.name,
      date: gpx.date,
      points: ptsWithHr,
      elevationProfile: gpx.elevationProfile,
      biometricSamples: gpx.biometricSamples ?? [],
      distanceMi: gpx.distanceMi,
      elevationGainFt: gpx.elevationGainFt,
      durationMin: gpx.durationMin,
      avgSpeedMph:
        gpx.durationMin > 0 && gpx.distanceMi > 0
          ? Number(((gpx.distanceMi / gpx.durationMin) * 60).toFixed(1))
          : 0,
      ...(gpx.avgHeartRateBpm !== undefined ? {avgHeartRateBpm: gpx.avgHeartRateBpm} : {}),
      ...(gpx.maxHeartRateBpm !== undefined ? {maxHeartRateBpm: gpx.maxHeartRateBpm} : {}),
      sourceFormat: 'gpx',
    };
  }

  if (lower.endsWith('.csv') || !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return parseGpsCsvText(trimmed, fileName);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Could not parse JSON trip recording file.');
  }

  const fallbackName = fileName.replace(/\.[^.]+$/, '') || 'Uploaded Trip Recording';
  const baseMs = Date.now();

  // Case 1: Bare array of { time, lat, lng, elevationFt, heartRateBpm }
  if (Array.isArray(parsed)) {
    const pts = parsed
      .map((item, idx) =>
        item && typeof item === 'object'
          ? normalizeLatLngPoint(item as Record<string, unknown>, baseMs + idx * 3000)
          : null
      )
      .filter((p): p is LatLngPoint => p !== null);
    if (pts.length < 2) {
      throw new Error('JSON array must contain at least 2 valid {lat, lng} points.');
    }
    return buildParsedFromPoints({
      name: fallbackName,
      allPoints: pts,
      sourceFormat: 'json-recording',
    });
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Unsupported JSON structure.');
  }

  const obj = parsed as Record<string, unknown>;

  // Case 2: Structured Moving Mode recording ({ points | samples | track })
  const rawTrack = Array.isArray(obj.points)
    ? obj.points
    : Array.isArray(obj.samples)
      ? obj.samples
      : Array.isArray(obj.track)
        ? obj.track
        : null;

  if (rawTrack) {
    const startMs = coerceTimestampMs(obj.startedAt, baseMs) ?? baseMs;
    const pts = rawTrack
      .map((item, idx) =>
        item && typeof item === 'object'
          ? normalizeLatLngPoint(
              item as Record<string, unknown>,
              startMs + idx * 3000
            )
          : null
      )
      .filter((p): p is LatLngPoint => p !== null);
    if (pts.length < 2) {
      throw new Error('Recording JSON needs at least 2 valid GPS points.');
    }
    const explicitBios = Array.isArray(obj.biometricSamples)
      ? (obj.biometricSamples as BiometricSample[])
      : undefined;
    const durationMinHint =
      typeof obj.durationMin === 'number' && obj.durationMin > 0
        ? obj.durationMin
        : undefined;
    return buildParsedFromPoints({
      name: String(obj.routeName || obj.title || obj.name || fallbackName),
      date: typeof obj.startedAt === 'string' ? obj.startedAt.slice(0, 10) : undefined,
      activityType: obj.activityType as ActivityType | undefined,
      allPoints: pts,
      explicitBios,
      durationMinHint,
      sourceFormat: 'json-recording',
    });
  }

  // Case 3: Exported RideEvent JSON ({ path, elevationProfile, biometricSamples })
  if (Array.isArray(obj.path) && obj.path.length >= 2) {
    const ev = obj as Partial<RideEvent>;
    const startDateStr = ev.date || new Date().toISOString().slice(0, 10);
    const startMs = Date.parse(`${startDateStr}T08:00:00`) || baseMs;
    const durationMs = Math.max(15, ev.durationMin ?? 60) * 60_000;
    const prof = ev.elevationProfile ?? [];
    const pathLen = ev.path!.length;

    const pts: LatLngPoint[] = ev.path!.map((coord, idx) => {
      const t = pathLen > 1 ? idx / (pathLen - 1) : 0;
      const profIdx =
        prof.length > 0
          ? Math.min(prof.length - 1, Math.round(t * (prof.length - 1)))
          : -1;
      const sample = profIdx >= 0 ? prof[profIdx] : undefined;
      return {
        lat: coord.lat,
        lng: coord.lng,
        timestamp: Math.round(startMs + t * durationMs),
        ...(sample
          ? {
              elevationM: sample.elevationFt / 3.28084,
              ...(sample.heartRateBpm !== undefined
                ? {heartRateBpm: sample.heartRateBpm}
                : {}),
            }
          : {}),
      };
    });

    return buildParsedFromPoints({
      name: ev.title || ev.routeName || fallbackName,
      date: ev.date,
      activityType: ev.activityType,
      allPoints: pts,
      explicitBios: ev.biometricSamples,
      durationMinHint: ev.durationMin,
      sourceFormat: 'json-event',
    });
  }

  throw new Error(
    'Unrecognized file structure. Upload a Moving Mode recording JSON, GPX file, or GPS+HR CSV.'
  );
}
