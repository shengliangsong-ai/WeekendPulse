import JSZip from 'jszip';
import {recordBackupTimestamp} from './backupStatus';
import {parseFitBufferToTrackingSession} from './fitParser';
import {idbCache} from './indexedDb';
import {resolveApiUrl} from './nativeBridge';
import {
  decryptTransferBlob,
  encryptBlobForTransfer,
  generateRandomTokenHex,
  generateTransferKeyBase64Url,
  isEncryptedPayloadBytes,
  sha256Hex,
} from './syncCrypto';
import {
  applySettingsSyncPayload,
  buildSettingsSyncPayload,
  clearDeletedTripTombstones,
  computeMediaFingerprints,
  computePointsHash,
  computeRecapFingerprint,
  computeSettingsHash,
  computeTripDeltaPlan,
  computeTripMetaHash,
  describeTripDeltaPlan,
  loadDeletedTripTombstones,
  loadLastSyncedSettingsHash,
  loadSyncedTripSnapshots,
  saveLastSyncedSettingsHash,
  saveTripSyncSnapshots,
  type DeletedTripTombstone,
  type TripSyncSnapshot,
} from './syncSettingsBundle';
import {generateTripUuid} from './tripId';
import type {
  ActivityType,
  GpsPointRecord,
  MediaRecord,
  SyncJobRecord,
  TrackingSession,
} from '../types/tracking';

export interface PortableSessionDeltaMeta {
  mode: 'full' | 'delta';
  includeMeta: boolean;
  includePoints: boolean;
  changedMediaIds: string[];
  removedMediaIds: string[];
  includeRecap: boolean;
  removedRecap: boolean;
}

export interface PortableArchiveManifest {
  schema: 'weekend-pulse-archive-v3';
  exportedAt: string;
  sessionIds: string[];
  sessionDeltas?: Record<string, PortableSessionDeltaMeta>;
  deletedTrips?: DeletedTripTombstone[];
  files: Array<{
    path: string;
    sha256: string;
    bytes: number;
  }>;
}

export interface SyncConflictRecord {
  sessionId: string;
  title: string;
  localSession: TrackingSession;
  incomingSession: TrackingSession;
  localUpdatedAt: number;
  incomingUpdatedAt: number;
  kept: 'local' | 'incoming';
}

export interface TripChangePreview {
  sessionId: string;
  title: string;
  mode: 'full' | 'delta' | 'skip';
  labels: string[];
  estimatedBytes: number;
}

export interface SyncChangesPreviewResult {
  items: TripChangePreview[];
  totalEstimatedBytes: number;
  settingsChanged: boolean;
  deletedTripCount: number;
}

export class NothingChangedError extends Error {
  public readonly skippedIds: string[];
  constructor(skippedIds: string[]) {
    super(
      skippedIds.length === 1
        ? 'No changes detected on this trip since the last sync — nothing needed to send.'
        : `No changes detected on ${skippedIds.length} trip(s) since the last sync — nothing needed to send.`
    );
    this.name = 'NothingChangedError';
    this.skippedIds = skippedIds;
  }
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
  includeSettings?: boolean;
  includeDeletions?: boolean;
  /** When false (used by live device sync), only changed parts since the last sync snapshot are packed. Defaults to true for standalone ZIP backups. */
  forceFull?: boolean;
  /** When true, caller commits snapshots after upload completes (prevents marking failed uploads as synced). */
  deferMarkSynced?: boolean;
}

export interface ExportArchiveResult {
  blob: Blob;
  fileName: string;
  totalFiles: number;
  manifestChecksum: string;
  exportedIds: string[];
  skippedUnchangedIds: string[];
  deltaTripCount: number;
  fullTripCount: number;
  deltaPartsSummary: string[];
  snapshots: Record<string, TripSyncSnapshot>;
  settingsHash: string | null;
  settingsIncluded: boolean;
  deletedTripsIncluded: DeletedTripTombstone[];
}

/**
 * Exports one or more tracking sessions into a portable .zip archive with SHA-256 manifest.
 * For standalone backups (`forceFull !== false`), every trip is packed in full.
 * For smart device sync (`forceFull === false`), unchanged trips are skipped and edited
 * trips pack ONLY the changed parts (metadata, GPS points, changed/removed media, or recap).
 */
