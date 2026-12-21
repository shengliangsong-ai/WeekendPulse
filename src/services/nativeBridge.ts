import {Capacitor} from '@capacitor/core';

export type AppRuntimePlatform = 'ios' | 'android' | 'web';

/**
 * Returns the active runtime platform ('ios', 'android', or 'web').
 */
export function getAppPlatform(): AppRuntimePlatform {
  if (typeof window === 'undefined') return 'web';
  try {
    const p = Capacitor.getPlatform();
    if (p === 'ios' || p === 'android') return p;
    return 'web';
  } catch {
    return 'web';
  }
}

/**
 * Returns true when running inside a compiled Capacitor native iOS/Android shell.
 */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Optional hosted backend base URL for native iOS/Android builds
 * (since capacitor://localhost cannot serve /api/* or /ws/* routes).
 */
export function getConfiguredApiBaseUrl(): string {
  const raw = String(import.meta.env.VITE_API_BASE_URL ?? '').trim();
  return raw.replace(/\/+$/, '');
}

/**
 * Resolves a relative API path (e.g. '/api/health') for both web and native builds.
 * On web with no VITE_API_BASE_URL override, returns the relative path unchanged.
 */
export function resolveApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getConfiguredApiBaseUrl();
  if (base) {
    return `${base}${normalizedPath}`;
  }
  return normalizedPath;
}

/**
 * Resolves a WebSocket path (e.g. '/ws/live-room') for both web and native builds.
 */
export function resolveWsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getConfiguredApiBaseUrl();
  if (base) {
    try {
      const parsed = new URL(base);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}${normalizedPath}`;
    } catch {
      // Fall through to window.location if VITE_API_BASE_URL is malformed
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${normalizedPath}`;
}

/**
 * Returns the public web origin used when generating share/invite/QR links.
 * In a native iOS/Android build, prefers VITE_API_BASE_URL over capacitor://localhost.
 */
