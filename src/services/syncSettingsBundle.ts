import {idbCache} from './indexedDb';
import type {GpsPointRecord, MediaRecord, TrackingSession, UserPreferences} from '../types/tracking';

const SYNCED_TRIP_MAP_KEY = 'weekend_pulse_last_synced_trip_ids_v1';
const SYNCED_TRIP_SNAPSHOTS_KEY = 'weekend_pulse_synced_trip_snapshots_v1';
const SYNCED_SETTINGS_HASH_KEY = 'weekend_pulse_last_synced_settings_hash_v1';
const DELETED_TRIP_TOMBSTONES_KEY = 'weekend_pulse_deleted_trip_tombstones_v1';
const PENDING_RECEIPTS_KEY = 'weekend_pulse_pending_sync_receipts_v1';
const SYNC_HISTORY_KEY = 'weekend_pulse_sync_history_v1';
const TOMBSTONE_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;
const PENDING_RECEIPT_TTL_MS = 15 * 60 * 1000;
const MAX_SYNC_HISTORY_ENTRIES = 20;
const SYNC_STORAGE_WARNING_BYTES = 2 * 1024 * 1024;
let lastSyncStorageWriteError: string | null = null;

function safeSetLocalStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    lastSyncStorageWriteError = null;
    return true;
  } catch (err) {
    lastSyncStorageWriteError =
      err instanceof Error && /quota/i.test(err.message)
        ? 'Browser storage is nearly full — sync tracking could not be saved.'
        : 'Browser storage blocked saving sync tracking data.';
    return false;
  }
}

export interface DeletedTripTombstone {
  id: string;
  deletedAt: number;
  title?: string;
}

export interface TripSyncSnapshot {
  syncedAt: number;
  metaHash: string;
  pointsCount: number;
  pointsHash: string;
  mediaFingerprints: Record<string, string>;
  recapFingerprint: string | null;
}

export type TripSyncContentState = Omit<TripSyncSnapshot, 'syncedAt'>;

export interface TripDeltaPlan {
  mode: 'full' | 'delta' | 'skip';
  includeMeta: boolean;
  includePoints: boolean;
  changedMediaIds: string[];
  removedMediaIds: string[];
  includeRecap: boolean;
  removedRecap: boolean;
}

export interface SettingsSyncPayload {
  version: 2;
  exportedAt: string;
  preferences: UserPreferences | null;
  goals: unknown;
  gear: unknown;
  privacyZones: unknown;
  segments: unknown;
  crew: unknown;
  uiPrefs: {
    autoDimSec: string | null;
    dimGpsAlert: string | null;
    cameraGrid: string | null;
    autoStartCountdown: string | null;
  };
}

function readJsonKey(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function readRawKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function buildSettingsSyncPayload(): Promise<SettingsSyncPayload> {
  const preferences = await idbCache.getPreferences().catch(() => null);
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    preferences,
    goals: readJsonKey('weekend_pulse_goals_v1'),
    gear: readJsonKey('weekend_pulse_gear_v1'),
    privacyZones: readJsonKey('weekend_pulse_privacy_zones_v1'),
    segments: readJsonKey('weekend_pulse_segments_v1'),
    crew: readJsonKey('weekend_pulse_crew_v1'),
    uiPrefs: {
      autoDimSec: readRawKey('weekend_pulse_auto_dim_sec_v1'),
      dimGpsAlert: readRawKey('weekend_pulse_dim_gps_alert_v1'),
      cameraGrid: readRawKey('weekend_pulse_camera_grid_v1'),
      autoStartCountdown: readRawKey('weekend_pulse_auto_start_countdown'),
    },
  };
}

/**
 * Safely applies a validated settings payload from an encrypted sync archive.
 * Only known allowlisted keys with validated shapes are written.
 */
