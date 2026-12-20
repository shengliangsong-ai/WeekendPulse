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
}

export function getNativeCapabilities(): NativeCapabilitiesSummary {
  const base = getConfiguredApiBaseUrl();
  return {
    platform: getAppPlatform(),
    isNative: isNativeApp(),
    apiBaseUrl: base || null,
    hasBackgroundGeolocationPlugin: isNativePluginAvailable('BackgroundGeolocation'),
    hasBluetoothLePlugin: isNativePluginAvailable('BluetoothLe'),
  };
}