export async function exportSessionsToZipArchive(
  sessionIds: string[],
  options?: ExportArchiveOptions
): Promise<ExportArchiveResult> {
  const forceFull = options?.forceFull ?? true;
  const previousSnapshots = forceFull ? {} : loadSyncedTripSnapshots();
  const zip = new JSZip();
  const manifestFiles: PortableArchiveManifest['files'] = [];
  const exportedIds: string[] = [];
  const skippedUnchangedIds: string[] = [];
  const sessionDeltas: Record<string, PortableSessionDeltaMeta> = {};
  const nextSnapshots: Record<string, TripSyncSnapshot> = {};
  const deltaPartsSummary: string[] = [];
  let deltaTripCount = 0;
  let fullTripCount = 0;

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

    const [points, rawMediaList, savedVideo] = await Promise.all([
      idbCache.getGpsPointsForSession(id),
      idbCache.getMediaForSession(id),
      options?.excludeVideos ? Promise.resolve(null) : idbCache.getVideo(id).catch(() => null),
    ]);
    const mediaList = options?.excludeVideos
      ? rawMediaList.filter((m) => m.mediaType !== 'video')
      : rawMediaList;

    const prevSnap = previousSnapshots[id] ?? null;
    const [metaHash, pointsHash] = await Promise.all([
      computeTripMetaHash(session),
      computePointsHash(points),
    ]);
    const mediaFingerprints = computeMediaFingerprints(mediaList);
    // Preserve previously-synced video fingerprints when sending with excludeVideos=true
    // so we don't accidentally mark videos as deleted or forget they were already synced.
    if (options?.excludeVideos && prevSnap) {
      for (const [mid, fp] of Object.entries(prevSnap.mediaFingerprints)) {
        if (fp.includes(':video:') && !(mid in mediaFingerprints)) {
          const stillExistsLocally = rawMediaList.some((m) => m.id === mid);
          if (stillExistsLocally) {
            mediaFingerprints[mid] = fp;
          }
        }
      }
    }
    const recapFingerprint = options?.excludeVideos
      ? prevSnap?.recapFingerprint ?? null
      : computeRecapFingerprint(savedVideo);

    const contentState = {
      metaHash,
      pointsCount: points.length,
      pointsHash,
      mediaFingerprints,
      recapFingerprint,
    };
    const plan = computeTripDeltaPlan(contentState, prevSnap, {
      forceFull,
      excludeVideos: options?.excludeVideos,
    });

    if (plan.mode === 'skip') {
      skippedUnchangedIds.push(id);
      nextSnapshots[id] = {
        ...contentState,
        syncedAt: Date.now(),
      };
      continue;
    }

    exportedIds.push(id);
    nextSnapshots[id] = {
      ...contentState,
      syncedAt: Date.now(),
    };
    sessionDeltas[id] = {
      mode: plan.mode,
      includeMeta: plan.includeMeta,
      includePoints: plan.includePoints,
      changedMediaIds: plan.changedMediaIds,
      removedMediaIds: plan.removedMediaIds,
      includeRecap: plan.includeRecap,
      removedRecap: plan.removedRecap,
    };
    if (plan.mode === 'delta') {
      deltaTripCount += 1;
      for (const part of describeTripDeltaPlan(plan)) {
        if (!deltaPartsSummary.includes(part)) deltaPartsSummary.push(part);
      }
    } else {
      fullTripCount += 1;
    }

    const prefix = `sessions/${id}`;
    if (plan.includeMeta) {
      await addFileWithChecksum(`${prefix}/trip.json`, JSON.stringify(session, null, 2));
    }
    if (plan.includePoints) {
      await addFileWithChecksum(`${prefix}/points.json`, JSON.stringify(points));
      await addFileWithChecksum(`${prefix}/route.gpx`, buildTrackingGpxXml(session, points));
    }

    if (plan.changedMediaIds.length > 0 || plan.mode === 'full') {
      const changedSet = new Set(plan.changedMediaIds);
      const mediaToPack =
        plan.mode === 'full' ? mediaList : mediaList.filter((m) => changedSet.has(m.id));
      const mediaManifest = mediaToPack.map((m) => {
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

      for (const m of mediaToPack) {
        const ext = extensionFromMime(m.mimeType, m.mediaType);
        await addFileWithChecksum(`${prefix}/media/${m.id}.${ext}`, m.blob);
      }
    }

    if (plan.includeRecap && savedVideo?.blob) {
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

  // Smart settings delta: only pack settings.json when changed (or forceFull)
  let settingsHash: string | null = null;
  let settingsIncluded = false;
  let settingsPayloadToPack: Awaited<ReturnType<typeof buildSettingsSyncPayload>> | null = null;
  if (options?.includeSettings) {
    const payload = await buildSettingsSyncPayload();
    settingsHash = await computeSettingsHash(payload);
    const prevSettingsHash = forceFull ? null : loadLastSyncedSettingsHash();
    if (forceFull || settingsHash !== prevSettingsHash) {
      settingsPayloadToPack = payload;
      settingsIncluded = true;
    }
  }

  const deletedTripsIncluded =
    options?.includeDeletions && !forceFull ? loadDeletedTripTombstones() : [];

  // If smart sync found zero actual changes across trips, settings, and deletions, abort cleanly
  if (
    !forceFull &&
    exportedIds.length === 0 &&
    !settingsIncluded &&
    deletedTripsIncluded.length === 0
  ) {
    if (skippedUnchangedIds.length > 0) {
      saveTripSyncSnapshots(nextSnapshots);
    }
    throw new NothingChangedError(skippedUnchangedIds);
  }

  if (settingsPayloadToPack) {
    await addFileWithChecksum('settings.json', JSON.stringify(settingsPayloadToPack, null, 2));
  }

  const manifest: PortableArchiveManifest = {
    schema: 'weekend-pulse-archive-v3',
    exportedAt: new Date().toISOString(),
    sessionIds: exportedIds,
    ...(Object.keys(sessionDeltas).length > 0 ? {sessionDeltas} : {}),
    ...(deletedTripsIncluded.length > 0 ? {deletedTrips: deletedTripsIncluded} : {}),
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
      ? `${exportedIds[0]}-${deltaTripCount === 1 ? 'delta' : 'portable'}.zip`
      : `weekend-pulse-trips-${dateStamp}.zip`;

  if (!options?.deferMarkSynced) {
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
    if (Object.keys(nextSnapshots).length > 0) {
      saveTripSyncSnapshots(nextSnapshots);
    }
    if (settingsIncluded && settingsHash) {
      saveLastSyncedSettingsHash(settingsHash);
    }
    if (deletedTripsIncluded.length > 0) {
      clearDeletedTripTombstones(deletedTripsIncluded.map((t) => t.id));
    }
  }

  return {
    blob: zipBlob,
    fileName,
    totalFiles: manifestFiles.length + 1,
    manifestChecksum,
    exportedIds,
    skippedUnchangedIds,
    deltaTripCount,
    fullTripCount,
    deltaPartsSummary,
    snapshots: nextSnapshots,
    settingsHash,
    settingsIncluded,
    deletedTripsIncluded,
  };
}

/**
 * Computes a fast pre-flight preview of what would actually be sent (new trip,
 * delta parts, or skipped unchanged) plus estimated bytes before uploading.
 */
export async function inspectTripChangesForSync(
  sessionIds: string[],
  options?: {excludeVideos?: boolean; includeSettings?: boolean; includeDeletions?: boolean; forceFull?: boolean}
): Promise<SyncChangesPreviewResult> {
  const forceFull = Boolean(options?.forceFull);
  const previousSnapshots = forceFull ? {} : loadSyncedTripSnapshots();
  const items: TripChangePreview[] = [];
  let totalEstimatedBytes = 0;

  for (const id of sessionIds) {
    const session = await idbCache.getTrackingSession(id).catch(() => null);
    if (!session) continue;
    const [points, rawMediaList, savedVideo] = await Promise.all([
      idbCache.getGpsPointsForSession(id).catch(() => []),
      idbCache.getMediaForSession(id).catch(() => []),
      options?.excludeVideos ? Promise.resolve(null) : idbCache.getVideo(id).catch(() => null),
    ]);
    const mediaList = options?.excludeVideos
      ? rawMediaList.filter((m) => m.mediaType !== 'video')
      : rawMediaList;
    const prevSnap = previousSnapshots[id] ?? null;
    const [metaHash, pointsHash] = await Promise.all([
      computeTripMetaHash(session),
      computePointsHash(points),
    ]);
    const mediaFingerprints = computeMediaFingerprints(mediaList);
    if (options?.excludeVideos && prevSnap) {
      for (const [mid, fp] of Object.entries(prevSnap.mediaFingerprints)) {
        if (fp.includes(':video:') && !(mid in mediaFingerprints)) {
          if (rawMediaList.some((m) => m.id === mid)) {
            mediaFingerprints[mid] = fp;
          }
        }
      }
    }
    const recapFingerprint = options?.excludeVideos
      ? prevSnap?.recapFingerprint ?? null
      : computeRecapFingerprint(savedVideo);
    const plan = computeTripDeltaPlan(
      {metaHash, pointsCount: points.length, pointsHash, mediaFingerprints, recapFingerprint},
      prevSnap,
      {forceFull, excludeVideos: options?.excludeVideos}
    );

    let est = 0;
    if (plan.mode !== 'skip') {
      if (plan.includeMeta) est += JSON.stringify(session).length;
      if (plan.includePoints) est += points.length * 160;
      if (plan.changedMediaIds.length > 0) {
        const changedSet = new Set(plan.changedMediaIds);
        for (const m of mediaList) {
          if (changedSet.has(m.id)) est += m.blob?.size ?? 0;
        }
      }
      if (plan.includeRecap && savedVideo?.blob) est += savedVideo.blob.size;
    }
    totalEstimatedBytes += est;
    items.push({
      sessionId: id,
      title: session.title || id,
      mode: plan.mode,
      labels: plan.mode === 'full' ? ['New trip'] : describeTripDeltaPlan(plan),
      estimatedBytes: est,
    });
  }

  let settingsChanged = false;
  if (options?.includeSettings) {
    const payload = await buildSettingsSyncPayload();
    const h = await computeSettingsHash(payload);
    settingsChanged = forceFull || h !== loadLastSyncedSettingsHash();
    if (settingsChanged) totalEstimatedBytes += 2048;
  }

  const deletedTripCount =
    options?.includeDeletions && !forceFull ? loadDeletedTripTombstones().length : 0;

  return {items, totalEstimatedBytes, settingsChanged, deletedTripCount};
}

const MAX_ZIP_IMPORT_FILES = 2000;
const MAX_ZIP_IMPORT_BYTES = 500 * 1024 * 1024; // 500 MB uncompressed ceiling

export interface SyncReceivedFile {
  path: string;
  bytes: number;
  verified: boolean;
}

export interface SyncReceiveProgress {
  phase: 'downloading' | 'decrypting' | 'verifying' | 'importing' | 'done';
  pct: number;
  bytesReceived: number;
  totalBytes: number;
  currentFile?: string;
  note?: string;
  completedFiles: number;
  totalFiles: number;
  receivedFiles: SyncReceivedFile[];
}

export interface ImportZipProgressInfo {
  phase: 'verifying' | 'importing';
  currentFile: string;
  completedFiles: number;
  totalFiles: number;
  receivedFiles: SyncReceivedFile[];
}

/**
 * Validates and imports a portable Weekend Pulse ZIP archive on a target device (e.g. Laptop),
 * verifying size ceilings and SHA-256 checksums for every file before committing to IndexedDB.
 */
export async function importSessionsFromZipArchive(
  file: File,
  options?: {
    onFileProgress?: (info: ImportZipProgressInfo) => void;
  }
): Promise<{
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
  restoredSettings: string[];
  newCount: number;
  updatedCount: number;
  deltaUpdatedCount: number;
  skippedCount: number;
  conflicts: SyncConflictRecord[];
  pendingDeletions: DeletedTripTombstone[];
  missingBaseTripIds: string[];
  receivedFiles: SyncReceivedFile[];
}> {
  if (file.size > MAX_ZIP_IMPORT_BYTES) {
    throw new Error('Archive exceeds the 500 MB import limit.');
  }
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
  if (manifest.files.length > MAX_ZIP_IMPORT_FILES) {
    throw new Error(`Archive contains too many files (max ${MAX_ZIP_IMPORT_FILES}).`);
  }

  // Verify declared and actual uncompressed bytes + every SHA-256 checksum before mutating IndexedDB
  const fileChecksums = new Map<string, string>();
  const receivedFiles: SyncReceivedFile[] = [];
  const totalManifestFiles = manifest.files.length;
  let totalUncompressedBytes = 0;
  for (const entry of manifest.files) {
    if (
      typeof entry.path !== 'string' ||
      !entry.path ||
      entry.path.includes('..') ||
      entry.path.startsWith('/')
    ) {
      throw new Error('Archive contains an invalid file path.');
    }
    options?.onFileProgress?.({
      phase: 'verifying',
      currentFile: entry.path,
      completedFiles: receivedFiles.length,
      totalFiles: totalManifestFiles,
      receivedFiles: receivedFiles.slice(),
    });
    const zf = zip.file(entry.path);
    if (!zf) {
      throw new Error(`Integrity check failed: missing ${entry.path}`);
    }
    const bytes = await zf.async('uint8array');
    totalUncompressedBytes += bytes.byteLength;
    if (totalUncompressedBytes > MAX_ZIP_IMPORT_BYTES) {
      throw new Error('Archive exceeds the 500 MB uncompressed safety limit.');
    }
    const actualSha = await computeSha256Hex(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(`Checksum mismatch on ${entry.path}. File may be corrupted.`);
    }
    fileChecksums.set(entry.path, actualSha);
    receivedFiles.push({
      path: entry.path,
      bytes: bytes.byteLength,
      verified: true,
    });
    options?.onFileProgress?.({
      phase: 'verifying',
      currentFile: entry.path,
      completedFiles: receivedFiles.length,
      totalFiles: totalManifestFiles,
      receivedFiles: receivedFiles.slice(),
    });
  }

  const importedSessions: TrackingSession[] = [];
  const snapshotsToSave: Record<string, TripSyncSnapshot> = {};
  const localSnapshots = loadSyncedTripSnapshots();
  const conflicts: SyncConflictRecord[] = [];
  const missingBaseTripIds: string[] = [];
  const pendingDeletions: DeletedTripTombstone[] = [];
  let totalPoints = 0;
  let totalMedia = 0;
  let newCount = 0;
  let updatedCount = 0;
  let deltaUpdatedCount = 0;
  let skippedCount = 0;

  const readMediaFromZip = async (
    prefix: string,
    idxList: Array<Omit<MediaRecord, 'blob'> & {archivePath: string}>
  ): Promise<MediaRecord[]> => {
    const mediaRecords: MediaRecord[] = [];
    for (const item of idxList) {
      if (
        typeof item.archivePath !== 'string' ||
        !item.archivePath.startsWith(`${prefix}/`) ||
        item.archivePath.includes('..') ||
        !fileChecksums.has(item.archivePath)
      ) {
        continue;
      }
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
    return mediaRecords;
  };

  const readRecapFromZip = async (prefix: string) => {
    const recapMetaFile = zip.file(`${prefix}/recap-video.json`);
    if (!recapMetaFile) return null;
    try {
      const recapMeta = JSON.parse(await recapMetaFile.async('string')) as {
        mimeType?: string;
        createdAt?: string;
        durationSec?: number;
        isMp4?: boolean;
        archivePath?: string;
      };
      if (
        typeof recapMeta.archivePath !== 'string' ||
        !recapMeta.archivePath.startsWith(`${prefix}/`) ||
        recapMeta.archivePath.includes('..') ||
        !fileChecksums.has(recapMeta.archivePath)
      ) {
        return null;
      }
      const recapEntry = zip.file(recapMeta.archivePath);
      if (!recapEntry) return null;
      const rawBytes = await recapEntry.async('uint8array');
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      const blob = new Blob([copy.buffer], {
        type: recapMeta.mimeType || 'video/webm',
      });
      return {
        blob,
        mimeType: recapMeta.mimeType || 'video/webm',
        createdAt: recapMeta.createdAt || new Date().toISOString(),
        durationSec: recapMeta.durationSec ?? 0,
        isMp4: recapMeta.isMp4 ?? (recapMeta.mimeType || '').includes('mp4'),
      };
    } catch {
      return null;
    }
  };

  const buildSnapshotFromDb = async (sid: string): Promise<TripSyncSnapshot | null> => {
    const [latestSession, latestPoints, latestMedia, latestVideo] = await Promise.all([
      idbCache.getTrackingSession(sid).catch(() => null),
      idbCache.getGpsPointsForSession(sid).catch(() => []),
      idbCache.getMediaForSession(sid).catch(() => []),
      idbCache.getVideo(sid).catch(() => null),
    ]);
    if (!latestSession) return null;
    const [metaHash, pointsHash] = await Promise.all([
      computeTripMetaHash(latestSession),
      computePointsHash(latestPoints),
    ]);
    return {
      syncedAt: Date.now(),
      metaHash,
      pointsCount: latestPoints.length,
      pointsHash,
      mediaFingerprints: computeMediaFingerprints(latestMedia),
      recapFingerprint: computeRecapFingerprint(latestVideo),
    };
  };

  for (const sid of manifest.sessionIds) {
    if (typeof sid !== 'string' || !sid || sid.includes('..') || sid.includes('/')) {
      continue;
    }
    const prefix = `sessions/${sid}`;
    const delta = manifest.sessionDeltas?.[sid];
    const tripFile = zip.file(`${prefix}/trip.json`);
    const pointsFile = zip.file(`${prefix}/points.json`);
    const mediaIndexFile = zip.file(`${prefix}/media/index.json`);
    const existingSession = await idbCache.getTrackingSession(sid).catch(() => null);

    // === DELTA IMPORT PATH (only changed parts sent) ===
    if (delta?.mode === 'delta') {
      if (!existingSession) {
        missingBaseTripIds.push(sid);
        options?.onFileProgress?.({
          phase: 'importing',
          currentFile: `Missing base trip (use All to resend): ${sid}`,
          completedFiles: receivedFiles.length,
          totalFiles: totalManifestFiles,
          receivedFiles: receivedFiles.slice(),
        });
        skippedCount += 1;
        continue;
      }

      const rawIncomingSession =
        delta.includeMeta && tripFile
          ? (JSON.parse(await tripFile.async('string')) as TrackingSession)
          : {...existingSession, lastUpdated: Date.now()};

      // Conflict detection: both devices edited metadata since the last shared snapshot
      let sessionToSave = rawIncomingSession;
      if (delta.includeMeta && tripFile) {
        const localSnap = localSnapshots[sid];
        const [existingMetaHash, incomingMetaHash] = await Promise.all([
          computeTripMetaHash(existingSession),
          computeTripMetaHash(rawIncomingSession),
        ]);
        const localModified = Boolean(localSnap && existingMetaHash !== localSnap.metaHash);
        if (localModified && incomingMetaHash !== existingMetaHash) {
          const keepLocal = (existingSession.lastUpdated ?? 0) > (rawIncomingSession.lastUpdated ?? 0);
          conflicts.push({
            sessionId: sid,
            title: (keepLocal ? existingSession.title : rawIncomingSession.title) || sid,
            localSession: existingSession,
            incomingSession: rawIncomingSession,
            localUpdatedAt: existingSession.lastUpdated ?? 0,
            incomingUpdatedAt: rawIncomingSession.lastUpdated ?? 0,
            kept: keepLocal ? 'local' : 'incoming',
          });
          sessionToSave = keepLocal ? existingSession : rawIncomingSession;
        }
      }
      const incomingSession = sessionToSave;
      const incomingPoints =
        delta.includePoints && pointsFile
          ? (JSON.parse(await pointsFile.async('string')) as GpsPointRecord[])
          : null;
      const idxList: Array<Omit<MediaRecord, 'blob'> & {archivePath: string}> = mediaIndexFile
        ? (JSON.parse(await mediaIndexFile.async('string')) as Array<
            Omit<MediaRecord, 'blob'> & {archivePath: string}
          >)
        : [];
      const changedMedia = await readMediaFromZip(prefix, idxList);
      const incomingRecap = delta.includeRecap ? await readRecapFromZip(prefix) : null;

      const changedParts: string[] = [];
      if (delta.includeMeta && tripFile) {
        await idbCache.saveTrackingSession(incomingSession);
        changedParts.push('metadata');
      }
      if (incomingPoints) {
        await idbCache.replaceSessionGpsPoints({
          session: incomingSession,
          points: incomingPoints,
        });
        totalPoints += incomingPoints.length;
        changedParts.push(`${incomingPoints.length} pts`);
      }
      for (const rmId of delta.removedMediaIds ?? []) {
        await idbCache.deleteMediaRecord(rmId).catch(() => {});
        changedParts.push('removed media');
      }
      if (changedMedia.length > 0) {
        await idbCache.saveMediaRecords(changedMedia);
        totalMedia += changedMedia.length;
        changedParts.push(`${changedMedia.length} media`);
      }
      if (delta.removedRecap) {
        await idbCache.deleteVideo(sid).catch(() => {});
        changedParts.push('removed recap');
      }
      if (incomingRecap) {
        await idbCache.saveVideo({eventId: sid, ...incomingRecap});
        changedParts.push('recap');
      }

      await idbCache.saveSyncJob({
        id: `sync-import-${sid}-${Date.now()}`,
        trackingId: sid,
        direction: 'import',
        status: 'completed',
        lastSyncTime: Date.now(),
        checksum: fileChecksums.get(`${prefix}/trip.json`) ?? '',
        fileCount: changedMedia.length + (incomingPoints ? 1 : 0) + (delta.includeMeta ? 1 : 0) + (incomingRecap ? 1 : 0),
      });

      options?.onFileProgress?.({
        phase: 'importing',
        currentFile: `Delta updated: ${incomingSession.title || sid} (${changedParts.join(', ')})`,
        completedFiles: receivedFiles.length,
        totalFiles: totalManifestFiles,
        receivedFiles: receivedFiles.slice(),
      });

      const snap = await buildSnapshotFromDb(sid);
      if (snap) snapshotsToSave[sid] = snap;
      importedSessions.push(incomingSession);
      updatedCount += 1;
      deltaUpdatedCount += 1;
      continue;
    }

    // === FULL IMPORT PATH (new trip, legacy archive, or Force-All resend) ===
    if (!tripFile || !pointsFile) continue;

    const session = JSON.parse(await tripFile.async('string')) as TrackingSession;
    const points = JSON.parse(await pointsFile.async('string')) as GpsPointRecord[];
    const idxList: Array<Omit<MediaRecord, 'blob'> & {archivePath: string}> = mediaIndexFile
      ? (JSON.parse(await mediaIndexFile.async('string')) as Array<
          Omit<MediaRecord, 'blob'> & {archivePath: string}
        >)
      : [];

    if (existingSession) {
      const [existingPoints, existingMedia, existingVideo, existingMetaHash, incomingMetaHash] =
        await Promise.all([
          idbCache.getGpsPointsForSession(sid).catch(() => []),
          idbCache.getMediaForSession(sid).catch(() => []),
          idbCache.getVideo(sid).catch(() => null),
          computeTripMetaHash(existingSession),
          computeTripMetaHash(session),
        ]);
      const [existingPointsHash, incomingPointsHash] = await Promise.all([
        computePointsHash(existingPoints),
        computePointsHash(points),
      ]);
      const existingMediaFp = computeMediaFingerprints(existingMedia);
      const existingRecapFp = computeRecapFingerprint(existingVideo);

      const metaSame = existingMetaHash === incomingMetaHash;
      const pointsSame =
        existingPoints.length === points.length && existingPointsHash === incomingPointsHash;

      // Determine which media files actually differ from what's already stored
      const changedIdx = idxList.filter((item) => {
        const prev = existingMediaFp[item.id];
        if (!prev) return true;
        return !prev.endsWith(`:${item.timestamp}:${item.mediaType}:${item.mimeType}:${item.caption ?? ''}`);
      });
      const incomingRecap = await readRecapFromZip(prefix);
      const incomingRecapFp = computeRecapFingerprint(incomingRecap);
      const recapSame = !incomingRecap || incomingRecapFp === existingRecapFp;

      if (metaSame && pointsSame && changedIdx.length === 0 && recapSame) {
        skippedCount += 1;
        snapshotsToSave[sid] = {
          syncedAt: Date.now(),
          metaHash: existingMetaHash,
          pointsCount: existingPoints.length,
          pointsHash: existingPointsHash,
          mediaFingerprints: existingMediaFp,
          recapFingerprint: existingRecapFp,
        };
        options?.onFileProgress?.({
          phase: 'importing',
          currentFile: `Already synced (skipped): ${session.title || sid}`,
          completedFiles: receivedFiles.length,
          totalFiles: totalManifestFiles,
          receivedFiles: receivedFiles.slice(),
        });
        continue;
      }

      // Smart partial merge when receiver already has the trip: only rewrite changed parts!
      const mergedParts: string[] = [];
      let resolvedSession = session;
      if (!metaSame) {
        const localSnap = localSnapshots[sid];
        if (localSnap && existingMetaHash !== localSnap.metaHash) {
          const keepLocal = (existingSession.lastUpdated ?? 0) > (session.lastUpdated ?? 0);
          conflicts.push({
            sessionId: sid,
            title: (keepLocal ? existingSession.title : session.title) || sid,
            localSession: existingSession,
            incomingSession: session,
            localUpdatedAt: existingSession.lastUpdated ?? 0,
            incomingUpdatedAt: session.lastUpdated ?? 0,
            kept: keepLocal ? 'local' : 'incoming',
          });
          resolvedSession = keepLocal ? existingSession : session;
        }
        await idbCache.saveTrackingSession(resolvedSession);
        mergedParts.push('metadata');
      }
      if (!pointsSame) {
        await idbCache.replaceSessionGpsPoints({session: resolvedSession, points});
        totalPoints += points.length;
        mergedParts.push(`${points.length} pts`);
      }
      if (changedIdx.length > 0) {
        const changedMedia = await readMediaFromZip(prefix, changedIdx);
        await idbCache.saveMediaRecords(changedMedia);
        totalMedia += changedMedia.length;
        mergedParts.push(`${changedMedia.length} media`);
      }
      if (incomingRecap && !recapSame) {
        await idbCache.saveVideo({eventId: session.id, ...incomingRecap});
        mergedParts.push('recap');
      }
      await idbCache.saveSyncJob({
        id: `sync-import-${sid}-${Date.now()}`,
        trackingId: sid,
        direction: 'import',
        status: 'completed',
        lastSyncTime: Date.now(),
        checksum: fileChecksums.get(`${prefix}/trip.json`) ?? '',
        fileCount: mergedParts.length,
      });
      options?.onFileProgress?.({
        phase: 'importing',
        currentFile: `Smart updated: ${session.title || sid} (${mergedParts.join(', ')})`,
        completedFiles: receivedFiles.length,
        totalFiles: totalManifestFiles,
        receivedFiles: receivedFiles.slice(),
      });
      const snap = await buildSnapshotFromDb(sid);
      if (snap) snapshotsToSave[sid] = snap;
      importedSessions.push(session);
      updatedCount += 1;
      deltaUpdatedCount += 1;
      continue;
    }

    // Brand-new trip on receiver
    newCount += 1;
    const mediaRecords = await readMediaFromZip(prefix, idxList);
    const syncJob: SyncJobRecord = {
      id: `sync-import-${sid}-${Date.now()}`,
      trackingId: sid,
      direction: 'import',
      status: 'completed',
      lastSyncTime: Date.now(),
      checksum: fileChecksums.get(`${prefix}/trip.json`) ?? '',
      fileCount: 3 + mediaRecords.length,
    };

    options?.onFileProgress?.({
      phase: 'importing',
      currentFile: session.title ? `${session.title} (${mediaRecords.length} media)` : sid,
      completedFiles: receivedFiles.length,
      totalFiles: totalManifestFiles,
      receivedFiles: receivedFiles.slice(),
    });

    await idbCache.importSessionBundle({
      session,
      points,
      media: mediaRecords,
      syncJob,
    });

    const incomingRecap = await readRecapFromZip(prefix);
    if (incomingRecap) {
      await idbCache.saveVideo({eventId: session.id, ...incomingRecap});
    }

    const snap = await buildSnapshotFromDb(sid);
    if (snap) snapshotsToSave[sid] = snap;
    importedSessions.push(session);
    totalPoints += points.length;
    totalMedia += mediaRecords.length;
  }

  // Surface deleted-trip tombstones for explicit opt-in confirmation (never silent delete)
  if (Array.isArray(manifest.deletedTrips)) {
    for (const dt of manifest.deletedTrips) {
      if (!dt || typeof dt.id !== 'string' || !dt.id) continue;
      const localMatch = await idbCache.getTrackingSession(dt.id).catch(() => null);
      if (localMatch) {
        pendingDeletions.push({
          id: dt.id,
          deletedAt: typeof dt.deletedAt === 'number' ? dt.deletedAt : Date.now(),
          title: localMatch.title || dt.title || dt.id,
        });
      }
    }
  }

  let restoredSettings: string[] = [];
  const settingsEntry = zip.file('settings.json');
  if (settingsEntry) {
    try {
      const settingsRaw = JSON.parse(await settingsEntry.async('string')) as unknown;
      restoredSettings = await applySettingsSyncPayload(settingsRaw);
      const fresh = await buildSettingsSyncPayload();
      saveLastSyncedSettingsHash(await computeSettingsHash(fresh));
    } catch {
      // Keep trip import intact if optional settings payload is unreadable
    }
  }

  if (Object.keys(snapshotsToSave).length > 0) {
    saveTripSyncSnapshots(snapshotsToSave);
  }

  return {
    importedSessions,
    totalPoints,
    totalMedia,
    restoredSettings,
    newCount,
    updatedCount,
    deltaUpdatedCount,
    skippedCount,
    conflicts,
    pendingDeletions,
    missingBaseTripIds,
    receivedFiles,
  };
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
  const sessionId = generateTripUuid();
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
  const sessionId = generateTripUuid();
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
const MAX_RELAY_ARCHIVE_BYTES = 250 * 1024 * 1024; // Matches server MAX_RELAY_TOTAL_BYTES
const MAX_CHUNK_UPLOAD_ATTEMPTS = 3;

export class ArchiveTooLargeError extends Error {
  public readonly estimatedBytes: number;
  public readonly includesVideos: boolean;
  constructor(estimatedBytes: number, includesVideos: boolean) {
    const mb = (estimatedBytes / (1024 * 1024)).toFixed(0);
    super(
      includesVideos
        ? `This transfer is ~${mb} MB, which exceeds the 250 MB wireless relay limit. Retry without videos or use Export ZIP.`
        : `This transfer is ~${mb} MB, which exceeds the 250 MB wireless relay limit. Select fewer trips or use Export ZIP.`
    );
    this.name = 'ArchiveTooLargeError';
    this.estimatedBytes = estimatedBytes;
    this.includesVideos = includesVideos;
  }
}

export async function estimateArchiveBytes(
  sessionIds: string[],
  options?: ExportArchiveOptions
): Promise<{totalBytes: number; hasVideos: boolean}> {
  const forceFull = options?.forceFull ?? false;
  const previousSnapshots = forceFull ? {} : loadSyncedTripSnapshots();
  let totalBytes = 0;
  let hasVideos = false;
  for (const id of sessionIds) {
    const prevSnap = previousSnapshots[id] ?? null;
    const mediaList = await idbCache.getMediaForSession(id).catch(() => []);
    for (const m of mediaList) {
      if (m.mediaType === 'video') {
        if (options?.excludeVideos) continue;
      }
      const fp = `${m.blob?.size ?? 0}:${m.timestamp}:${m.mediaType}:${m.mimeType}:${m.caption ?? ''}`;
      if (!forceFull && prevSnap && prevSnap.mediaFingerprints[m.id] === fp) {
        continue; // Already synced unchanged media — won't be packed
      }
      if (m.mediaType === 'video') hasVideos = true;
      totalBytes += m.blob?.size ?? 0;
    }
    if (!options?.excludeVideos) {
      const savedVideo = await idbCache.getVideo(id).catch(() => null);
      if (savedVideo?.blob) {
        const recapFp = computeRecapFingerprint(savedVideo);
        if (!forceFull && prevSnap && prevSnap.recapFingerprint === recapFp) {
          continue; // Already synced unchanged recap — won't be packed
        }
        hasVideos = true;
        totalBytes += savedVideo.blob.size;
      }
    }
  }
  return {totalBytes, hasVideos};
}

const DEFAULT_CONTROL_TIMEOUT_MS = 25_000;
const DEFAULT_TRANSFER_TIMEOUT_MS = 90_000;

export const MOBILE_MEMORY_WARNING_BYTES = 45 * 1024 * 1024; // Warn above 45 MB on mobile browsers

export interface SyncUploadProgress {
  pct: number;
  phase: 'preparing' | 'encrypting' | 'uploading' | 'finalizing' | 'done';
  bytesSent: number;
  totalBytes: number;
  note?: string;
}

interface XhrUploadResponse {
  ok: boolean;
  status: number;
  json: <T>() => Promise<T>;
}

function uploadBinaryWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onBytes: (loaded: number, total: number) => void
): Promise<XhrUploadResponse> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Transfer cancelled.', 'AbortError'));
  }
  // Fall back to fetch in non-browser environments where XMLHttpRequest is absent
  if (typeof XMLHttpRequest === 'undefined') {
    return fetchWithTimeout(
      url,
      {method: 'POST', headers, body},
      timeoutMs,
      signal
    ).then((res) => ({
      ok: res.ok,
      status: res.status,
      json: <T>() => res.json() as Promise<T>,
    }));
  }

  return new Promise<XhrUploadResponse>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort();
      cleanup();
      reject(new DOMException('Transfer cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, {once: true});

    xhr.open('POST', url, true);
    xhr.timeout = timeoutMs;
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onBytes(ev.loaded, ev.total);
      } else {
        onBytes(ev.loaded, body.size);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const text = xhr.responseText || '';
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        json: async <T>() => JSON.parse(text) as T,
      });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Network connection interrupted during upload.'));
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Upload timed out on this connection. Check your network and retry.'));
    };

    xhr.send(body);
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_CONTROL_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      throw new DOMException('Transfer cancelled.', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, {once: true});
  }
  try {
    return await fetch(url, {...init, signal: controller.signal});
  } catch (err) {
    if (timedOut) {
      throw new Error('Request timed out on this connection. Check your network and retry.');
    }
    if (externalSignal?.aborted) {
      throw new DOMException('Transfer cancelled.', 'AbortError');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function uploadChunkWithRetry(
  url: string,
  chunk: Blob,
  uploadToken: string,
  chunkIndex: number,
  totalChunks: number,
  signal?: AbortSignal,
  onChunkBytes?: (loaded: number) => void,
  onRetry?: (note: string) => void
): Promise<void> {
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= MAX_CHUNK_UPLOAD_ATTEMPTS; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Transfer cancelled.', 'AbortError');
    }
    try {
      const chunkRes = await uploadBinaryWithProgress(
        url,
        chunk,
        {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Token': uploadToken,
        },
        DEFAULT_TRANSFER_TIMEOUT_MS,
        signal,
        (loaded) => onChunkBytes?.(Math.min(loaded, chunk.size))
      );
      if (chunkRes.ok) {
        onChunkBytes?.(chunk.size);
        return;
      }
      const err = (await chunkRes.json<{error?: string}>().catch(() => ({}))) as {error?: string};
      // Don't retry client auth/validation errors (4xx except 408/429)
      if (
        chunkRes.status >= 400 &&
        chunkRes.status < 500 &&
        chunkRes.status !== 408 &&
        chunkRes.status !== 429
      ) {
        throw new Error(err.error || `Upload rejected at chunk ${chunkIndex + 1}/${totalChunks}.`);
      }
      lastErr = new Error(
        err.error || `Upload interrupted at chunk ${chunkIndex + 1}/${totalChunks}.`
      );
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw new DOMException('Transfer cancelled.', 'AbortError');
      }
      lastErr =
        err instanceof Error
          ? err
          : new Error(`Upload interrupted at chunk ${chunkIndex + 1}/${totalChunks}.`);
      if (lastErr.message.startsWith('Upload rejected at chunk')) {
        throw lastErr;
      }
    }
    if (attempt < MAX_CHUNK_UPLOAD_ATTEMPTS) {
      onChunkBytes?.(0);
      onRetry?.(
        `Retrying chunk ${chunkIndex + 1}/${totalChunks} (attempt ${attempt + 1}/${MAX_CHUNK_UPLOAD_ATTEMPTS})…`
      );
      await new Promise<void>((resolve, reject) => {
        const waitTimer = window.setTimeout(resolve, 600 * attempt);
        signal?.addEventListener(
          'abort',
          () => {
            window.clearTimeout(waitTimer);
            reject(new DOMException('Transfer cancelled.', 'AbortError'));
          },
          {once: true}
        );
      });
    }
  }
  throw lastErr || new Error(`Upload interrupted at chunk ${chunkIndex + 1}/${totalChunks}.`);
}

/**
 * Bundles selected sessions into a SHA-256 verified ZIP, encrypts locally with
 * AES-256-GCM (the key is NEVER sent to the server), and uploads to the temporary
 * one-time Transfer Relay (chunked upload up to 250 MB).
 */
export async function sendSessionsToTransferRelay(
  sessionIds: string[],
  options?: ExportArchiveOptions & {
    waitForReceipt?: boolean;
    onProgress?: (pct: number) => void;
    onStatus?: (info: SyncUploadProgress) => void;
    signal?: AbortSignal;
  }
): Promise<{
  code: string;
  expiresAt: number;
  bytes: number;
  fileName: string;
  totalFiles: number;
  encryptionKey: string;
  pickupToken: string;
  uploadToken: string;
  encrypted: boolean;
  deltaTripCount: number;
  fullTripCount: number;
  skippedUnchangedCount: number;
  deltaPartsSummary: string[];
  pendingSnapshots: Record<string, TripSyncSnapshot>;
  pendingExportedIds: string[];
  pendingSettingsHash: string | null;
  pendingDeletedIds: string[];
}> {
  if (sessionIds.length === 0 && !options?.includeSettings && !options?.includeDeletions) {
    throw new Error('Select at least one trip (or include settings) to send.');
  }
  const emit = (info: SyncUploadProgress) => {
    options?.onProgress?.(info.pct);
    options?.onStatus?.(info);
  };

  const forceFull = Boolean(options?.forceFull);
  const estimate = await estimateArchiveBytes(sessionIds, {...options, forceFull});
  if (estimate.totalBytes > MAX_RELAY_ARCHIVE_BYTES) {
    throw new ArchiveTooLargeError(estimate.totalBytes, estimate.hasVideos);
  }
  emit({pct: 5, phase: 'preparing', bytesSent: 0, totalBytes: estimate.totalBytes});
  const exported = await exportSessionsToZipArchive(sessionIds, {
    excludeVideos: options?.excludeVideos,
    includeSettings: options?.includeSettings,
    includeDeletions: options?.includeDeletions,
    forceFull,
    deferMarkSynced: true,
  });
  emit({pct: 12, phase: 'encrypting', bytesSent: 0, totalBytes: exported.blob.size});

  const encryptionKey = generateTransferKeyBase64Url();
  const pickupToken = generateRandomTokenHex(16);
  const uploadToken = generateRandomTokenHex(16);
  const [pickupTokenHash, uploadTokenHash] = await Promise.all([
    sha256Hex(pickupToken),
    sha256Hex(uploadToken),
  ]);

  const encryptedBlob = await encryptBlobForTransfer(exported.blob, encryptionKey);
  if (encryptedBlob.size > MAX_RELAY_ARCHIVE_BYTES) {
    throw new ArchiveTooLargeError(encryptedBlob.size, estimate.hasVideos);
  }
  const totalBytes = encryptedBlob.size;
  emit({pct: 15, phase: 'uploading', bytesSent: 0, totalBytes});

  // Chunked path for large trips with video clips
  if (encryptedBlob.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
    const totalChunks = Math.ceil(encryptedBlob.size / UPLOAD_CHUNK_BYTES);
    const initRes = await fetchWithTimeout(
      resolveApiUrl('/api/sync-relay/init'),
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          totalBytes: encryptedBlob.size,
          totalChunks,
          encrypted: true,
          uploadTokenHash,
          pickupTokenHash,
        }),
      },
      DEFAULT_CONTROL_TIMEOUT_MS,
      options?.signal
    );
    const initBody = (await initRes.json().catch(() => ({}))) as {
      code?: string;
      expiresAt?: number;
      error?: string;
    };
    if (!initRes.ok || !initBody.code) {
      throw new Error(
        initBody.error || 'Could not start large encrypted upload. Try Export ZIP instead.'
      );
    }

    const code = initBody.code;
    try {
      let committedBytes = 0;
      for (let i = 0; i < totalChunks; i++) {
        const start = i * UPLOAD_CHUNK_BYTES;
        const end = Math.min(encryptedBlob.size, start + UPLOAD_CHUNK_BYTES);
        const chunk = encryptedBlob.slice(start, end);
        await uploadChunkWithRetry(
          resolveApiUrl(`/api/sync-relay/${code}/chunk?index=${i}`),
          chunk,
          uploadToken,
          i,
          totalChunks,
          options?.signal,
          (loaded) => {
            const bytesSent = Math.min(totalBytes, committedBytes + loaded);
            const pct = Math.min(95, 15 + Math.round((bytesSent / Math.max(1, totalBytes)) * 80));
            emit({pct, phase: 'uploading', bytesSent, totalBytes});
          },
          (note) => {
            const pct = Math.min(95, 15 + Math.round((committedBytes / Math.max(1, totalBytes)) * 80));
            emit({pct, phase: 'uploading', bytesSent: committedBytes, totalBytes, note});
          }
        );
        committedBytes += chunk.size;
      }

      emit({pct: 96, phase: 'finalizing', bytesSent: totalBytes, totalBytes});
      const doneRes = await fetchWithTimeout(
        resolveApiUrl(`/api/sync-relay/${code}/complete`),
        {
          method: 'POST',
          headers: {'X-Upload-Token': uploadToken},
        },
        DEFAULT_TRANSFER_TIMEOUT_MS,
        options?.signal
      );
      const doneBody = (await doneRes.json().catch(() => ({}))) as {
        code?: string;
        expiresAt?: number;
        bytes?: number;
        error?: string;
      };
      if (!doneRes.ok || !doneBody.code) {
        throw new Error(doneBody.error || 'Failed finalizing encrypted transfer.');
      }
      const finalBytes = doneBody.bytes ?? encryptedBlob.size;
      emit({pct: 100, phase: 'done', bytesSent: finalBytes, totalBytes: finalBytes});
      if (!options?.waitForReceipt) {
        if (exported.exportedIds.length > 0) recordBackupTimestamp('relay', exported.exportedIds.length);
        if (Object.keys(exported.snapshots).length > 0) saveTripSyncSnapshots(exported.snapshots);
        if (exported.settingsIncluded && exported.settingsHash) saveLastSyncedSettingsHash(exported.settingsHash);
        if (exported.deletedTripsIncluded.length > 0) clearDeletedTripTombstones(exported.deletedTripsIncluded.map((t) => t.id));
      }
      return {
        code: doneBody.code,
        expiresAt: doneBody.expiresAt ?? Date.now() + 30 * 60 * 1000,
        bytes: finalBytes,
        fileName: exported.fileName,
        totalFiles: exported.totalFiles,
        encryptionKey,
        pickupToken,
        uploadToken,
        encrypted: true,
        deltaTripCount: exported.deltaTripCount,
        fullTripCount: exported.fullTripCount,
        skippedUnchangedCount: exported.skippedUnchangedIds.length,
        deltaPartsSummary: exported.deltaPartsSummary,
        pendingSnapshots: exported.snapshots,
        pendingExportedIds: exported.exportedIds,
        pendingSettingsHash: exported.settingsIncluded ? exported.settingsHash : null,
        pendingDeletedIds: exported.deletedTripsIncluded.map((t) => t.id),
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        void cancelSendRelayTransfer(code, uploadToken);
      }
      throw err;
    }
  }

  // Fast single-POST path for smaller encrypted archives (with live XHR byte progress)
  const res = await uploadBinaryWithProgress(
    resolveApiUrl('/api/sync-relay'),
    encryptedBlob,
    {
      'Content-Type': 'application/octet-stream',
      'X-Pickup-Token-Hash': pickupTokenHash,
      'X-Upload-Token-Hash': uploadTokenHash,
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
    options?.signal,
    (loaded, total) => {
      const denom = Math.max(1, total || totalBytes);
      const pct = Math.min(98, 15 + Math.round((loaded / denom) * 83));
      emit({pct, phase: 'uploading', bytesSent: Math.min(loaded, denom), totalBytes: denom});
    }
  );

  const payload = (await res.json<{
    code?: string;
    expiresAt?: number;
    bytes?: number;
    error?: string;
  }>().catch(() => ({}))) as {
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
  const finalBytes = payload.bytes ?? encryptedBlob.size;
  emit({pct: 100, phase: 'done', bytesSent: finalBytes, totalBytes: finalBytes});
  if (!options?.waitForReceipt) {
    if (exported.exportedIds.length > 0) recordBackupTimestamp('relay', exported.exportedIds.length);
    if (Object.keys(exported.snapshots).length > 0) saveTripSyncSnapshots(exported.snapshots);
    if (exported.settingsIncluded && exported.settingsHash) saveLastSyncedSettingsHash(exported.settingsHash);
    if (exported.deletedTripsIncluded.length > 0) clearDeletedTripTombstones(exported.deletedTripsIncluded.map((t) => t.id));
  }

  return {
    code: payload.code,
    expiresAt: payload.expiresAt ?? Date.now() + 30 * 60 * 1000,
    bytes: finalBytes,
    fileName: exported.fileName,
    totalFiles: exported.totalFiles,
    encryptionKey,
    pickupToken,
    uploadToken,
    encrypted: true,
    deltaTripCount: exported.deltaTripCount,
    fullTripCount: exported.fullTripCount,
    skippedUnchangedCount: exported.skippedUnchangedIds.length,
    deltaPartsSummary: exported.deltaPartsSummary,
    pendingSnapshots: exported.snapshots,
    pendingExportedIds: exported.exportedIds,
    pendingSettingsHash: exported.settingsIncluded ? exported.settingsHash : null,
    pendingDeletedIds: exported.deletedTripsIncluded.map((t) => t.id),
  };
}

export async function checkRelayTransferReceipt(
  code: string,
  uploadToken: string
): Promise<{received: boolean; acknowledgedAt: number | null; expired?: boolean}> {
  const res = await fetchWithTimeout(
    resolveApiUrl(`/api/sync-relay/${encodeURIComponent(code)}/receipt`),
    {headers: {'X-Upload-Token': uploadToken}},
    10_000
  );
  if (res.status === 404 || res.status === 410) {
    return {received: false, acknowledgedAt: null, expired: true};
  }
  if (!res.ok) return {received: false, acknowledgedAt: null};
  const body = (await res.json().catch(() => ({}))) as {
    received?: boolean;
    acknowledgedAt?: number | null;
    expired?: boolean;
  };
  return {
    received: Boolean(body.received),
    acknowledgedAt: body.acknowledgedAt ?? null,
    ...(body.expired ? {expired: true} : {}),
  };
}

export async function checkPairingTransferReceipt(
  pairId: string,
  uploadToken: string
): Promise<{received: boolean; acknowledgedAt: number | null; expired?: boolean}> {
  const res = await fetchWithTimeout(
    resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/receipt`),
    {headers: {'X-Upload-Token': uploadToken}},
    10_000
  );
  if (res.status === 404 || res.status === 410) {
    return {received: false, acknowledgedAt: null, expired: true};
  }
  if (!res.ok) return {received: false, acknowledgedAt: null};
  const body = (await res.json().catch(() => ({}))) as {
    received?: boolean;
    acknowledgedAt?: number | null;
    expired?: boolean;
  };
  return {
    received: Boolean(body.received),
    acknowledgedAt: body.acknowledgedAt ?? null,
    ...(body.expired ? {expired: true} : {}),
  };
}

export async function cancelSendRelayTransfer(
  code: string,
  uploadToken: string
): Promise<void> {
  await fetch(resolveApiUrl(`/api/sync-relay/${encodeURIComponent(code)}`), {
    method: 'DELETE',
    headers: {'X-Upload-Token': uploadToken},
  }).catch(() => {});
}

/**
 * Downloads a one-time trip archive by Transfer Code (+ security token/key),
 * decrypts locally via AES-256-GCM when encrypted, verifies SHA-256 checksums,
 * and commits sessions + media into IndexedDB.
 */
async function downloadResponseBlobWithProgress(
  res: Response,
  onBytes?: (loaded: number, total: number) => void
): Promise<Blob> {
  const headerTotal =
    Number(res.headers.get('X-WP-Bytes') || '') ||
    Number(res.headers.get('content-length') || '') ||
    0;
  const totalBytes = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : 0;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const blob = await res.blob();
    onBytes?.(blob.size, totalBytes || blob.size);
    return blob;
  }

  const reader = res.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let loaded = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      const buf = new ArrayBuffer(value.byteLength);
      new Uint8Array(buf).set(value);
      chunks.push(buf);
      loaded += value.byteLength;
      onBytes?.(loaded, totalBytes);
    }
  }
  const blob = new Blob(chunks, {type: 'application/octet-stream'});
  onBytes?.(blob.size, totalBytes || blob.size);
  return blob;
}

const DOWNLOAD_SLICE_BYTES = 4 * 1024 * 1024; // 4 MB slices stay well under proxy limits

async function readHttpErrorMessage(res: Response, fallback: string): Promise<string> {
  const rawText = await res.text().catch(() => '');
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {error?: string};
      if (parsed?.error) return parsed.error;
    } catch {
      const snippet = rawText
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      if (snippet) return `${fallback} (HTTP ${res.status}: ${snippet})`;
    }
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function downloadSliceWithRetry(
  url: string,
  headers: Record<string, string>,
  onSliceBytes?: (loaded: number, total: number) => void,
  sliceLabel?: string,
  onRetry?: (note: string) => void
): Promise<{buf: ArrayBuffer; totalBytes: number}> {
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchWithTimeout(url, {headers}, DEFAULT_TRANSFER_TIMEOUT_MS);
      if (!res.ok) {
        const msg = await readHttpErrorMessage(res, 'Failed downloading transfer chunk.');
        const err = new Error(msg);
        if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) {
          throw err;
        }
        throw err;
      }
      const headerTotal =
        Number(res.headers.get('X-WP-Bytes') || '') ||
        Number(res.headers.get('content-length') || '') ||
        0;
      const blob = await downloadResponseBlobWithProgress(res, onSliceBytes);
      return {
        buf: await blob.arrayBuffer(),
        totalBytes: headerTotal > 0 ? headerTotal : blob.size,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('Network error while downloading chunk.');
      if (
        lastErr.message.includes('HTTP 400') ||
        lastErr.message.includes('HTTP 403') ||
        lastErr.message.includes('HTTP 404') ||
        lastErr.message.includes('HTTP 410')
      ) {
        throw lastErr;
      }
      if (attempt < 3) {
        onRetry?.(
          `Retrying ${sliceLabel || 'transfer chunk'} (attempt ${attempt + 1}/3)…`
        );
        await new Promise((r) => setTimeout(r, 700 * attempt));
      }
    }
  }
  throw lastErr ?? new Error('Failed downloading transfer chunk.');
}

async function downloadArchiveReliable(
  baseUrl: string,
  ackUrl: string,
  headers: Record<string, string>,
  expectedBytes: number,
  onBytes: (loaded: number, total: number, note?: string) => void
): Promise<{blob: Blob; encryptedHeader: string | null}> {
  if (expectedBytes > DOWNLOAD_SLICE_BYTES) {
    const chunks: ArrayBuffer[] = [];
    let offset = 0;
    let totalBytes = expectedBytes;
    let sliceIndex = 0;
    while (offset < totalBytes) {
      sliceIndex += 1;
      const totalSlices = Math.max(1, Math.ceil(totalBytes / DOWNLOAD_SLICE_BYTES));
      const sliceLen = Math.min(DOWNLOAD_SLICE_BYTES, totalBytes - offset);
      const sep = baseUrl.includes('?') ? '&' : '?';
      const sliceUrl = `${baseUrl}${sep}offset=${offset}&length=${sliceLen}`;
      const baseOffset = offset;
      const {buf, totalBytes: srvTotal} = await downloadSliceWithRetry(
        sliceUrl,
        headers,
        (loaded) => {
          onBytes(Math.min(totalBytes, baseOffset + loaded), totalBytes);
        },
        `chunk ${sliceIndex}/${totalSlices}`,
        (note) => {
          onBytes(baseOffset, totalBytes, note);
        }
      );
      totalBytes = srvTotal > 0 ? srvTotal : totalBytes;
      chunks.push(buf);
      offset += buf.byteLength;
      onBytes(offset, totalBytes);
      if (buf.byteLength === 0) break;
    }
    await fetch(ackUrl, {method: 'POST', headers}).catch(() => {});
    return {blob: new Blob(chunks, {type: 'application/octet-stream'}), encryptedHeader: '1'};
  }

  const res = await fetchWithTimeout(baseUrl, {headers}, DEFAULT_TRANSFER_TIMEOUT_MS);
  if (!res.ok) {
    throw new Error(await readHttpErrorMessage(res, 'Failed downloading encrypted transfer.'));
  }
  const encryptedHeader = res.headers.get('X-WP-Encrypted');
  const blob = await downloadResponseBlobWithProgress(res, (loaded, total) => onBytes(loaded, total));
  return {blob, encryptedHeader};
}

export async function receiveSessionsFromTransferRelay(
  rawCode: string,
  security?: {
    key?: string | null;
    pickupToken?: string | null;
    onStatus?: (info: SyncReceiveProgress) => void;
  }
): Promise<{
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
  restoredSettings: string[];
  newCount: number;
  updatedCount: number;
  deltaUpdatedCount: number;
  skippedCount: number;
  conflicts: SyncConflictRecord[];
  pendingDeletions: DeletedTripTombstone[];
  missingBaseTripIds: string[];
  transferredBytes: number;
  receivedFiles: SyncReceivedFile[];
}> {
  const code = rawCode.replace(/\D/g, '').slice(0, 6);
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Enter the 6-digit transfer code or paste the full encrypted sync link.');
  }

  const headers: Record<string, string> = {};
  if (security?.pickupToken) {
    headers['X-Pickup-Token'] = security.pickupToken;
  }

  const onStatus = security?.onStatus;
  onStatus?.({
    phase: 'downloading',
    pct: 2,
    bytesReceived: 0,
    totalBytes: 0,
    completedFiles: 0,
    totalFiles: 0,
    receivedFiles: [],
  });

  // Probe total bytes when available via ranged first slice vs single request
  const baseUrl = resolveApiUrl(`/api/sync-relay/${code}`);
  const ackUrl = resolveApiUrl(`/api/sync-relay/${code}/ack`);
  const {blob: rawBlob, encryptedHeader} = await downloadArchiveReliable(
    baseUrl,
    ackUrl,
    headers,
    0,
    (loaded, total, note) => {
      const pct = total > 0 ? Math.min(55, 2 + Math.round((loaded / total) * 53)) : 30;
      onStatus?.({
        phase: 'downloading',
        pct,
        bytesReceived: loaded,
        totalBytes: total,
        ...(note ? {note} : {}),
        completedFiles: 0,
        totalFiles: 0,
        receivedFiles: [],
      });
    }
  );
  const transferredBytes = rawBlob.size;
  const serverFlag = encryptedHeader === '1';
  const headBytes = new Uint8Array(await rawBlob.slice(0, 48).arrayBuffer());
  const isEnc = serverFlag || isEncryptedPayloadBytes(headBytes);

  let zipBlob = rawBlob;
  if (isEnc) {
    if (!security?.key) {
      throw new Error(
        'This transfer is end-to-end encrypted. Scan the QR code or paste the full Sync Link (including the # key).'
      );
    }
    onStatus?.({
      phase: 'decrypting',
      pct: 60,
      bytesReceived: transferredBytes,
      totalBytes: transferredBytes,
      completedFiles: 0,
      totalFiles: 0,
      receivedFiles: [],
    });
    zipBlob = await decryptTransferBlob(rawBlob, security.key);
  }

  const file = new File([zipBlob], `weekend-pulse-sync-${code}.zip`, {
    type: 'application/zip',
  });
  const imported = await importSessionsFromZipArchive(file, {
    onFileProgress: (fp) => {
      const ratio = fp.totalFiles > 0 ? fp.completedFiles / fp.totalFiles : 0;
      const pct =
        fp.phase === 'verifying'
          ? Math.min(90, 62 + Math.round(ratio * 28))
          : 95;
      onStatus?.({
        phase: fp.phase,
        pct,
        bytesReceived: transferredBytes,
        totalBytes: transferredBytes,
        currentFile: fp.currentFile,
        completedFiles: fp.completedFiles,
        totalFiles: fp.totalFiles,
        receivedFiles: fp.receivedFiles,
      });
    },
  });
  onStatus?.({
    phase: 'done',
    pct: 100,
    bytesReceived: transferredBytes,
    totalBytes: transferredBytes,
    completedFiles: imported.receivedFiles.length,
    totalFiles: imported.receivedFiles.length,
    receivedFiles: imported.receivedFiles,
  });
  return {...imported, transferredBytes};
}

// === Receiver-Shows-QR Bidirectional Pairing (E2EE one-time relay) ===

export interface ReceivePairingSession {
  pairId: string;
  expiresAt: number;
  encryptionKey: string;
  uploadToken: string;
  receiveToken: string;
}

export interface PairingStatusResponse {
  status: 'waiting' | 'uploading' | 'ready';
  bytes: number;
  expectedBytes: number;
  receivedCount: number;
  totalChunks: number;
  expiresAt: number;
}

export async function createReceivePairingSession(): Promise<ReceivePairingSession> {
  const encryptionKey = generateTransferKeyBase64Url();
  const uploadToken = generateRandomTokenHex(16);
  const receiveToken = generateRandomTokenHex(16);
  const [uploadTokenHash, pickupTokenHash] = await Promise.all([
    sha256Hex(uploadToken),
    sha256Hex(receiveToken),
  ]);

  const res = await fetchWithTimeout(resolveApiUrl('/api/sync-pair'), {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({uploadTokenHash, pickupTokenHash}),
  });
  const body = (await res.json().catch(() => ({}))) as {
    pairId?: string;
    expiresAt?: number;
    error?: string;
  };
  if (!res.ok || !body.pairId) {
    throw new Error(body.error || 'Could not start pairing session. Check server connection.');
  }

  return {
    pairId: body.pairId,
    expiresAt: body.expiresAt ?? Date.now() + 15 * 60 * 1000,
    encryptionKey,
    uploadToken,
    receiveToken,
  };
}

export async function getPairingSessionStatus(
  pairId: string,
  receiveToken: string
): Promise<PairingStatusResponse> {
  const res = await fetchWithTimeout(
    resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/status`),
    {
      headers: {'X-Pickup-Token': receiveToken},
    }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<PairingStatusResponse> & {
    error?: string;
  };
  if (!res.ok || !body.status) {
    throw new Error(body.error || 'Pairing session expired.');
  }
  return {
    status: body.status,
    bytes: body.bytes ?? 0,
    expectedBytes: body.expectedBytes ?? 0,
    receivedCount: body.receivedCount ?? 0,
    totalChunks: body.totalChunks ?? 0,
    expiresAt: body.expiresAt ?? Date.now(),
  };
}

export async function cancelReceivePairingSession(
  pairId: string,
  receiveToken: string
): Promise<void> {
  await fetch(resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}`), {
    method: 'DELETE',
    headers: {'X-Pickup-Token': receiveToken},
  }).catch(() => {});
}

export async function downloadAndImportPairedTransfer(
  pairId: string,
  receiveToken: string,
  encryptionKey: string,
  options?: {
    expectedBytes?: number;
    onStatus?: (info: SyncReceiveProgress) => void;
  }
): Promise<{
  importedSessions: TrackingSession[];
  totalPoints: number;
  totalMedia: number;
  restoredSettings: string[];
  newCount: number;
  updatedCount: number;
  deltaUpdatedCount: number;
  skippedCount: number;
  conflicts: SyncConflictRecord[];
  pendingDeletions: DeletedTripTombstone[];
  missingBaseTripIds: string[];
  transferredBytes: number;
  receivedFiles: SyncReceivedFile[];
}> {
  const onStatus = options?.onStatus;
  const expectedBytes = options?.expectedBytes ?? 0;
  onStatus?.({
    phase: 'downloading',
    pct: 2,
    bytesReceived: 0,
    totalBytes: expectedBytes,
    completedFiles: 0,
    totalFiles: 0,
    receivedFiles: [],
  });

  const baseUrl = resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/download`);
  const ackUrl = resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/ack`);
  const {blob: encryptedBlob} = await downloadArchiveReliable(
    baseUrl,
    ackUrl,
    {'X-Pickup-Token': receiveToken},
    expectedBytes,
    (loaded, total, note) => {
      const pct = total > 0 ? Math.min(55, 2 + Math.round((loaded / total) * 53)) : 30;
      onStatus?.({
        phase: 'downloading',
        pct,
        bytesReceived: loaded,
        totalBytes: total,
        ...(note ? {note} : {}),
        completedFiles: 0,
        totalFiles: 0,
        receivedFiles: [],
      });
    }
  );
  const transferredBytes = encryptedBlob.size;

  onStatus?.({
    phase: 'decrypting',
    pct: 60,
    bytesReceived: transferredBytes,
    totalBytes: transferredBytes,
    completedFiles: 0,
    totalFiles: 0,
    receivedFiles: [],
  });
  const zipBlob = await decryptTransferBlob(encryptedBlob, encryptionKey);
  const file = new File([zipBlob], `weekend-pulse-pair-${pairId.slice(0, 8)}.zip`, {
    type: 'application/zip',
  });
  const imported = await importSessionsFromZipArchive(file, {
    onFileProgress: (fp) => {
      const ratio = fp.totalFiles > 0 ? fp.completedFiles / fp.totalFiles : 0;
      const pct =
        fp.phase === 'verifying'
          ? Math.min(90, 62 + Math.round(ratio * 28))
          : 95;
      onStatus?.({
        phase: fp.phase,
        pct,
        bytesReceived: transferredBytes,
        totalBytes: transferredBytes,
        currentFile: fp.currentFile,
        completedFiles: fp.completedFiles,
        totalFiles: fp.totalFiles,
        receivedFiles: fp.receivedFiles,
      });
    },
  });
  onStatus?.({
    phase: 'done',
    pct: 100,
    bytesReceived: transferredBytes,
    totalBytes: transferredBytes,
    completedFiles: imported.receivedFiles.length,
    totalFiles: imported.receivedFiles.length,
    receivedFiles: imported.receivedFiles,
  });
  return {...imported, transferredBytes};
}

export async function checkPairingReadyForSend(
  pairId: string,
  uploadToken: string
): Promise<{status: 'waiting' | 'uploading' | 'ready'; expiresAt: number}> {
  const res = await fetchWithTimeout(
    resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/info`),
    {
      headers: {'X-Upload-Token': uploadToken},
    }
  );
  const body = (await res.json().catch(() => ({}))) as {
    status?: 'waiting' | 'uploading' | 'ready';
    expiresAt?: number;
    error?: string;
  };
  if (!res.ok || !body.status) {
    throw new Error(body.error || 'Pairing QR code has expired or was cancelled.');
  }
  return {
    status: body.status,
    expiresAt: body.expiresAt ?? Date.now(),
  };
}