export async function applySettingsSyncPayload(raw: unknown): Promise<string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const parsed = raw as Record<string, unknown>;
  const restored: string[] = [];

  if (
    parsed.preferences &&
    typeof parsed.preferences === 'object' &&
    !Array.isArray(parsed.preferences)
  ) {
    const existing = await idbCache.getPreferences().catch(() => null);
    const incoming = parsed.preferences as Partial<UserPreferences>;
    if (existing) {
      const nextPrefs: UserPreferences = {
        ...existing,
        unit: incoming.unit === 'kmh' || incoming.unit === 'mph' ? incoming.unit : existing.unit,
        enableOptionalGoogleElevation:
          typeof incoming.enableOptionalGoogleElevation === 'boolean'
            ? incoming.enableOptionalGoogleElevation
            : existing.enableOptionalGoogleElevation,
        enableOptionalReverseGeocode:
          typeof incoming.enableOptionalReverseGeocode === 'boolean'
            ? incoming.enableOptionalReverseGeocode
            : existing.enableOptionalReverseGeocode,
        keepScreenAwake:
          typeof incoming.keepScreenAwake === 'boolean'
            ? incoming.keepScreenAwake
            : existing.keepScreenAwake,
        autoPause:
          typeof incoming.autoPause === 'boolean' ? incoming.autoPause : existing.autoPause,
        maxDurationHours:
          typeof incoming.maxDurationHours === 'number' &&
          Number.isFinite(incoming.maxDurationHours) &&
          incoming.maxDurationHours >= 1 &&
          incoming.maxDurationHours <= 24
            ? incoming.maxDurationHours
            : existing.maxDurationHours,
      };
      await idbCache.savePreferences(nextPrefs);
      restored.push('preferences');
    }
  }

  try {
    if (parsed.goals && typeof parsed.goals === 'object' && !Array.isArray(parsed.goals)) {
      localStorage.setItem('weekend_pulse_goals_v1', JSON.stringify(parsed.goals));
      restored.push('goals');
    }
    if (Array.isArray(parsed.gear)) {
      localStorage.setItem('weekend_pulse_gear_v1', JSON.stringify(parsed.gear));
      restored.push('gear');
    }
    if (Array.isArray(parsed.privacyZones)) {
      localStorage.setItem('weekend_pulse_privacy_zones_v1', JSON.stringify(parsed.privacyZones));
      restored.push('privacy zones');
    }
    if (Array.isArray(parsed.segments)) {
      localStorage.setItem('weekend_pulse_segments_v1', JSON.stringify(parsed.segments));
      restored.push('segments');
    }
    if (Array.isArray(parsed.crew)) {
      localStorage.setItem('weekend_pulse_crew_v1', JSON.stringify(parsed.crew));
      restored.push('crew links');
    }
    if (
      parsed.uiPrefs &&
      typeof parsed.uiPrefs === 'object' &&
      !Array.isArray(parsed.uiPrefs)
    ) {
      const ui = parsed.uiPrefs as Record<string, unknown>;
      let count = 0;
      const setIfStr = (key: string, val: unknown) => {
        if (typeof val === 'string' && val.length <= 32) {
          localStorage.setItem(key, val);
          count += 1;
        }
      };
      setIfStr('weekend_pulse_auto_dim_sec_v1', ui.autoDimSec);
      setIfStr('weekend_pulse_dim_gps_alert_v1', ui.dimGpsAlert);
      setIfStr('weekend_pulse_camera_grid_v1', ui.cameraGrid);
      setIfStr('weekend_pulse_auto_start_countdown', ui.autoStartCountdown);
      if (count > 0) restored.push('UI toggles');
    }
  } catch {
    // Ignore storage quota / disabled errors
  }

  if (restored.length > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wp-settings-imported'));
  }

  return restored;
}

// === Content Fingerprinting & Delta Planning ===

async function sha256TextHex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/**
 * Computes a stable SHA-256 hash of trip metadata, excluding `lastUpdated` so
 * re-saving an unchanged trip does not trigger a pointless re-sync.
 */
export async function computeTripMetaHash(session: TrackingSession): Promise<string> {
  const {lastUpdated: _ignored, ...rest} = session;
  return sha256TextHex(stableStringify(rest));
}

/**
 * Computes a stable SHA-256 fingerprint over all GPS trackpoints in chronological order.
 */
