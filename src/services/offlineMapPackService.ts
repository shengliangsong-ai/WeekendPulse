import {registerOfflineDemTile} from './elevationService';
import {idbCache} from './indexedDb';
import {generateTripUuid} from './tripId';
import type {
  MapAssetPayload,
  MapAssetRecord,
  OfflineGeoFeature,
} from '../types/tracking';

const BAY_AREA_PACK_ID = 'sf-bay-offline-pack-v1';

// Built-in open coastal/corridor/trail geometry + DEM derived from public geographic reference coordinates (ODbL / Public Domain compatible)
export function buildBayAreaOfflineMapPack(): MapAssetPayload {
  const features: OfflineGeoFeature[] = [
    {
      name: 'Marin Coast & Headlands Ridge',
      kind: 'boundary',
      coordinates: [
        [-122.538, 37.832],
        [-122.518, 37.829],
        [-122.499, 37.826],
        [-122.479, 37.832],
        [-122.478, 37.858],
        [-122.502, 37.878],
        [-122.539, 37.892],
      ],
    },
    {
      name: 'Golden Gate Corridor (US-101)',
      kind: 'road',
      coordinates: [
        [-122.475, 37.798],
        [-122.478, 37.819],
        [-122.479, 37.833],
        [-122.489, 37.858],
        [-122.512, 37.891],
        [-122.521, 37.942],
      ],
    },
    {
      name: 'SF Waterfront Embarcadero -> Crissy Field',
      kind: 'trail',
      coordinates: [
        [-122.393, 37.795],
        [-122.409, 37.808],
        [-122.436, 37.806],
        [-122.464, 37.804],
        [-122.476, 37.808],
      ],
    },
    {
      name: 'Conzelman Road Scenic Loop',
      kind: 'trail',
      coordinates: [
        [-122.481, 37.832],
        [-122.499, 37.826],
        [-122.528, 37.824],
        [-122.536, 37.835],
        [-122.497, 37.848],
      ],
    },
    {
      name: 'Skyline Blvd (CA-35) Ridge Trail',
      kind: 'road',
      coordinates: [
        [-122.493, 37.721],
        [-122.456, 37.651],
        [-122.371, 37.561],
        [-122.309, 37.466],
        [-122.265, 37.386],
      ],
    },
    {
      name: 'East Bay Grizzly Peak Corridor',
      kind: 'trail',
      coordinates: [
        [-122.248, 37.905],
        [-122.241, 37.882],
        [-122.218, 37.855],
        [-122.189, 37.824],
      ],
    },
    {
      name: 'SF Bay Inner Shoreline',
      kind: 'water',
      coordinates: [
        [-122.478, 37.812],
        [-122.393, 37.795],
        [-122.382, 37.72],
        [-122.32, 37.6],
        [-122.11, 37.46],
        [-122.18, 37.62],
        [-122.31, 37.82],
        [-122.42, 37.88],
        [-122.479, 37.859],
      ],
    },
  ];

  return {
    id: BAY_AREA_PACK_ID,
    region: 'San Francisco Bay Area',
    version: '1.0.0',
    license: 'Open Geodata / Local Offline Vector + Coarse DEM',
    bbox: {
      minLat: 37.25,
      maxLat: 38.05,
      minLng: -122.65,
      maxLng: -121.75,
    },
    features,
  };
}

export async function downloadBuiltInOfflineMapPack(): Promise<MapAssetRecord> {
  const payload = buildBayAreaOfflineMapPack();
  const blob = new Blob([JSON.stringify(payload)], {
    type: 'application/json',
  });
  const record: MapAssetRecord = {
    id: payload.id,
    region: payload.region,
    format: 'pack-json',
    blob,
    license: payload.license,
    version: payload.version,
    downloadedAt: Date.now(),
    sizeBytes: blob.size,
  };
  await idbCache.saveMapAsset(record);
  return record;
}

export async function importCustomGeoJsonMapAsset(
  file: File
): Promise<MapAssetRecord> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Record<string, unknown>;

  const features: OfflineGeoFeature[] = [];
  if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    for (const f of parsed.features.slice(0, 500)) {
      const feat = f as {
        properties?: {name?: string; highway?: string; natural?: string};
        geometry?: {type?: string; coordinates?: unknown};
      };
      const name = String(feat.properties?.name || 'Local Feature');
      const kind: OfflineGeoFeature['kind'] = feat.properties?.natural
        ? 'water'
        : feat.properties?.highway
          ? 'road'
          : 'trail';
      if (
        feat.geometry?.type === 'LineString' &&
        Array.isArray(feat.geometry.coordinates)
      ) {
        const coords = (feat.geometry.coordinates as number[][])
          .filter((c) => Array.isArray(c) && c.length >= 2)
          .map((c) => [Number(c[0]), Number(c[1])] as [number, number]);
        if (coords.length >= 2) {
          features.push({name, kind, coordinates: coords});
        }
      }
    }
  } else if (Array.isArray((parsed as Partial<MapAssetPayload>).features)) {
    const pack = parsed as Partial<MapAssetPayload>;
    if (pack.dem) {
      registerOfflineDemTile(pack.dem);
    }
    features.push(...(pack.features ?? []));
  }

  if (features.length === 0 && !(parsed as Partial<MapAssetPayload>).dem) {
    throw new Error(
      'File did not contain valid GeoJSON LineString features or an offline DEM terrain tile.'
    );
  }

  const normalized: MapAssetPayload = {
    id: generateTripUuid(),
    region:
      (parsed as {region?: string}).region ||
      file.name.replace(/\.[^.]+$/, ''),
    version: '1.0.0',
    license: 'User-Supplied Local Map Asset',
    bbox: {minLat: -90, maxLat: 90, minLng: -180, maxLng: 180},
    features,
    ...((parsed as Partial<MapAssetPayload>).dem
      ? {dem: (parsed as Partial<MapAssetPayload>).dem}
      : {}),
  };

  const blob = new Blob([JSON.stringify(normalized)], {
    type: 'application/json',
  });
  const record: MapAssetRecord = {
    id: normalized.id,
    region: normalized.region,
    format: normalized.dem ? 'dem-json' : 'geojson',
    blob,
    license: normalized.license,
    version: normalized.version,
    downloadedAt: Date.now(),
    sizeBytes: blob.size,
  };
  await idbCache.saveMapAsset(record);
  return record;
}

export async function loadStoredOfflineMapFeatures(): Promise<
  OfflineGeoFeature[]
> {
  const assets = await idbCache.getAllMapAssets();
  const features: OfflineGeoFeature[] = [];
  for (const asset of assets) {
    try {
      const text = await asset.blob.text();
      const parsed = JSON.parse(text) as Partial<MapAssetPayload>;
      if (Array.isArray(parsed.features)) {
        features.push(...parsed.features);
      }
      if (parsed.dem) {
        registerOfflineDemTile(parsed.dem);
      }
    } catch {
      // Skip malformed asset cleanly
    }
  }
  return features;
}
