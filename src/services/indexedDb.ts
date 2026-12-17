import type {
  ActivityType,
  BiometricSample,
  ClubSummary,
  CyclingRoute,
  EventPhoto,
  LatLngPoint,
  MeetupRsvp,
  OwnerProfile,
  RideEvent,
  RiderMember,
  TeammateNode,
} from '../types/cycling';
import type {
  GpsPointRecord,
  MapAssetRecord,
  MediaRecord,
  StorageQuotaInfo,
  SyncJobRecord,
  TrackingSession,
  UserPreferences,
} from '../types/tracking';

const DB_NAME = 'BayPelotonDB';
export const DB_SCHEMA_VERSION = 3;

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  unit: 'mph',
  enableOptionalGoogleElevation: false,
  enableOptionalReverseGeocode: true,
  preferMp4Video: true,
  keepScreenAwake: true,
  autoPause: false,
};

export interface StoredRideVideo {
  eventId: string;
  blob: Blob;
  mimeType: string;
  createdAt: string;
  durationSec: number;
}

export interface DraftLiveTrack {
  id: 'active';
  routeId: string;
  routeName: string;
  activityType?: ActivityType;
  startedAt: number;
  elapsedSec?: number;
  paused?: boolean;
  pausedTotalMs?: number;
  pauseStartedAtMs?: number;
  movingMode?: boolean;
  points: LatLngPoint[];
  biometricSamples?: BiometricSample[];
  photos?: EventPhoto[];
}