export async function computePointsHash(points: GpsPointRecord[]): Promise<string> {
  const ordered = points
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  const payload = ordered
    .map(
      (p) =>
        `${p.id}|${p.timestamp}|${p.latitude}|${p.longitude}|${p.altitude ?? ''}|${
          p.heartRateBpm ?? ''
        }|${p.cadenceRpm ?? ''}|${p.powerWatts ?? ''}`
    )
    .join('\n');
  return sha256TextHex(`${ordered.length}\n${payload}`);
}

export type MediaFingerprintInput = Pick<
  MediaRecord,
  'id' | 'timestamp' | 'mediaType' | 'mimeType' | 'caption' | 'youtubeUrl' | 'youtubeVideoId' | 'youtubeTitle'
> & {
  blob?: {size: number};
  size?: number;
};

/**
 * Produces the metadata suffix for a media fingerprint. YouTube fields are
 * appended only when present so existing unpublished snapshots stay compatible
 * and don't trigger unnecessary re-syncs after upgrade.
 */
export function computeMediaFingerprintSuffix(
  item: Pick<
    MediaFingerprintInput,
    'timestamp' | 'mediaType' | 'mimeType' | 'caption' | 'youtubeUrl' | 'youtubeVideoId' | 'youtubeTitle'
  >
): string {
  const ytSuffix =
    item.youtubeUrl || item.youtubeVideoId || item.youtubeTitle
      ? `|yt:${item.youtubeVideoId ?? ''}:${item.youtubeUrl ?? ''}:${item.youtubeTitle ?? ''}`
      : '';
  return `:${item.timestamp}:${item.mediaType}:${item.mimeType}:${item.caption ?? ''}${ytSuffix}`;
}

export function computeSingleMediaFingerprint(item: MediaFingerprintInput): string {
  const size = typeof item.blob?.size === 'number' ? item.blob.size : item.size ?? 0;
  return `${size}${computeMediaFingerprintSuffix(item)}`;
}

/**
 * Builds per-media fingerprints keyed by media ID so adding, editing, or deleting
 * one photo/video (or publishing it to YouTube) only syncs that exact change.
 */
export function computeMediaFingerprints(
  media: MediaFingerprintInput[]
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of media) {
    map[m.id] = computeSingleMediaFingerprint(m);
  }
  return map;
}

export function computeRecapFingerprint(
  video:
    | {
        blob?: {size: number};
        size?: number;
        createdAt?: string;
        durationSec?: number;
        mimeType?: string;
      }
    | null
    | undefined
): string | null {
  if (!video) return null;
  const size = typeof video.blob?.size === 'number' ? video.blob.size : video.size ?? 0;
  return `${size}:${video.mimeType ?? ''}:${video.createdAt ?? ''}:${video.durationSec ?? 0}`;
}

export function computeTripDeltaPlan(
  current: TripSyncContentState,
  previous: TripSyncSnapshot | null | undefined,
  options?: {forceFull?: boolean; excludeVideos?: boolean; mediaTypes?: Record<string, 'photo' | 'video'>}
): TripDeltaPlan {
  const allMediaIds = Object.keys(current.mediaFingerprints);
  if (!previous || options?.forceFull) {
    return {
      mode: 'full',
      includeMeta: true,
      includePoints: true,
      changedMediaIds: allMediaIds,
      removedMediaIds: [],
      includeRecap: Boolean(current.recapFingerprint) && !options?.excludeVideos,
      removedRecap: false,
    };
  }

  const includeMeta = current.metaHash !== previous.metaHash;
  const includePoints =
    current.pointsCount !== previous.pointsCount || current.pointsHash !== previous.pointsHash;

  const changedMediaIds: string[] = [];
  for (const id of allMediaIds) {
    if (previous.mediaFingerprints[id] !== current.mediaFingerprints[id]) {
      changedMediaIds.push(id);
    }
  }

  const removedMediaIds: string[] = [];
  for (const prevId of Object.keys(previous.mediaFingerprints)) {
    if (!(prevId in current.mediaFingerprints)) {
      if (options?.excludeVideos && previous.mediaFingerprints[prevId].includes(':video:')) {
        continue;
      }
      removedMediaIds.push(prevId);
    }
  }

  const includeRecap =
    !options?.excludeVideos &&
    Boolean(current.recapFingerprint) &&
    current.recapFingerprint !== previous.recapFingerprint;
  const removedRecap =
    !options?.excludeVideos && !current.recapFingerprint && Boolean(previous.recapFingerprint);

  if (
    !includeMeta &&
    !includePoints &&
    changedMediaIds.length === 0 &&
    removedMediaIds.length === 0 &&
    !includeRecap &&
    !removedRecap
  ) {
    return {
      mode: 'skip',
      includeMeta: false,
      includePoints: false,
      changedMediaIds: [],
      removedMediaIds: [],
      includeRecap: false,
      removedRecap: false,
    };
  }

  return {
    mode: 'delta',
    includeMeta,
    includePoints,
    changedMediaIds,
    removedMediaIds,
    includeRecap,
    removedRecap,
  };
}