export function getShareOrigin(): string {
  const base = getConfiguredApiBaseUrl();
  if (base) return base;
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

/**
 * Detects whether a specific Capacitor plugin is registered in the native shell.
 * Keeps the web bundle zero-dependency for Xcode-only plugins such as
 * BackgroundGeolocation or BluetoothLe.
 */
export function isNativePluginAvailable(pluginName: string): boolean {
  if (!isNativeApp()) return false;
  try {
    return Capacitor.isPluginAvailable(pluginName);
  } catch {
    return false;
  }
}

export interface NativeCapabilitiesSummary {
  platform: AppRuntimePlatform;
  isNative: boolean;
  apiBaseUrl: string | null;
  hasBackgroundGeolocationPlugin: boolean;
  hasBluetoothLePlugin: boolean;
  hasMeshRelayPlugin: boolean;
}

export function getNativeCapabilities(): NativeCapabilitiesSummary {
  const base = getConfiguredApiBaseUrl();
  return {
    platform: getAppPlatform(),
    isNative: isNativeApp(),
    apiBaseUrl: base || null,
    hasBackgroundGeolocationPlugin: isNativePluginAvailable('BackgroundGeolocation'),
    hasBluetoothLePlugin: isNativePluginAvailable('BluetoothLe'),
    hasMeshRelayPlugin: isNativePluginAvailable('MeshRelay'),
  };
}

interface BackgroundGeolocationPluginLike {
  addWatcher: (
    options: {
      backgroundMessage?: string;
      backgroundTitle?: string;
      requestPermissions?: boolean;
      stale?: boolean;
      distanceFilter?: number;
    },
    callback: (
      location?: {
        latitude: number;
        longitude: number;
        accuracy: number;
        altitude?: number | null;
        altitudeAccuracy?: number | null;
        bearing?: number | null;
        speed?: number | null;
        time?: number | null;
      },
      error?: {code?: string; message?: string}
    ) => void
  ) => Promise<string>;
  removeWatcher: (options: {id: string}) => Promise<void>;
}

export interface NativeBluetoothLePluginLike {
  initialize: (options?: {androidNeverForLocation?: boolean}) => Promise<void>;
  requestDevice: (options: {services?: string[]; optionalServices?: string[]}) => Promise<{
    deviceId: string;
    name?: string;
  }>;
  connect: (options: {deviceId: string}, onDisconnect?: (deviceId: string) => void) => Promise<void>;
  disconnect: (options: {deviceId: string}) => Promise<void>;
  startNotifications: (
    options: {deviceId: string; service: string; characteristic: string},
    callback: (value: DataView) => void
  ) => Promise<void>;
  stopNotifications: (options: {deviceId: string; service: string; characteristic: string}) => Promise<void>;
}

export interface NativeMeshRelayPluginLike {
  /**
   * Starts native peer-to-peer advertising/discovery scoped to a room/team ID.
   * iOS implementation wraps Apple Multipeer Connectivity; Android wraps Google Nearby Connections (P2P_CLUSTER).
   */
  startMesh: (options: {roomId: string; peerId: string; displayName: string}) => Promise<void>;
  stopMesh: (options: {roomId: string}) => Promise<void>;
  /**
   * Broadcasts a compact serialized packet to directly connected nearby peers (for TTL multi-hop forwarding).
   */
  broadcastPacket: (options: {roomId: string; payloadJson: string}) => Promise<void>;
  addListener?: (
    eventName: 'packet' | 'peersChanged',
    listener: (data: {
      roomId: string;
      payloadJson?: string;
      nearbyPeerIds?: string[];
    }) => void
  ) => Promise<{remove: () => Promise<void>}>;
}

function getCapacitorPlugin<T>(name: string): T | null {
  if (!isNativePluginAvailable(name)) return null;
  const plugins = (Capacitor as unknown as {Plugins?: Record<string, unknown>}).Plugins;
  const plugin = plugins?.[name];
  return plugin ? (plugin as T) : null;
}

export function getNativeBluetoothLePlugin(): NativeBluetoothLePluginLike | null {
  return getCapacitorPlugin<NativeBluetoothLePluginLike>('BluetoothLe');
}

export function getNativeMeshRelayPlugin(): NativeMeshRelayPluginLike | null {
  return getCapacitorPlugin<NativeMeshRelayPluginLike>('MeshRelay');
}

/**
 * Starts the native Capacitor BackgroundGeolocation watcher when installed in Xcode.
 * Returns a stop() cleanup function, or null if the plugin is not present.
 */
export async function startNativeBackgroundGeolocation(
  onPosition: (pos: GeolocationPosition) => void,
  onError: (code: 'denied' | 'unavailable', message?: string) => void
): Promise<(() => Promise<void>) | null> {
  const plugin = getCapacitorPlugin<BackgroundGeolocationPluginLike>('BackgroundGeolocation');
  if (!plugin || typeof plugin.addWatcher !== 'function') return null;

  const watcherId = await plugin.addWatcher(
    {
      backgroundTitle: 'Weekend Pulse Tracking',
      backgroundMessage: 'Recording GPS route in the background.',
      requestPermissions: true,
      stale: false,
      distanceFilter: 2,
    },
    (location, error) => {
      if (error) {
        onError(error.code === 'NOT_AUTHORIZED' ? 'denied' : 'unavailable', error.message);
        return;
      }
      if (!location) return;
      const coords = {
        latitude: location.latitude,
        longitude: location.longitude,
        accuracy: location.accuracy ?? 10,
        altitude: location.altitude ?? null,
        altitudeAccuracy: location.altitudeAccuracy ?? null,
        heading: location.bearing ?? null,
        speed: location.speed ?? null,
        toJSON() {
          return this;
        },
      } as GeolocationCoordinates;
      const pos = {
        coords,
        timestamp: location.time ?? Date.now(),
        toJSON() {
          return this;
        },
      } as GeolocationPosition;
      onPosition(pos);
    }
  );

  return async () => {
    try {
      await plugin.removeWatcher({id: watcherId});
    } catch {
      // Ignore native teardown error
    }
  };
}

interface HapticsPluginLike {
  impact?: (options: {style: 'LIGHT' | 'MEDIUM' | 'HEAVY'}) => Promise<void>;
  notification?: (options: {type: 'SUCCESS' | 'WARNING' | 'ERROR'}) => Promise<void>;
}

/**
 * Triggers subtle tactile feedback on Start/Lap/Pause/Finish using Capacitor Haptics
 * when installed on iOS/Android, falling back to navigator.vibrate on web.
 */
export function triggerHaptic(kind: 'light' | 'medium' | 'success' = 'light'): void {
  const plugin = getCapacitorPlugin<HapticsPluginLike>('Haptics');
  if (plugin) {
    if (kind === 'success' && typeof plugin.notification === 'function') {
      void plugin.notification({type: 'SUCCESS'}).catch(() => undefined);
      return;
    }
    if (typeof plugin.impact === 'function') {
      void plugin
        .impact({style: kind === 'medium' ? 'MEDIUM' : 'LIGHT'})
        .catch(() => undefined);
      return;
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(kind === 'success' ? [25, 40, 25] : kind === 'medium' ? 30 : 15);
    } catch {
      // Ignore browsers blocking vibration
    }
  }
}


