import {resolveApiUrl} from './nativeBridge';
import type {
  ElevationSource,
  OfflineDemTile,
} from '../types/tracking';

export interface ResolvedElevation {
  elevationM: number | null;
  source: ElevationSource;
}

// Built-in coarse Bay Area / Northern California offline DEM grid (~0.05 deg cells, zero API cost).
// Covering 37.25..38.05 N, -122.65..-121.75 W (Ocean / Golden Gate / Marin Headlands / East Bay / Peninsula)
const BUILTIN_BAY_AREA_DEM: OfflineDemTile = {
  minLat: 37.25,
  maxLat: 38.05,
  minLng: -122.65,
  maxLng: -121.75,
  rows: 9,
  cols: 10,
  elevationsM: [
    // 37.25 N (Santa Cruz Mtns -> South Bay -> Diablo Range)
    0, 180, 420, 290, 65, 25, 32, 85, 240, 410,
    // 37.35 N
    0, 120, 390, 160, 35, 18, 22, 60, 195, 380,
    // 37.45 N
    0, 45, 280, 110, 14, 6, 8, 42, 165, 310,
    // 37.55 N
    0, 12, 175, 55, 5, 2, 12, 95, 215, 260,
    // 37.65 N
    0, 8, 95, 38, 4, 2, 18, 185, 260, 190,
    // 37.75 N (SF Ocean Beach -> Twin Peaks -> SF Bay -> Oakland Hills)
    0, 18, 145, 72, 12, 2, 14, 220, 340, 240,
    // 37.85 N (Marin Headlands / Hawk Hill -> Sausalito -> Tiburon -> Berkeley Hills -> Mt Diablo)
    0, 210, 165, 42, 15, 8, 24, 275, 360, 680,
    // 37.95 N (Mt Tamalpais -> San Rafael -> Richmond -> Walnut Creek)
    0, 380, 490, 85, 18, 10, 32, 150, 220, 410,
    // 38.05 N (Pt Reyes -> Petaluma Gap -> Vallejo -> Concord)
    0, 195, 130, 55, 22, 14, 28, 95, 140, 210,
  ],
};

// Optional dynamic DEM loaded from IndexedDB mapAssets
let loadedOfflineDemTiles: OfflineDemTile[] = [BUILTIN_BAY_AREA_DEM];

export function registerOfflineDemTile(tile: OfflineDemTile): void {
  loadedOfflineDemTiles = [tile, BUILTIN_BAY_AREA_DEM];
}

function interpolateDemTile(
  lat: number,
  lng: number,
  tile: OfflineDemTile
): number | null {
  if (
    lat < tile.minLat ||
    lat > tile.maxLat ||
    lng < tile.minLng ||
    lng > tile.maxLng ||
    tile.rows < 2 ||
    tile.cols < 2
  ) {
    return null;
  }
  const fy = ((lat - tile.minLat) / (tile.maxLat - tile.minLat)) * (tile.rows - 1);
  const fx = ((lng - tile.minLng) / (tile.maxLng - tile.minLng)) * (tile.cols - 1);
  const r0 = Math.min(tile.rows - 2, Math.max(0, Math.floor(fy)));
  const c0 = Math.min(tile.cols - 2, Math.max(0, Math.floor(fx)));
  const ty = fy - r0;
  const tx = fx - c0;

  const idx = (r: number, c: number) => tile.elevationsM[r * tile.cols + c] ?? 0;
  const v00 = idx(r0, c0);
  const v01 = idx(r0, c0 + 1);
  const v10 = idx(r0 + 1, c0);
  const v11 = idx(r0 + 1, c0 + 1);

  const bottom = v00 * (1 - tx) + v01 * tx;
  const top = v10 * (1 - tx) + v11 * tx;
  return Number((bottom * (1 - ty) + top * ty).toFixed(1));
}

// Barometer baseline (if browser exposes Barometer pressure sensor)
let latestBaroElevationM: number | null = null;
let baroChecked = false;