export function describeTripDeltaPlan(plan: TripDeltaPlan): string[] {
  const parts: string[] = [];
  if (plan.mode === 'full') return ['full trip'];
  if (plan.mode === 'skip') return ['unchanged'];
  if (plan.includeMeta) parts.push('metadata');
  if (plan.includePoints) parts.push('GPS points');
  if (plan.changedMediaIds.length > 0) parts.push(`${plan.changedMediaIds.length} media`);
  if (plan.removedMediaIds.length > 0) parts.push(`${plan.removedMediaIds.length} removed media`);
  if (plan.includeRecap) parts.push('recap video');
  if (plan.removedRecap) parts.push('removed recap');
  return parts;
}

// === Track which trip IDs & snapshots have already been synced ===

export function loadSyncedTripTimestamps(): Record<string, number> {
  try {
    const raw = localStorage.getItem(SYNCED_TRIP_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, number>;
  } catch {
    return {};
  }
}

export function loadSyncedTripSnapshots(): Record<string, TripSyncSnapshot> {
  try {
    const raw = localStorage.getItem(SYNCED_TRIP_SNAPSHOTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, TripSyncSnapshot>;
  } catch {
    return {};
  }
}

export function saveTripSyncSnapshots(snapshots: Record<string, TripSyncSnapshot>): void {
  const entries = Object.entries(snapshots);
  if (entries.length === 0) return;
  try {
    const existingSnaps = loadSyncedTripSnapshots();
    const existingMap = loadSyncedTripTimestamps();
    for (const [id, snap] of entries) {
      existingSnaps[id] = snap;
      existingMap[id] = snap.syncedAt;
    }
    safeSetLocalStorage(SYNCED_TRIP_SNAPSHOTS_KEY, JSON.stringify(existingSnaps));
    safeSetLocalStorage(SYNCED_TRIP_MAP_KEY, JSON.stringify(existingMap));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
    }
  } catch {
    // Ignore storage errors
  }
}

export function markTripIdsSynced(sessionIds: string[]): void {
  if (sessionIds.length === 0) return;
  try {
    const existing = loadSyncedTripTimestamps();
    const now = Date.now();
    for (const id of sessionIds) {
      existing[id] = now;
    }
    safeSetLocalStorage(SYNCED_TRIP_MAP_KEY, JSON.stringify(existing));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
    }
  } catch {
    // Ignore storage errors
  }
}

export function removeSyncedTripIds(sessionIds: string[]): void {
  if (sessionIds.length === 0) return;
  try {
    const existing = loadSyncedTripTimestamps();
    const existingSnaps = loadSyncedTripSnapshots();
    let changed = false;
    for (const id of sessionIds) {
      if (id in existing) {
        delete existing[id];
        changed = true;
      }
      if (id in existingSnaps) {
        delete existingSnaps[id];
        changed = true;
      }
    }
    if (!changed) return;
    safeSetLocalStorage(SYNCED_TRIP_MAP_KEY, JSON.stringify(existing));
    safeSetLocalStorage(SYNCED_TRIP_SNAPSHOTS_KEY, JSON.stringify(existingSnaps));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
    }
  } catch {
    // Ignore storage errors
  }
}

