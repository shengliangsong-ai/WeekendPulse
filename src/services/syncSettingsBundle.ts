import {idbCache} from './indexedDb';
import type {TrackingSession, UserPreferences} from '../types/tracking';

const SYNCED_TRIP_MAP_KEY = 'weekend_pulse_last_synced_trip_ids_v1';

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

// === Track which trip IDs have already been synced to another device ===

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

export function markTripIdsSynced(sessionIds: string[]): void {
  if (sessionIds.length === 0) return;
  try {
    const existing = loadSyncedTripTimestamps();
    const now = Date.now();
    for (const id of sessionIds) {
      existing[id] = now;
    }
    localStorage.setItem(SYNCED_TRIP_MAP_KEY, JSON.stringify(existing));
    window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
  } catch {
    // Ignore storage errors
  }
}

export function removeSyncedTripIds(sessionIds: string[]): void {
  if (sessionIds.length === 0) return;
  try {
    const existing = loadSyncedTripTimestamps();
    let changed = false;
    for (const id of sessionIds) {
      if (id in existing) {
        delete existing[id];
        changed = true;
      }
    }
    if (!changed) return;
    localStorage.setItem(SYNCED_TRIP_MAP_KEY, JSON.stringify(existing));
    window.dispatchEvent(new CustomEvent('wp-synced-trips-updated'));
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