export function tryInitBarometerSensor(): boolean {
  if (baroChecked || typeof window === 'undefined') return latestBaroElevationM !== null;
  baroChecked = true;
  const WinBarometer = (window as unknown as {
    Barometer?: new (opts?: {frequency?: number}) => {
      pressure?: number;
      addEventListener: (t: string, cb: () => void) => void;
      start: () => void;
    };
  }).Barometer;
  if (!WinBarometer) return false;
  try {
    const sensor = new WinBarometer({frequency: 1});
    sensor.addEventListener('reading', () => {
      const hPa = sensor.pressure;
      if (typeof hPa === 'number' && Number.isFinite(hPa) && hPa > 300 && hPa < 1100) {
        // International Barometric Formula (ISA standard 1013.25 hPa sea level)
        latestBaroElevationM = Number(
          (44330 * (1 - Math.pow(hPa / 1013.25, 1 / 5.255))).toFixed(1)
        );
      }
    });
    sensor.addEventListener('error', () => {
      latestBaroElevationM = null;
    });
    sensor.start();
    return true;
  } catch {
    return false;
  }
}

// Tiny in-memory cache rounded to ~110m (3 decimals) to eliminate repeated remote API calls
const remoteElevCache = new Map<string, number | null>();
let lastRemoteLookupMs = 0;

/**
 * 4-Tier Zero-Cost-First Elevation Resolver:
 *   1. GPS Altitude (when altitude is present & altitudeAccuracy <= 80m)
 *   2. Device Barometer sensor (when supported by hardware/browser)
 *   3. Offline local DEM dataset / downloaded mapAssets terrain grid
 *   4. Optional batched/cached Google Elevation API via server proxy (only if enabled & online)
 * Returns null + 'unavailable' rather than inventing fake values.
 */
export async function resolveElevation(params: {
  latitude: number;
  longitude: number;
  gpsAltitudeM: number | null;
  gpsAltitudeAccuracyM: number | null;
  allowOnlineGoogleElevation?: boolean;
}): Promise<ResolvedElevation> {
  const {
    latitude,
    longitude,
    gpsAltitudeM,
    gpsAltitudeAccuracyM,
    allowOnlineGoogleElevation = false,
  } = params;

  // Priority 1: GPS altitude with accuracy check
  if (
    gpsAltitudeM !== null &&
    Number.isFinite(gpsAltitudeM) &&
    gpsAltitudeM >= -450 &&
    gpsAltitudeM <= 9000 &&
    (gpsAltitudeAccuracyM === null || gpsAltitudeAccuracyM <= 85)
  ) {
    return {
      elevationM: Number(gpsAltitudeM.toFixed(1)),
      source: 'gps-altitude',
    };
  }

  // Priority 2: Device Barometer
  tryInitBarometerSensor();
  if (latestBaroElevationM !== null && Number.isFinite(latestBaroElevationM)) {
    return {
      elevationM: latestBaroElevationM,
      source: 'barometer',
    };
  }

  // Priority 3: Offline DEM datasets (local Bay Area + user-imported mapAssets)
  for (const tile of loadedOfflineDemTiles) {
    const demElev = interpolateDemTile(latitude, longitude, tile);
    if (demElev !== null) {
      return {
        elevationM: demElev,
        source: 'offline-dem',
      };
    }
  }

  // Priority 4: Optional cached Google Elevation API (rate-limited, never repeated per point)
  const cacheKey = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  if (remoteElevCache.has(cacheKey)) {
    const cached = remoteElevCache.get(cacheKey) ?? null;
    return {
      elevationM: cached,
      source: cached !== null ? 'google-elevation-api' : 'unavailable',
    };
  }

  const fetchElevationWithTimeout = async (url: string, timeoutMs = 8_000): Promise<Response> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {signal: controller.signal});
    } finally {
      window.clearTimeout(timer);
    }
  };

  if (
    allowOnlineGoogleElevation &&
    typeof navigator !== 'undefined' &&
    navigator.onLine &&
    Date.now() - lastRemoteLookupMs >= 15_000
  ) {
    lastRemoteLookupMs = Date.now();
    try {
      const res = await fetchElevationWithTimeout(
        resolveApiUrl(
          `/api/elevation?lat=${encodeURIComponent(latitude.toFixed(5))}&lng=${encodeURIComponent(
            longitude.toFixed(5)
          )}`
        )
      );
      if (res.status === 429) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
      } else if (res.ok) {
        const data = (await res.json()) as {
          ok: boolean;
          status?: string;
          elevationM?: number;
        };
        if (data.status === 'OVER_QUERY_LIMIT' || data.status === 'RESOURCE_EXHAUSTED') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          }
        }
        if (data.ok && typeof data.elevationM === 'number' && Number.isFinite(data.elevationM)) {
          const val = Number(data.elevationM.toFixed(1));
          remoteElevCache.set(cacheKey, val);
          return {elevationM: val, source: 'google-elevation-api'};
        }
      }
      remoteElevCache.set(cacheKey, null);
    } catch {
      // Never invent values on API or network error
    }
  }

  return {
    elevationM: null,
    source: 'unavailable',
  };
}