export function isTripSynced(
  session: TrackingSession,
  syncedMap: Record<string, number>
): boolean {
  const syncedAt = syncedMap[session.id];
  if (!syncedAt) return false;
  if (typeof session.lastUpdated === 'number' && session.lastUpdated > syncedAt + 2000) {
    return false;
  }
  return true;
}

export function getUnsyncedSessions(sessions: TrackingSession[]): TrackingSession[] {
  const syncedMap = loadSyncedTripTimestamps();
  return sessions.filter((s) => !isTripSynced(s, syncedMap));
}

// === Settings delta hashing ===

export async function computeSettingsHash(payload: SettingsSyncPayload): Promise<string> {
  const {exportedAt: _ignored, ...rest} = payload;
  return sha256TextHex(stableStringify(rest));
}

export function loadLastSyncedSettingsHash(): string | null {
  try {
    return localStorage.getItem(SYNCED_SETTINGS_HASH_KEY) || null;
  } catch {
    return null;
  }
}

export function saveLastSyncedSettingsHash(hash: string): void {
  if (!hash) return;
  try {
    safeSetLocalStorage(SYNCED_SETTINGS_HASH_KEY, hash);
  } catch {
    // Ignore storage errors
  }
}

// === Deleted-trip tombstones (opt-in deletion sync across devices) ===

export function loadDeletedTripTombstones(): DeletedTripTombstone[] {
  try {
    const raw = localStorage.getItem(DELETED_TRIP_TOMBSTONES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - TOMBSTONE_RETENTION_MS;
    return parsed
      .filter(
        (item): item is DeletedTripTombstone =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as DeletedTripTombstone).id === 'string' &&
          typeof (item as DeletedTripTombstone).deletedAt === 'number' &&
          (item as DeletedTripTombstone).deletedAt >= cutoff
      )
      .slice(0, 200);
  } catch {
    return [];
  }
}

