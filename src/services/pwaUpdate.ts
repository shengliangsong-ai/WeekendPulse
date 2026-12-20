import {resolveApiUrl} from './nativeBridge';

export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';

export const APP_BUILD_TIME =
  typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

let swRegistration: ServiceWorkerRegistration | null = null;
let applySwUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swUpdatePending = false;
let updateAvailable = false;
const listeners = new Set<(available: boolean) => void>();

function notifyListeners() {
  for (const fn of listeners) {
    fn(updateAvailable);
  }
}

export function setPwaRegistration(reg: ServiceWorkerRegistration | undefined) {
  swRegistration = reg ?? null;
}

export function setPwaUpdateHandler(fn: (reloadPage?: boolean) => Promise<void>) {
  applySwUpdateFn = fn;
}

export function markPwaUpdateAvailable() {
  swUpdatePending = true;
  updateAvailable = true;
  notifyListeners();
}

export function subscribePwaUpdate(fn: (available: boolean) => void): () => void {
  listeners.add(fn);
  fn(updateAvailable);
  return () => {
    listeners.delete(fn);
  };
}

export function formatBuildDate(iso: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Checks both the live /api/health server version/buildTime and service worker
 * for a newer build without clearing user IndexedDB data.
 */
export async function checkForAppUpdate(): Promise<{
  status: 'update-found' | 'up-to-date' | 'offline' | 'unsupported';
  remoteVersion?: string;
  remoteBuildTime?: string;
}> {
  if (typeof navigator === 'undefined') return {status: 'unsupported'};
  if (!navigator.onLine) return {status: 'offline'};

  // Direct server version/buildTime check works even on iOS Safari when SW checks lag
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(resolveApiUrl('/api/health'), {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        version?: string;
        buildTime?: string | null;
      } | null;
      const versionChanged = Boolean(data?.version && data.version !== APP_VERSION);
      const buildChanged = Boolean(
        data?.buildTime &&
          APP_BUILD_TIME &&
          data.buildTime !== APP_BUILD_TIME
      );
      if (versionChanged || buildChanged) {
        updateAvailable = true;
        notifyListeners();
        return {
          status: 'update-found',
          remoteVersion: data?.version,
          remoteBuildTime: data?.buildTime ?? undefined,
        };
      }
    }
  } catch {
    // Fall through to service worker check
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (!('serviceWorker' in navigator)) return {status: 'unsupported'};

  try {
    const reg =
      swRegistration ??
      (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ??
      null;
    if (!reg) return {status: 'up-to-date'};
    swRegistration = reg;
    await reg.update();
    if (reg.waiting || reg.installing) {
      swUpdatePending = true;
      updateAvailable = true;
      notifyListeners();
      return {status: 'update-found'};
    }
    if (updateAvailable) {
      return {status: 'update-found'};
    }
    return {status: 'up-to-date'};
  } catch {
    return {status: 'up-to-date'};
  }
}

/**
 * Activates a pending service worker if present, clears HTTP asset caches
 * (preserving all IndexedDB trips, GPS tracks, photos, and videos), and reloads.
 */
export async function reloadToLatestVersion(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
      if (reg?.waiting) {
        swUpdatePending = true;
        reg.waiting.postMessage({type: 'SKIP_WAITING'});
      }
      await reg?.update().catch(() => {});
    }
    if ('caches' in window && navigator.onLine) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if (applySwUpdateFn && swUpdatePending) {
      await applySwUpdateFn(true);
      return;
    }
  } finally {
    window.location.reload();
  }
}