export async function sendSessionsToPairing(
  pairId: string,
  uploadToken: string,
  encryptionKey: string,
  sessionIds: string[],
  options?: ExportArchiveOptions & {
    waitForReceipt?: boolean;
    onProgress?: (pct: number) => void;
    onStatus?: (info: SyncUploadProgress) => void;
    signal?: AbortSignal;
  }
): Promise<{
  bytes: number;
  totalFiles: number;
  deltaTripCount: number;
  fullTripCount: number;
  skippedUnchangedCount: number;
  deltaPartsSummary: string[];
  pendingSnapshots: Record<string, TripSyncSnapshot>;
  pendingExportedIds: string[];
  pendingSettingsHash: string | null;
  pendingDeletedIds: string[];
}> {
  if (sessionIds.length === 0 && !options?.includeSettings && !options?.includeDeletions) {
    throw new Error('Select at least one trip (or include settings) to send.');
  }
  const emit = (info: SyncUploadProgress) => {
    options?.onProgress?.(info.pct);
    options?.onStatus?.(info);
  };

  const forceFull = Boolean(options?.forceFull);
  const estimate = await estimateArchiveBytes(sessionIds, {...options, forceFull});
  if (estimate.totalBytes > MAX_RELAY_ARCHIVE_BYTES) {
    throw new ArchiveTooLargeError(estimate.totalBytes, estimate.hasVideos);
  }
  emit({pct: 5, phase: 'preparing', bytesSent: 0, totalBytes: estimate.totalBytes});
  const exported = await exportSessionsToZipArchive(sessionIds, {
    excludeVideos: options?.excludeVideos,
    includeSettings: options?.includeSettings,
    includeDeletions: options?.includeDeletions,
    forceFull,
    deferMarkSynced: true,
  });
  emit({pct: 12, phase: 'encrypting', bytesSent: 0, totalBytes: exported.blob.size});
  const encryptedBlob = await encryptBlobForTransfer(exported.blob, encryptionKey);
  if (encryptedBlob.size > MAX_RELAY_ARCHIVE_BYTES) {
    throw new ArchiveTooLargeError(encryptedBlob.size, estimate.hasVideos);
  }
  const totalBytes = encryptedBlob.size;
  emit({pct: 15, phase: 'uploading', bytesSent: 0, totalBytes});

  if (encryptedBlob.size > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
    const totalChunks = Math.ceil(encryptedBlob.size / UPLOAD_CHUNK_BYTES);
    const initRes = await fetchWithTimeout(
      resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/init`),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Upload-Token': uploadToken,
        },
        body: JSON.stringify({totalBytes: encryptedBlob.size, totalChunks}),
      },
      DEFAULT_CONTROL_TIMEOUT_MS,
      options?.signal
    );
    const initBody = (await initRes.json().catch(() => ({}))) as {error?: string};
    if (!initRes.ok) {
      throw new Error(initBody.error || 'Could not start encrypted upload.');
    }

    let committedBytes = 0;
    for (let i = 0; i < totalChunks; i++) {
      const start = i * UPLOAD_CHUNK_BYTES;
      const end = Math.min(encryptedBlob.size, start + UPLOAD_CHUNK_BYTES);
      const chunk = encryptedBlob.slice(start, end);
      await uploadChunkWithRetry(
        resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/chunk?index=${i}`),
        chunk,
        uploadToken,
        i,
        totalChunks,
        options?.signal,
        (loaded) => {
          const bytesSent = Math.min(totalBytes, committedBytes + loaded);
          const pct = Math.min(95, 15 + Math.round((bytesSent / Math.max(1, totalBytes)) * 80));
          emit({pct, phase: 'uploading', bytesSent, totalBytes});
        },
        (note) => {
          const pct = Math.min(95, 15 + Math.round((committedBytes / Math.max(1, totalBytes)) * 80));
          emit({pct, phase: 'uploading', bytesSent: committedBytes, totalBytes, note});
        }
      );
      committedBytes += chunk.size;
    }

    emit({pct: 96, phase: 'finalizing', bytesSent: totalBytes, totalBytes});
    const doneRes = await fetchWithTimeout(
      resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/complete`),
      {
        method: 'POST',
        headers: {'X-Upload-Token': uploadToken},
      },
      DEFAULT_TRANSFER_TIMEOUT_MS,
      options?.signal
    );
    const doneBody = (await doneRes.json().catch(() => ({}))) as {bytes?: number; error?: string};
    if (!doneRes.ok) {
      throw new Error(doneBody.error || 'Failed finalizing encrypted upload.');
    }
    const finalBytes = doneBody.bytes ?? encryptedBlob.size;
    emit({pct: 100, phase: 'done', bytesSent: finalBytes, totalBytes: finalBytes});
    if (!options?.waitForReceipt) {
      if (exported.exportedIds.length > 0) recordBackupTimestamp('relay', exported.exportedIds.length);
      if (Object.keys(exported.snapshots).length > 0) saveTripSyncSnapshots(exported.snapshots);
      if (exported.settingsIncluded && exported.settingsHash) saveLastSyncedSettingsHash(exported.settingsHash);
      if (exported.deletedTripsIncluded.length > 0) clearDeletedTripTombstones(exported.deletedTripsIncluded.map((t) => t.id));
    }
    return {
      bytes: finalBytes,
      totalFiles: exported.totalFiles,
      deltaTripCount: exported.deltaTripCount,
      fullTripCount: exported.fullTripCount,
      skippedUnchangedCount: exported.skippedUnchangedIds.length,
      deltaPartsSummary: exported.deltaPartsSummary,
      pendingSnapshots: exported.snapshots,
      pendingExportedIds: exported.exportedIds,
      pendingSettingsHash: exported.settingsIncluded ? exported.settingsHash : null,
      pendingDeletedIds: exported.deletedTripsIncluded.map((t) => t.id),
    };
  }

  const res = await uploadBinaryWithProgress(
    resolveApiUrl(`/api/sync-pair/${encodeURIComponent(pairId)}/upload`),
    encryptedBlob,
    {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': uploadToken,
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
    options?.signal,
    (loaded, total) => {
      const denom = Math.max(1, total || totalBytes);
      const pct = Math.min(98, 15 + Math.round((loaded / denom) * 83));
      emit({pct, phase: 'uploading', bytesSent: Math.min(loaded, denom), totalBytes: denom});
    }
  );
  const payload = (await res.json<{bytes?: number; error?: string}>().catch(() => ({}))) as {
    bytes?: number;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(payload.error || 'Encrypted upload failed.');
  }
  const finalBytes = payload.bytes ?? encryptedBlob.size;
  emit({pct: 100, phase: 'done', bytesSent: finalBytes, totalBytes: finalBytes});
  if (!options?.waitForReceipt) {
    if (exported.exportedIds.length > 0) recordBackupTimestamp('relay', exported.exportedIds.length);
    if (Object.keys(exported.snapshots).length > 0) saveTripSyncSnapshots(exported.snapshots);
    if (exported.settingsIncluded && exported.settingsHash) saveLastSyncedSettingsHash(exported.settingsHash);
    if (exported.deletedTripsIncluded.length > 0) clearDeletedTripTombstones(exported.deletedTripsIncluded.map((t) => t.id));
  }
  return {
    bytes: finalBytes,
    totalFiles: exported.totalFiles,
    deltaTripCount: exported.deltaTripCount,
    fullTripCount: exported.fullTripCount,
    skippedUnchangedCount: exported.skippedUnchangedIds.length,
    deltaPartsSummary: exported.deltaPartsSummary,
    pendingSnapshots: exported.snapshots,
    pendingExportedIds: exported.exportedIds,
    pendingSettingsHash: exported.settingsIncluded ? exported.settingsHash : null,
    pendingDeletedIds: exported.deletedTripsIncluded.map((t) => t.id),
  };
}