export function recordDeletedTripTombstones(
  trips: Array<{id: string; title?: string}>
): void {
  if (trips.length === 0) return;
  try {
    const existing = loadDeletedTripTombstones();
    const byId = new Map<string, DeletedTripTombstone>(existing.map((t) => [t.id, t]));
    const now = Date.now();
    for (const t of trips) {
      if (!t.id) continue;
      byId.set(t.id, {id: t.id, deletedAt: now, title: t.title});
    }
    const next = Array.from(byId.values())
      .sort((a, b) => b.deletedAt - a.deletedAt)
      .slice(0, 200);
    safeSetLocalStorage(DELETED_TRIP_TOMBSTONES_KEY, JSON.stringify(next));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearDeletedTripTombstones(ids: string[]): void {
  if (ids.length === 0) return;
  try {
    const idSet = new Set(ids);
    const existing = loadDeletedTripTombstones();
    const next = existing.filter((t) => !idSet.has(t.id));
    if (next.length === existing.length) return;
    safeSetLocalStorage(DELETED_TRIP_TOMBSTONES_KEY, JSON.stringify(next));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
    }
  } catch {
    // Ignore storage errors
  }
}

// === Persistent pending receipts (survives closing Sync screen / app switching) ===

export interface PendingSyncReceiptRecord {
  kind: 'pair' | 'relay';
  id: string;
  uploadToken: string;
  pendingSnapshots: Record<string, TripSyncSnapshot>;
  pendingExportedIds: string[];
  pendingSettingsHash: string | null;
  pendingDeletedIds: string[];
  createdAt: number;
  expiresAt: number;
  bytes: number;
  totalFiles: number;
}

export function loadPendingSyncReceipts(): PendingSyncReceiptRecord[] {
  try {
    const raw = localStorage.getItem(PENDING_RECEIPTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter(
        (r): r is PendingSyncReceiptRecord =>
          Boolean(r) &&
          typeof r === 'object' &&
          ((r as PendingSyncReceiptRecord).kind === 'pair' ||
            (r as PendingSyncReceiptRecord).kind === 'relay') &&
          typeof (r as PendingSyncReceiptRecord).id === 'string' &&
          typeof (r as PendingSyncReceiptRecord).uploadToken === 'string' &&
          typeof (r as PendingSyncReceiptRecord).expiresAt === 'number' &&
          (r as PendingSyncReceiptRecord).expiresAt > now
      )
      .slice(0, 10);
  } catch {
    return [];
  }
}

export function savePendingSyncReceipt(
  record: Omit<PendingSyncReceiptRecord, 'createdAt' | 'expiresAt'> & {
    createdAt?: number;
    expiresAt?: number;
  }
): PendingSyncReceiptRecord {
  const now = Date.now();
  const full: PendingSyncReceiptRecord = {
    ...record,
    createdAt: record.createdAt ?? now,
    expiresAt: record.expiresAt ?? now + PENDING_RECEIPT_TTL_MS,
  };
  const key = `${full.kind}:${full.id}`;
  const existing = loadPendingSyncReceipts().filter((r) => `${r.kind}:${r.id}` !== key);
  const next = [full, ...existing].slice(0, 10);
  safeSetLocalStorage(PENDING_RECEIPTS_KEY, JSON.stringify(next));
  return full;
}

export function removePendingSyncReceipt(kind: 'pair' | 'relay', id: string): void {
  const key = `${kind}:${id}`;
  const existing = loadPendingSyncReceipts();
  const next = existing.filter((r) => `${r.kind}:${r.id}` !== key);
  if (next.length === existing.length) return;
  safeSetLocalStorage(PENDING_RECEIPTS_KEY, JSON.stringify(next));
}

// === Recent sync history log ===

export interface SyncHistoryEntry {
  id: string;
  timestamp: number;
  direction: 'sent' | 'received';
  tripCount: number;
  deltaCount?: number;
  skippedCount?: number;
  bytes: number;
  settingsIncluded?: boolean;
  status: 'confirmed' | 'manual' | 'verified';
}

export function loadSyncHistory(): SyncHistoryEntry[] {
  try {
    const raw = localStorage.getItem(SYNC_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is SyncHistoryEntry =>
          Boolean(e) &&
          typeof e === 'object' &&
          typeof (e as SyncHistoryEntry).id === 'string' &&
          typeof (e as SyncHistoryEntry).timestamp === 'number' &&
          ((e as SyncHistoryEntry).direction === 'sent' ||
            (e as SyncHistoryEntry).direction === 'received')
      )
      .slice(0, MAX_SYNC_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function recordSyncHistoryEntry(
  entry: Omit<SyncHistoryEntry, 'id' | 'timestamp'> & {id?: string; timestamp?: number}
): void {
  const full: SyncHistoryEntry = {
    ...entry,
    id: entry.id ?? `${entry.direction}-${Date.now()}`,
    timestamp: entry.timestamp ?? Date.now(),
  };
  const existing = loadSyncHistory().filter((e) => e.id !== full.id);
  const next = [full, ...existing].slice(0, MAX_SYNC_HISTORY_ENTRIES);
  safeSetLocalStorage(SYNC_HISTORY_KEY, JSON.stringify(next));
}

export function clearSyncHistory(): void {
  try {
    localStorage.removeItem(SYNC_HISTORY_KEY);
  } catch {
    // Ignore storage errors
  }
}

// === Snapshot pruning & storage health ===

export function pruneStaleSyncSnapshots(existingSessionIds: Set<string>): number {
  if (existingSessionIds.size === 0) return 0;
  try {
    const snaps = loadSyncedTripSnapshots();
    const map = loadSyncedTripTimestamps();
    let pruned = 0;
    for (const id of Object.keys(snaps)) {
      if (!existingSessionIds.has(id)) {
        delete snaps[id];
        pruned += 1;
      }
    }
    for (const id of Object.keys(map)) {
      if (!existingSessionIds.has(id)) {
        delete map[id];
        pruned += 1;
      }
    }
    if (pruned > 0) {
      safeSetLocalStorage(SYNCED_TRIP_SNAPSHOTS_KEY, JSON.stringify(snaps));
      safeSetLocalStorage(SYNCED_TRIP_MAP_KEY, JSON.stringify(map));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
      }
    }
    return pruned;
  } catch {
    return 0;
  }
}

export interface SyncStorageHealth {
  syncBytes: number;
  snapshotCount: number;
  tombstoneCount: number;
  tight: boolean;
  warning: string | null;
}

export function getSyncStorageHealth(): SyncStorageHealth {
  const keys = [
    SYNCED_TRIP_MAP_KEY,
    SYNCED_TRIP_SNAPSHOTS_KEY,
    SYNCED_SETTINGS_HASH_KEY,
    DELETED_TRIP_TOMBSTONES_KEY,
    PENDING_RECEIPTS_KEY,
    SYNC_HISTORY_KEY,
  ];
  let syncBytes = 0;
  let snapshotCount = 0;
  let tombstoneCount = 0;
  try {
    for (const k of keys) {
      const val = localStorage.getItem(k);
      if (val) syncBytes += (k.length + val.length) * 2;
    }
    snapshotCount = Object.keys(loadSyncedTripSnapshots()).length;
    tombstoneCount = loadDeletedTripTombstones().length;
  } catch {
    return {
      syncBytes: 0,
      snapshotCount: 0,
      tombstoneCount: 0,
      tight: true,
      warning: 'Browser storage is unavailable — sync state may not persist.',
    };
  }
  const tight = syncBytes >= SYNC_STORAGE_WARNING_BYTES || Boolean(lastSyncStorageWriteError);
  const warning =
    lastSyncStorageWriteError ??
    (syncBytes >= SYNC_STORAGE_WARNING_BYTES
      ? 'Sync metadata is getting large. Clean up stale entries to keep syncing snappy.'
      : null);
  return {syncBytes, snapshotCount, tombstoneCount, tight, warning};
}

// === Human-readable side-by-side conflict diff ===

export interface TripConflictFieldDiff {
  label: string;
  localValue: string;
  incomingValue: string;
}

function formatDiffDate(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDiffDistance(meters: number | undefined): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return '—';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

function formatDiffDuration(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function computeTripConflictDiffs(
  local: TrackingSession,
  incoming: TrackingSession
): TripConflictFieldDiff[] {
  const diffs: TripConflictFieldDiff[] = [];
  const pushIfDiff = (label: string, a: string, b: string) => {
    if (a !== b) diffs.push({label, localValue: a, incomingValue: b});
  };
  pushIfDiff('Title', local.title || 'Untitled', incoming.title || 'Untitled');
  pushIfDiff('Notes', (local.notes || '').trim() || '—', (incoming.notes || '').trim() || '—');
  pushIfDiff('Activity', local.activityType || '—', incoming.activityType || '—');
  pushIfDiff('Start', formatDiffDate(local.startTime), formatDiffDate(incoming.startTime));
  pushIfDiff(
    'Distance',
    formatDiffDistance(local.totalDistanceM),
    formatDiffDistance(incoming.totalDistanceM)
  );
  pushIfDiff(
    'Duration',
    formatDiffDuration(local.totalDurationSec),
    formatDiffDuration(incoming.totalDurationSec)
  );
  pushIfDiff('Gear', local.gearId || '—', incoming.gearId || '—');
  if (local.lastUpdated !== incoming.lastUpdated) {
    const a = formatDiffDate(local.lastUpdated);
    const b = formatDiffDate(incoming.lastUpdated);
    if (a !== b) {
      diffs.push({label: 'Last edited', localValue: a, incomingValue: b});
    } else {
      const fmtWithSec = (ms: number | undefined) =>
        ms && Number.isFinite(ms)
          ? new Date(ms).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              second: '2-digit',
            })
          : '—';
      diffs.push({
        label: 'Last edited',
        localValue: fmtWithSec(local.lastUpdated),
        incomingValue: fmtWithSec(incoming.lastUpdated),
      });
    }
  }
  return diffs;
}
