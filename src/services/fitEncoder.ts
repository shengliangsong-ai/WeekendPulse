import {haversineMeters} from './gpsFilter';
import {inferActivityType} from './stravaAnalytics';
import type {ActivityType, GpsPointRecord, TrackingSession} from '../types/tracking';

// Garmin FIT epoch: 1989-12-31T00:00:00Z
const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);
const SEMICIRCLE_FACTOR = Math.pow(2, 31) / 180;

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

function computeFitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i];
    let tmp = CRC_TABLE[crc & 0x0f];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[byte & 0x0f];
    tmp = CRC_TABLE[crc & 0x0f];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(byte >> 4) & 0x0f];
  }
  return crc & 0xffff;
}

function toFitTimestamp(epochMs: number): number {
  const sec = Math.floor((epochMs - FIT_EPOCH_MS) / 1000);
  return Math.max(0, Math.min(0xffffffff, sec)) >>> 0;
}

function toSemicircles(deg: number): number {
  const sc = Math.round(deg * SEMICIRCLE_FACTOR);
  return Math.max(-0x7fffffff, Math.min(0x7fffffff, sc));
}

function mapSportToFit(type: ActivityType): {sport: number; subSport: number} {
  switch (type) {
    case 'run':
      return {sport: 1, subSport: 0}; // running / generic
    case 'ride':
      return {sport: 2, subSport: 0}; // cycling / generic
    case 'ebike':
      return {sport: 2, subSport: 28}; // cycling / e-bike
    case 'walk':
      return {sport: 11, subSport: 0}; // walking / generic
    case 'hike':
      return {sport: 17, subSport: 0}; // hiking / generic
    default:
      return {sport: 0, subSport: 0}; // generic
  }
}

class FitByteWriter {
  private chunks: number[] = [];

  get length(): number {
    return this.chunks.length;
  }

  writeU8(v: number): void {
    this.chunks.push(v & 0xff);
  }

  writeU16(v: number): void {
    const n = v & 0xffff;
    this.chunks.push(n & 0xff, (n >> 8) & 0xff);
  }

  writeU32(v: number): void {
    const n = v >>> 0;
    this.chunks.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
  }