export interface OfflineOutboxItem {
  id: string;
  kind: 'create-event' | 'create-route' | 'attach-video' | 'add-rider';
  localTempId?: string;
  label: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface MetaRecord<T = unknown> {
  key: string;
  value: T;
  updatedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_SCHEMA_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;

      // Legacy stores preserved for backward compatibility
      if (!db.objectStoreNames.contains('events')) {
        db.createObjectStore('events', {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains('routes')) {
        db.createObjectStore('routes', {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains('riders')) {
        db.createObjectStore('riders', {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains('draftTrack')) {
        db.createObjectStore('draftTrack', {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains('videos')) {
        db.createObjectStore('videos', {keyPath: 'eventId'});
      }
      if (!db.objectStoreNames.contains('teammates')) {
        db.createObjectStore('teammates', {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', {keyPath: 'key'});
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', {keyPath: 'id'});
      }

      // v3 Normalized Tracking Architecture Object Stores
      if (!db.objectStoreNames.contains('trackingSessions')) {
        const s = db.createObjectStore('trackingSessions', {keyPath: 'id'});
        s.createIndex('byStatus', 'status', {unique: false});
        s.createIndex('byLastUpdated', 'lastUpdated', {unique: false});
      } else if (tx) {
        const s = tx.objectStore('trackingSessions');
        if (!s.indexNames.contains('byStatus')) {
          s.createIndex('byStatus', 'status', {unique: false});
        }
        if (!s.indexNames.contains('byLastUpdated')) {
          s.createIndex('byLastUpdated', 'lastUpdated', {unique: false});
        }
      }

      if (!db.objectStoreNames.contains('gpsPoints')) {
        const g = db.createObjectStore('gpsPoints', {keyPath: 'id'});
        g.createIndex('byTrackingId', 'trackingId', {unique: false});
        g.createIndex('byTrackingIdTimestamp', ['trackingId', 'timestamp'], {
          unique: false,
        });
      }

      if (!db.objectStoreNames.contains('media')) {
        const m = db.createObjectStore('media', {keyPath: 'id'});
        m.createIndex('byTrackingId', 'trackingId', {unique: false});
        m.createIndex('byType', 'mediaType', {unique: false});
      }

      if (!db.objectStoreNames.contains('mapAssets')) {
        const ma = db.createObjectStore('mapAssets', {keyPath: 'id'});
        ma.createIndex('byRegion', 'region', {unique: false});
      }

      if (!db.objectStoreNames.contains('syncJobs')) {
        const sj = db.createObjectStore('syncJobs', {keyPath: 'id'});
        sj.createIndex('byTrackingId', 'trackingId', {unique: false});
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });
  return dbPromise;
}

async function replaceAll<T>(storeName: string, items: T[]): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function putAll<T>(storeName: string, items: T[]): Promise<void> {
  if (items.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAll<T>(storeName: string): Promise<T[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

async function getByIndex<T>(
  storeName: string,
  indexName: string,
  query: IDBValidKey | IDBKeyRange
): Promise<T[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const idx = store.index(indexName);
    const req = idx.getAll(query);
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

async function getOne<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve((req.result as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function putOne<T>(storeName: string, item: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteOne(storeName: string, key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const idbCache = {
  // === v3 Normalized Tracking Sessions ===
  saveTrackingSession: (session: TrackingSession) =>
    putOne('trackingSessions', session),
  getTrackingSession: (id: string) =>
    getOne<TrackingSession>('trackingSessions', id),
  getAllTrackingSessions: async (): Promise<TrackingSession[]> => {
    const all = await getAll<TrackingSession>('trackingSessions');
    return all.sort((a, b) => b.startTime - a.startTime);
  },

  // === v3 Normalized GPS Points ===
  appendGpsPoint: (point: GpsPointRecord) => putOne('gpsPoints', point),
  saveGpsPoints: (points: GpsPointRecord[]) => putAll('gpsPoints', points),
  getGpsPointsForSession: async (trackingId: string): Promise<GpsPointRecord[]> => {
    const pts = await getByIndex<GpsPointRecord>(
      'gpsPoints',
      'byTrackingId',
      trackingId
    );
    return pts.sort((a, b) => a.timestamp - b.timestamp);
  },

  // === v3 Normalized Media Blobs (Photos & Videos) ===
  saveMediaRecord: (record: MediaRecord) => putOne('media', record),
  saveMediaRecords: (records: MediaRecord[]) => putAll('media', records),
  getMediaRecord: (id: string) => getOne<MediaRecord>('media', id),
  getMediaForSession: async (trackingId: string): Promise<MediaRecord[]> => {
    const items = await getByIndex<MediaRecord>('media', 'byTrackingId', trackingId);
    return items.sort((a, b) => a.timestamp - b.timestamp);
  },
  getAllMedia: async (): Promise<MediaRecord[]> => {
    const items = await getAll<MediaRecord>('media');
    return items.sort((a, b) => b.timestamp - a.timestamp);
  },
  deleteMediaRecord: (id: string) => deleteOne('media', id),

  // Atomic transactional deletion of a tracking session + its GPS points + media + rendered video
  deleteTrackingSessionCascade: async (trackingId: string): Promise<void> => {
    const db = await openDB();
    const [points, media] = await Promise.all([
      idbCache.getGpsPointsForSession(trackingId),
      idbCache.getMediaForSession(trackingId),
    ]);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ['trackingSessions', 'gpsPoints', 'media', 'videos'],
        'readwrite'
      );
      tx.objectStore('trackingSessions').delete(trackingId);
      tx.objectStore('videos').delete(trackingId);
      const gpsStore = tx.objectStore('gpsPoints');
      for (const p of points) gpsStore.delete(p.id);
      const mediaStore = tx.objectStore('media');
      for (const m of media) mediaStore.delete(m.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // Atomic transactional import (e.g. from Phone->Laptop ZIP archive)
  importSessionBundle: async (params: {
    session: TrackingSession;
    points: GpsPointRecord[];
    media: MediaRecord[];
    syncJob?: SyncJobRecord;
  }): Promise<void> => {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const storeNames = ['trackingSessions', 'gpsPoints', 'media'];
      if (params.syncJob) storeNames.push('syncJobs');
      const tx = db.transaction(storeNames, 'readwrite');
      tx.objectStore('trackingSessions').put(params.session);
      const gpsStore = tx.objectStore('gpsPoints');
      for (const pt of params.points) gpsStore.put(pt);
      const mediaStore = tx.objectStore('media');
      for (const m of params.media) mediaStore.put(m);
      if (params.syncJob) {
        tx.objectStore('syncJobs').put(params.syncJob);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // === v3 Offline Map Assets ===
  saveMapAsset: (asset: MapAssetRecord) => putOne('mapAssets', asset),
  getAllMapAssets: () => getAll<MapAssetRecord>('mapAssets'),
  getMapAsset: (id: string) => getOne<MapAssetRecord>('mapAssets', id),
  deleteMapAsset: (id: string) => deleteOne('mapAssets', id),

  // === v3 Sync Jobs Audit Log ===
  saveSyncJob: (job: SyncJobRecord) => putOne('syncJobs', job),
  getAllSyncJobs: async (): Promise<SyncJobRecord[]> => {
    const jobs = await getAll<SyncJobRecord>('syncJobs');
    return jobs.sort((a, b) => b.lastSyncTime - a.lastSyncTime);
  },

  // === Preferences & Quota ===
  savePreferences: (prefs: UserPreferences) =>
    putOne<MetaRecord<UserPreferences>>('meta', {
      key: 'userPreferences',
      value: prefs,
      updatedAt: new Date().toISOString(),
    }),
  getPreferences: async (): Promise<UserPreferences> => {
    try {
      const rec = await getOne<MetaRecord<UserPreferences>>(
        'meta',
        'userPreferences'
      );
      return {...DEFAULT_USER_PREFERENCES, ...(rec?.value ?? {})};
    } catch {
      return DEFAULT_USER_PREFERENCES;
    }
  },

  getStorageQuota: async (): Promise<StorageQuotaInfo> => {
    try {
      let persisted: boolean | undefined;
      if (navigator.storage?.persisted) {
        persisted = await navigator.storage.persisted();
      }
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        const usageBytes = est.usage ?? 0;
        const quotaBytes = est.quota ?? 0;
        const percentUsed =
          quotaBytes > 0 ? Number(((usageBytes / quotaBytes) * 100).toFixed(2)) : 0;
        return {usageBytes, quotaBytes, percentUsed, persisted};
      }
    } catch {
      // Fallback gracefully
    }
    return {usageBytes: 0, quotaBytes: 0, percentUsed: 0};
  },

  requestPersistentStorage: async (): Promise<boolean> => {
    try {
      if (navigator.storage?.persist) {
        return await navigator.storage.persist();
      }
    } catch {
      // Ignore permission rejection
    }
    return false;
  },

  clearAllTrackingData: async (): Promise<void> => {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ['trackingSessions', 'gpsPoints', 'media', 'videos', 'syncJobs'],
        'readwrite'
      );
      tx.objectStore('trackingSessions').clear();
      tx.objectStore('gpsPoints').clear();
      tx.objectStore('media').clear();
      tx.objectStore('videos').clear();
      tx.objectStore('syncJobs').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // === Legacy Stores Preserved for Existing Workflows ===
  saveEvents: (events: RideEvent[]) => putAll('events', events),
  saveEvent: (event: RideEvent) => putOne('events', event),
  deleteEvent: (id: string) => deleteOne('events', id),
  getEvents: () => getAll<RideEvent>('events'),

  saveRoutes: (routes: CyclingRoute[]) => putAll('routes', routes),
  saveRoute: (route: CyclingRoute) => putOne('routes', route),
  deleteRoute: (id: string) => deleteOne('routes', id),
  getRoutes: () => getAll<CyclingRoute>('routes'),

  saveRiders: (riders: RiderMember[]) => replaceAll('riders', riders),
  saveRider: (rider: RiderMember) => putOne('riders', rider),
  deleteRider: (id: string) => deleteOne('riders', id),
  getRiders: () => getAll<RiderMember>('riders'),

  saveTeammates: (teammates: TeammateNode[]) => replaceAll('teammates', teammates),
  getTeammates: () => getAll<TeammateNode>('teammates'),

  saveSummary: (summary: ClubSummary) =>
    putOne<MetaRecord<ClubSummary>>('meta', {
      key: 'summary',
      value: summary,
      updatedAt: new Date().toISOString(),
    }),
  getSummary: async (): Promise<ClubSummary | null> => {
    const rec = await getOne<MetaRecord<ClubSummary>>('meta', 'summary');
    return rec?.value ?? null;
  },

  saveOwnerProfile: (profile: OwnerProfile) =>
    putOne<MetaRecord<OwnerProfile>>('meta', {
      key: 'ownerProfile',
      value: profile,
      updatedAt: new Date().toISOString(),
    }),
  getOwnerProfile: async (): Promise<OwnerProfile | null> => {
    const rec = await getOne<MetaRecord<OwnerProfile>>('meta', 'ownerProfile');
    return rec?.value ?? null;
  },

  saveLastOfflinePrepAt: (iso: string) =>
    putOne<MetaRecord<string>>('meta', {
      key: 'lastOfflinePrepAt',
      value: iso,
      updatedAt: iso,
    }),
  getLastOfflinePrepAt: async (): Promise<string | null> => {
    const rec = await getOne<MetaRecord<string>>('meta', 'lastOfflinePrepAt');
    return rec?.value ?? null;
  },

  saveRsvps: (rsvps: MeetupRsvp[]) =>
    putOne<MetaRecord<MeetupRsvp[]>>('meta', {
      key: 'rsvps',
      value: rsvps,
      updatedAt: new Date().toISOString(),
    }),
  getRsvps: async (): Promise<MeetupRsvp[]> => {
    const rec = await getOne<MetaRecord<MeetupRsvp[]>>('meta', 'rsvps');
    return Array.isArray(rec?.value) ? rec.value : [];
  },

  enqueueOutbox: (item: OfflineOutboxItem) => putOne('outbox', item),
  getOutbox: () => getAll<OfflineOutboxItem>('outbox'),
  removeOutboxItem: (id: string) => deleteOne('outbox', id),

  saveDraftTrack: (track: DraftLiveTrack) => putOne('draftTrack', track),
  getDraftTrack: () => getOne<DraftLiveTrack>('draftTrack', 'active'),
  clearDraftTrack: () => deleteOne('draftTrack', 'active'),

  saveVideo: (video: StoredRideVideo) => putOne('videos', video),
  getVideo: (eventId: string) => getOne<StoredRideVideo>('videos', eventId),
};