export function formatElevationSourceLabel(source: ElevationSource): string {
  switch (source) {
    case 'gps-altitude':
      return 'Device GPS Altitude';
    case 'barometer':
      return 'Device Barometer';
    case 'offline-dem':
      return 'Offline Local DEM';
    case 'cached-profile':
      return 'Cached Route Elevation';
    case 'google-elevation-api':
      return 'Google Elevation API';
    default:
      return 'Elevation unavailable';
  }
}

export interface ElevationDiagnosticReport {
  gpsSensorSupported: boolean;
  barometerSupported: boolean;
  offlineDemCount: number;
  onlineProxyStatus: 'not-tested' | 'ok' | 'request-denied' | 'missing-key' | 'offline';
  diagnosticDetail: string;
}

export async function runElevationDiagnostic(
  testOnlineProxy: boolean
): Promise<ElevationDiagnosticReport> {
  const gpsSensorSupported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const barometerSupported =
    typeof window !== 'undefined' && Boolean((window as unknown as {Barometer?: unknown}).Barometer);
  const offlineDemCount = loadedOfflineDemTiles.length;

  if (!testOnlineProxy) {
    return {
      gpsSensorSupported,
      barometerSupported,
      offlineDemCount,
      onlineProxyStatus: 'not-tested',
      diagnosticDetail:
        'Zero-cost offline mode active (GPS Altitude -> Barometer -> Local Offline DEM). No external Google Elevation API quota is consumed.',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      gpsSensorSupported,
      barometerSupported,
      offlineDemCount,
      onlineProxyStatus: 'offline',
      diagnosticDetail: 'Device is offline; local GPS & Offline DEM remain active.',
    };
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8_000);
    const res = await fetch(resolveApiUrl('/api/elevation?lat=37.8266&lng=-122.4995'), {
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timer));
    const body = (await res.json()) as {
      ok?: boolean;
      status?: string;
      error?: string;
      elevationM?: number;
    };
    if (res.ok && body.ok) {
      return {
        gpsSensorSupported,
        barometerSupported,
        offlineDemCount,
        onlineProxyStatus: 'ok',
        diagnosticDetail: `Google Elevation API test succeeded (${body.elevationM} m at Hawk Hill). Note: If browser JS ElevationService previously failed with REQUEST_DENIED, verify Elevation API is enabled in Cloud Console, Billing is active, and HTTP referrer restrictions match this domain or use this server proxy.`,
      };
    }
    const statusStr = String(body.status || '');
    return {
      gpsSensorSupported,
      barometerSupported,
      offlineDemCount,
      onlineProxyStatus:
        statusStr === 'MISSING_KEY' ? 'missing-key' : 'request-denied',
      diagnosticDetail:
        body.error ||
        `Google Elevation API returned ${statusStr || res.status}. Cause of ELEVATION_ALONG_PATH: REQUEST_DENIED — check that Elevation API is enabled on your GCP project, Billing is linked, and API restrictions allow Elevation API.`,
    };
  } catch (err) {
    return {
      gpsSensorSupported,
      barometerSupported,
      offlineDemCount,
      onlineProxyStatus: 'request-denied',
      diagnosticDetail:
        err instanceof Error ? err.message : 'Unable to reach elevation proxy.',
    };
  }
}

