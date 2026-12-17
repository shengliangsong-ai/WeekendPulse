import type {LatLngPoint} from '../types/cycling';

export interface ExifPhotoMetadata {
  lat?: number;
  lng?: number;
  elevationFt?: number;
  takenAtIso?: string;
  source: 'exif-gps' | 'exif-time' | 'file-time';
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  const end = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < end; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readUint16(view: DataView, offset: number, littleEndian: boolean): number {
  if (offset < 0 || offset + 2 > view.byteLength) return 0;
  return view.getUint16(offset, littleEndian);
}

function readUint32(view: DataView, offset: number, littleEndian: boolean): number {
  if (offset < 0 || offset + 4 > view.byteLength) return 0;
  return view.getUint32(offset, littleEndian);
}

function readRational(
  view: DataView,
  offset: number,
  littleEndian: boolean
): number | null {
  if (offset < 0 || offset + 8 > view.byteLength) return null;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

function readDmsCoordinates(
  view: DataView,
  offset: number,
  littleEndian: boolean
): number | null {
  const deg = readRational(view, offset, littleEndian);
  const min = readRational(view, offset + 8, littleEndian);
  const sec = readRational(view, offset + 16, littleEndian);
  if (deg === null || min === null || sec === null) return null;
  const decimal = deg + min / 60 + sec / 3600;
  return Number.isFinite(decimal) ? decimal : null;
}

function parseExifDateString(raw: string): string | undefined {
  // Standard EXIF timestamp: "YYYY:MM:DD HH:MM:SS"
  const m = raw
    .trim()
    .match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    year < 1990 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return undefined;
  }
  const dt = new Date(year, month - 1, day, hour, minute, second);
  return Number.isFinite(dt.getTime()) ? dt.toISOString() : undefined;
}

function getIfdTagValueOffset(
  view: DataView,
  tiffStart: number,
  entryOffset: number,
  type: number,
  count: number,
  littleEndian: boolean
): number {
  const typeByteSizes: Record<number, number> = {
    1: 1, // BYTE
    2: 1, // ASCII
    3: 2, // SHORT
    4: 4, // LONG
    5: 8, // RATIONAL
    7: 1, // UNDEFINED
    9: 4, // SLONG
    10: 8, // SRATIONAL
  };
  const totalBytes = (typeByteSizes[type] ?? 1) * count;
  if (totalBytes <= 4) {
    return entryOffset + 8;
  }
  return tiffStart + readUint32(view, entryOffset + 8, littleEndian);
}

/**
 * Parses JPEG APP1 EXIF GPS coordinates, altitude, and DateTimeOriginal directly
 * from an ArrayBuffer without external dependencies.
 */
export function parseExifFromBuffer(buffer: ArrayBuffer): ExifPhotoMetadata | null {
  const view = new DataView(buffer);
  if (view.byteLength < 12) return null;

  // Check JPEG SOI marker 0xFFD8
  if (view.getUint16(0, false) !== 0xffd8) {
    return null;
  }

  let offset = 2;
  let tiffStart = -1;

  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset, false);
    if (marker === 0xffda || marker === 0xffd9) {
      // Start of Scan / End of Image
      break;
    }
    if ((marker & 0xff00) !== 0xff00) {
      offset += 1;
      continue;
    }

    const segmentLen = view.getUint16(offset + 2, false);
    if (segmentLen < 2) break;

    // APP1 marker 0xFFE1 containing "Exif\0\0"
    if (marker === 0xffe1 && offset + 10 <= view.byteLength) {
      const header = readAscii(view, offset + 4, 4);
      if (
        header === 'Exif' &&
        view.getUint8(offset + 8) === 0 &&
        view.getUint8(offset + 9) === 0
      ) {
        tiffStart = offset + 10;
        break;
      }
    }