  writeS32(v: number): void {
    this.writeU32(v | 0);
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

/**
 * Encodes a TrackingSession + GPS points into a Garmin/Wahoo/Strava-compatible
 * binary FIT Activity file (FIT protocol v2.0, little-endian, CRC-16 verified).
 */
export function encodeSessionToFitBytes(
  session: TrackingSession,
  points: GpsPointRecord[]
): Uint8Array {
  const writer = new FitByteWriter();
  const actType = inferActivityType(session);
  const {sport, subSport} = mapSportToFit(actType);

  const startMs = points.length > 0 ? points[0].timestamp : session.startTime;
  const endMs =
    points.length > 0
      ? points[points.length - 1].timestamp
      : session.endTime ?? startMs + Math.max(1, session.totalDurationSec) * 1000;
  const fitStart = toFitTimestamp(startMs);
  const fitEnd = toFitTimestamp(endMs);
  const totalTimerSec = Math.max(1, session.movingDurationSec ?? session.totalDurationSec);
  const totalElapsedSec = Math.max(totalTimerSec, session.totalDurationSec);

  // Definition 0: file_id (global msg 0)
  writer.writeU8(0x40); // def header, local msg 0
  writer.writeU8(0); // reserved
  writer.writeU8(0); // little-endian
  writer.writeU16(0); // global msg num: file_id
  writer.writeU8(4); // 4 fields
  writer.writeU8(0); writer.writeU8(1); writer.writeU8(0x00); // type (enum)
  writer.writeU8(1); writer.writeU8(2); writer.writeU8(0x84); // manufacturer (uint16)
  writer.writeU8(2); writer.writeU8(2); writer.writeU8(0x84); // product (uint16)
  writer.writeU8(4); writer.writeU8(4); writer.writeU8(0x86); // time_created (uint32)

  // Data 0: file_id
  writer.writeU8(0x00);
  writer.writeU8(4); // activity
  writer.writeU16(255); // development manufacturer
  writer.writeU16(1); // product 1
  writer.writeU32(fitStart);

  // Definition 1: record (global msg 20)
  writer.writeU8(0x41); // def header, local msg 1
  writer.writeU8(0);
  writer.writeU8(0);
  writer.writeU16(20); // global msg num: record
  writer.writeU8(8); // 8 fields
  writer.writeU8(253); writer.writeU8(4); writer.writeU8(0x86); // timestamp (uint32)
  writer.writeU8(0);   writer.writeU8(4); writer.writeU8(0x85); // position_lat (sint32 semicircles)
  writer.writeU8(1);   writer.writeU8(4); writer.writeU8(0x85); // position_long (sint32 semicircles)
  writer.writeU8(2);   writer.writeU8(2); writer.writeU8(0x84); // altitude (uint16, scale 5, offset 500)
  writer.writeU8(3);   writer.writeU8(1); writer.writeU8(0x02); // heart_rate (uint8 bpm)
  writer.writeU8(4);   writer.writeU8(1); writer.writeU8(0x02); // cadence (uint8 rpm)
  writer.writeU8(5);   writer.writeU8(4); writer.writeU8(0x86); // distance (uint32, cm = m*100)
  writer.writeU8(7);   writer.writeU8(2); writer.writeU8(0x84); // power (uint16 W)

  // Data 1: record rows
  let cumDistM = 0;
  let hrSum = 0;
  let hrCnt = 0;
  let hrMax = 0;
  let pwrSum = 0;
  let pwrCnt = 0;
  let pwrMax = 0;
  let cadSum = 0;
  let cadCnt = 0;
  let cadMax = 0;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i > 0) {
      const prev = points[i - 1];
      cumDistM += haversineMeters(prev.latitude, prev.longitude, pt.latitude, pt.longitude);
    }

    const rawAlt =
      pt.altitude != null && Number.isFinite(pt.altitude)
        ? Math.max(0, Math.min(0xfffe, Math.round((pt.altitude + 500) * 5)))
        : 0xffff;
    const hr =
      pt.heartRateBpm != null && pt.heartRateBpm > 0
        ? Math.min(254, Math.round(pt.heartRateBpm))
        : 0xff;
    const cad =
      pt.cadenceRpm != null && pt.cadenceRpm >= 0
        ? Math.min(254, Math.round(pt.cadenceRpm))
        : 0xff;
    const pwr =
      pt.powerWatts != null && pt.powerWatts >= 0
        ? Math.min(0xfffe, Math.round(pt.powerWatts))
        : 0xffff;

    if (hr !== 0xff) {
      hrSum += hr;
      hrCnt += 1;
      if (hr > hrMax) hrMax = hr;
    }
    if (cad !== 0xff) {
      cadSum += cad;
      cadCnt += 1;
      if (cad > cadMax) cadMax = cad;
    }
    if (pwr !== 0xffff) {
      pwrSum += pwr;
      pwrCnt += 1;
      if (pwr > pwrMax) pwrMax = pwr;
    }

    writer.writeU8(0x01);
    writer.writeU32(toFitTimestamp(pt.timestamp));
    writer.writeS32(toSemicircles(pt.latitude));
    writer.writeS32(toSemicircles(pt.longitude));
    writer.writeU16(rawAlt);
    writer.writeU8(hr);
    writer.writeU8(cad);
    writer.writeU32(Math.round(cumDistM * 100));
    writer.writeU16(pwr);
  }

