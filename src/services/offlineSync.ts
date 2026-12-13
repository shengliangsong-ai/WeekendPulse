import type {
  ClubSummary,
  CyclingRoute,
  RideEvent,
  RiderMember,
} from '../types/cycling';
import {idbCache, type OfflineOutboxItem} from './indexedDb';
import {OwnerAuthRequiredError, ownerFetch} from './ownerSession';

export function computeOfflineSummary(
  riders: RiderMember[],
  events: RideEvent[]
): ClubSummary {
  const sortedEvents = [...events].sort((a, b) => b.date.localeCompare(a.date));
  const completed = sortedEvents.filter((e) => e.status === 'completed');

  const totalClubDistanceMi = Number(
    riders.reduce((acc, r) => acc + r.totalDistanceMi, 0).toFixed(1)
  );
  const totalClubElevationFt = Math.round(
    riders.reduce((acc, r) => acc + r.totalElevationFt, 0)
  );
  const avgSaturdayDistanceMi =
    completed.length > 0
      ? Number(
          (
            completed.reduce((acc, e) => acc + e.distanceMi, 0) /
            completed.length
          ).toFixed(1)
        )
      : 0;
  const avgSaturdayElevationFt =
    completed.length > 0
      ? Math.round(
          completed.reduce((acc, e) => acc + e.elevationGainFt, 0) /
            completed.length
        )
      : 0;

  return {
    totalClubDistanceMi,
    totalClubElevationFt,
    totalCompletedEvents: completed.length,
    totalRiders: riders.length,
    avgSaturdayDistanceMi,
    avgSaturdayElevationFt,
    recentWeeklyStats: completed
      .slice(0, 8)
      .reverse()
      .map((e) => ({
        date: e.date,
        label: e.date.slice(5),
        distanceMi: e.distanceMi,
        elevationFt: e.elevationGainFt,
        riders: e.riderCount,
      })),
  };
}

export function isLikelyOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  if (err instanceof TypeError) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('offline')
  );
}

export async function flushOfflineOutbox(): Promise<{
  syncedCount: number;
  remainingCount: number;
  needsOwnerAuth: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const pending = await idbCache.getOutbox();
    return {syncedCount: 0, remainingCount: pending.length, needsOwnerAuth: false};
  }

  const items = (await idbCache.getOutbox()).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );
  let syncedCount = 0;
  let needsOwnerAuth = false;

  for (const item of items) {
    try {
      await syncSingleItem(item);
      await idbCache.removeOutboxItem(item.id);
      syncedCount += 1;
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        needsOwnerAuth = true;
        break;
      }
      if (isLikelyOfflineError(err)) {
        break;
      }
      // Keep non-offline server error out of infinite loop? Keep for inspection or break.
      break;
    }
  }

  const remaining = await idbCache.getOutbox();
  return {
    syncedCount,
    remainingCount: remaining.length,
    needsOwnerAuth,
  };
}

async function syncSingleItem(item: OfflineOutboxItem): Promise<void> {
  if (item.kind === 'create-event') {
    const res = await ownerFetch('/api/events', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(item.payload),
    });
    if (!res.ok) {
      throw new Error('Failed to sync offline ride event.');
    }
    const created = (await res.json()) as RideEvent;
    if (item.localTempId) {
      await idbCache.deleteEvent(item.localTempId);
    }
    await idbCache.saveEvent(created);
    return;
  }

  if (item.kind === 'create-route') {
    const res = await ownerFetch('/api/routes', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(item.payload),
    });
    if (!res.ok) {
      throw new Error('Failed to sync offline route.');
    }
    const created = (await res.json()) as CyclingRoute;
    if (item.localTempId) {
      await idbCache.deleteRoute(item.localTempId);
    }
    await idbCache.saveRoute(created);
    return;
  }

  if (item.kind === 'add-rider') {
    const res = await ownerFetch('/api/riders', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(item.payload),
    });
    if (!res.ok) {
      throw new Error('Failed to sync offline rider.');
    }
    const created = (await res.json()) as RiderMember;
    await idbCache.saveRider(created);
    return;
  }

  if (item.kind === 'attach-video') {
    const eventId = String(item.payload.eventId ?? '');
    if (!eventId) return;
    const res = await ownerFetch(`/api/events/${encodeURIComponent(eventId)}/video`, {
      method: 'PATCH',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        youtubeUrl: item.payload.youtubeUrl,
        youtubeTitle: item.payload.youtubeTitle,
      }),
    });
    if (!res.ok) {
      throw new Error('Failed to sync offline YouTube link.');
    }
    const updated = (await res.json()) as RideEvent;
    await idbCache.saveEvent(updated);
  }
}

export async function precacheForOfflineRide(): Promise<{
  routesCount: number;
  eventsCount: number;
  ridersCount: number;
  timestamp: string;
}> {
  const [sumRes, routesRes, eventsRes, ridersRes, profRes, matesRes] =
    await Promise.all([
      fetch('/api/summary'),
      fetch('/api/routes'),
      fetch('/api/events'),
      fetch('/api/riders'),
      fetch('/api/owner/profile'),
      fetch('/api/teammates'),
    ]);

  if (!routesRes.ok || !eventsRes.ok || !ridersRes.ok) {
    throw new Error('Unable to download club data for offline caching.');
  }

  const [routes, events, riders] = (await Promise.all([
    routesRes.json(),
    eventsRes.json(),
    ridersRes.json(),
  ])) as [CyclingRoute[], RideEvent[], RiderMember[]];

  await Promise.all([
    idbCache.saveRoutes(routes),
    idbCache.saveEvents(events),
    idbCache.saveRiders(riders),
  ]);

  if (sumRes.ok) {
    await idbCache.saveSummary((await sumRes.json()) as ClubSummary);
  }
  if (profRes.ok) {
    await idbCache.saveOwnerProfile(await profRes.json());
  }
  if (matesRes.ok) {
    await idbCache.saveTeammates(await matesRes.json());
  }

  // Warm Cache API for static route & hero photos so they render offline
  if ('caches' in window) {
    const imageUrls = new Set<string>([
      '/src/assets/images/bay_area_hero_ride_1797142446172.jpg',
      '/src/assets/images/route_marin_headlands_1797142446048.jpg',
      '/src/assets/images/route_skyline_redwoods_1797142448184.jpg',
      '/src/assets/images/club_badge_icon_1797142448005.jpg',
      '/apple-touch-icon.png',
      '/pwa-192x192.png',
      '/pwa-512x512.png',
    ]);
    for (const r of routes) {
      if (r.coverImage) imageUrls.add(r.coverImage);
    }
    const cache = await caches.open('bay-peloton-images-cache');
    await Promise.allSettled(
      Array.from(imageUrls).map((url) => cache.add(url))
    );
  }

  const timestamp = new Date().toISOString();
  await idbCache.saveLastOfflinePrepAt(timestamp);

  return {
    routesCount: routes.length,
    eventsCount: events.length,
    ridersCount: riders.length,
    timestamp,
  };
}
