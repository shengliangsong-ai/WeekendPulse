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
  maxDurationHours: 3,
};

export interface StoredRideVideo {
  eventId: string;
  blob: Blob;
  mimeType: string;
  createdAt: string;
  durationSec: number;
  isMp4?: boolean;
  sizeBytes?: number;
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

  // Atomic crop/trim: replace GPS points and updated session totals in one transaction
  replaceSessionGpsPoints: async (params: {
    session: TrackingSession;
    points: GpsPointRecord[];
  }): Promise<void> => {
    const existing = await idbCache.getGpsPointsForSession(params.session.id);
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['trackingSessions', 'gpsPoints'], 'readwrite');
      tx.objectStore('trackingSessions').put(params.session);
      const gpsStore = tx.objectStore('gpsPoints');
      for (const oldPt of existing) gpsStore.delete(oldPt.id);
      for (const newPt of params.points) gpsStore.put(newPt);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // Atomic merge of two sessions: updates primary session, rewrites GPS points & media, removes secondary shell
  mergeSessionsAtomic: async (params: {
    primarySession: TrackingSession;
    secondarySessionId: string;
    mergedPoints: GpsPointRecord[];
    reassignedMedia: MediaRecord[];
  }): Promise<void> => {
    const [primaryOldPts, secondaryOldPts] = await Promise.all([
      idbCache.getGpsPointsForSession(params.primarySession.id),
      idbCache.getGpsPointsForSession(params.secondarySessionId),
    ]);
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ['trackingSessions', 'gpsPoints', 'media', 'videos'],
        'readwrite'
      );
      const sessionStore = tx.objectStore('trackingSessions');
      const gpsStore = tx.objectStore('gpsPoints');
      const mediaStore = tx.objectStore('media');

      sessionStore.put(params.primarySession);
      sessionStore.delete(params.secondarySessionId);
      tx.objectStore('videos').delete(params.secondarySessionId);

      for (const oldPt of primaryOldPts) gpsStore.delete(oldPt.id);
      for (const oldPt of secondaryOldPts) gpsStore.delete(oldPt.id);
      for (const pt of params.mergedPoints) gpsStore.put(pt);

      for (const m of params.reassignedMedia) {
        mediaStore.put(m);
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

  // === Saved Generated Recap Videos ===
  saveVideo: (video: StoredRideVideo) =>
    putOne('videos', {
      ...video,
      sizeBytes: video.sizeBytes ?? video.blob.size,
    }),
  getVideo: (eventId: string) => getOne<StoredRideVideo>('videos', eventId),
  deleteVideo: (eventId: string) => deleteOne('videos', eventId),
  getVideoKeys: async (): Promise<string[]> => {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('videos', 'readonly');
      const store = tx.objectStore('videos');
      const req = store.getAllKeys();
      req.onsuccess = () =>
        resolve(((req.result as IDBValidKey[]) ?? []).map((k) => String(k)));
      req.onerror = () => reject(req.error);
    });
  },
  getVideoSizesMap: async (): Promise<Map<string, number>> => {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const out = new Map<string, number>();
      const tx = db.transaction('videos', 'readonly');
      const store = tx.objectStore('videos');
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(out);
          return;
        }
        const rec = cursor.value as StoredRideVideo;
        out.set(String(cursor.key), rec.sizeBytes ?? rec.blob?.size ?? 0);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  },
  getMediaStatsByTrip: async (): Promise<
    Map<string, {photos: number; clips: number; bytes: number}>
  > => {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const out = new Map<string, {photos: number; clips: number; bytes: number}>();
      const tx = db.transaction('media', 'readonly');
      const store = tx.objectStore('media');
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(out);
          return;
        }
        const m = cursor.value as MediaRecord;
        const cur = out.get(m.trackingId) ?? {photos: 0, clips: 0, bytes: 0};
        if (m.mediaType === 'video') cur.clips += 1;
        else cur.photos += 1;
        cur.bytes += m.blob?.size ?? 0;
        out.set(m.trackingId, cur);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  },
};
