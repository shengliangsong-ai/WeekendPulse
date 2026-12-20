import type {ActivityType, GpsPointRecord, TrackingSession} from '../types/tracking';
import {computeGainLossMeters, haversineMeters} from './gpsFilter';

/**
 * Pure TypeScript, zero-dependency binary Garmin/Wahoo/Coros/Suunto .FIT file parser.
 * Parses file header, definition/data messages, compressed timestamp headers, developer
 * fields (safely skipped), semicircles -> degrees, altitude, speed, HR, cadence, and power.
 */

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);
const SEMICIRCLES_TO_DEG = 180 / 2147483648;

// Global FIT message numbers we care about
const MESG_SESSION = 18;
const MESG_RECORD = 20;

interface FitFieldDef {
  fieldNum: number;
  size: number;
  baseType: number;
}

interface FitLocalDef {
  globalMesgNum: number;
  architecture: number; // 0 = little-endian, 1 = big-endian
  fields: FitFieldDef[];
  devBytes: number;
}

function readFieldValue(
  view: DataView,
  offset: number,
  size: number,
  baseType: number,
  littleEndian: boolean
): number | null {
  const typeId = baseType & 0x1f;
  try {
    switch (typeId) {
      case 0: // enum
      case 2: { // uint8
        if (size < 1) return null;
        const v = view.getUint8(offset);
        return v === 0xff ? null : v;
      }
      case 1: { // sint8
        if (size < 1) return null;
        const v = view.getInt8(offset);
        return v === 0x7f ? null : v;
      }
      case 3: { // sint16
        if (size < 2) return null;
        const v = view.getInt16(offset, littleEndian);
        return v === 0x7fff ? null : v;
      }
      case 4: // uint16
      case 11: { // uint16z
        if (size < 2) return null;
        const v = view.getUint16(offset, littleEndian);
        return v === 0xffff || (typeId === 11 && v === 0) ? null : v;
      }
      case 5: { // sint32
        if (size < 4) return null;
        const v = view.getInt32(offset, littleEndian);
        return v === 0x7fffffff ? null : v;
      }
      case 6: // uint32
      case 12: { // uint32z
        if (size < 4) return null;
        const v = view.getUint32(offset, littleEndian);
        return v === 0xffffffff || (typeId === 12 && v === 0) ? null : v;
      }
      case 8: { // float32
        if (size < 4) return null;
        const v = view.getFloat32(offset, littleEndian);
        return Number.isFinite(v) ? v : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function mapFitSport(sportCode: number | null): ActivityType {
  switch (sportCode) {
    case 1: // running
      return 'run';
    case 2: // cycling
      return 'ride';
    case 11: // walking
      return 'walk';
    case 17: // hiking
      return 'hike';
    case 21: // e_biking
      return 'ebike';
    default:
      return 'ride';
  }
}

export interface ParsedFitResult {
  session: TrackingSession;
  points: GpsPointRecord[];
}

export function parseFitBufferToTrackingSession(
  buffer: ArrayBuffer,
  fileName: string
): ParsedFitResult {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 14) {
    throw new Error('FIT file is too small or corrupted.');
  }

  const headerSize = bytes[0];
  if (headerSize < 12 || headerSize > bytes.byteLength) {
    throw new Error('Invalid FIT header size.');
  }

  // Signature ".FIT" at bytes 8..11
  const sig = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (sig !== '.FIT') {
    throw new Error('Selected file is not a valid binary .FIT activity file.');
  }

  const view = new DataView(buffer);
  const dataSize = view.getUint32(4, true);
  const endOffset = Math.min(bytes.byteLength, headerSize + dataSize);

  const localDefs = new Map<number, FitLocalDef>();
  let pos = headerSize;
  let lastTimestampSec = 0;

  let sportCode: number | null = null;
  let sessionCalories: number | undefined;
  let sessionAvgPower: number | undefined;
  let sessionMaxPower: number | undefined;
  let sessionNormalizedPower: number | undefined;
  let sessionAvgCadence: number | undefined;
  let sessionStartTimeMs: number | null = null;
  let sessionElapsedSec: number | null = null;

  interface RawRecord {
    tsMs: number;
    lat: number;
    lng: number;
    alt: number | null;
    speed: number | null;
    hr: number | null;
    cadence: number | null;
    power: number | null;
  }

  const records: RawRecord[] = [];

  while (pos < endOffset) {
    const recordHeader = bytes[pos++];
    const isCompressedTs = (recordHeader & 0x80) !== 0;

    if (isCompressedTs) {
      const localMesgType = (recordHeader >> 5) & 0x03;
      const timeOffset = recordHeader & 0x1f;
      const def = localDefs.get(localMesgType);
      if (!def) break;

      const prevLow = lastTimestampSec & 0x1f;
      let nextTs = (lastTimestampSec & ~0x1f) + timeOffset;
      if (timeOffset < prevLow) nextTs += 0x20;
      lastTimestampSec = nextTs;

      const parsed = readDataFields(view, bytes, pos, def);
      pos = parsed.nextPos;
      if (def.globalMesgNum === MESG_RECORD) {
        const rec = extractRecord(parsed.fields, lastTimestampSec);
        if (rec) records.push(rec);
      }
      continue;
    }

    const isDefinition = (recordHeader & 0x40) !== 0;
    const hasDevFields = (recordHeader & 0x20) !== 0;
    const localMesgType = recordHeader & 0x0f;

    if (isDefinition) {
      if (pos + 5 > endOffset) break;
      pos += 1; // reserved
      const architecture = bytes[pos++];
      const littleEndian = architecture === 0;
      const globalMesgNum = view.getUint16(pos, littleEndian);
      pos += 2;
      const numFields = bytes[pos++];
      const fields: FitFieldDef[] = [];
      for (let i = 0; i < numFields && pos + 3 <= endOffset; i++) {
        const fieldNum = bytes[pos++];
        const size = bytes[pos++];
        const baseType = bytes[pos++];
        fields.push({fieldNum, size, baseType});
      }
      let devBytes = 0;
      if (hasDevFields && pos < endOffset) {
        const numDevFields = bytes[pos++];
        for (let i = 0; i < numDevFields && pos + 3 <= endOffset; i++) {
          pos += 1; // field_num
          const devSize = bytes[pos++];
          pos += 1; // developer_data_index
          devBytes += devSize;
        }
      }
      localDefs.set(localMesgType, {globalMesgNum, architecture, fields, devBytes});
    } else {
      const def = localDefs.get(localMesgType);
      if (!def) break;
      const parsed = readDataFields(view, bytes, pos, def);
      pos = parsed.nextPos;

      if (def.globalMesgNum === MESG_RECORD) {
        const tsField = parsed.fields.get(253);
        if (tsField != null && tsField > 0) {
          lastTimestampSec = tsField;
        }
        if (lastTimestampSec > 0) {
          const rec = extractRecord(parsed.fields, lastTimestampSec);
          if (rec) records.push(rec);
        }
      } else if (def.globalMesgNum === MESG_SESSION) {
        const s = parsed.fields.get(5);
        if (s != null) sportCode = s;
        const startT = parsed.fields.get(2);
        if (startT != null && startT > 0) sessionStartTimeMs = FIT_EPOCH_MS + startT * 1000;
        const totalElapsed = parsed.fields.get(7);
        if (totalElapsed != null && totalElapsed > 0) sessionElapsedSec = totalElapsed / 1000;
        const cal = parsed.fields.get(11);
        if (cal != null && cal > 0) sessionCalories = Math.round(cal);
        const avgCad = parsed.fields.get(18);
        if (avgCad != null && avgCad > 0) sessionAvgCadence = Math.round(avgCad);
        const avgP = parsed.fields.get(20);
        if (avgP != null && avgP > 0) sessionAvgPower = Math.round(avgP);
        const maxP = parsed.fields.get(21);
        if (maxP != null && maxP > 0) sessionMaxPower = Math.round(maxP);
        const normP = parsed.fields.get(34);
        if (normP != null && normP > 0) sessionNormalizedPower = Math.round(normP);
      }
    }
  }

  if (records.length < 2) {
    throw new Error('No GPS track records found inside this .FIT file.');
  }

  records.sort((a, b) => a.tsMs - b.tsMs);

  const sessionId = `fit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const points: GpsPointRecord[] = [];
  let totalDistanceM = 0;
  let maxSpeedMps = 0;
  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadCount = 0;
  let powSum = 0;
  let powCount = 0;
  let maxPow = 0;

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    let speedMps = r.speed;
    if (i > 0) {
      const prev = records[i - 1];
      const segD = haversineMeters(prev.lat, prev.lng, r.lat, r.lng);
      const dtSec = Math.max(0, (r.tsMs - prev.tsMs) / 1000);
      totalDistanceM += segD;
      if ((speedMps == null || speedMps <= 0) && dtSec > 0 && dtSec < 120) {
        speedMps = segD / dtSec;
      }
    }
    const cleanSpd = speedMps != null && Number.isFinite(speedMps) ? Math.min(45, Math.max(0, speedMps)) : null;
    if (cleanSpd != null && cleanSpd > maxSpeedMps) maxSpeedMps = cleanSpd;

    if (r.hr != null && r.hr >= 35 && r.hr <= 240) {
      hrSum += r.hr;
      hrCount += 1;
      if (r.hr > maxHr) maxHr = r.hr;
    }
    if (r.cadence != null && r.cadence > 0 && r.cadence <= 240) {
      cadSum += r.cadence;
      cadCount += 1;
    }
    if (r.power != null && r.power >= 0 && r.power <= 2500) {
      powSum += r.power;
      powCount += 1;
      if (r.power > maxPow) maxPow = r.power;
    }

    points.push({
      id: `${sessionId}-pt-${i}`,
      trackingId: sessionId,
      timestamp: r.tsMs,
      latitude: r.lat,
      longitude: r.lng,
      altitude: r.alt,
      accuracy: 5,
      altitudeAccuracy: r.alt != null ? 5 : null,
      speed: cleanSpd != null ? Number(cleanSpd.toFixed(2)) : null,
      heading: null,
      elevationSource: r.alt != null ? 'gps-altitude' : 'unavailable',
      ...(r.hr != null ? {heartRateBpm: Math.round(r.hr)} : {}),
      ...(r.cadence != null ? {cadenceRpm: Math.round(r.cadence)} : {}),
      ...(r.power != null ? {powerWatts: Math.round(r.power)} : {}),
    });
  }

  const startTime = sessionStartTimeMs ?? points[0].timestamp;
  const endTime = points[points.length - 1].timestamp;
  const computedElapsed = Math.max(1, Math.round((endTime - startTime) / 1000));
  const totalDurationSec =
    sessionElapsedSec && sessionElapsedSec > 0 ? Math.round(sessionElapsedSec) : computedElapsed;
  const {gainM, lossM} = computeGainLossMeters(points.map((p) => p.altitude));

  const cleanTitle = fileName
    .replace(/\.fit$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .slice(0, 80);

  const activityType = mapFitSport(sportCode);
  const avgCadenceRpm =
    sessionAvgCadence ?? (cadCount > 0 ? Math.round(cadSum / cadCount) : undefined);
  const avgPowerWatts =
    sessionAvgPower ?? (powCount > 0 ? Math.round(powSum / powCount) : undefined);
  const maxPowerWatts =
    sessionMaxPower ?? (maxPow > 0 ? Math.round(maxPow) : undefined);

  const session: TrackingSession = {
    id: sessionId,
    title: cleanTitle || 'Imported FIT Activity',
    status: 'COMPLETED',
    startTime,
    endTime,
    pausedTotalMs: 0,
    lastUpdated: Date.now(),
    totalDurationSec,
    totalDistanceM: Number(totalDistanceM.toFixed(1)),
    averageSpeedMps: totalDurationSec > 0 ? Number((totalDistanceM / totalDurationSec).toFixed(2)) : 0,
    maximumSpeedMps: Number(maxSpeedMps.toFixed(2)),
    elevationGainM: Number(gainM.toFixed(1)),
    elevationLossM: Number(lossM.toFixed(1)),
    currentElevationM: points[points.length - 1].altitude,
    elevationSource: points.some((p) => p.altitude != null) ? 'gps-altitude' : 'unavailable',
    startCoordinates: {latitude: points[0].latitude, longitude: points[0].longitude},
    endCoordinates: {
      latitude: points[points.length - 1].latitude,
      longitude: points[points.length - 1].longitude,
    },
    activityType,
    ...(sessionCalories ? {caloriesEst: sessionCalories} : {}),
    ...(hrCount > 0
      ? {avgHeartRateBpm: Math.round(hrSum / hrCount), maxHeartRateBpm: Math.round(maxHr)}
      : {}),
    ...(avgCadenceRpm ? {avgCadenceRpm} : {}),
    ...(avgPowerWatts ? {avgPowerWatts} : {}),
    ...(maxPowerWatts ? {maxPowerWatts} : {}),
    ...(sessionNormalizedPower ? {normalizedPowerWatts: sessionNormalizedPower} : {}),
    schemaVersion: 3,
  };

  return {session, points};
}

function readDataFields(
  view: DataView,
  bytes: Uint8Array,
  startPos: number,
  def: FitLocalDef
): {fields: Map<number, number>; nextPos: number} {
  const fields = new Map<number, number>();
  const littleEndian = def.architecture === 0;
  let pos = startPos;

  for (const f of def.fields) {
    if (pos + f.size > bytes.byteLength) break;
    const val = readFieldValue(view, pos, f.size, f.baseType, littleEndian);
    if (val != null) {
      fields.set(f.fieldNum, val);
    }
    pos += f.size;
  }
  pos = Math.min(bytes.byteLength, pos + def.devBytes);
  return {fields, nextPos: pos};
}

function extractRecord(
  fields: Map<number, number>,
  timestampSec: number
): {
  tsMs: number;
  lat: number;
  lng: number;
  alt: number | null;
  speed: number | null;
  hr: number | null;
  cadence: number | null;
  power: number | null;
} | null {
  const latRaw = fields.get(0);
  const lngRaw = fields.get(1);
  if (latRaw == null || lngRaw == null) return null;
  const lat = latRaw * SEMICIRCLES_TO_DEG;
  const lng = lngRaw * SEMICIRCLES_TO_DEG;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }

  // Enhanced altitude (78) takes precedence over standard altitude (2)
  const enhAlt = fields.get(78);
  const stdAlt = fields.get(2);
  const alt =
    enhAlt != null
      ? Number((enhAlt / 5 - 500).toFixed(1))
      : stdAlt != null
        ? Number((stdAlt / 5 - 500).toFixed(1))
        : null;

  // Enhanced speed (73) takes precedence over standard speed (6)
  const enhSpd = fields.get(73);
  const stdSpd = fields.get(6);
  const speed = enhSpd != null ? enhSpd / 1000 : stdSpd != null ? stdSpd / 1000 : null;

  const hr = fields.get(3) ?? null;
  const cadence = fields.get(4) ?? null;
  const power = fields.get(7) ?? null;

  return {
    tsMs: FIT_EPOCH_MS + timestampSec * 1000,
    lat,
    lng,
    alt: alt != null && alt > -500 && alt < 9500 ? alt : null,
    speed,
    hr,
    cadence,
    power,
  };
}
