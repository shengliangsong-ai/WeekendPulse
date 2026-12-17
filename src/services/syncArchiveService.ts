import JSZip from 'jszip';
import {idbCache} from './indexedDb';
import type {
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
  URL.revokeObjectURL(url);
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

/**
 * Exports one or more tracking sessions (metadata, GPS points, GPX, and all binary
 * photo/video blobs + SHA-256 manifest) into a portable .zip archive for Phone -> Laptop transfer.
 */
export async function exportSessionsToZipArchive(
  sessionIds: string[]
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

    const [points, mediaList] = await Promise.all([
      idbCache.getGpsPointsForSession(id),
      idbCache.getMediaForSession(id),
    ]);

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

    importedSessions.push(session);
    totalPoints += points.length;
    totalMedia += mediaRecords.length;
  }

  return {importedSessions, totalPoints, totalMedia};
}
