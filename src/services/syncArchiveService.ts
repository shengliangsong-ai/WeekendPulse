import JSZip from 'jszip';
import {recordBackupTimestamp} from './backupStatus';
import {parseFitBufferToTrackingSession} from './fitParser';
import {idbCache} from './indexedDb';
import {resolveApiUrl} from './nativeBridge';
import type {
  ActivityType,
  GpsPointRecord,
  MediaRecord,
  SyncJobRecord,
  TrackingSession,
} from '../types/tracking';

export interface PortableArchiveManifest {
  schema: 'weekend-pulse-archive-v3';
  exportedAt: string;
  sessionIds: string[];
  files: Array<{
    path: string;
    sha256: string;
    bytes: number;
  }>;
}

async function computeSha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const raw =
    data instanceof Uint8Array
      ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
      : data;
  const hashBuf = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildTrackingGpxXml(
  session: TrackingSession,
  points: GpsPointRecord[]
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(session.title)}</name><time>${new Date(
      session.startTime
    ).toISOString()}</time></metadata>`,
    '  <trk>',
    `    <name>${escapeXml(session.title)}</name>`,
    '    <trkseg>',
  ];
  for (const pt of points) {
    const ele = pt.altitude !== null ? `<ele>${pt.altitude.toFixed(1)}</ele>` : '';
    const time = `<time>${new Date(pt.timestamp).toISOString()}</time>`;
    lines.push(
      `      <trkpt lat="${pt.latitude.toFixed(6)}" lon="${pt.longitude.toFixed(
        6
      )}">${ele}${time}</trkpt>`
    );
  }
  lines.push('    </trkseg>', '  </trk>', '</gpx>');
  return lines.join('\n');
}

