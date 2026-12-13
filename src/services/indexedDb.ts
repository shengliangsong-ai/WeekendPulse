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

const DB_NAME = 'BayPelotonDB';
const DB_VERSION = 2;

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

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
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