    offset += 2 + segmentLen;
  }

  if (tiffStart < 0 || tiffStart + 8 > view.byteLength) {
    return null;
  }

  const byteOrder = view.getUint16(tiffStart, false);
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) {
    return null;
  }
  const littleEndian = byteOrder === 0x4949;

  if (readUint16(view, tiffStart + 2, littleEndian) !== 0x002a) {
    return null;
  }

  const ifd0Offset = tiffStart + readUint32(view, tiffStart + 4, littleEndian);
  if (ifd0Offset + 2 > view.byteLength) return null;

  let exifIfdOffset: number | null = null;
  let gpsIfdOffset: number | null = null;
  let ifd0DateTime: string | undefined;

  const ifd0Count = readUint16(view, ifd0Offset, littleEndian);
  for (let i = 0; i < ifd0Count; i++) {
    const entryOffset = ifd0Offset + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = readUint16(view, entryOffset, littleEndian);
    const type = readUint16(view, entryOffset + 2, littleEndian);
    const count = readUint32(view, entryOffset + 4, littleEndian);
    const valOffset = getIfdTagValueOffset(
      view,
      tiffStart,
      entryOffset,
      type,
      count,
      littleEndian
    );

    if (tag === 0x8769) {
      exifIfdOffset = tiffStart + readUint32(view, entryOffset + 8, littleEndian);
    } else if (tag === 0x8825) {
      gpsIfdOffset = tiffStart + readUint32(view, entryOffset + 8, littleEndian);
    } else if (tag === 0x0132 && type === 2) {
      const str = readAscii(view, valOffset, Math.min(count, 32));
      ifd0DateTime = parseExifDateString(str);
    }
  }

  let dateTimeOriginal: string | undefined;
  if (exifIfdOffset !== null && exifIfdOffset + 2 <= view.byteLength) {
    const exifCount = readUint16(view, exifIfdOffset, littleEndian);
    for (let i = 0; i < exifCount; i++) {
      const entryOffset = exifIfdOffset + 2 + i * 12;
      if (entryOffset + 12 > view.byteLength) break;
      const tag = readUint16(view, entryOffset, littleEndian);
      const type = readUint16(view, entryOffset + 2, littleEndian);
      const count = readUint32(view, entryOffset + 4, littleEndian);
      if ((tag === 0x9003 || tag === 0x9004) && type === 2) {
        const valOffset = getIfdTagValueOffset(
          view,
          tiffStart,
          entryOffset,
          type,
          count,
          littleEndian
        );
        const parsed = parseExifDateString(
          readAscii(view, valOffset, Math.min(count, 32))
        );
        if (parsed && (!dateTimeOriginal || tag === 0x9003)) {
          dateTimeOriginal = parsed;
        }
      }
    }
  }

  let latRef = 'N';
  let lngRef = 'E';
  let rawLat: number | null = null;
  let rawLng: number | null = null;
  let altRef = 0;
  let rawAltM: number | null = null;

  if (gpsIfdOffset !== null && gpsIfdOffset + 2 <= view.byteLength) {
    const gpsCount = readUint16(view, gpsIfdOffset, littleEndian);
    for (let i = 0; i < gpsCount; i++) {
      const entryOffset = gpsIfdOffset + 2 + i * 12;
      if (entryOffset + 12 > view.byteLength) break;
      const tag = readUint16(view, entryOffset, littleEndian);
      const type = readUint16(view, entryOffset + 2, littleEndian);
      const count = readUint32(view, entryOffset + 4, littleEndian);
      const valOffset = getIfdTagValueOffset(
        view,
        tiffStart,
        entryOffset,
        type,
        count,
        littleEndian
      );

      if (tag === 0x0001) {
        const ref = readAscii(view, valOffset, Math.min(count, 4)).toUpperCase();
        if (ref.startsWith('S')) latRef = 'S';
        else if (ref.startsWith('N')) latRef = 'N';
      } else if (tag === 0x0002 && count >= 3) {
        rawLat = readDmsCoordinates(view, valOffset, littleEndian);
      } else if (tag === 0x0003) {
        const ref = readAscii(view, valOffset, Math.min(count, 4)).toUpperCase();
        if (ref.startsWith('W')) lngRef = 'W';
        else if (ref.startsWith('E')) lngRef = 'E';
      } else if (tag === 0x0004 && count >= 3) {
        rawLng = readDmsCoordinates(view, valOffset, littleEndian);
      } else if (tag === 0x0005) {
        altRef = view.getUint8(valOffset);
      } else if (tag === 0x0006) {
        rawAltM = readRational(view, valOffset, littleEndian);
      }
    }
  }

  const takenAtIso = dateTimeOriginal ?? ifd0DateTime;
  const latSigned =
    rawLat !== null ? (latRef === 'S' ? -Math.abs(rawLat) : Math.abs(rawLat)) : null;
  const lngSigned =
    rawLng !== null ? (lngRef === 'W' ? -Math.abs(rawLng) : Math.abs(rawLng)) : null;

  const hasValidGps =
    latSigned !== null &&
    lngSigned !== null &&
    latSigned >= -90 &&
    latSigned <= 90 &&
    lngSigned >= -180 &&
    lngSigned <= 180 &&
    !(Math.abs(latSigned) < 0.00001 && Math.abs(lngSigned) < 0.00001);

  const elevationFt =
    rawAltM !== null && Number.isFinite(rawAltM)
      ? Math.round((altRef === 1 ? -rawAltM : rawAltM) * 3.28084)
      : undefined;

  if (hasValidGps) {
    return {
      lat: Number(latSigned!.toFixed(6)),
      lng: Number(lngSigned!.toFixed(6)),
      ...(elevationFt !== undefined ? {elevationFt} : {}),
      ...(takenAtIso ? {takenAtIso} : {}),
      source: 'exif-gps',
    };
  }

  if (takenAtIso) {
    return {
      takenAtIso,
      source: 'exif-time',
    };
  }

  return null;
}