  const totalDistM = cumDistM > 0 ? cumDistM : session.totalDistanceM;
  const avgHrVal = hrCnt > 0 ? Math.round(hrSum / hrCnt) : session.avgHeartRateBpm ?? 0xff;
  const maxHrVal = hrMax > 0 ? hrMax : session.maxHeartRateBpm ?? 0xff;
  const avgPwrVal = pwrCnt > 0 ? Math.round(pwrSum / pwrCnt) : session.avgPowerWatts ?? 0xffff;
  const maxPwrVal = pwrMax > 0 ? pwrMax : session.maxPowerWatts ?? 0xffff;
  const avgCadVal = cadCnt > 0 ? Math.round(cadSum / cadCnt) : session.avgCadenceRpm ?? 0xff;
  const maxCadVal = cadMax > 0 ? cadMax : 0xff;
  const ascentU16 = Math.max(0, Math.min(0xfffe, Math.round(session.elevationGainM)));
  const descentU16 = Math.max(0, Math.min(0xfffe, Math.round(session.elevationLossM)));
  const caloriesU16 =
    session.caloriesEst && session.caloriesEst > 0
      ? Math.min(0xfffe, Math.round(session.caloriesEst))
      : 0xffff;
  const avgSpeedU16 = Math.max(
    0,
    Math.min(0xfffe, Math.round(session.averageSpeedMps * 1000))
  );
  const maxSpeedU16 = Math.max(
    0,
    Math.min(0xfffe, Math.round(session.maximumSpeedMps * 1000))
  );

  // Definition 2: lap (global msg 19)
  writer.writeU8(0x42);
  writer.writeU8(0);
  writer.writeU8(0);
  writer.writeU16(19);
  writer.writeU8(7);
  writer.writeU8(253); writer.writeU8(4); writer.writeU8(0x86); // timestamp
  writer.writeU8(2);   writer.writeU8(4); writer.writeU8(0x86); // start_time
  writer.writeU8(7);   writer.writeU8(4); writer.writeU8(0x86); // total_elapsed_time (ms)
  writer.writeU8(8);   writer.writeU8(4); writer.writeU8(0x86); // total_timer_time (ms)
  writer.writeU8(9);   writer.writeU8(4); writer.writeU8(0x86); // total_distance (cm)
  writer.writeU8(15);  writer.writeU8(1); writer.writeU8(0x02); // avg_heart_rate
  writer.writeU8(19);  writer.writeU8(2); writer.writeU8(0x84); // avg_power

  // Data 2: single full-activity lap (keeps lap/session hierarchy valid across all parsers)
  writer.writeU8(0x02);
  writer.writeU32(fitEnd);
  writer.writeU32(fitStart);
  writer.writeU32(Math.round(totalElapsedSec * 1000));
  writer.writeU32(Math.round(totalTimerSec * 1000));
  writer.writeU32(Math.round(totalDistM * 100));
  writer.writeU8(avgHrVal != null ? Math.min(255, avgHrVal) : 0xff);
  writer.writeU16(avgPwrVal != null ? Math.min(0xffff, avgPwrVal) : 0xffff);

  // Definition 3: session (global msg 18)
  writer.writeU8(0x43);
  writer.writeU8(0);
  writer.writeU8(0);
  writer.writeU16(18);
  writer.writeU8(18);
  writer.writeU8(253); writer.writeU8(4); writer.writeU8(0x86); // timestamp
  writer.writeU8(2);   writer.writeU8(4); writer.writeU8(0x86); // start_time
  writer.writeU8(5);   writer.writeU8(1); writer.writeU8(0x00); // sport (enum)
  writer.writeU8(6);   writer.writeU8(1); writer.writeU8(0x00); // sub_sport (enum)
  writer.writeU8(7);   writer.writeU8(4); writer.writeU8(0x86); // total_elapsed_time (ms)
  writer.writeU8(8);   writer.writeU8(4); writer.writeU8(0x86); // total_timer_time (ms)
  writer.writeU8(9);   writer.writeU8(4); writer.writeU8(0x86); // total_distance (cm)
  writer.writeU8(11);  writer.writeU8(2); writer.writeU8(0x84); // total_calories
  writer.writeU8(14);  writer.writeU8(2); writer.writeU8(0x84); // avg_speed (mm/s)
  writer.writeU8(15);  writer.writeU8(2); writer.writeU8(0x84); // max_speed (mm/s)
  writer.writeU8(16);  writer.writeU8(1); writer.writeU8(0x02); // avg_heart_rate
  writer.writeU8(17);  writer.writeU8(1); writer.writeU8(0x02); // max_heart_rate
  writer.writeU8(18);  writer.writeU8(1); writer.writeU8(0x02); // avg_cadence
  writer.writeU8(19);  writer.writeU8(1); writer.writeU8(0x02); // max_cadence
  writer.writeU8(20);  writer.writeU8(2); writer.writeU8(0x84); // avg_power
  writer.writeU8(21);  writer.writeU8(2); writer.writeU8(0x84); // max_power
  writer.writeU8(22);  writer.writeU8(2); writer.writeU8(0x84); // total_ascent (m)
  writer.writeU8(23);  writer.writeU8(2); writer.writeU8(0x84); // total_descent (m)

