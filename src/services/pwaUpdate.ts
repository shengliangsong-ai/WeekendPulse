export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';

export const APP_BUILD_TIME =
  typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

let swRegistration: ServiceWorkerRegistration | null = null;
let applySwUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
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
 * Checks for a newer service worker build without clearing user IndexedDB data.
 */
export async function checkForAppUpdate(): Promise<'update-found' | 'up-to-date' | 'offline' | 'unsupported'> {
  if (typeof navigator === 'undefined') return 'unsupported';
  if (!navigator.onLine) return 'offline';
  if (!('serviceWorker' in navigator)) return 'unsupported';

  try {
    const reg =
      swRegistration ??
      (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ??
      null;
    if (!reg) return 'unsupported';
    swRegistration = reg;
    await reg.update();
    if (reg.waiting || reg.installing || updateAvailable) {
      updateAvailable = true;
      notifyListeners();
      return 'update-found';
    }
    return 'up-to-date';
  } catch {
    return 'up-to-date';
  }
}

/**
 * Activates a pending service worker if present, clears HTTP asset caches
 * (preserving all IndexedDB trips, GPS tracks, photos, and videos), and reloads.
 */
export async function reloadToLatestVersion(): Promise<void> {
  try {
    if (applySwUpdateFn && updateAvailable) {
      await applySwUpdateFn(true);
      return;
    }
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
      if (reg?.waiting) {
        reg.waiting.postMessage({type: 'SKIP_WAITING'});
      }
      await reg?.update().catch(() => {});
    }
    if ('caches' in window && navigator.onLine) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } finally {
    window.location.reload();
  }
}