export async function extractExifFromPhotoFile(
  file: File
): Promise<ExifPhotoMetadata> {
  try {
    // APP1 EXIF lives near the front of JPEG files (read first 512 KB)
    const slice = file.slice(0, 512 * 1024);
    const buffer = await slice.arrayBuffer();
    const parsed = parseExifFromBuffer(buffer);
    if (parsed) {
      return parsed;
    }
  } catch {
    // Ignore malformed EXIF and fall back to file modified timestamp
  }

  const fallbackIso =
    Number.isFinite(file.lastModified) && file.lastModified > 0
      ? new Date(file.lastModified).toISOString()
      : new Date().toISOString();

  return {
    takenAtIso: fallbackIso,
    source: 'file-time',
  };
}

/**
 * Matches a photo timestamp against recorded GPS points with timestamps,
 * linearly interpolating lat/lng when the photo lies between recorded points.
 */
export function matchPhotoTimestampToTrack(
  targetIso: string | undefined,
  trackPoints: LatLngPoint[]
): {lat: number; lng: number; diffSec: number} | null {
  if (!targetIso || trackPoints.length === 0) return null;
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return null;

  const timedPoints = trackPoints
    .filter((p): p is LatLngPoint & {timestamp: number} =>
      Number.isFinite(p.timestamp)
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (timedPoints.length === 0) return null;

  // Reject matches > 6 hours outside the recorded track window
  const maxWindowMs = 6 * 60 * 60 * 1000;
  const firstTs = timedPoints[0].timestamp;
  const lastTs = timedPoints[timedPoints.length - 1].timestamp;
  if (targetMs < firstTs - maxWindowMs || targetMs > lastTs + maxWindowMs) {
    return null;
  }

  if (targetMs <= firstTs) {
    return {
      lat: timedPoints[0].lat,
      lng: timedPoints[0].lng,
      diffSec: Math.round((firstTs - targetMs) / 1000),
    };
  }
  if (targetMs >= lastTs) {
    const last = timedPoints[timedPoints.length - 1];
    return {
      lat: last.lat,
      lng: last.lng,
      diffSec: Math.round((targetMs - lastTs) / 1000),
    };
  }

  for (let i = 1; i < timedPoints.length; i++) {
    const prev = timedPoints[i - 1];
    const curr = timedPoints[i];
    if (targetMs >= prev.timestamp && targetMs <= curr.timestamp) {
      const span = Math.max(1, curr.timestamp - prev.timestamp);
      const t = (targetMs - prev.timestamp) / span;
      return {
        lat: Number((prev.lat + (curr.lat - prev.lat) * t).toFixed(6)),
        lng: Number((prev.lng + (curr.lng - prev.lng) * t).toFixed(6)),
        diffSec: Math.round(
          Math.min(targetMs - prev.timestamp, curr.timestamp - targetMs) / 1000
        ),
      };
    }
  }

  return null;
}