  // Data 3: session summary
  writer.writeU8(0x03);
  writer.writeU32(fitEnd);
  writer.writeU32(fitStart);
  writer.writeU8(sport);
  writer.writeU8(subSport);
  writer.writeU32(Math.round(totalElapsedSec * 1000));
  writer.writeU32(Math.round(totalTimerSec * 1000));
  writer.writeU32(Math.round(totalDistM * 100));
  writer.writeU16(caloriesU16);
  writer.writeU16(avgSpeedU16);
  writer.writeU16(maxSpeedU16);
  writer.writeU8(avgHrVal != null ? Math.min(255, avgHrVal) : 0xff);
  writer.writeU8(maxHrVal != null ? Math.min(255, maxHrVal) : 0xff);
  writer.writeU8(avgCadVal != null ? Math.min(255, avgCadVal) : 0xff);
  writer.writeU8(maxCadVal != null ? Math.min(255, maxCadVal) : 0xff);
  writer.writeU16(avgPwrVal != null ? Math.min(0xffff, avgPwrVal) : 0xffff);
  writer.writeU16(maxPwrVal != null ? Math.min(0xffff, maxPwrVal) : 0xffff);
  writer.writeU16(ascentU16);
  writer.writeU16(descentU16);

  // Definition 4: activity (global msg 34)
  writer.writeU8(0x44);
  writer.writeU8(0);
  writer.writeU8(0);
  writer.writeU16(34);
  writer.writeU8(4);
  writer.writeU8(253); writer.writeU8(4); writer.writeU8(0x86); // timestamp
  writer.writeU8(0);   writer.writeU8(4); writer.writeU8(0x86); // total_timer_time (ms)
  writer.writeU8(1);   writer.writeU8(2); writer.writeU8(0x84); // num_sessions
  writer.writeU8(2);   writer.writeU8(1); writer.writeU8(0x00); // type (manual=0)

  // Data 4: activity
  writer.writeU8(0x04);
  writer.writeU32(fitEnd);
  writer.writeU32(Math.round(totalTimerSec * 1000));
  writer.writeU16(1);
  writer.writeU8(0);

  const dataBytes = writer.toUint8Array();
  const dataSize = dataBytes.length;

  // 14-byte FIT header + data + 2-byte trailing CRC
  const out = new Uint8Array(14 + dataSize + 2);
  out[0] = 14; // header size
  out[1] = 0x20; // protocol version 2.0
  out[2] = 0x22; // profile version LSB (21.30 = 2130 = 0x0852)
  out[3] = 0x08; // profile version MSB
  out[4] = dataSize & 0xff;
  out[5] = (dataSize >> 8) & 0xff;
  out[6] = (dataSize >> 16) & 0xff;
  out[7] = (dataSize >> 24) & 0xff;
  // ASCII ".FIT"
  out[8] = 0x2e;
  out[9] = 0x46;
  out[10] = 0x49;
  out[11] = 0x54;
  const headerCrc = computeFitCrc16(out, 0, 12);
  out[12] = headerCrc & 0xff;
  out[13] = (headerCrc >> 8) & 0xff;

  out.set(dataBytes, 14);
  const fileCrc = computeFitCrc16(out, 0, 14 + dataSize);
  out[14 + dataSize] = fileCrc & 0xff;
  out[14 + dataSize + 1] = (fileCrc >> 8) & 0xff;

  return out;
}

export function downloadFitForSession(
  session: TrackingSession,
  points: GpsPointRecord[]
): void {
  const bytes = encodeSessionToFitBytes(session, points);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/octet-stream',
  });
  const safeName = (session.title || 'weekend_pulse_activity')
    .replace(/[^a-z0-9_-]+/gi, '_')
    .toLowerCase();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.fit`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