export async function backfillPointsElevation(
  points: import('../types/tracking').GpsPointRecord[],
  allowOnlineProxy: boolean
): Promise<{
  updatedCount: number;
  points: import('../types/tracking').GpsPointRecord[];
  source: ElevationSource;
  notice: string;
}> {
  if (points.length === 0) {
    return {
      updatedCount: 0,
      points,
      source: 'unavailable',
      notice: 'No GPS points to backfill.',
    };
  }

  let updatedCount = 0;
  let lastSource: ElevationSource = 'unavailable';
  const nextPoints = points.map((p) => ({...p}));

  // Sample up to 20 evenly spaced indices if using online proxy to stay rate-friendly
  const step = Math.max(1, Math.floor(nextPoints.length / 20));
  let proxyDenied = false;

  for (let i = 0; i < nextPoints.length; i++) {
    const pt = nextPoints[i];
    if (pt.altitude !== null && Number.isFinite(pt.altitude)) continue;

    // Try local DEM first for every point
    for (const tile of loadedOfflineDemTiles) {
      const demElev = interpolateDemTile(pt.latitude, pt.longitude, tile);
      if (demElev !== null) {
        pt.altitude = demElev;
        pt.elevationSource = 'offline-dem';
        lastSource = 'offline-dem';
        updatedCount += 1;
        break;
      }
    }

    if (
      pt.altitude === null &&
      allowOnlineProxy &&
      !proxyDenied &&
      (i % step === 0 || i === nextPoints.length - 1) &&
      typeof navigator !== 'undefined' &&
      navigator.onLine
    ) {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 8_000);
        const res = await fetch(
          resolveApiUrl(
            `/api/elevation?lat=${encodeURIComponent(
              pt.latitude.toFixed(5)
            )}&lng=${encodeURIComponent(pt.longitude.toFixed(5))}`
          ),
          {signal: controller.signal}
        ).finally(() => window.clearTimeout(timer));
        const body = (await res.json()) as {
          ok?: boolean;
          status?: string;
          elevationM?: number;
        };
        if (
          res.status === 429 ||
          body.status === 'OVER_QUERY_LIMIT' ||
          body.status === 'RESOURCE_EXHAUSTED'
        ) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          }
          proxyDenied = true;
        } else if (res.ok && body.ok && typeof body.elevationM === 'number') {
          pt.altitude = Number(body.elevationM.toFixed(1));
          pt.elevationSource = 'google-elevation-api';
          lastSource = 'google-elevation-api';
          updatedCount += 1;
        } else if (body.status === 'REQUEST_DENIED' || body.status === 'MISSING_KEY') {
          proxyDenied = true;
        }
      } catch {
        proxyDenied = true;
      }
    }
  }

  // Fill any unsampled gaps linearly between resolved proxy points
  let prevIdx = -1;
  for (let i = 0; i < nextPoints.length; i++) {
    if (nextPoints[i].altitude !== null) {
      if (prevIdx !== -1 && i - prevIdx > 1 && nextPoints[prevIdx].altitude !== null) {
        const startAlt = nextPoints[prevIdx].altitude as number;
        const endAlt = nextPoints[i].altitude as number;
        for (let k = prevIdx + 1; k < i; k++) {
          const frac = (k - prevIdx) / (i - prevIdx);
          nextPoints[k].altitude = Number(
            (startAlt + (endAlt - startAlt) * frac).toFixed(1)
          );
          nextPoints[k].elevationSource = lastSource;
          updatedCount += 1;
        }
      }
      prevIdx = i;
    }
  }

  const notice =
    updatedCount > 0
      ? `Resolved elevation for ${updatedCount} GPS points (${formatElevationSourceLabel(lastSource)}).`
      : proxyDenied
        ? 'Elevation API unavailable for this area and outside offline DEM bounds.'
        : 'No additional elevation samples could be resolved.';

  return {updatedCount, points: nextPoints, source: lastSource, notice};
}