export function downloadGpxForSession(
  session: TrackingSession,
  points: GpsPointRecord[]
): void {
  const xml = buildTrackingGpxXml(session, points);
  const blob = new Blob([xml], {type: 'application/gpx+xml'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${session.id}.gpx`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function extensionFromMime(mimeType: string, fallbackType: 'photo' | 'video'): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('quicktime') || lower.includes('mov')) return 'mov';
  return fallbackType === 'video' ? 'webm' : 'jpg';
}

export interface ExportArchiveOptions {
  excludeVideos?: boolean;
}

/**
 * Exports one or more tracking sessions (metadata, GPS points, GPX, and media blobs
 * + SHA-256 manifest) into a portable .zip archive for Phone -> Laptop transfer.
 */
export async function exportSessionsToZipArchive(
  sessionIds: string[],
  options?: ExportArchiveOptions
): Promise<{blob: Blob; fileName: string; totalFiles: number; manifestChecksum: string}> {
  const zip = new JSZip();
  const manifestFiles: PortableArchiveManifest['files'] = [];
  const exportedIds: string[] = [];

  const addFileWithChecksum = async (
    filePath: string,
    content: string | Blob
  ): Promise<void> => {
    const bytes =
      typeof content === 'string'
        ? new TextEncoder().encode(content)
        : new Uint8Array(await content.arrayBuffer());
    const sha256 = await computeSha256Hex(bytes);
    zip.file(filePath, bytes);
    manifestFiles.push({
      path: filePath,
      sha256,
      bytes: bytes.byteLength,
    });
  };

  for (const id of sessionIds) {
    const session = await idbCache.getTrackingSession(id);
    if (!session) continue;
    exportedIds.push(id);

    const [points, rawMediaList] = await Promise.all([
      idbCache.getGpsPointsForSession(id),
      idbCache.getMediaForSession(id),
    ]);
    const mediaList = options?.excludeVideos
      ? rawMediaList.filter((m) => m.mediaType !== 'video')
      : rawMediaList;

    const prefix = `sessions/${id}`;
    await addFileWithChecksum(`${prefix}/trip.json`, JSON.stringify(session, null, 2));
    await addFileWithChecksum(`${prefix}/points.json`, JSON.stringify(points));
    await addFileWithChecksum(`${prefix}/route.gpx`, buildTrackingGpxXml(session, points));

    // Save media index without blob payloads + each binary media file
    const mediaManifest = mediaList.map((m) => {
      const ext = extensionFromMime(m.mimeType, m.mediaType);
      return {
        ...m,
        blob: undefined,
        archivePath: `${prefix}/media/${m.id}.${ext}`,
      };
    });
    await addFileWithChecksum(
      `${prefix}/media/index.json`,
      JSON.stringify(mediaManifest, null, 2)
    );

    for (const m of mediaList) {
      const ext = extensionFromMime(m.mimeType, m.mediaType);
      await addFileWithChecksum(`${prefix}/media/${m.id}.${ext}`, m.blob);
    }

    if (!options?.excludeVideos) {
      const savedVideo = await idbCache.getVideo(id).catch(() => null);
      if (savedVideo?.blob) {
        const recapExt = extensionFromMime(savedVideo.mimeType || savedVideo.blob.type, 'video');
        const recapPath = `${prefix}/recap-video.${recapExt}`;
        await addFileWithChecksum(recapPath, savedVideo.blob);
        await addFileWithChecksum(
          `${prefix}/recap-video.json`,
          JSON.stringify(
            {
              eventId: id,
              mimeType: savedVideo.mimeType || savedVideo.blob.type || 'video/webm',
              createdAt: savedVideo.createdAt,
              durationSec: savedVideo.durationSec,
              isMp4: savedVideo.isMp4 ?? (savedVideo.mimeType || '').includes('mp4'),
              archivePath: recapPath,
            },
            null,
            2
          )
        );
      }
    }
  }

  const manifest: PortableArchiveManifest = {
    schema: 'weekend-pulse-archive-v3',
    exportedAt: new Date().toISOString(),
    sessionIds: exportedIds,
    files: manifestFiles,
  };
  const manifestStr = JSON.stringify(manifest, null, 2);
  zip.file('manifest.json', manifestStr);
  const manifestChecksum = await computeSha256Hex(
    new TextEncoder().encode(manifestStr)
  );

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: {level: 4},
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName =
    exportedIds.length === 1
      ? `${exportedIds[0]}-portable.zip`
      : `weekend-pulse-trips-${dateStamp}.zip`;

  for (const id of exportedIds) {
    const job: SyncJobRecord = {
      id: `sync-export-${id}-${Date.now()}`,
      trackingId: id,
      direction: 'export',
      status: 'completed',
      lastSyncTime: Date.now(),
      checksum: manifestChecksum,
      fileCount: manifestFiles.length,
    };
    await idbCache.saveSyncJob(job);
  }

  if (exportedIds.length > 0) {
    recordBackupTimestamp('zip', exportedIds.length);
  }

  return {
    blob: zipBlob,
    fileName,
    totalFiles: manifestFiles.length + 1,
    manifestChecksum,
  };
}

/**
 * Validates and imports a portable Weekend Pulse ZIP archive on a target device (e.g. Laptop),
 * verifying SHA-256 checksums for every file before committing transactionally to IndexedDB.
 */
export async function importSessionsFromZipArchive(file: File): Promise<{
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const manifestEntry = zip.file('manifest.json');
  if (!manifestEntry) {
    throw new Error('Archive is missing manifest.json. Select a Weekend Pulse ZIP export.');
  }

  const manifestRaw = await manifestEntry.async('string');
  const manifest = JSON.parse(manifestRaw) as PortableArchiveManifest;
  if (
    manifest.schema !== 'weekend-pulse-archive-v3' ||
    !Array.isArray(manifest.sessionIds) ||
    !Array.isArray(manifest.files)
  ) {
    throw new Error('Unsupported archive schema version.');
  }

  // Verify every SHA-256 checksum before mutating IndexedDB
  const fileChecksums = new Map<string, string>();
  for (const entry of manifest.files) {
    const zf = zip.file(entry.path);
    if (!zf) {
      throw new Error(`Integrity check failed: missing ${entry.path}`);
    }
    const bytes = await zf.async('uint8array');
    const actualSha = await computeSha256Hex(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(`Checksum mismatch on ${entry.path}. File may be corrupted.`);
    }
    fileChecksums.set(entry.path, actualSha);
  }

  const importedSessions: TrackingSession[] = [];
  let totalPoints = 0;
  let totalMedia = 0;

  for (const sid of manifest.sessionIds) {
    const prefix = `sessions/${sid}`;
    const tripFile = zip.file(`${prefix}/trip.json`);
    const pointsFile = zip.file(`${prefix}/points.json`);
    const mediaIndexFile = zip.file(`${prefix}/media/index.json`);
    if (!tripFile || !pointsFile) continue;

    const session = JSON.parse(await tripFile.async('string')) as TrackingSession;
    const points = JSON.parse(await pointsFile.async('string')) as GpsPointRecord[];

    const mediaRecords: MediaRecord[] = [];
    if (mediaIndexFile) {
      const idxList = JSON.parse(
        await mediaIndexFile.async('string')
      ) as Array<Omit<MediaRecord, 'blob'> & {archivePath: string}>;
      for (const item of idxList) {
        const mediaEntry = zip.file(item.archivePath);
        if (!mediaEntry) continue;
        const rawBytes = await mediaEntry.async('uint8array');
        const copy = new Uint8Array(rawBytes.byteLength);
        copy.set(rawBytes);
        const blob = new Blob([copy.buffer], {
          type: item.mimeType || 'application/octet-stream',
        });
        const {archivePath: _ignored, ...rest} = item;
        mediaRecords.push({
          ...rest,
          blob,
        });
      }
    }

    const syncJob: SyncJobRecord = {
      id: `sync-import-${sid}-${Date.now()}`,
      trackingId: sid,
      direction: 'import',
      status: 'completed',
      lastSyncTime: Date.now(),
      checksum: fileChecksums.get(`${prefix}/trip.json`) ?? '',
      fileCount: 3 + mediaRecords.length,
    };

    await idbCache.importSessionBundle({
      session,
      points,
      media: mediaRecords,
      syncJob,
    });

    const recapMetaFile = zip.file(`${prefix}/recap-video.json`);
    if (recapMetaFile) {
      try {
        const recapMeta = JSON.parse(await recapMetaFile.async('string')) as {
          mimeType?: string;
          createdAt?: string;
          durationSec?: number;
          isMp4?: boolean;
          archivePath?: string;
        };
        if (recapMeta.archivePath) {
          const recapEntry = zip.file(recapMeta.archivePath);
          if (recapEntry) {
            const rawBytes = await recapEntry.async('uint8array');
            const copy = new Uint8Array(rawBytes.byteLength);
            copy.set(rawBytes);
            const blob = new Blob([copy.buffer], {
              type: recapMeta.mimeType || 'video/webm',
            });
            await idbCache.saveVideo({
              eventId: session.id,
              blob,
              mimeType: recapMeta.mimeType || 'video/webm',
              createdAt: recapMeta.createdAt || new Date().toISOString(),
              durationSec: recapMeta.durationSec ?? 0,
              isMp4: recapMeta.isMp4 ?? (recapMeta.mimeType || '').includes('mp4'),
            });
          }
        }
      } catch {
        // Keep core session import intact if optional recap video metadata is unreadable
      }
    }

    importedSessions.push(session);
    totalPoints += points.length;
    totalMedia += mediaRecords.length;
  }

  return {importedSessions, totalPoints, totalMedia};
}

/**
 * Parses a standard .gpx file (Apple Watch, Garmin, Strava, Komoot, or Weekend Pulse GPX)
 * into a TrackingSession + GpsPointRecord array and stores it locally in IndexedDB.
 */
export async function importGpxFileToTrackingSession(file: File): Promise<{
  session: TrackingSession;
  pointsCount: number;
}> {
  const xmlText = await file.text();
  if (typeof DOMParser === 'undefined') {
    throw new Error('GPX import requires a browser DOMParser.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid GPX XML file.');
  }

  const trkName =
    doc.querySelector('trk > name')?.textContent?.trim() ||
    doc.querySelector('metadata > name')?.textContent?.trim() ||
    file.name.replace(/\.gpx$/i, '');

  const trkpts = Array.from(doc.querySelectorAll('trkpt'));
  if (trkpts.length === 0) {
    throw new Error('No <trkpt> GPS trackpoints found in this GPX file.');
  }

  const now = Date.now();
  const sessionId = `gpx-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const points: GpsPointRecord[] = [];
  let totalDistanceM = 0;
  let maxSpeedMps = 0;
  let hrSum = 0;
  let hrCount = 0;
  let maxHr: number | null = null;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const distMeters = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
  };

  let prevLat: number | null = null;
  let prevLon: number | null = null;
  let prevTs: number | null = null;

  trkpts.forEach((node, idx) => {
    const lat = Number(node.getAttribute('lat'));
    const lon = Number(node.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    const eleText = node.querySelector('ele')?.textContent;
    const alt =
      eleText !== null && eleText !== undefined && Number.isFinite(Number(eleText))
        ? Number(Number(eleText).toFixed(1))
        : null;

    const timeText = node.querySelector('time')?.textContent;
    const parsedTs = timeText ? Date.parse(timeText) : NaN;
    const timestamp = Number.isFinite(parsedTs) ? parsedTs : now + idx * 5000;

    // Parse optional Garmin/Strava HR extensions (<hr> or <gpxtpx:hr>)
    const hrNode = node.querySelector('hr, gpxtpx\\:hr');
    const hrRaw = hrNode?.textContent ? Number(hrNode.textContent) : NaN;
    const heartRateBpm =
      Number.isFinite(hrRaw) && hrRaw >= 30 && hrRaw <= 240
        ? Math.round(hrRaw)
        : null;
    if (heartRateBpm !== null) {
      hrSum += heartRateBpm;
      hrCount += 1;
      maxHr = maxHr === null ? heartRateBpm : Math.max(maxHr, heartRateBpm);
    }

    let speed: number | null = 0;
    if (prevLat !== null && prevLon !== null && prevTs !== null) {
      const segM = distMeters(prevLat, prevLon, lat, lon);
      totalDistanceM += segM;
      const dtSec = Math.max(1, (timestamp - prevTs) / 1000);
      const v = segM / dtSec;
      if (v <= 58) {
        speed = Number(v.toFixed(2));
        if (speed > maxSpeedMps) maxSpeedMps = speed;
      }
    }

    prevLat = lat;
    prevLon = lon;
    prevTs = timestamp;

    points.push({
      id: `pt-${sessionId}-${idx}`,
      trackingId: sessionId,
      timestamp,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      altitude: alt,
      accuracy: 10,
      altitudeAccuracy: null,
      speed,
      heading: null,
      elevationSource: alt !== null ? 'cached-profile' : 'unavailable',
      ...(heartRateBpm !== null ? {heartRateBpm} : {}),
    });
  });

  if (points.length === 0) {
    throw new Error('No valid coordinates found in GPX file.');
  }

  const startTime = points[0].timestamp;
  const endTime = points[points.length - 1].timestamp;
  const totalDurationSec = Math.max(1, Math.round((endTime - startTime) / 1000));
  const avgSpeedMps =
    totalDistanceM > 0 ? Number((totalDistanceM / totalDurationSec).toFixed(2)) : 0;

  let gainM = 0;
  let lossM = 0;
  let lastElev: number | null = null;
  for (const pt of points) {
    if (pt.altitude === null) continue;
    if (lastElev === null) {
      lastElev = pt.altitude;
      continue;
    }
    const diff = pt.altitude - lastElev;
    if (diff >= 1.8) {
      gainM += diff;
      lastElev = pt.altitude;
    } else if (diff <= -1.8) {
      lossM += Math.abs(diff);
      lastElev = pt.altitude;
    }
  }

  const lastPointWithElev = [...points].reverse().find((p) => p.altitude !== null);
  const session: TrackingSession = {
    id: sessionId,
    title: trkName || 'Imported GPX Trip',
    status: 'COMPLETED',
    startTime,
    endTime,
    pausedTotalMs: 0,
    lastUpdated: now,
    totalDurationSec,
    totalDistanceM: Number(totalDistanceM.toFixed(1)),
    averageSpeedMps: avgSpeedMps,
    maximumSpeedMps: Number(maxSpeedMps.toFixed(2)),
    elevationGainM: Number(gainM.toFixed(1)),
    elevationLossM: Number(lossM.toFixed(1)),
    currentElevationM: lastPointWithElev?.altitude ?? null,
    elevationSource: lastPointWithElev ? 'cached-profile' : 'unavailable',
    startCoordinates: {
      latitude: points[0].latitude,
      longitude: points[0].longitude,
    },
    endCoordinates: {
      latitude: points[points.length - 1].latitude,
      longitude: points[points.length - 1].longitude,
    },
    ...(hrCount > 0 ? {avgHeartRateBpm: Math.round(hrSum / hrCount), maxHeartRateBpm: maxHr} : {}),
    schemaVersion: 3,
  };

  await idbCache.importSessionBundle({
    session,
    points,
    media: [],
  });

  return {session, pointsCount: points.length};
}

export async function importTcxFileToTrackingSession(file: File): Promise<{
  session: TrackingSession;
  pointsCount: number;
}> {
  const xmlText = await file.text();
  if (typeof DOMParser === 'undefined') {
    throw new Error('TCX import requires a browser DOMParser.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid TCX XML file.');
  }

  const activityNode = doc.querySelector('Activity');
  const sportRaw = (activityNode?.getAttribute('Sport') || '').toLowerCase();
  const activityType: ActivityType = sportRaw.includes('run')
    ? 'run'
    : sportRaw.includes('bik') || sportRaw.includes('cycl')
      ? 'ride'
      : sportRaw.includes('hik')
        ? 'hike'
        : sportRaw.includes('walk')
          ? 'walk'
          : 'other';

  const notesTitle = activityNode?.querySelector('Notes')?.textContent?.trim();
  const trkName =
    notesTitle ||
    file.name.replace(/\.tcx$/i, '') ||
    `Imported ${activityType.toUpperCase()} TCX`;

  const trackpoints = Array.from(doc.querySelectorAll('Trackpoint'));
  if (trackpoints.length === 0) {
    throw new Error('No <Trackpoint> elements found in this TCX file.');
  }

  const now = Date.now();
  const sessionId = `tcx-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const points: GpsPointRecord[] = [];
  let totalDistanceM = 0;
  let maxSpeedMps = 0;
  let hrSum = 0;
  let hrCount = 0;
  let maxHr: number | null = null;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const distMeters = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
  };

  let prevLat: number | null = null;
  let prevLon: number | null = null;
  let prevTs: number | null = null;

  trackpoints.forEach((node, idx) => {
    const latText = node.querySelector('Position > LatitudeDegrees')?.textContent;
    const lonText = node.querySelector('Position > LongitudeDegrees')?.textContent;
    const lat = latText ? Number(latText) : NaN;
    const lon = lonText ? Number(lonText) : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    const altText = node.querySelector('AltitudeMeters')?.textContent;
    const alt =
      altText !== null && altText !== undefined && Number.isFinite(Number(altText))
        ? Number(Number(altText).toFixed(1))
        : null;

    const timeText = node.querySelector('Time')?.textContent;
    const parsedTs = timeText ? Date.parse(timeText) : NaN;
    const timestamp = Number.isFinite(parsedTs) ? parsedTs : now + idx * 5000;

    const hrText = node.querySelector('HeartRateBpm > Value')?.textContent;
    const hrRaw = hrText ? Number(hrText) : NaN;
    const heartRateBpm =
      Number.isFinite(hrRaw) && hrRaw >= 30 && hrRaw <= 240 ? Math.round(hrRaw) : null;
    if (heartRateBpm !== null) {
      hrSum += heartRateBpm;
      hrCount += 1;
      maxHr = maxHr === null ? heartRateBpm : Math.max(maxHr, heartRateBpm);
    }

    let speed: number | null = 0;
    if (prevLat !== null && prevLon !== null && prevTs !== null) {
      const segM = distMeters(prevLat, prevLon, lat, lon);
      totalDistanceM += segM;
      const dtSec = Math.max(1, (timestamp - prevTs) / 1000);
      const v = segM / dtSec;
      if (v <= 58) {
        speed = Number(v.toFixed(2));
        if (speed > maxSpeedMps) maxSpeedMps = speed;
      }
    }

    prevLat = lat;
    prevLon = lon;
    prevTs = timestamp;

    points.push({
      id: `pt-${sessionId}-${idx}`,
      trackingId: sessionId,
      timestamp,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lon.toFixed(6)),
      altitude: alt,
      accuracy: 10,
      altitudeAccuracy: null,
      speed,
      heading: null,
      elevationSource: alt !== null ? 'cached-profile' : 'unavailable',
      ...(heartRateBpm !== null ? {heartRateBpm} : {}),
    });
  });

  if (points.length === 0) {
    throw new Error('No valid GPS coordinates found in TCX file.');
  }

  let caloriesEst: number | undefined;
  const lapCalories = Array.from(doc.querySelectorAll('Lap > Calories'));
  if (lapCalories.length > 0) {
    const sumCal = lapCalories.reduce((acc, el) => acc + (Number(el.textContent) || 0), 0);
    if (sumCal > 0) caloriesEst = Math.round(sumCal);
  }

  const startTime = points[0].timestamp;
  const endTime = points[points.length - 1].timestamp;
  const totalDurationSec = Math.max(1, Math.round((endTime - startTime) / 1000));
  const avgSpeedMps =
    totalDistanceM > 0 ? Number((totalDistanceM / totalDurationSec).toFixed(2)) : 0;

  let gainM = 0;
  let lossM = 0;
  let lastElev: number | null = null;
  for (const pt of points) {
    if (pt.altitude === null) continue;
    if (lastElev === null) {
      lastElev = pt.altitude;
      continue;
    }
    const diff = pt.altitude - lastElev;
    if (diff >= 1.8) {
      gainM += diff;
      lastElev = pt.altitude;
    } else if (diff <= -1.8) {
      lossM += Math.abs(diff);
      lastElev = pt.altitude;
    }
  }

  const lastPointWithElev = [...points].reverse().find((p) => p.altitude !== null);
  const session: TrackingSession = {
    id: sessionId,
    title: trkName,
    activityType,
    status: 'COMPLETED',
    startTime,
    endTime,
    pausedTotalMs: 0,
    lastUpdated: now,
    totalDurationSec,
    totalDistanceM: Number(totalDistanceM.toFixed(1)),
    averageSpeedMps: avgSpeedMps,
    maximumSpeedMps: Number(maxSpeedMps.toFixed(2)),
    elevationGainM: Number(gainM.toFixed(1)),
    elevationLossM: Number(lossM.toFixed(1)),
    currentElevationM: lastPointWithElev?.altitude ?? null,
    elevationSource: lastPointWithElev ? 'cached-profile' : 'unavailable',
    startCoordinates: {
      latitude: points[0].latitude,
      longitude: points[0].longitude,
    },
    endCoordinates: {
      latitude: points[points.length - 1].latitude,
      longitude: points[points.length - 1].longitude,
    },
    ...(caloriesEst ? {caloriesEst} : {}),
    ...(hrCount > 0 ? {avgHeartRateBpm: Math.round(hrSum / hrCount), maxHeartRateBpm: maxHr} : {}),
    schemaVersion: 3,
  };

  await idbCache.importSessionBundle({
    session,
    points,
    media: [],
  });

  return {session, pointsCount: points.length};
}

export async function importFitFileToTrackingSession(file: File): Promise<{
  session: TrackingSession;
  pointsCount: number;
}> {
  const buf = await file.arrayBuffer();
  const {session, points} = parseFitBufferToTrackingSession(buf, file.name);
  await idbCache.importSessionBundle({
    session,
    points,
    media: [],
  });
  return {session, pointsCount: points.length};
}

const CHUNKED_UPLOAD_THRESHOLD_BYTES = 8 * 1024 * 1024; // Switch to chunked upload above 8 MB
const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB chunks

/**
 * Bundles selected sessions into a SHA-256 verified ZIP and uploads to the temporary
 * 6-digit Transfer Relay (using chunked upload for large archives up to 250 MB).
 */
export async function sendSessionsToTransferRelay(
  sessionIds: string[],
  options?: ExportArchiveOptions & {onProgress?: (pct: number) => void}
): Promise<{
  code: string;
  expiresAt: number;
  bytes: number;
  fileName: string;
  totalFiles: number;
}> {
  if (sessionIds.length === 0) {
    throw new Error('Select at least one trip to send.');
  }
  const exported = await exportSessionsToZipArchive(sessionIds, {
    excludeVideos: options?.excludeVideos,
  });

  // Chunked path for large trips with video clips
  if (exported.blob.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
    const totalChunks = Math.ceil(exported.blob.size / UPLOAD_CHUNK_BYTES);
    const initRes = await fetch(resolveApiUrl('/api/sync-relay/init'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        totalBytes: exported.blob.size,
        totalChunks,
      }),
    });
    const initBody = (await initRes.json().catch(() => ({}))) as {
      code?: string;
      expiresAt?: number;
      error?: string;
    };
    if (!initRes.ok || !initBody.code) {
      throw new Error(
        initBody.error || 'Could not start large transfer upload. Try Export ZIP instead.'
      );
    }

    const code = initBody.code;
    for (let i = 0; i < totalChunks; i++) {
      const start = i * UPLOAD_CHUNK_BYTES;
      const end = Math.min(exported.blob.size, start + UPLOAD_CHUNK_BYTES);
      const chunk = exported.blob.slice(start, end);
      const chunkRes = await fetch(resolveApiUrl(`/api/sync-relay/${code}/chunk?index=${i}`), {
        method: 'POST',
        headers: {'Content-Type': 'application/octet-stream'},
        body: chunk,
      });
      if (!chunkRes.ok) {
        const err = (await chunkRes.json().catch(() => ({}))) as {error?: string};
        throw new Error(err.error || `Upload interrupted at chunk ${i + 1}/${totalChunks}.`);
      }
      options?.onProgress?.(Math.min(95, Math.round(((i + 1) / totalChunks) * 95)));
    }

    const doneRes = await fetch(resolveApiUrl(`/api/sync-relay/${code}/complete`), {method: 'POST'});
    const doneBody = (await doneRes.json().catch(() => ({}))) as {
      code?: string;
      expiresAt?: number;
      bytes?: number;
      error?: string;
    };
    if (!doneRes.ok || !doneBody.code) {
      throw new Error(doneBody.error || 'Failed finalizing transfer archive.');
    }
    options?.onProgress?.(100);
    recordBackupTimestamp('relay', sessionIds.length);
    return {
      code: doneBody.code,
      expiresAt: doneBody.expiresAt ?? Date.now() + 30 * 60 * 1000,
      bytes: doneBody.bytes ?? exported.blob.size,
      fileName: exported.fileName,
      totalFiles: exported.totalFiles,
    };
  }

  // Fast single-POST path for smaller archives
  const res = await fetch(resolveApiUrl('/api/sync-relay'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/zip',
    },
    body: exported.blob,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    code?: string;
    expiresAt?: number;
    bytes?: number;
    error?: string;
  };
  if (!res.ok || !payload.code) {
    throw new Error(
      payload.error || `Transfer upload failed (${res.status}). Use Export ZIP instead.`
    );
  }
  options?.onProgress?.(100);
  recordBackupTimestamp('relay', sessionIds.length);

  return {
    code: payload.code,
    expiresAt: payload.expiresAt ?? Date.now() + 30 * 60 * 1000,
    bytes: payload.bytes ?? exported.blob.size,
    fileName: exported.fileName,
    totalFiles: exported.totalFiles,
  };
}

/**
 * Downloads a trip archive by 6-digit Transfer Code from the server relay,
 * verifies all SHA-256 file checksums, and commits sessions + media into IndexedDB.
 */
export async function receiveSessionsFromTransferRelay(rawCode: string): Promise<{
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
}> {
  const code = rawCode.replace(/\D/g, '').slice(0, 6);
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Enter the 6-digit transfer code shown on your phone.');
  }

  const res = await fetch(resolveApiUrl(`/api/sync-relay/${code}`));
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {error?: string};
    throw new Error(errBody.error || `Unable to retrieve transfer ${code}.`);
  }

  const zipBlob = await res.blob();
  const file = new File([zipBlob], `weekend-pulse-sync-${code}.zip`, {
    type: 'application/zip',
  });
  return importSessionsFromZipArchive(file);
}

